import { type AuthUser, clearSession, currentTokenHash, expireSessionCookies, getCurrentUser } from "@/lib/server/auth";
import { failureReason } from "@/lib/server/failure-reason";
import { fail, ok } from "@/lib/server/http";
import { requestAccountDeletion } from "@/lib/server/users/account-deletion-request";
import { getFullProfile } from "@/lib/server/users/full-profile";
import { updateOwnProfile } from "@/lib/server/users/profile-update";
import { ACCOUNT_DELETED_ERROR, ACCOUNT_DELETION_PLAN_CHANGED, parseConfirmedReason } from "@/lib/shared/account-deletion";
import { BATTLETAG_LOCKED } from "@/lib/shared/battletag-lock";
import { DISCORD_TAG_LOCKED } from "@/lib/shared/discord-tag-lock";
import { isProfileInputError } from "@/lib/shared/profile-input-errors";
import { readJsonBody, readOptionalJsonObject } from "@/lib/server/request-body";
import type { FullProfileResponse } from "@/lib/shared/types";
import { ACCOUNT_READ_RULE, ACCOUNT_WRITE_RULE, enforceRateLimit, throttleAccountDeletion } from "@/lib/server/api-guard";

/** Les refus de `requestAccountDeletion` qui sortent tels quels : ils ont un sens pour l'écran. */
const ACCOUNT_DELETION_REFUSALS: ReadonlySet<string> = new Set([
  "ACCOUNT_STILL_REFERENCED",
  "LAST_ADMIN_ACCOUNT",
  "USER_NOT_FOUND",
]);

/**
 * Ce que « Mon profil » lit de la session, sans requête de plus : le « Ne
 * plus afficher » de la modale de recrutement (`bg_users.recruitment_modal_off`,
 * déjà lu par `getCurrentUser`), et, pour un administrateur, ses propres rôles
 * (ADMIN-SELF-ROLES, section « Mes rôles »). `getFullProfile` ne rend `isAdmin`
 * et `roles` qu'à un lecteur administrateur d'une **autre** fiche ; un compte
 * sans `is_admin` garde `false` et `[]` — la section ne lui est pas rendue.
 */
function withSessionPreferences(profile: FullProfileResponse, user: AuthUser): FullProfileResponse {
  const ownRoles = user.isAdmin ? { isAdmin: true, roles: user.roles } : {};
  // Sa propre marque « invité » (`CAST_PLANNING.md` § Invités), lue avec la
  // session : le titulaire la voit sur « Mon profil » (transparence, opposition).
  const ownGuest = user.planningGuest === true && !user.isAdmin ? { ownPlanningGuest: true } : {};
  return { ...profile, ...ownRoles, ...ownGuest, recruitmentModalOff: user.recruitmentModalOff };
}

export async function GET() {
  const user = await getCurrentUser();
  if (!user) return fail("UNAUTHORIZED", 401);
  const rateRefused = enforceRateLimit(ACCOUNT_READ_RULE, user.id);
  if (rateRefused) return rateRefused;

  const profile = await getFullProfile({ id: user.id }, user.id);
  if (!profile) return fail("PROFILE_NOT_FOUND", 404);

  return ok(withSessionPreferences(profile, user));
}

export async function PATCH(req: Request) {
  const user = await getCurrentUser();
  if (!user) return fail("UNAUTHORIZED", 401);
  const rateRefused = enforceRateLimit(ACCOUNT_WRITE_RULE, user.id);
  if (rateRefused) return rateRefused;

  try {
    const body = (await readJsonBody(req)) as {
      pseudo?: string;
      overwatchBattletag?: string | null;
      marvelRivalsTag?: string | null;
      discordPseudo?: string | null;
      isAdult?: boolean | null;
      // Le pseudo n'est pas masquable : il identifie le joueur partout où il
      // joue (brackets, rosters, feuilles de match).
      visibility?: {
        avatar?: boolean;
        overwatch?: boolean;
        marvel?: boolean;
        major?: boolean;
        discord?: boolean;
      };
      openToRecruitment?: boolean;
    };

    await updateOwnProfile(user.id, body);
    const profile = await getFullProfile({ id: user.id }, user.id);
    return ok(profile && withSessionPreferences(profile, user));
  } catch (error) {
    const message = (error as Error).message;
    if (message === "PSEUDO_ALREADY_USED") return fail(message, 409);
    // Le compte a été supprimé pendant que la sauvegarde attendait son verrou :
    // même refus que sur l'avatar, et même code — c'est un conflit d'état, pas
    // une saisie fautive.
    if (message === ACCOUNT_DELETED_ERROR) return fail(message, 409);
    // La saisie est bonne, c'est l'état du compte qui l'interdit : un compte
    // Discord rattaché possède son tag (`lib/shared/discord-tag-lock.ts`).
    if (message === DISCORD_TAG_LOCKED) return fail(message, 409);
    // Même nature : un compte Blizzard rattaché possède son BattleTag
    // (`lib/shared/battletag-lock.ts`).
    if (message === BATTLETAG_LOCKED) return fail(message, 409);
    if (isProfileInputError(message)) return fail(message, 400);
    // Tout le reste est une panne, pas un refus : un corps illisible (le
    // `SyntaxError` de `req.json()`), une erreur MySQL, un `TypeError`. Leur
    // message est **interne** — il nomme une colonne, une fonction, un jeton —
    // et partait tel quel dans le corps de la réponse. Il reste au journal du
    // serveur ; le client reçoit le code générique, que l'écran traduit.
    console.error("[profile] PATCH failed:", failureReason(error));
    return fail("PROFILE_UPDATE_FAILED", 400);
  }
}

export async function DELETE(req: Request) {
  const user = await getCurrentUser();
  if (!user) return fail("UNAUTHORIZED", 401);
  // Par session, puis par compte (transaction lourde) : une session volée peut
  // retarder la demande, jamais la fermeture des sessions qui la précède.
  const rateRefused = throttleAccountDeletion(user.id, await currentTokenHash());
  if (rateRefused) return rateRefused;

  // Le motif que la confirmation a annoncé (`confirmedReason`) : comparé à ce
  // que la demande ferait, il refuse un sort que la modale n'a pas décrit.
  // Corps absent ou illisible : rien n'est comparé — supprimer son compte est
  // un droit, une description manquante ne le suspend pas.
  const read = await readOptionalJsonObject(req, "INVALID_BODY");
  const confirmedReason = "body" in read ? parseConfirmedReason(read.body.confirmedReason) : undefined;

  let plan: Awaited<ReturnType<typeof requestAccountDeletion>>;
  try {
    // Le plan voyage jusqu'à l'écran : « effacé » et « anonymisé » ne sont pas
    // la même promesse, et le motif de la conservation encore moins. La
    // suppression n'est définitive que trente jours plus tard (`finalAt`) : se
    // reconnecter d'ici là la réactive (E4).
    plan = await requestAccountDeletion(user.id, confirmedReason === undefined ? {} : { confirmedReason });
  } catch (error) {
    // Deux refus nommés — la course sur une clé étrangère (le second essai
    // anonymisera) et un compte déjà introuvable. Tout le reste est une panne
    // dont le message est interne (MySQL nomme base, table et contrainte) : il
    // reste au journal, le client reçoit le code générique.
    const message = (error as Error).message;
    if (message === ACCOUNT_DELETION_PLAN_CHANGED) return fail(message, 409);
    if (ACCOUNT_DELETION_REFUSALS.has(message)) return fail(message, 400);
    console.error("[profile] DELETE failed:", failureReason(error));
    return fail("ACCOUNT_DELETE_FAILED", 400);
  }
  // La suppression est faite (les sessions du compte sont parties avec sa
  // transaction : un cookie resté n'ouvre plus rien) : une panne en fermant
  // celle-ci ne la change pas en échec — l'écran annoncerait un refus, et
  // chaque nouvel essai répondrait 401.
  try {
    await clearSession();
  } catch (error) {
    console.error("[profile] DELETE: session cleanup failed after deletion:", failureReason(error));
    // Le cookie part quand même (`__Host-bg_session` : « supprimé à la déconnexion »,
    // dit /rgpd) — seule l'écriture en base a échoué.
    await expireSessionCookies();
  }
  return ok({ deleted: true, ...plan });
}
