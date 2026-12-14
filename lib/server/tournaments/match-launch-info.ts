/**
 * Lecture de la modale de lancement : les matchs du lecteur — joueur d'une des
 * deux engagées ou un de leurs casters — qui approchent de leur heure, sont en
 * lancement ou se jouent, avec les contacts que chaque partie doit avoir sous
 * la main.
 *
 * **Exposition bornée.** Les contacts (tag Discord certifié, BattleTag — en
 * Overwatch seulement, `withGameBattletag`) ne sont
 * rendus qu'aux parties d'un match : dans la modale, **en lancement ou lancé** ;
 * par le bouton « Contacts » d'une carte, dès que ses deux adversaires sont
 * connus pour ses joueurs et pour les arbitres (permission `tournaments`), le
 * temps du match seulement pour ses casters (`exposesMatchContacts`). Ceux **des
 * casters** sortent le temps du match — vers les équipes **et vers chaque autre
 * caster du match** —, et dès que les adversaires sont connus pour un arbitre
 * (`exposesCaster`, `exposesCasterContacts`).
 *
 * Ces présentations, toutes ensemble, sont la clause `sharesMatchLobby` de
 * `canViewDiscordTag` et `sharesLiveMatch` de `canViewBattletag`, que ce
 * module est seul à établir.
 * Un match terminé sort de la liste, et ses contacts avec lui.
 *
 * Voir `docs/features/MATCH_LAUNCH.md`.
 */
import { failureDiagnostic } from "@/lib/server/failure-reason";
import { chunkIds, sqlPlaceholders } from "@/lib/server/sql-placeholders";
import type { PoolConnection, RowDataPacket } from "mysql2/promise";
import { withConnection } from "@/lib/server/database";
import { battletagFromBlizzard } from "@/lib/server/battletag-origin";
import { parseRoles, toIso } from "@/lib/server/serialization";
import { visibleBattletag } from "@/lib/shared/battletag-visibility";
import { battletagRelevantFor } from "@/lib/shared/certification-prompt";
import { visibleDiscordTag } from "@/lib/shared/discord-identity";
import { shownEntrantName } from "@/lib/shared/visible-text";
import {
  autoLaunchAt,
  canDeclareTeamReady,
  exposesCasterContacts,
  isAutoLaunchDue,
  exposesMatchContacts,
  matchLaunchPhase,
  readsContactsEarly,
  unreadyTeamsAtDeadline,
  pickLaunchContacts,
  type ContactCandidate,
  type LaunchCaster,
  type LaunchContact,
  type LaunchReferee,
  type LaunchSide,
  type LaunchSideContact,
  type MatchLaunchInfo,
  type MatchLaunchViewerRole,
} from "@/lib/shared/match-launch";
import type { MatchCasterLink } from "./match-casters";
import { loadCasterLinks } from "./match-casters";
import { can, type PlatformRole } from "@/lib/shared/permissions";
import type { TeamRole, TournamentGame } from "@/lib/shared/types";
import { localUploadUrl } from "@/lib/shared/uploads";
import {
  maintainMatchLaunches,
  releaseIneligibleCast,
  queueDeferredNoRefereeAlerts,
  releaseIneligibleReferee,
  releaseObjectingReferee,
  rowLaunchState,
  rowReadiness,
  toLaunchInput,
  type LaunchMatchBaseRow,
} from "./match-launch";
import { castEligibilityBlock, refereeEligibilityBlock } from "./cast-eligibility";
import { matchHostTeamId, type NoRefereeCandidate } from "@/lib/shared/match-referee";
import { discardBotLogs, flushBotLogs } from "./bot-logs";
import { retryOnDeadlock } from "./deadlock-retry";
import { isUnsettled, rollbackKeepingError } from "./lock-wait";
import { cachedTournamentList } from "./list-cache";
import { publishMatchUpdatedEvent } from "./notifications";
import { sessionHolds, type SessionRights } from "@/lib/shared/player-view";

/**
 * Horizon d'anticipation : un match dont l'heure tombe dans l'heure est déjà
 * rendu (sans contacts), pour que la page ouvre la modale à la seconde dite par
 * une minuterie plutôt qu'au prochain passage de l'interrogation.
 */
export const LAUNCH_LOOKAHEAD_MINUTES = 60;

/** Le lecteur tel que ce module le lit. */
export type LaunchViewer = {
  id: number;
  isAdmin?: boolean;
  roles?: readonly PlatformRole[];
  /**
   * Incarnation d'un rôle par la session (`ADMIN_ROLE_IMPERSONATION.md`) : ses
   * casts et arbitrages désignés ne comptent que si les rôles incarnés
   * (`roles`) ouvrent `live` / `tournaments` (vue joueur : aucun). Requise,
   * comme `PartySession` : un lecteur bâti à la main sans elle ne compile pas.
   */
  playerView: boolean;
};

type CandidateBaseRow = LaunchMatchBaseRow & {
  tournament_name: string;
  /** Jeu du tournoi : le BattleTag des casters et de l'arbitre ne sort qu'en Overwatch. */
  tournament_game: TournamentGame;
  team1_name: string | null;
  team2_name: string | null;
  team1_logo_url: string | null;
  team2_logo_url: string | null;
  team1_solo_user_id: number | null;
  team2_solo_user_id: number | null;
};

type CandidateRow = CandidateBaseRow & {
  casters: MatchCasterLink[];
  /** Arbitre désigné encore éligible (relu à chaque lecture, `keepEligibleReferees`). */
  refereeEligible: boolean;
};

type MemberRow = RowDataPacket & {
  team_id: number;
  user_id: number;
  pseudo: string;
  roles_json: unknown;
  discord_pseudo: string | null;
  discord_verified_at: Date | string | null;
  overwatch_battletag: string | null;
  blizzard_sub: string | null;
  overwatch_battletag_typed: number | null;
  visible_overwatch: number;
};

type UserRow = RowDataPacket & {
  id: number;
  pseudo: string;
  discord_pseudo: string | null;
  discord_verified_at: Date | string | null;
  overwatch_battletag: string | null;
  blizzard_sub: string | null;
  overwatch_battletag_typed: number | null;
  visible_overwatch: number;
  is_deleted: number;
  is_admin: number;
  platform_roles_json: unknown;
  /** Opposition retenue à l'arbitrage (`referee-objection.ts`). */
  referee_objection_at: Date | string | null;
};

/** Arbitre désigné à retirer après la lecture ; `objection` : son opposition est retenue. */
type RevokedReferee = { matchId: number; refereeId: number; objection: boolean };

type ViewerTeams = Map<number, { roles: TeamRole[]; solo: boolean }>;

/** Équipes que le lecteur représente : appartenances en cours et entrée solo. */
async function loadViewerTeams(connection: PoolConnection, userId: number): Promise<ViewerTeams> {
  const teams: ViewerTeams = new Map();
  const [members] = await connection.execute<
    (RowDataPacket & { team_id: number; roles_json: unknown })[]
  >(`SELECT team_id, roles_json FROM bg_team_members WHERE user_id = ? AND left_at IS NULL`, [userId]);
  for (const row of members) {
    teams.set(Number(row.team_id), { roles: parseRoles(row.roles_json), solo: false });
  }
  const [solo] = await connection.execute<(RowDataPacket & { id: number })[]>(
    `SELECT id FROM bg_teams WHERE solo_user_id = ?`,
    [userId],
  );
  for (const row of solo) teams.set(Number(row.id), { roles: [], solo: true });
  return teams;
}

/**
 * Un tournoi est-il en cours sur le site ? Sans lui, aucun match n'est à
 * présenter, à personne : la modale interroge sa route toutes les minutes sur
 * chaque onglet ouvert d'un compte connecté, et chaque appel faisait trois
 * lectures pour rendre une liste vide.
 *
 * La réponse est **la même pour tous** : elle est mutualisée avec les listes de
 * tournois, et vidée avec elles à chaque écriture sur un tournoi
 * (`publishUpdatedEvent`) — un tournoi qui démarre est donc vu aussitôt. Le
 * retard ne tient qu'à une bascule d'état que personne n'a encore écrite, et
 * aucun match n'existe alors en base pour ce tournoi.
 */
function hasRunningTournament(withLaunchPhase: boolean): Promise<boolean> {
  // La modale ne lit que les tournois qui ont la phase de lancement (option
  // désactivée par défaut) : sans ce filtre, un seul tournoi en cours sans
  // l'option ferait payer à chaque onglet la lecture complète, pour rien.
  const filter = withLaunchPhase ? " AND match_launch_phase = 1" : "";
  return cachedTournamentList(withLaunchPhase ? "running-launch-phase-exists" : "running-exists", () =>
    withConnection(async (connection) => {
      const [rows] = await connection.execute<(RowDataPacket & { running: number })[]>(
        `SELECT EXISTS (SELECT 1 FROM bg_tournaments WHERE state = 'RUNNING'${filter}) AS running`,
      );
      return Number(rows[0]?.running ?? 0) === 1;
    }),
  );
}

/**
 * Un tournoi est-il en cours, toutes options confondues ? Même lecture
 * mutualisée que la modale : le check-in du salon (`./lobby-brief`) n'est
 * balayé que s'il y a un match à briefer.
 */
export function anyTournamentRunning(): Promise<boolean> {
  return hasRunningTournament(false);
}

/**
 * Le lecteur est-il partie du match `m` : caster inscrit, arbitre désigné, ou
 * joueur — l'une de ses équipes actuelles, ou son entrée solo, en est l'un des
 * deux côtés. Quatre paramètres, tous l'identifiant du lecteur.
 *
 * Deux `EXISTS` indexés (`idx_bg_team_members_user_id`,
 * `uniq_bg_teams_solo_user`) plutôt qu'un `m.teamN_id IN (… UNION …)` par
 * côté : la réunion, dépendante, matérialisait une table temporaire par côté et
 * par match candidat, sur une route que chaque joueur connecté interroge toutes
 * les 8 à 60 s. Mêmes lignes, contrôlé sur la vraie base par le seed
 * (`checkLaunchPartyEquivalence`, `docs/features/DB_PERFORMANCE.md`).
 */
export const VIEWER_PARTY_SQL = `EXISTS (SELECT 1 FROM bg_match_casters mc WHERE mc.match_id = m.id AND mc.user_id = ?)
            OR m.referee_user_id = ?
            OR EXISTS (SELECT 1 FROM bg_team_members tm
                        WHERE tm.user_id = ? AND tm.left_at IS NULL AND tm.team_id IN (m.team1_id, m.team2_id))
            OR EXISTS (SELECT 1 FROM bg_teams st
                        WHERE st.solo_user_id = ? AND st.id IN (m.team1_id, m.team2_id))`;

/** Nombre de `?` de {@link VIEWER_PARTY_SQL}. */
const VIEWER_PARTY_PARAM_COUNT = VIEWER_PARTY_SQL.split("?").length - 1;

/**
 * Paramètres de {@link VIEWER_PARTY_SQL} : l'identifiant du lecteur pour
 * chacun de ses `?`, compté sur le texte même — une clause ajoutée ne laisse
 * pas un appelant en retard d'un paramètre.
 */
export function viewerPartyParams(userId: number): number[] {
  return Array.from({ length: VIEWER_PARTY_PARAM_COUNT }, () => userId);
}

/**
 * Matchs à présenter au lecteur : ceux d'une équipe qu'il représente (membre
 * en cours ou entrée solo) ou qu'il caste. Les équipes du lecteur sont lues
 * **dans** la requête : un lecteur qui n'a aucun match — le cas courant — ne
 * coûte qu'une lecture, et ses rôles ne sont relus que s'il en a un. Les
 * casters des matchs retenus suivent, en une lecture.
 */
async function loadCandidates(
  connection: PoolConnection,
  userId: number,
  matchId: number | null,
  referee = false,
): Promise<CandidateRow[]> {
  // Deux lectures : la modale de lancement (tous les matchs du lecteur qui
  // approchent, sur les seuls tournois qui ont la phase de lancement), et le
  // bouton « Contacts » d'une carte (un seul match, quelle que soit l'option et
  // quel que soit son horaire, « À planifier » compris : dès que les deux
  // adversaires sont connus). La règle de qui en est partie ne change pas.
  // Pour la modale, un match à planifier n'a rien à présenter : ni heure à
  // guetter, ni « Prêt » à donner.
  const scope =
    matchId === null
      ? `AND (m.start_at IS NULL OR m.start_at <= NOW() + INTERVAL ${LAUNCH_LOOKAHEAD_MINUTES} MINUTE)
         AND t.match_launch_phase = 1
         AND (m.start_at IS NOT NULL OR t.referee_scheduling = 0)`
      : `AND m.id = ?`;
  const [rows] = await connection.execute<(CandidateBaseRow & RowDataPacket)[]>(
    `SELECT
       m.id, m.tournament_id, t.state AS tournament_state, t.referee_scheduling, t.match_launch_phase,
       m.status, m.is_bye,
       m.team1_id, m.team2_id, t1.is_ghost AS team1_is_ghost, t2.is_ghost AS team2_is_ghost,
       m.start_at, m.lobby_opened_at, m.launch_pairing, m.launched_at, m.team1_ready_at, m.team2_ready_at,
       m.host_team_id, m.referee_user_id, m.referee_ready_at, m.self_managed,
       t.name AS tournament_name, t.game AS tournament_game,
       t1.name AS team1_name, t2.name AS team2_name,
       t1.logo_url AS team1_logo_url, t2.logo_url AS team2_logo_url,
       t1.solo_user_id AS team1_solo_user_id, t2.solo_user_id AS team2_solo_user_id
     FROM bg_matches m
     JOIN bg_tournaments t ON t.id = m.tournament_id
     LEFT JOIN bg_teams t1 ON t1.id = m.team1_id
     LEFT JOIN bg_teams t2 ON t2.id = m.team2_id
     WHERE t.state = 'RUNNING'
       AND m.status IN ('READY', 'AWAITING_CONFIRMATION')
       AND m.team1_id IS NOT NULL AND m.team2_id IS NOT NULL
       ${scope}
       AND (${referee && matchId !== null ? "1 = 1 OR " : ""}${VIEWER_PARTY_SQL})
     ORDER BY m.start_at IS NULL, m.start_at, m.id`,
    matchId === null ? viewerPartyParams(userId) : [matchId, ...viewerPartyParams(userId)],
  );
  const casters = await loadCasterLinks(
    connection,
    rows.map((row) => Number(row.id)),
    { battletag: true },
  );
  return rows.map((row) => Object.assign(row, { casters: casters.get(Number(row.id)) ?? [], refereeEligible: false }));
}

/**
 * Nom d'engagé ou pseudo tel que les fiches de contact le montrent : sans
 * invisibles ni commande de direction (`UNTRUSTED_NAMES.md`) — un nom ancien
 * peut encore en porter —, « — » quand il ne garde rien de visible.
 */
export function shownName(raw: string | null): string {
  return shownEntrantName(raw) ?? "—";
}

/** Membre lu → candidat contact. */
export function toCandidate(row: {
  user_id: number;
  pseudo: string;
  roles: TeamRole[];
  discord_pseudo: string | null;
  discord_verified_at: Date | string | null;
  overwatch_battletag: string | null;
  blizzard_sub: string | null;
  overwatch_battletag_typed?: number | null;
}): ContactCandidate {
  return {
    userId: Number(row.user_id),
    pseudo: shownName(row.pseudo),
    roles: row.roles,
    discordTag: row.discord_pseudo,
    discordVerified: row.discord_verified_at !== null,
    battletag: row.overwatch_battletag,
    // Un BattleTag tapé, gardé sous un Battle.net muet, ne compte pas (`battletag-origin.ts`).
    blizzardLinked: battletagFromBlizzard(row),
  };
}

/**
 * Applique les règles de visibilité **à la sortie**, même si le choix des
 * contacts n'a gardé qu'un tag certifié : la règle vit dans
 * `canViewDiscordTag` / `canViewBattletag`, pas dans ce module.
 */
function filterContact(
  contact: LaunchContact,
  viewer: LaunchViewer,
  visibleOverwatch: boolean,
): LaunchContact {
  return {
    ...contact,
    discordTag: visibleDiscordTag(contact.discordTag, viewer, {
      userId: contact.userId,
      verified: contact.discordTag !== null,
      sharesMatchLobby: true,
    }),
    battletag: visibleBattletag(contact.battletag, viewer, {
      userId: contact.userId,
      visible: visibleOverwatch,
      sharesLiveMatch: true,
    }),
  };
}

/**
 * Le lecteur est-il l'arbitre désigné du match, et le reste-t-il
 * (`refereeEligible`, `keepEligibleReferees`) ? Une seule définition pour le
 * rôle (`viewerRole`) et pour la lecture des co-casters (`casterContactsRole`).
 */
function isDesignatedReferee(row: CandidateRow, userId: number): boolean {
  return row.refereeEligible && row.referee_user_id !== null && Number(row.referee_user_id) === userId;
}

function viewerRole(
  row: CandidateRow,
  userId: number,
  teams: ViewerTeams,
  casters: readonly MatchCasterLink[],
  referee: boolean,
  session: SessionRights,
): { role: MatchLaunchViewerRole; canDeclareReady: boolean } | null {
  // Ordre de `resolveMatchParty` : joueur, caster, arbitre désigné.
  // Le rôle de joueur prime, comme dans `resolveMatchParty`.
  for (const [role, teamId] of [
    ["TEAM1", row.team1_id],
    ["TEAM2", row.team2_id],
  ] as const) {
    const membership = teamId === null ? undefined : teams.get(Number(teamId));
    if (membership) {
      return { role, canDeclareReady: membership.solo || canDeclareTeamReady(membership.roles) };
    }
  }
  // Incarnation (`ADMIN_ROLE_IMPERSONATION.md`) : la session ne tient que les
  // casts et arbitrages que ses rôles incarnés ouvrent — en vue joueur, aucun,
  // comme un joueur qui n'en aurait jamais pris.
  // `casters` : ceux que la lecture garde (un caster inéligible n'en est plus).
  if (sessionHolds(session, "live") && casters.some((caster) => caster.userId === userId)) {
    return { role: "CASTER", canDeclareReady: true };
  }
  if (sessionHolds(session, "tournaments") && isDesignatedReferee(row, userId)) {
    return { role: "MATCH_REFEREE", canDeclareReady: true };
  }
  // Un arbitre n'a pas de « Prêt » à donner : il lit les contacts, rien de plus.
  if (referee) return { role: "REFEREE", canDeclareReady: false };
  return null;
}

/**
 * Rôle sous lequel le lecteur lit les contacts **des casters**
 * (`exposesCasterContacts`). L'arbitre désigné qui caste aussi le match garde
 * le rôle `CASTER` (son « Prêt », ses notes), mais lit ses co-casters en
 * arbitre désigné, dès que les deux adversaires sont connus — rien de plus que
 * ce que lirait l'arbitre désigné sans cast (décision de l'utilisateur,
 * 2026-11-11). Seul le rôle `CASTER` est relevé : un joueur du match reste
 * joueur, et n'est de toute façon jamais un arbitre éligible avant le départ
 * (`keepEligibleReferees`).
 */
function casterContactsRole(
  row: CandidateRow,
  userId: number,
  role: MatchLaunchViewerRole,
  session: SessionRights,
): MatchLaunchViewerRole {
  // Incarnation sans `tournaments` : l'arbitrage désigné ne compte pas.
  return role === "CASTER" && sessionHolds(session, "tournaments") && isDesignatedReferee(row, userId) ? "MATCH_REFEREE" : role;
}

/**
 * Lance d'office ce qui doit l'être avant de répondre : la modale interroge
 * toutes les quelques secondes, et sans ce passage un lancement d'office
 * attendrait que quelqu'un ouvre la liste des tournois. À l'échéance, une
 * engagée pas prête ne relance pas l'entretien (il n'aurait rien à faire) :
 * son match est rangé dans `forfeits`, que l'appelant prononce **après** avoir
 * rendu sa connexion (`forfeitDueLaunches`) — jamais deux connexions du pool
 * tenues à la fois par une lecture.
 */
async function maintainIfDue(connection: PoolConnection, rows: CandidateRow[], forfeits: DueForfeit[]): Promise<boolean> {
  const now = Date.now();
  const due = new Set<number>();
  for (const row of rows) {
    const need = launchNeed(row, now);
    if (need === "FORFEIT") forfeits.push({ tournamentId: Number(row.tournament_id), matchId: Number(row.id) });
    else if (need === "MAINTAIN") due.add(Number(row.tournament_id));
  }
  for (const tournamentId of due) {
    try {
      // Rejouée sur interblocage (`retryOnDeadlock`) : la relecture
      // d'éligibilité verrouille le compte **après** le match, à l'inverse de
      // la suppression de compte — un interblocage ne doit pas reporter
      // l'entretien du tournoi au balayage suivant.
      const { changed, report } = await retryOnDeadlock(async () => {
        await connection.beginTransaction();
        try {
          const report = { castCrewReleased: false };
          const changed = await maintainMatchLaunches(connection, tournamentId, report);
          await connection.commit();
          return { changed, report };
        } catch (error) {
          // Jetée avant le rejeu : la file ne part pas deux fois.
          await rollbackKeepingError(connection);
          discardBotLogs(connection);
          // `ROLLBACK` raté : le rejeu ouvrirait sa transaction par-dessus
          // celle-ci, et la validerait — jamais rejouée.
          if (isUnsettled(connection)) throw new UnsettledConnectionError(error);
          throw error;
        }
      });
      flushBotLogs(connection);
      // Un caster (ou la prod) retiré par l'entretien emporte son lien : l'accueil et #live
      // se relisent tout de suite, sans attendre l'expiration de leur cache.
      if (changed > 0 && report.castCrewReleased) publishMatchUpdatedEvent(tournamentId, { landingLive: true });
      else if (changed > 0) publishMatchUpdatedEvent(tournamentId);
    } catch (error) {
      // Transaction peut-être encore ouverte : rien de plus sur cette
      // connexion (ni tournoi suivant, ni retrait de caster ou d'arbitre de la
      // lecture, dont la transaction la validerait) — la lecture échoue, la
      // connexion est détruite au retour (`withConnection`).
      if (error instanceof UnsettledConnectionError) throw error;
      console.error("[match-launch] entretien impossible", failureDiagnostic(error));
    }
  }
  return due.size > 0;
}

/** Un match dont le forfait de lancement est dû, relevé par la relève de la modale. */
type DueForfeit = { tournamentId: number; matchId: number };

/**
 * Ce que la relève doit à un match lu : rien, l'entretien du tournoi (lancement
 * à ouvrir, échéance avec deux engagées prêtes), ou le forfait d'une engagée
 * pas prête à l'échéance (`LAUNCH_FORFEIT.md`).
 */
export function launchNeed(row: CandidateRow, now: number): "NONE" | "MAINTAIN" | "FORFEIT" {
  if (matchLaunchPhase(toLaunchInput(row), now) !== "LOBBY") return "NONE";
  const launch = rowLaunchState(row);
  const opened = launch.lobbyOpenedAt;
  if (opened === null) return "MAINTAIN";
  if (!isAutoLaunchDue(opened, now)) return "NONE";
  const unready = unreadyTeamsAtDeadline({
    team1Ready: launch.team1ReadyAt !== null || Number(row.team1_is_ghost ?? 0) === 1,
    team2Ready: launch.team2ReadyAt !== null || Number(row.team2_is_ghost ?? 0) === 1,
  });
  return unready !== null && Number(row.match_launch_phase ?? 0) === 1 ? "FORFEIT" : "MAINTAIN";
}

/** Prononce les forfaits dus, un lot par tournoi (jamais d'exception : un échec écarte le match). */
async function forfeitDueLaunches(forfeits: readonly DueForfeit[], now: number): Promise<void> {
  if (forfeits.length === 0) return;
  const byTournament = new Map<number, number[]>();
  for (const { tournamentId, matchId } of forfeits) {
    byTournament.set(tournamentId, [...(byTournament.get(tournamentId) ?? []), matchId]);
  }
  const { forfeitLaunchesIfDue } = await import("./launch-forfeit");
  // Un lot par tournoi, comme le balayage : une seule chaîne pour la manche.
  for (const [tournamentId, matchIds] of byTournament) await forfeitLaunchesIfDue(tournamentId, matchIds, now);
}

/** `ROLLBACK` raté : jamais rejouée par `retryOnDeadlock` (l'erreur d'origine en `cause`). */
class UnsettledConnectionError extends Error {
  constructor(cause: unknown) {
    super("UNSETTLED_CONNECTION", { cause });
    this.name = "UnsettledConnectionError";
  }
}

type LaunchPhase = ReturnType<typeof matchLaunchPhase>;
type VisibleLaunch = { row: CandidateRow; phase: LaunchPhase; exposes: boolean };

/** Ce qu'il faut pour rédiger la présentation d'un match au lecteur. */
type LaunchContext = {
  viewer: LaunchViewer;
  users: Map<number, UserRow>;
  rosters: Map<number, MemberRow[]>;
  /** Casters gardés par la lecture : un caster inéligible (ou devenu joueur) en est tu. */
  casters: readonly MatchCasterLink[];
  readiness: ReturnType<typeof rowReadiness>;
  /** Contacts : seulement pour les matchs où `exposesMatchContacts` les ouvre. */
  exposes: boolean;
  /**
   * Contacts **du caster** : le temps du match seulement (lancement ouvert, ou
   * lancé) — symétrique de ce que le caster reçoit des équipes (décision de
   * l'utilisateur, 2026-10-19). Avant, la carte présente les contacts des
   * équipes sans les siens. Un arbitre (rôle `REFEREE`, par la carte seulement,
   * tournoi en cours) les lit dès que les deux adversaires sont connus et
   * jusqu'à la fin du match, comme ceux des équipes (décision de l'utilisateur,
   * 2026-10-21) — `exposesCasterContacts`, et seulement si `exposes` les ouvre :
   * ce drapeau porte seul la décision pour le caster. L'arbitre désigné qui
   * caste aussi le match les lit en arbitre désigné (`casterContactsRole`).
   */
  exposesCaster: boolean;
  /**
   * Tag Discord certifié **de l'arbitre désigné** (`MATCH_PAGE_CONNECT.md`) :
   * par la carte (`GET /api/matches/[id]/contacts`, page du match et fenêtre
   * « Contacts ») et aux seules parties du match — joueurs, casters, l'arbitre
   * lui-même —, jamais à un arbitre sans rôle sur le match (rôle `REFEREE`) ni
   * dans la modale de lancement. Suit `exposes`, comme son BattleTag.
   */
  refereeDiscord: boolean;
  /**
   * Rôle du lecteur sur le match : un caster (staff compris, qui lit pourtant
   * les contacts des équipes dès que les adversaires sont connus) ne lit ceux
   * de l'arbitre que le temps du match (`refereeContactsOpen`), comme le dit
   * le texte de certification (« ses casters le temps du match seulement »).
   */
  viewerRole: MatchLaunchViewerRole;
};


/** Le lecteur représente-t-il une des deux engagées du match ? */
function viewerPlaysMatch(row: CandidateRow, teams: ViewerTeams): boolean {
  return [row.team1_id, row.team2_id].some((teamId) => teamId !== null && teams.has(Number(teamId)));
}

/** Un côté du match tel que la ligne le décrit. */
function rowSide(row: CandidateRow, index: 1 | 2) {
  const first = index === 1;
  return {
    teamId: first ? row.team1_id : row.team2_id,
    isGhost: Number((first ? row.team1_is_ghost : row.team2_is_ghost) ?? 0) === 1,
    soloUserId: first ? row.team1_solo_user_id : row.team2_solo_user_id,
    name: first ? row.team1_name : row.team2_name,
    logoUrl: first ? row.team1_logo_url : row.team2_logo_url,
  };
}

/**
 * Comptes et rosters à lire : les casters de tout match présenté, et les
 * joueurs des matchs dont les contacts sont exposés (rosters entiers). Pour un
 * match à arbitre désigné dont les contacts ne sortent pas, seule compte
 * l'**appartenance** de son arbitre et de ses casters aux deux équipes —
 * « l'arbitre (ou le caster) joue-t-il le match » (`keepEligibleReferees`,
 * `keepEligibleCasters`), même hors fenêtre, comme le verrou du lancement :
 * elle se lit pour ces seuls comptes (`membershipTeamIds` × `membershipUserIds`),
 * sans charger les effectifs entiers.
 */
function collectContactIds(visible: readonly VisibleLaunch[]): {
  rosterTeamIds: Set<number>;
  userIds: Set<number>;
  membershipTeamIds: Set<number>;
  membershipUserIds: Set<number>;
} {
  const rosterTeamIds = new Set<number>();
  const userIds = new Set<number>();
  const membershipTeamIds = new Set<number>();
  const membershipUserIds = new Set<number>();
  for (const { row } of visible) {
    for (const caster of row.casters) userIds.add(caster.userId);
    if (row.referee_user_id !== null) userIds.add(Number(row.referee_user_id));
  }
  for (const { row } of visible.filter(({ exposes }) => exposes)) {
    collectExposedSides(row, rosterTeamIds, userIds);
  }
  const refereed = visible.filter(({ row, exposes }) => !exposes && row.referee_user_id !== null);
  for (const { row } of refereed) {
    collectStaffMemberships(row, rosterTeamIds, membershipTeamIds, membershipUserIds);
  }
  return { rosterTeamIds, userIds, membershipTeamIds, membershipUserIds };
}

/** Côtés d'un match aux contacts exposés : roster entier, ou compte d'une entrée solo. */
function collectExposedSides(row: CandidateRow, rosterTeamIds: Set<number>, userIds: Set<number>): void {
  for (const index of [1, 2] as const) {
    const { teamId, isGhost, soloUserId } = rowSide(row, index);
    if (teamId === null || isGhost) continue;
    if (soloUserId !== null) userIds.add(Number(soloUserId));
    else rosterTeamIds.add(Number(teamId));
  }
}

/**
 * Match à arbitre désigné, contacts non exposés : appartenance de son arbitre
 * et de ses casters aux équipes dont le roster n'est pas déjà lu.
 */
function collectStaffMemberships(
  row: CandidateRow,
  rosterTeamIds: ReadonlySet<number>,
  membershipTeamIds: Set<number>,
  membershipUserIds: Set<number>,
): void {
  for (const index of [1, 2] as const) {
    const { teamId, isGhost, soloUserId } = rowSide(row, index);
    // Une entrée solo se juge sur la ligne (`soloUserId`), sans lecture.
    if (teamId === null || isGhost || soloUserId !== null || rosterTeamIds.has(Number(teamId))) continue;
    membershipTeamIds.add(Number(teamId));
    membershipUserIds.add(Number(row.referee_user_id));
    for (const caster of row.casters) membershipUserIds.add(caster.userId);
  }
}

/** Clé d'appartenance d'un compte à une équipe (`loadMemberships`). */
function membershipKey(teamId: number, userId: number): string {
  return `${teamId}:${userId}`;
}

/**
 * Appartenance en cours de ces comptes à ces équipes, comptes supprimés exclus
 * (même règle que `loadRosters`), en une lecture bornée aux comptes cherchés.
 */
export async function loadMemberships(
  connection: Pick<PoolConnection, "execute">,
  teamIds: ReadonlySet<number>,
  userIds: ReadonlySet<number>,
): Promise<Set<string>> {
  const memberships = new Set<string>();
  if (teamIds.size === 0 || userIds.size === 0) return memberships;
  // Les deux listes croissent avec le nombre de matchs lus : chacune se lit
  // par tranches (`chunkIds`), jamais en une liste `IN` sans borne.
  for (const teams of chunkIds([...teamIds])) {
    for (const users of chunkIds([...userIds])) {
      const [rows] = await connection.execute<(RowDataPacket & { team_id: number; user_id: number })[]>(
        `SELECT tm.team_id, tm.user_id
         FROM bg_team_members tm
         JOIN bg_users u ON u.id = tm.user_id
         WHERE tm.team_id IN (${sqlPlaceholders(teams.length)})
           AND tm.user_id IN (${sqlPlaceholders(users.length)})
           AND tm.left_at IS NULL AND u.is_deleted = 0`,
        [...teams, ...users],
      );
      for (const row of rows) memberships.add(membershipKey(Number(row.team_id), Number(row.user_id)));
    }
  }
  return memberships;
}

/** Rosters en cours des équipes, comptes supprimés exclus (aussi lus par `certification-prompt.ts`). */
export async function loadRosters(
  connection: Pick<PoolConnection, "execute">,
  rosterTeamIds: Set<number>,
): Promise<Map<number, MemberRow[]>> {
  const rosters = new Map<number, MemberRow[]>();
  if (rosterTeamIds.size === 0) return rosters;
  const ids = [...rosterTeamIds];
  const [members] = await connection.execute<MemberRow[]>(
    `SELECT tm.team_id, u.id AS user_id, u.pseudo, tm.roles_json, u.discord_pseudo,
            u.discord_verified_at, u.overwatch_battletag, u.blizzard_sub, u.overwatch_battletag_typed,
            u.visible_overwatch
     FROM bg_team_members tm
     JOIN bg_users u ON u.id = tm.user_id
     WHERE tm.team_id IN (${ids.map(() => "?").join(", ")})
       AND tm.left_at IS NULL AND u.is_deleted = 0`,
    ids,
  );
  for (const member of members) {
    const list = rosters.get(Number(member.team_id)) ?? [];
    list.push(member);
    rosters.set(Number(member.team_id), list);
  }
  return rosters;
}

async function loadUsers(connection: PoolConnection, userIds: Set<number>): Promise<Map<number, UserRow>> {
  const users = new Map<number, UserRow>();
  if (userIds.size === 0) return users;
  const ids = [...userIds];
  const [found] = await connection.execute<UserRow[]>(
    `SELECT id, pseudo, discord_pseudo, discord_verified_at, overwatch_battletag, blizzard_sub,
            overwatch_battletag_typed, visible_overwatch, is_deleted, is_admin, platform_roles_json,
            referee_objection_at
     FROM bg_users WHERE id IN (${ids.map(() => "?").join(", ")})`,
    ids,
  );
  for (const user of found) users.set(Number(user.id), user);
  return users;
}

/**
 * Un caster n'est une partie du match que tant qu'il remplit la condition
 * de son inscription : elle est rejouée ici, à chaque lecture et pour chaque
 * caster, sans quoi un compte privé de `live` (ou d'identité) garderait les
 * contacts. L'inscription n'est retirée qu'avant le lancement, là où elle
 * retient un « Prêt » ; un match lancé garde son caster, seulement tu.
 *
 * Rend, par match, les casters gardés, et range dans `revokedCasts` les
 * inscriptions à retirer.
 */
function keepEligibleCasters(
  visible: readonly VisibleLaunch[],
  users: Map<number, UserRow>,
  revokedCasts: { matchId: number; casterId: number }[],
  casterPlays: (row: CandidateRow, casterId: number) => boolean = () => false,
): Map<number, MatchCasterLink[]> {
  const now = Date.now();
  const kept = new Map<number, MatchCasterLink[]>();
  for (const { row } of visible) {
    // Phase jugée **allumée** — la règle même de `releaseIneligibleCast` : sur
    // un tournoi sans phase de lancement, un match à l'heure passée se lit
    // lancé avant que l'entretien ne l'écrive, et c'est la dernière occasion
    // de retirer l'inscription, qu'un match lancé garde ensuite. Un report en
    // attente vaut lancé, des deux côtés : rien n'est mis en file pour rien.
    const recorded = matchLaunchPhase({ ...toLaunchInput(row), launchPhase: true }, now);
    const keptHere: MatchCasterLink[] = [];
    for (const caster of row.casters) {
      // Un caster devenu joueur du match ne donnera jamais son « Prêt » de
      // caster : avant le lancement, dès qu'une lecture le constate (le sien,
      // ou les rosters lus pour les contacts), il est tu et son inscription
      // retirée, comme un caster inéligible — sous verrou, `releaseIneligibleCast`
      // rejoue la même règle. Lancé, il garde sa place.
      const playsMatch = recorded !== "LAUNCHED" && casterPlays(row, caster.userId);
      if (castEligibilityBlock(users.get(caster.userId), row.tournament_game) !== null || playsMatch) {
        if (recorded !== "LAUNCHED") revokedCasts.push({ matchId: Number(row.id), casterId: caster.userId });
      } else {
        keptHere.push(caster);
      }
    }
    kept.set(Number(row.id), keptHere);
  }
  return kept;
}

/**
 * L'arbitre désigné n'est une partie du match que tant qu'il remplit la
 * condition d'arbitrage (`refereeEligibilityBlock`), n'a pas d'opposition
 * retenue et ne le joue pas — comme au verrou du lancement (`lockLaunchMatch`) :
 * rejouée à chaque lecture, comme celle des casters. Avant le lancement, un
 * arbitre qui ne la remplit plus est rangé dans `revokedReferees` (retrait
 * d'office sous verrou, `releaseIneligibleReferee`) ; un match lancé le garde,
 * tu. Une opposition retenue l'en retire à tout moment avant le résultat
 * (`releaseObjectingReferee`) : la lecture rattrape un retrait en série manqué.
 */
function keepEligibleReferees(
  visible: readonly VisibleLaunch[],
  users: Map<number, UserRow>,
  revokedReferees: RevokedReferee[],
  plays: (row: CandidateRow, userId: number) => boolean,
): void {
  const now = Date.now();
  for (const { row } of visible) {
    if (row.referee_user_id === null) continue;
    const refereeId = Number(row.referee_user_id);
    const recorded = matchLaunchPhase({ ...toLaunchInput(row), launchPhase: true }, now);
    const playsMatch = recorded !== "LAUNCHED" && plays(row, refereeId);
    const user = users.get(refereeId);
    const objection = (user?.referee_objection_at ?? null) !== null;
    row.refereeEligible = refereeEligibilityBlock(user, row.tournament_game) === null && !objection && !playsMatch;
    if (objection || (!row.refereeEligible && recorded !== "LAUNCHED")) {
      revokedReferees.push({ matchId: Number(row.id), refereeId, objection });
    }
  }
}

/**
 * Contacts d'une engagée, choisis puis filtrés **à la sortie**. Hors Overwatch
 * (décision de l'utilisateur 38, 2026-10-28), le BattleTag ne joint personne :
 * il ne pèse pas sur le choix (seul le tag Discord certifié départage, comme
 * `teamHasContact` de l'invitation à certifier) et ne sort pas — ni lui, ni
 * s'il est vérifié (`withGameBattletag`, minimisation).
 */
function sideContacts(
  candidates: readonly ContactCandidate[],
  visibleOverwatch: ReadonlyMap<number, boolean>,
  game: TournamentGame,
  ctx: LaunchContext,
): LaunchSideContact[] {
  const relevant = battletagRelevantFor(game);
  const pool = relevant ? candidates : candidates.map((c) => ({ ...c, battletag: null, blizzardLinked: false }));
  return pickLaunchContacts(pool).map((picked) => {
    const contact = filterContact(picked, ctx.viewer, visibleOverwatch.get(picked.userId) ?? false);
    return withGameBattletag(
      game,
      { userId: contact.userId, pseudo: contact.pseudo, roles: contact.roles, discordTag: contact.discordTag },
      () => ({ battletag: contact.battletag, battletagVerified: contact.battletagVerified }),
    );
  });
}

/** Contacts d'une entrée solo : le joueur lui-même, s'il existe encore. */
function soloContacts(soloUserId: number, game: TournamentGame, ctx: LaunchContext): LaunchSideContact[] {
  const user = ctx.users.get(Number(soloUserId));
  if (!user || Number(user.is_deleted) !== 0) return [];
  const visibility = new Map([[Number(user.id), Number(user.visible_overwatch) === 1]]);
  return sideContacts([toCandidate({ ...user, user_id: user.id, roles: [] })], visibility, game, ctx);
}

/** Contacts d'une équipe : choisis dans son roster en cours. */
function rosterContacts(teamId: number, game: TournamentGame, ctx: LaunchContext): LaunchSideContact[] {
  const members = ctx.rosters.get(teamId) ?? [];
  const visibility = new Map(members.map((m) => [Number(m.user_id), Number(m.visible_overwatch) === 1]));
  const candidates = members.map((m) => toCandidate({ ...m, roles: parseRoles(m.roles_json) }));
  return sideContacts(candidates, visibility, game, ctx);
}

function buildLaunchSide(row: CandidateRow, index: 1 | 2, ctx: LaunchContext): LaunchSide {
  const side = rowSide(row, index);
  const teamId = Number(side.teamId);
  const game = row.tournament_game;
  let contacts: LaunchSideContact[] = [];
  if (ctx.exposes && !side.isGhost) {
    contacts = side.soloUserId === null ? rosterContacts(teamId, game, ctx) : soloContacts(side.soloUserId, game, ctx);
  }
  return {
    teamId,
    name: shownName(side.name),
    logoUrl: localUploadUrl(side.logoUrl),
    isGhost: side.isGhost,
    isSolo: side.soloUserId !== null,
    ready: index === 1 ? ctx.readiness.team1Ready : ctx.readiness.team2Ready,
    contacts,
    contactsShown: ctx.exposes && !side.isGhost,
  };
}

/**
 * Le BattleTag d'un caster, de l'arbitre désigné (décision de l'utilisateur 35)
 * ou d'un contact d'équipe (décision 38) sert à l'inviter dans la partie : il
 * ne sort qu'en Overwatch. Hors Overwatch, les deux champs ne sont pas même
 * envoyés (minimisation) : ni BattleTag, ni la pastille qui dirait s'il est
 * vérifié.
 */
function withGameBattletag<T extends object>(
  game: TournamentGame,
  entry: T,
  battletag: () => { battletag: string | null; battletagVerified: boolean },
): T & Partial<ReturnType<typeof battletag>> {
  // Le BattleTag ne se calcule qu'en Overwatch : hors de lui, la fonction n'est pas appelée.
  return battletagRelevantFor(game) ? { ...entry, ...battletag() } : entry;
}

function buildLaunchCaster(caster: MatchCasterLink, game: TournamentGame, ctx: LaunchContext): LaunchCaster | null {
  const user = ctx.users.get(caster.userId);
  if (!user || Number(user.is_deleted) !== 0) return null;
  const discordTag = user.discord_verified_at !== null ? user.discord_pseudo : null;
  const relevant = battletagRelevantFor(game);
  // BattleTag donné pour **ce** cast (`docs/features/CAST_SETTINGS.md`) : il
  // passe devant celui du compte — le caster l'a tapé pour ce match, c'est le
  // compte sur lequel il sera en jeu —, et n'est **jamais** vérifié : personne
  // ne l'a prouvé, pas même un Battle.net rattaché au compte.
  const castBattletag = caster.castBattletag ?? null;
  const contact = ctx.exposesCaster
    ? filterContact(
        {
          userId: Number(user.id),
          pseudo: shownName(user.pseudo),
          roles: [],
          discordTag,
          // Hors Overwatch le BattleTag n'est pas même lu (`withGameBattletag` le jetterait).
          battletag: relevant ? (castBattletag ?? user.overwatch_battletag) : null,
          battletagVerified: relevant && castBattletag === null && battletagFromBlizzard(user),
        },
        ctx.viewer,
        // Le réglage « BattleTag OW » du profil ne masque ici ni le tag de
        // cast ni celui du compte : la fenêtre des contacts d'un match en
        // direct (`sharesLiveMatch`) les montre à tout lecteur connecté.
        Number(user.visible_overwatch) === 1,
      )
    : null;
  return withGameBattletag(
    game,
    {
      userId: Number(user.id),
      pseudo: shownName(user.pseudo),
      discordTag: contact?.discordTag ?? null,
      ready: ctx.readiness.casters.some((entry) => entry.userId === caster.userId && entry.ready),
      contactsShown: ctx.exposesCaster,
      isViewer: Number(user.id) === ctx.viewer.id,
    },
    () => {
      const battletag = contact?.battletag ?? null;
      // Comme pour l'arbitre : la pastille « vérifié » ne part qu'avec le BattleTag.
      return { battletag, battletagVerified: battletag !== null && (contact?.battletagVerified ?? false) };
    },
  );
}

/**
 * Les contacts de l'arbitre (tag Discord certifié, BattleTag) sont-ils ouverts
 * à ce lecteur ? Hors de la fenêtre des contacts (`ctx.exposes`), jamais. Un
 * arbitre qui caste aussi le match suit la règle des casters : ses contacts
 * attendent le départ (`ctx.exposesCaster`), comme sur sa carte de caster —
 * sinon sa fiche d'arbitre livrerait avant l'heure ce que sa carte retient
 * (lui-même, à qui `ctx.exposesCaster` s'ouvre dès que les adversaires sont
 * connus — `casterContactsRole` —, n'y relit que sa propre fiche).
 * Un lecteur caster (`ctx.viewerRole`), staff compris, les lit lui aussi le
 * temps du match seulement (texte de certification).
 */
function refereeContactsOpen(user: UserRow, ctx: LaunchContext): boolean {
  if (!ctx.exposes) return false;
  const casts = ctx.casters.some((caster) => caster.userId === Number(user.id));
  // Un lecteur caster, même staff, attend aussi le départ.
  return (!casts && ctx.viewerRole !== "CASTER") || ctx.exposesCaster;
}

/**
 * Tag Discord certifié de l'arbitre pour ce lecteur : tu hors de ses contacts
 * ouverts (`refereeContactsOpen`) et sur sa propre fiche, qui n'a rien à lui dire.
 */
function refereeDiscordTag(user: UserRow, isViewer: boolean, ctx: LaunchContext): string | null {
  // Garde volontairement redondante avec la lecture d'une carte (`ctx.refereeDiscord`,
  // `exposesMatchContacts`) : défense en profondeur, ce module ne livre jamais un
  // tag Discord d'arbitre hors de la fenêtre des contacts, quel que soit l'appelant.
  if (isViewer || !refereeContactsOpen(user, ctx)) return null;
  const verified = user.discord_verified_at !== null;
  return visibleDiscordTag(verified ? user.discord_pseudo : null, ctx.viewer, {
    userId: Number(user.id),
    verified,
    sharesMatchLobby: true,
  });
}

/**
 * `LaunchReferee.contactsPending` : fermés à ce lecteur caster jusqu'au départ
 * (`refereeContactsOpen`), le départ lui ouvrira-t-il au moins un contact —
 * le tag Discord certifié là où la lecture le porte (`ctx.refereeDiscord`), le
 * BattleTag en Overwatch ? Sinon, aucune
 * relecture à armer au départ (revue sécurité #531).
 */
function refereeContactsPendingFor(
  user: UserRow,
  row: CandidateRow,
  isViewer: boolean,
  open: boolean,
  ctx: LaunchContext,
  battletagFor: (context: LaunchContext) => string | null,
): boolean {
  // Le lecteur caster seul attend le départ (`refereeContactsOpen`) ; au
  // départ, la fenêtre des contacts du match et celle du caster s'ouvrent.
  if (open || isViewer || ctx.viewerRole !== "CASTER") return false;
  const atStart: LaunchContext = { ...ctx, exposes: true, exposesCaster: true };
  if (ctx.refereeDiscord && refereeDiscordTag(user, isViewer, atStart) !== null) return true;
  return battletagRelevantFor(row.tournament_game) && battletagFor(atStart) !== null;
}

/**
 * L'arbitre désigné tel que les parties du match le lisent : pseudo et, en
 * Overwatch seulement (`withGameBattletag`), BattleTag (`visibleBattletag`,
 * clause `sharesLiveMatch`) ; son tag Discord certifié par la carte seulement,
 * aux parties du match (`ctx.refereeDiscord`) — le champ est absent ailleurs.
 * `null` sans arbitre ou arbitre inéligible.
 */
function buildLaunchReferee(row: CandidateRow, ctx: LaunchContext): LaunchReferee | null {
  if (!row.refereeEligible || row.referee_user_id === null) return null;
  const user = ctx.users.get(Number(row.referee_user_id));
  if (!user || Number(user.is_deleted) !== 0) return null;
  const isViewer = Number(user.id) === ctx.viewer.id;
  const open = refereeContactsOpen(user, ctx);
  const discord = ctx.refereeDiscord ? { discordTag: refereeDiscordTag(user, isViewer, ctx) } : {};
  const castBattletag = row.casters.find((caster) => caster.userId === Number(user.id))?.castBattletag ?? null;
  const battletagFor = (context: LaunchContext) =>
    refereeContactsOpen(user, context)
      ? visibleBattletag(castBattletag ?? user.overwatch_battletag, context.viewer, {
          userId: Number(user.id),
          visible: Number(user.visible_overwatch) === 1,
          sharesLiveMatch: true,
        })
      : null;
  return withGameBattletag(
    row.tournament_game,
    {
      userId: Number(user.id),
      pseudo: shownName(user.pseudo),
      ...discord,
      ready: ctx.readiness.referee?.ready ?? false,
      contactsShown: open,
      ...(refereeContactsPendingFor(user, row, isViewer, open, ctx, battletagFor) ? { contactsPending: true } : {}),
      isViewer,
    },
    () => {
      // Le BattleTag suit la fenêtre des contacts du match (`ctx.exposes`) : les
      // parties le lisent dès que les deux adversaires sont connus (le temps du
      // match pour un caster), comme les contacts des engagées ; un arbitre qui
      // caste aussi le match attend le départ (`refereeContactsOpen`).
      // Un arbitre qui caste aussi le match et a donné un BattleTag pour ce
      // cast le voit repris ici : le tag de cast remplace celui du profil
      // partout où ce dernier était montré (`/rgpd`), carte d'arbitre comprise.
      const battletag = battletagFor(ctx);
      // La pastille « vérifié » ne part qu'avec le BattleTag du compte : le lien
      // Battle.net se tait avec lui, et un tag de cast n'est jamais vérifié.
      return { battletag, battletagVerified: battletag !== null && castBattletag === null && battletagFromBlizzard(user) };
    },
  );
}

function buildLaunchInfo(
  row: CandidateRow,
  phase: LaunchPhase,
  party: { role: MatchLaunchViewerRole; canDeclareReady: boolean; earlyContacts: boolean },
  ctx: LaunchContext,
): MatchLaunchInfo {
  const { readiness } = ctx;
  const casters = ctx.casters
    .map((caster) => buildLaunchCaster(caster, row.tournament_game, ctx))
    .filter((caster): caster is LaunchCaster => caster !== null);
  const self = casters.find((caster) => caster.userId === ctx.viewer.id);
  const referee = buildLaunchReferee(row, ctx);
  const launch = rowLaunchState(row);
  const lobbyOpenedAt = launch.lobbyOpenedAt;
  return {
    matchId: Number(row.id),
    tournamentId: Number(row.tournament_id),
    tournamentName: row.tournament_name,
    phase,
    startAt: toIso(row.start_at),
    lobbyOpenedAt,
    autoLaunchAt: phase === "LOBBY" ? autoLaunchAt(lobbyOpenedAt) : null,
    launchedAt: launch.launchedAt,
    hostTeamId: candidateHostTeamId(row),
    team1: buildLaunchSide(row, 1, ctx),
    team2: buildLaunchSide(row, 2, ctx),
    casters,
    referee,
    // Même source que la fiche de l'arbitre : jamais de badge « côté gauche » sans fiche.
    refereeAssigned: referee !== null,
    selfManaged: Number(row.self_managed ?? 0) === 1,
    battletagRelevant: battletagRelevantFor(row.tournament_game),
    viewer: {
      role: party.role,
      canDeclareReady: party.canDeclareReady,
      isReferee: referee?.isViewer ?? false,
      isCaster: self !== undefined,
      earlyContacts: party.earlyContacts,
      ready: {
        CASTER: self?.ready ?? false,
        TEAM1: readiness.team1Ready,
        TEAM2: readiness.team2Ready,
        MATCH_REFEREE: referee?.ready ?? false,
        REFEREE: false,
      }[party.role],
    },
  };
}

/** Matchs du lecteur à présenter dans la modale de lancement. */
export function listViewerMatchLaunches(viewer: LaunchViewer): Promise<MatchLaunchInfo[]> {
  return readViewerLaunches(viewer, null);
}

/**
 * Contacts d'**un** match pour le bouton « Contacts » de sa carte : la même
 * présentation que la modale de lancement, aux mêmes destinataires (les
 * parties du match, caster éligible compris), que le tournoi ait ou non la
 * phase de lancement : dès que les deux adversaires sont connus (à planifier
 * compris) pour un joueur, le temps du match seulement pour le caster.
 *
 * @returns `null` quand le lecteur n'est pas partie du match, qu'il en est le
 *   caster et que le match n'est pas encore parti, ou que le match
 *   n'a pas ses deux adversaires, est terminé, ou son tournoi n'est pas en
 *   cours (`MATCH_CONTACTS_UNAVAILABLE`).
 */
export async function loadViewerMatchContacts(
  viewer: LaunchViewer,
  matchId: number,
): Promise<MatchLaunchInfo | null> {
  const [info] = await readViewerLaunches(viewer, matchId);
  return info ?? null;
}

async function readViewerLaunches(viewer: LaunchViewer, matchId: number | null): Promise<MatchLaunchInfo[]> {
  const forCard = matchId !== null;
  if (!(await hasRunningTournament(!forCard))) return [];
  // Arbitre (permission `tournaments`) : par la carte seulement, les mêmes
  // contacts, à la même heure, que les joueurs du match (décision de
  // l'utilisateur, 2026-10-19). La modale de lancement ne lui présente rien.
  const staff = can(viewer, "tournaments");
  const referee = forCard && staff;

  const revokedCasts: { matchId: number; casterId: number }[] = [];
  const revokedReferees: RevokedReferee[] = [];
  const forfeits: DueForfeit[] = [];
  const launches = await withConnection(async (connection) => {
    let rows = await loadCandidates(connection, viewer.id, matchId, referee);
    if (rows.length === 0) return [];
    if (await maintainIfDue(connection, rows, forfeits)) {
      rows = await loadCandidates(connection, viewer.id, matchId, referee);
      if (rows.length === 0) return [];
    }
    const teams = await loadViewerTeams(connection, viewer.id);

    const now = Date.now();
    const read = rows
      .map((row) => {
        const phase = matchLaunchPhase(toLaunchInput(row), now);
        const early = readsContactsEarly({ playsMatch: viewerPlaysMatch(row, teams), referee: staff });
        return { row, phase, early, exposes: exposesMatchContacts(phase, forCard && early) };
      })
      .filter(({ phase }) => phase !== "NONE");
    // Par la carte, un match sans contacts à montrer n'est pas rendu : le
    // caster d'un match pas encore parti reçoit le même refus qu'un tiers.
    const visible = read.filter(({ phase, exposes }) => (forCard ? exposes : phase !== "TO_PLAN"));
    // Par la carte, son éligibilité est pourtant rejouée sur tout ce qui a été
    // lu : un caster devenu inéligible qui l'ouvre avant l'heure perd son
    // inscription à cette lecture-là, sans attendre celle d'un joueur. La
    // modale, qui interroge en boucle, n'en paie pas le coût.
    const checked = forCard ? read : visible;
    if (
      visible.length === 0 &&
      !checked.some(({ row }) => row.casters.length > 0 || row.referee_user_id !== null)
    ) {
      return [];
    }

    const { rosterTeamIds, userIds, membershipTeamIds, membershipUserIds } = collectContactIds(checked);
    const rosters = await loadRosters(connection, rosterTeamIds);
    const memberships = await loadMemberships(connection, membershipTeamIds, membershipUserIds);
    const users = await loadUsers(connection, userIds);
    // Le caster joue-t-il le match ? Pour le lecteur, ses équipes ; pour un
    // autre, les rosters et entrées solo lus pour les contacts.
    const casterPlays = (row: CandidateRow, casterId: number) =>
      (casterId === viewer.id && viewerPlaysMatch(row, teams)) ||
      ([1, 2] as const).some((index) => {
        const side = rowSide(row, index);
        if (side.soloUserId !== null) return Number(side.soloUserId) === casterId;
        if (side.teamId === null) return false;
        return (
          memberships.has(membershipKey(Number(side.teamId), casterId)) ||
          (rosters.get(Number(side.teamId)) ?? []).some((member) => Number(member.user_id) === casterId)
        );
      });
    const kept = keepEligibleCasters(checked, users, revokedCasts, casterPlays);
    keepEligibleReferees(checked, users, revokedReferees, casterPlays);

    const result: MatchLaunchInfo[] = [];
    for (const { row, phase, early, exposes } of visible) {
      const casters = kept.get(Number(row.id)) ?? [];
      const party = viewerRole(row, viewer.id, teams, casters, referee, viewer);
      if (!party) continue;
      // À un arbitre qui caste, la modale de lancement renvoie aussi à « Contacts ».
      result.push(
        buildLaunchInfo(row, phase, { ...party, earlyContacts: early }, {
          viewer,
          users,
          rosters,
          casters,
          readiness: rowReadiness(row, casters),
          exposes,
          // Une seule décision pour les contacts du caster : sa règle, plus
          // stricte que celle du match — c'est elle, et elle seule, qui les
          // tait aux équipes avant le match (`exposes` y est déjà vrai). Quand
          // elle est vraie, `exposes` l'est aussi ; le `exposes &&` n'est
          // qu'un filet : jamais le caster sans le match.
          // L'arbitre désigné qui caste lit ses co-casters en arbitre désigné
          // (`casterContactsRole`) : `exposes` reste sa borne, celle de la carte.
          exposesCaster: exposes && exposesCasterContacts(phase, casterContactsRole(row, viewer.id, party.role, viewer)),
          refereeDiscord: forCard && party.role !== "REFEREE",
          viewerRole: party.role,
        }),
      );
    }
    return result;
  });

  // Les contacts sont déjà retirés de la réponse ; l'inscription l'est ensuite,
  // sous verrou et après relecture, pour que le lancement n'attende plus le
  // « Prêt » d'un caster qui n'en est plus un. Un échec n'y change rien pour
  // ce lecteur : la prochaine lecture retentera.
  for (const cast of revokedCasts) {
    try {
      await releaseIneligibleCast(cast.matchId, cast.casterId);
    } catch (error) {
      console.error("[match-launch] retrait d'un caster non éligible impossible", failureDiagnostic(error));
    }
  }
  const undecided: NoRefereeCandidate[] = [];
  for (const entry of revokedReferees) {
    try {
      if (entry.objection) await releaseObjectingReferee(entry.matchId, entry.refereeId, undecided);
      else await releaseIneligibleReferee(entry.matchId, entry.refereeId, undecided);
    } catch (error) {
      console.error("[match-launch] retrait d'un arbitre non éligible impossible", failureDiagnostic(error));
    }
  }
  // Les matchs partis sans arbitre sont signalés ensemble, par manche.
  await queueDeferredNoRefereeAlerts(undecided);
  // Forfaits de lancement dus, connexion de la lecture rendue, **sans les
  // attendre** : la réponse ne porte pas la durée de la chaîne (ni l'attente du
  // verrou du tournoi) ; la relève suivante de la modale montre le match clos.
  void forfeitDueLaunches(forfeits, Date.now()).catch((error: unknown) => {
    console.warn("[match-launch] forfaits de lancement non prononcés", failureDiagnostic(error));
  });
  return launches;
}

/** Hôte du match lu par la modale : la règle même de l'instantané (`matchHostTeamId`). */
function candidateHostTeamId(row: CandidateRow): number | null {
  return matchHostTeamId(
    row.host_team_id === null ? null : Number(row.host_team_id),
    Number(row.team1_id),
    Number(row.team2_id),
  );
}
