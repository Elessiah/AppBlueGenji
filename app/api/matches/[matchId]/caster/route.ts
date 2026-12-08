import { getCurrentUser } from "@/lib/server/auth";
import { fail, ok } from "@/lib/server/http";
import { readOptionalJsonBody } from "@/lib/server/request-body";
import { loadOwnCastSettings } from "@/lib/server/tournaments/cast-settings";
import { claimMatchCast, releaseMatchCast, setCastSettings } from "@/lib/server/tournaments/match-launch";
import {
  castOrganisationLinkRefusal,
  isPositiveId,
  launchFailure,
  parseCastSettings,
  parseCastTarget,
  parseMatchIdParam,
} from "@/lib/server/tournaments/match-launch-routes";
import { sessionHolds } from "@/lib/shared/player-view";
import { can } from "@/lib/shared/permissions";
import { castOverseer } from "@/lib/shared/live-trigger-owner";
import type { AuthUser } from "@/lib/server/auth";
import type { CastAccess } from "@/lib/server/tournaments/cast-settings";
import { ACCOUNT_READ_RULE, ACCOUNT_WRITE_RULE, enforceRateLimit } from "@/lib/server/api-guard";

/** Ses droits sur un mode d'antenne déjà posé (`lib/shared/live-trigger-owner.ts`). */
function castAccess(user: AuthUser): CastAccess {
  const manages = can(user, "tournaments");
  return { oversees: castOverseer(manages, can(user, "live")), manages };
}

const STATUSES: Readonly<Record<string, number>> = {
  NOT_CASTER: 403,
  CASTER_IDENTITY_REQUIRED: 409,
  CASTER_DISCORD_REQUIRED: 409,
  MATCH_NOT_FOUND: 404,
  MATCH_CAST_CLOSED: 409,
  MATCH_NOT_LAUNCHABLE: 409,
  CASTER_IS_PLAYER: 409,
  CASTER_IS_PROD: 409,
  CASTER_IS_PLANNED_PROD: 409,
  STREAM_NOT_FOUND: 409,
  INVALID_STREAM_URL: 400,
  STREAM_URL_REQUIRED: 400,
  INVALID_CAST_BATTLETAG: 400,
  INVALID_LIVE_TRIGGER: 400,
  LIVE_TRIGGER_NOT_OWNED: 403,
  LIVE_TRIGGER_CHANGED: 409,
  MATCH_NOT_CASTABLE: 409,
  MATCH_START_AT_REQUIRED: 409,
  CAST_STREAM_NOT_OWNED: 409,
  CAST_STREAM_LINK_HELD: 409,
  STAFF_STREAM_FORBIDDEN: 403,
  NOT_MATCH_CASTER: 403,
  PLAYER_VIEW_ACTIVE: 403,
};

/**
 * S'inscrire pour caster un match. Permission `live`, **et** tag Discord
 * certifié **et**, pour un match Overwatch, compte Battle.net rattaché (jeu lu
 * sous le verrou du match) : le caster se présente aux deux
 * équipes dans la modale de lancement (`lib/shared/match-launch.ts`).
 * Corps : `{ streamId: number }` (co-caster un stream du match) ou
 * `{ liveUrl: string }` (ouvrir son propre stream — le lien est
 * **obligatoire**, un stream sans lien n'apparaissant sur aucune vue), plus les
 * réglages du même geste (`parseCastSettings` : `trigger`, `battletag`),
 * appliqués dans la même transaction
 * (`docs/features/CAST_SETTINGS.md`). Un corps **illisible** (JSON cassé, trop
 * lourd, mauvais type) est refusé, jamais pris pour un corps vide.
 */
export async function POST(req: Request, context: { params: Promise<{ matchId: string }> }) {
  const user = await getCurrentUser();
  if (!user) return fail("UNAUTHORIZED", 401);
  const rateRefused = enforceRateLimit(ACCOUNT_WRITE_RULE, user.id);
  if (rateRefused) return rateRefused;
  // Incarnation sans `live` (`ADMIN_ROLE_IMPERSONATION.md`) : aucun geste de cast sur cette session.
  if (!sessionHolds(user, "live")) return fail("FORBIDDEN", 403);

  const matchId = parseMatchIdParam((await context.params).matchId);
  if (matchId === null) return fail("INVALID_MATCH_ID", 400);

  const read = await readOptionalJsonBody(req, "INVALID_CAST_TARGET");
  if ("refusal" in read) return fail(read.refusal, 400);
  const target = parseCastTarget(read.body);
  if (target === null) return fail("INVALID_CAST_TARGET", 400);
  const settings = parseCastSettings(read.body);
  if (settings === null) return fail("INVALID_CAST_SETTINGS", 400);
  // Le lien est la **cible** de l'inscription (`target`), pas un réglage : le
  // repasser réécrirait le stream qui vient d'être ouvert avec.
  delete settings.liveUrl;
  // Un caster ne dit jamais un lien « de l'organisation » (décision du
  // 2026-11-09) : refus explicite, jamais ignoré en silence.
  const organisationRefusal = castOrganisationLinkRefusal(read.body);
  if (organisationRefusal) return fail(organisationRefusal.code, organisationRefusal.status);

  try {
    // `triggerSkipped` : le mode d'antenne, posé entre-temps par un autre, est
    // resté le sien — l'inscription, elle, est faite.
    const { triggerSkipped } = await claimMatchCast(matchId, user, can(user, "live"), target, settings, castAccess(user));
    return ok({ casterUserId: user.id, triggerSkipped });
  } catch (error) {
    return launchFailure(error, STATUSES, "MATCH_CAST_CLAIM_FAILED");
  }
}

/**
 * Lire les réglages de **son** cast (fenêtre « Configurer ma diffusion ») : le
 * lien de son stream, et le BattleTag qu'il a donné pour ce cast — qui ne
 * voyage pas dans l'instantané du plateau, commun à tous les lecteurs.
 * Réservé aux casters inscrits sur le match (403 `NOT_MATCH_CASTER` sinon).
 */
export async function GET(_req: Request, context: { params: Promise<{ matchId: string }> }) {
  const user = await getCurrentUser();
  if (!user) return fail("UNAUTHORIZED", 401);
  const rateRefused = enforceRateLimit(ACCOUNT_READ_RULE, user.id);
  if (rateRefused) return rateRefused;
  // Incarnation sans `live` (`ADMIN_ROLE_IMPERSONATION.md`) : aucun geste de cast sur cette session.
  if (!sessionHolds(user, "live")) return fail("FORBIDDEN", 403);

  const matchId = parseMatchIdParam((await context.params).matchId);
  if (matchId === null) return fail("INVALID_MATCH_ID", 400);

  try {
    return ok(await loadOwnCastSettings(matchId, user));
  } catch (error) {
    return launchFailure(error, STATUSES, "MATCH_CAST_SETTINGS_FAILED");
  }
}

/**
 * Régler **son** cast (fenêtre « Configurer ma diffusion ») : mode de passage à
 * l'antenne du match, lien de son stream, BattleTag donné pour ce cast. Réservé
 * aux casters inscrits sur le match (403 `NOT_MATCH_CASTER` sinon) ; chaque
 * champ absent du corps n'est pas touché.
 */
export async function PUT(req: Request, context: { params: Promise<{ matchId: string }> }) {
  const user = await getCurrentUser();
  if (!user) return fail("UNAUTHORIZED", 401);
  const rateRefused = enforceRateLimit(ACCOUNT_WRITE_RULE, user.id);
  if (rateRefused) return rateRefused;
  // Incarnation sans `live` (`ADMIN_ROLE_IMPERSONATION.md`) : aucun geste de cast sur cette session.
  if (!sessionHolds(user, "live")) return fail("FORBIDDEN", 403);

  const matchId = parseMatchIdParam((await context.params).matchId);
  if (matchId === null) return fail("INVALID_MATCH_ID", 400);

  const read = await readOptionalJsonBody(req, "INVALID_CAST_SETTINGS");
  if ("refusal" in read) return fail(read.refusal, 400);
  const settings = parseCastSettings(read.body);
  if (settings === null) return fail("INVALID_CAST_SETTINGS", 400);
  const organisationRefusal = castOrganisationLinkRefusal(read.body);
  if (organisationRefusal) return fail(organisationRefusal.code, organisationRefusal.status);

  try {
    await setCastSettings(matchId, user, can(user, "live"), settings, castAccess(user));
    return ok({ casterUserId: user.id });
  } catch (error) {
    return launchFailure(error, STATUSES, "MATCH_CAST_SETTINGS_FAILED");
  }
}

/**
 * Se désinscrire — ou, pour le staff (`tournaments` + `live`, `castOverseer`),
 * retirer un caster du match : `?userId=` le désigne (absent : le lecteur lui-même).
 */
export async function DELETE(req: Request, context: { params: Promise<{ matchId: string }> }) {
  const user = await getCurrentUser();
  if (!user) return fail("UNAUTHORIZED", 401);
  const rateRefused = enforceRateLimit(ACCOUNT_WRITE_RULE, user.id);
  if (rateRefused) return rateRefused;
  // Incarnation sans `live` (`ADMIN_ROLE_IMPERSONATION.md`) : aucun geste de cast sur cette session.
  if (!sessionHolds(user, "live")) return fail("FORBIDDEN", 403);

  const matchId = parseMatchIdParam((await context.params).matchId);
  if (matchId === null) return fail("INVALID_MATCH_ID", 400);

  const rawCasterId = new URL(req.url).searchParams.get("userId");
  const casterId = rawCasterId === null ? user.id : Number(rawCasterId);
  if (!isPositiveId(casterId)) return fail("INVALID_USER_ID", 400);

  try {
    await releaseMatchCast(matchId, user, castAccess(user).oversees, casterId);
    return ok({ casterUserId: null });
  } catch (error) {
    return launchFailure(error, STATUSES, "MATCH_CAST_RELEASE_FAILED");
  }
}
