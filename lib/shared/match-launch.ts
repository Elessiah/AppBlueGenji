/**
 * Lancement d'un match : l'état « LANCEMENT », les « Prêt » des parties, l'équipe qui
 * héberge la partie et les contacts que la modale de lancement présente.
 *
 * Un match jouable (`READY`, deux engagées connues) ne se joue plus d'emblée :
 * à son heure de début — ou dès qu'il devient jouable s'il n'a pas d'horaire —
 * il entre en **lancement**. Les deux équipes, et chacun de ses casters s'il en
 * a, déclarent alors qu'ils sont prêts ; le match est **lancé** quand toutes
 * les parties le sont ou quand l'arbitrage le force. Passé
 * {@link LAUNCH_AUTO_DELAY_MINUTES} minutes, il part si ses deux engagées sont
 * prêtes ; sinon l'absente perd par forfait. Tant qu'il ne l'est pas, les
 * engagés ne peuvent pas y reporter de score (l'arbitrage garde la main).
 *
 * L'état n'est **pas une valeur de `bg_matches.status`** : l'ENUM du moteur
 * (`PENDING → READY → AWAITING_CONFIRMATION → COMPLETED`) est écrit par une
 * douzaine de chemins qui n'ont pas à connaître le lancement, et un statut de
 * plus les aurait tous obligés à choisir entre deux valeurs pour « jouable ».
 * Il se **dérive** d'un match `READY`, de son horaire et de `launched_at` —
 * comme l'état d'antenne d'une diffusion (`resolveMatchLiveState`).
 *
 * Module pur : serveur (qui refuse) et interface (qui ferme un bouton) lisent la
 * même règle.
 */

import { nullableId } from "./nullable-id";
import type { MatchStatus, TeamRole, TournamentGame } from "./types";
import { isoTime } from "./iso-time";

/**
 * Échéance du lancement, comptée depuis son ouverture. Sans elle, une équipe
 * absente — ou qui a oublié de cliquer — tiendrait le plateau entier en otage
 * jusqu'à ce qu'un arbitre passe. À l'échéance, le match part si ses deux
 * engagées sont prêtes ; sinon celle qui ne l'est pas perd par forfait
 * ({@link unreadyTeamsAtDeadline}, `docs/features/LAUNCH_FORFEIT.md`).
 */
export const LAUNCH_AUTO_DELAY_MINUTES = 15;

/**
 * - `NONE` : rien à lancer (match à venir sans ses deux engagées, exemption,
 *   match terminé) ;
 * - `TO_PLAN` : **à planifier** — jouable, mais le tournoi exige que
 *   l'arbitrage fixe chaque horaire (`bg_tournaments.referee_scheduling`) et
 *   celui-ci n'en a pas encore ; rien ne se passe tant qu'une date n'est pas
 *   posée (`lib/shared/match-planning.ts`) ;
 * - `SCHEDULED` : **en attente de départ** — jouable, mais son heure de début
 *   n'est pas atteinte ;
 * - `LOBBY` : **en lancement**, on attend les « Prêt » ;
 * - `LAUNCHED` : lancé, les scores peuvent être reportés.
 */
export type MatchLaunchPhase = "NONE" | "TO_PLAN" | "SCHEDULED" | "LOBBY" | "LAUNCHED";

/** Lecture d'un match suffisante pour dire s'il est lancé pour son appariement. */
type PairingLaunchRead = {
  launched_at?: Date | string | null;
  launch_pairing?: string | null;
  team1_id?: number | string | null;
  team2_id?: number | string | null;
};

/**
 * Le match est-il lancé **pour son appariement courant** ? Un lancement d'un
 * appariement d'avant (réappariement pas encore adopté) ne compte pas, quand la
 * lecture porte l'empreinte (`launch_pairing`) ; sans elle, `launched_at` seul
 * fait foi. Règle commune à {@link castBeforeLaunch}, au panneau de l'arbitre
 * et au verrou de lancement (`refereePlayCounts`).
 */
export function launchedForCurrentPairing(match: PairingLaunchRead): boolean {
  if ((match.launched_at ?? null) === null) return false;
  if (match.launch_pairing === undefined) return true;
  return launchStateIsCurrent(match.launch_pairing, nullableId(match.team1_id), nullableId(match.team2_id));
}

/**
 * Le match n'est ni lancé ni joué : la condition du cast et de l'arbitrage s'y
 * rejoue encore (un caster ou un arbitre qui ne la remplit plus est tu). Une
 * seule définition pour l'instantané (`_internal.ts`) et les gestes du serveur
 * (`live-streams.ts`, `cast-settings.ts`) : ils jugent le même maître du mode.
 */
export function castBeforeLaunch(match: PairingLaunchRead & { status: string }): boolean {
  if (match.status === "COMPLETED") return false;
  return !launchedForCurrentPairing(match);
}

/** Ce que la règle a besoin de savoir d'un match. */
export type MatchLaunchInput = {
  status: MatchStatus;
  team1Id: number | null;
  team2Id: number | null;
  /** ISO ; `null` = aucun horaire annoncé. */
  startAt: string | null;
  /** ISO ; `null` = pas encore lancé. */
  launchedAt: string | null;
  /**
   * Option du tournoi « matchs planifiés par l'arbitrage »
   * (`bg_tournaments.referee_scheduling`) : un match sans horaire est alors
   * **à planifier** au lieu d'entrer en lancement. Obligatoire, et non
   * facultatif à `false` : un appelant qui l'oublierait ouvrirait le lancement
   * d'un match que l'arbitrage n'a pas encore planifié.
   */
  refereeScheduling: boolean;
  /**
   * Option du tournoi « phase de lancement » (`bg_tournaments.match_launch_phase`).
   * `false` : ni « Prêt » ni modale — un match jouable dont l'heure est
   * atteinte (ou sans heure) est **lancé** d'emblée, comme parti d'office.
   * Absent = allumée (le comportement d'origine) : un appelant qui l'oublie
   * montre au pire un lancement que l'entretien serveur
   * (`maintainMatchLaunches`) referme aussitôt en posant `launched_at`.
   */
  launchPhase?: boolean;
};

/**
 * Phase de lancement d'un match à l'instant `now` (ms).
 *
 * Un report déjà en attente de confirmation vaut lancé : il n'existe que parce
 * qu'on a joué — et les matchs en cours au déploiement sont ainsi rangés du bon
 * côté sans migration de données.
 */
export function matchLaunchPhase(match: MatchLaunchInput, now: number): MatchLaunchPhase {
  if (match.status === "COMPLETED" || match.status === "PENDING") return "NONE";
  if (match.team1Id === null || match.team2Id === null) return "NONE";
  if (match.status === "AWAITING_CONFIRMATION") return "LAUNCHED";
  if (match.launchedAt !== null) return "LAUNCHED";
  const start = isoTime(match.startAt);
  if (start === null && match.refereeScheduling) return "TO_PLAN";
  if (start !== null && start > now) return "SCHEDULED";
  return match.launchPhase === false ? "LAUNCHED" : "LOBBY";
}

/**
 * Instant (ms) où la phase changera **sans écriture** — seule l'horloge fait
 * passer un match de `SCHEDULED` à `LOBBY`. `null` ailleurs : les autres
 * bascules sont des écritures, que le flux annonce — y compris la sortie de
 * `TO_PLAN`, qui n'arrive que par la date que l'arbitrage pose.
 */
export function nextLaunchPhaseChangeAt(match: MatchLaunchInput, now: number): number | null {
  return matchLaunchPhase(match, now) === "SCHEDULED" ? isoTime(match.startAt) : null;
}

/**
 * Les engagés peuvent-ils reporter un score sur ce match ? Seulement lancé.
 *
 * Phase de lancement allumée (ou absente, comme au serveur), l'option de
 * planification n'y change rien — `LAUNCHED` ne dépend que de `launched_at`
 * et du statut. Éteinte, `LAUNCHED` se déduit aussi de l'heure : la page passe
 * alors la planification, sans quoi un match « À planifier » offrirait le score.
 */
export function canPlayersReportScore(
  match: Omit<MatchLaunchInput, "refereeScheduling"> & { refereeScheduling?: boolean },
  now: number,
): boolean {
  // Planification par l'arbitrage : sans effet allumée (à planifier ou en
  // lancement, jamais lancé sans écriture) ; **décisive** option éteinte, où un
  // match sans date serait sinon lancé d'emblée alors qu'il attend sa date.
  return matchLaunchPhase({ ...match, refereeScheduling: match.refereeScheduling ?? false }, now) === "LAUNCHED";
}

/**
 * Phases où **personne**, arbitrage compris, ne saisit de score : le match
 * n'est pas encore entré en lancement — à planifier, ou en attente de son
 * heure. Un score noté là serait celui d'une rencontre qui n'a pas pu avoir
 * lieu, et poserait une saisie qui verrouille la manche précédente
 * (`match-lock`). Le **forfait** reste possible (une équipe qui se sait absente
 * n'a pas à attendre l'heure pour le dire), et la correction d'un match
 * terminé (`NONE`) aussi.
 */
export const SCORE_ENTRY_CLOSED_PHASES: readonly MatchLaunchPhase[] = ["TO_PLAN", "SCHEDULED"];

/** Un score peut-il être saisi sur ce match (arbitrage comme joueurs) ? */
export function isScoreEntryOpen(match: MatchLaunchInput, now: number): boolean {
  return !SCORE_ENTRY_CLOSED_PHASES.includes(matchLaunchPhase(match, now));
}

/** Instant (ISO) du lancement d'office, depuis l'ouverture du lancement. */
export function autoLaunchAt(lobbyOpenedAt: string | null): string | null {
  const opened = isoTime(lobbyOpenedAt);
  if (opened === null) return null;
  return new Date(opened + LAUNCH_AUTO_DELAY_MINUTES * 60_000).toISOString();
}

/** Le délai de lancement d'office est-il écoulé ? */
export function isAutoLaunchDue(lobbyOpenedAt: string | null, now: number): boolean {
  const due = isoTime(autoLaunchAt(lobbyOpenedAt));
  return due !== null && due <= now;
}

/**
 * Empreinte de l'appariement auquel l'état de lancement se rapporte
 * (`bg_matches.launch_pairing`). Le moteur réécrit parfois les équipes d'un
 * match **sur place** — arbre de play-offs d'un Tournoi annuel réparé, créneau
 * d'élimination vidé puis regarni par une correction : les « Prêt », l'ouverture
 * du lancement et le lancement lui-même appartenaient à l'appariement d'avant,
 * et ne doivent pas passer au suivant. Même forme que le `CONCAT(team1_id, ':',
 * team2_id)` du SQL qui la compare.
 */
export function launchPairingKey(team1Id: number | null, team2Id: number | null): string | null {
  if (team1Id === null || team2Id === null) return null;
  return `${team1Id}:${team2Id}`;
}

/** L'état de lancement tel qu'il est stocké, avant tout contrôle. */
export type StoredLaunchState = {
  launchPairing: string | null;
  lobbyOpenedAt: string | null;
  launchedAt: string | null;
  team1ReadyAt: string | null;
  team2ReadyAt: string | null;
};

/**
 * L'empreinte stockée décrit-elle encore les deux engagées du match ? Faux, tout
 * l'état de lancement — « Prêt » des casters compris — appartient à l'appariement
 * d'avant (`currentLaunchState`).
 */
export function launchStateIsCurrent(
  launchPairing: string | null,
  team1Id: number | null,
  team2Id: number | null,
): boolean {
  const key = launchPairingKey(team1Id, team2Id);
  return key !== null && launchPairing === key;
}

/**
 * L'état de lancement **valable pour l'appariement courant** : tout est effacé
 * quand l'empreinte stockée ne décrit plus les deux engagées du match. Seuls
 * les casters restent — ils se sont inscrits sur le match, pas sur un
 * appariement —, mais leur « Prêt » tombe avec le reste (`launchStateIsCurrent`).
 */
export function currentLaunchState(
  stored: StoredLaunchState,
  team1Id: number | null,
  team2Id: number | null,
): StoredLaunchState {
  if (launchStateIsCurrent(stored.launchPairing, team1Id, team2Id)) return stored;
  return {
    launchPairing: stored.launchPairing,
    lobbyOpenedAt: null,
    launchedAt: null,
    team1ReadyAt: null,
    team2ReadyAt: null,
  };
}

/** État des « Prêt » d'un match. */
export type LaunchReadiness = {
  team1Ready: boolean;
  team2Ready: boolean;
  /** Chaque caster inscrit doit lui aussi se déclarer prêt — sans caster, rien à attendre. */
  casters: { userId: number; ready: boolean }[];
  /**
   * L'arbitre désigné, quatrième partie (`docs/features/MATCH_REFEREE.md`) ;
   * absent ou `null` : le match n'a pas d'arbitre, rien à attendre de ce côté.
   */
  referee?: { ready: boolean; userId?: number } | null;
};

/** Ce qu'il faut savoir d'un match pour compter ses « Prêt ». */
export type LaunchReadinessInput = {
  team1ReadyAt: string | null;
  team2ReadyAt: string | null;
  /** Une fantôme n'a personne pour cliquer : elle est prête d'office. */
  team1IsGhost: boolean;
  team2IsGhost: boolean;
  /** Casters inscrits et leur « Prêt », déjà rapporté à l'appariement courant. */
  casters: readonly { userId: number; readyAt: string | null }[];
  /**
   * Arbitre désigné et son « Prêt » (rapporté à l'appariement courant) ; `null`
   * sans arbitre. `userId` : l'arbitre qui caste aussi n'est compté qu'une fois
   * (`readyCount`) — jamais posé par l'instantané partagé, qui ne nomme personne.
   */
  referee?: { readyAt: string | null; userId?: number } | null;
};

export function launchReadiness(input: LaunchReadinessInput): LaunchReadiness {
  return {
    team1Ready: input.team1IsGhost || input.team1ReadyAt !== null,
    team2Ready: input.team2IsGhost || input.team2ReadyAt !== null,
    casters: input.casters.map((caster) => ({ userId: caster.userId, ready: caster.readyAt !== null })),
    referee: input.referee
      ? {
          ready: input.referee.readyAt !== null,
          ...(input.referee.userId === undefined ? {} : { userId: input.referee.userId }),
        }
      : null,
  };
}

/**
 * Toutes les parties attendues sont-elles prêtes ? Chaque caster inscrit est
 * attendu, et l'arbitre désigné s'il y en a un : sans caster ni arbitre, les
 * deux équipes suffisent.
 */
export function allPartiesReady(readiness: LaunchReadiness): boolean {
  return (
    readiness.team1Ready &&
    readiness.team2Ready &&
    readiness.casters.every((caster) => caster.ready) &&
    (readiness.referee?.ready ?? true)
  );
}

/**
 * Engagées qui n'ont pas donné leur « Prêt » à l'échéance du lancement
 * (`LAUNCH_AUTO_DELAY_MINUTES`) : `null` si les deux le sont — le match part
 * alors, même sans caster ni arbitre prêt —, sinon celle(s) qui perdent par
 * forfait (`BOTH` : double forfait). Une fantôme est prête d'office.
 */
export type UnreadyTeams = "TEAM1" | "TEAM2" | "BOTH";

export function unreadyTeamsAtDeadline(readiness: Pick<LaunchReadiness, "team1Ready" | "team2Ready">): UnreadyTeams | null {
  if (readiness.team1Ready && readiness.team2Ready) return null;
  if (!readiness.team1Ready && !readiness.team2Ready) return "BOTH";
  return readiness.team1Ready ? "TEAM2" : "TEAM1";
}

/**
 * Ce que la modale annonce pour l'échéance du lancement, selon le lecteur :
 * `START` quand les deux engagées sont prêtes (le match part au plus tard à
 * l'échéance) ; `OWN_FORFEIT` quand c'est **sa** partie (équipe 1 ou 2) qui
 * n'est pas prête ; `FORFEIT` sinon — caster, arbitre, ou équipe prête dont
 * l'adversaire ne l'est pas : seule l'absente perdra par forfait.
 */
export type LaunchDeadlineNotice = "START" | "OWN_FORFEIT" | "FORFEIT";

export function launchDeadlineNotice(
  role: string,
  readiness: Pick<LaunchReadiness, "team1Ready" | "team2Ready">,
): LaunchDeadlineNotice {
  if (unreadyTeamsAtDeadline(readiness) === null) return "START";
  if ((role === "TEAM1" && !readiness.team1Ready) || (role === "TEAM2" && !readiness.team2Ready)) return "OWN_FORFEIT";
  return "FORFEIT";
}

/**
 * Nombre de parties prêtes sur le nombre attendu (« 3/4 prêts » : deux équipes,
 * un caster, l'arbitre). L'arbitre qui caste aussi le match (son `userId` parmi
 * les casters) est **une** personne, dont un seul « Prêt » vaut pour les deux
 * (`writeCasterReady`) : compté une fois, comme caster.
 */
export function readyCount(readiness: LaunchReadiness): { ready: number; expected: number } {
  const parties = [readiness.team1Ready, readiness.team2Ready, ...readiness.casters.map((caster) => caster.ready)];
  const referee = readiness.referee;
  const refereeCasts =
    referee?.userId !== undefined && readiness.casters.some((caster) => caster.userId === referee.userId);
  if (referee && !refereeCasts) parties.push(referee.ready);
  return { ready: parties.filter(Boolean).length, expected: parties.length };
}

/**
 * Rôles qui peuvent déclarer une équipe prête : ceux qui l'engagent (`OWNER`,
 * `MANAGER`) et son capitaine, qui la conduit en jeu. Un joueur de roster voit
 * la modale et l'attente, sans le bouton.
 */
export const TEAM_READY_ROLES: readonly TeamRole[] = ["CAPITAINE", "MANAGER", "OWNER"];

export function canDeclareTeamReady(roles: readonly TeamRole[] | null | undefined): boolean {
  if (!roles) return false;
  return roles.some((role) => TEAM_READY_ROLES.includes(role));
}

/**
 * Pour caster un match, il faut pouvoir être joint **et**, en Overwatch,
 * retrouvé en jeu : tag Discord certifié et, en Overwatch seulement, compte
 * Battle.net lié (`identityComplete`). Un caster se présente aux deux
 * équipes dans la modale de lancement ; un tag saisi à la main ne dirait rien
 * de qui l'on invite dans son salon. Marvel Rivals ne s'invite pas par
 * BattleTag (décision 35) : le tag Discord certifié y suffit (décision de
 * l'utilisateur, 2026-11-03).
 */
export type CasterIdentity = {
  discordVerified: boolean;
  blizzardLinked: boolean;
};

/**
 * `CASTER_IDENTITY_REQUIRED` : match Overwatch, tag Discord certifié **et**
 * compte Battle.net demandés ; `CASTER_DISCORD_REQUIRED` : match Marvel Rivals,
 * le seul tag Discord certifié manque — un code par jeu, pour que le refus ne
 * parle de Battle.net qu'à qui en a besoin.
 */
export type CastBlock = "NOT_CASTER" | "CASTER_IDENTITY_REQUIRED" | "CASTER_DISCORD_REQUIRED";

/**
 * Motif qui empêche de caster, `null` si rien ne l'empêche. `hasLivePermission`
 * est la permission `live` (caster, arbitre, admin).
 */
export function castBlockReason(
  hasLivePermission: boolean,
  identity: CasterIdentity,
  game: TournamentGame,
): CastBlock | null {
  if (!hasLivePermission) return "NOT_CASTER";
  if (!identityComplete(identity, game)) return identityBlockIsDiscordOnly(game) ? "CASTER_DISCORD_REQUIRED" : "CASTER_IDENTITY_REQUIRED";
  return null;
}

/**
 * Le jeu qui dispense de Battle.net : Marvel Rivals **seul**, nommé. Tout autre
 * jeu — Overwatch, mais aussi une valeur absente ou inconnue, par exemple une
 * ligne lue sans sa colonne `game` — retombe sur la règle la plus stricte : une
 * dispense ne s'accorde jamais par défaut.
 */
function battlenetExempt(game: TournamentGame): boolean {
  return game === "MR";
}

/** Le refus d'identité ne parle que du tag Discord (Marvel Rivals) : `*_DISCORD_REQUIRED`. */
export function identityBlockIsDiscordOnly(game: TournamentGame): boolean {
  return battlenetExempt(game);
}

/** L'identité demandée à un caster ou un arbitre : Discord certifié, plus Battle.net hors Marvel Rivals. */
export function identityComplete(identity: CasterIdentity, game: TournamentGame): boolean {
  return identity.discordVerified && (battlenetExempt(game) || identity.blizzardLinked);
}

export const CAST_IDENTITY_NOTICE =
  "Pour caster un match Overwatch, certifie ton tag Discord et lie ton compte Battle.net depuis ton profil.";

/** Le refus d'un cast Marvel Rivals : le tag Discord certifié seul. */
export const CAST_DISCORD_NOTICE = "Pour caster un match Marvel Rivals, certifie ton tag Discord depuis ton profil.";

// ─────────────────────────────────────────────────────────────────────────────
// Contacts présentés dans la modale
// ─────────────────────────────────────────────────────────────────────────────

/** Un membre du roster tel que le choix des contacts le lit. */
export type ContactCandidate = {
  userId: number;
  pseudo: string;
  roles: readonly TeamRole[];
  /** Tag Discord stocké, certifié ou non. */
  discordTag: string | null;
  discordVerified: boolean;
  battletag: string | null;
  /** Compte Battle.net lié : le BattleTag vient de Blizzard. */
  blizzardLinked: boolean;
};

/** Contact affiché, déjà filtré : un tag non certifié n'en sort jamais. */
export type LaunchContact = {
  userId: number;
  pseudo: string;
  roles: TeamRole[];
  /** Tag Discord **certifié** ; `null` sinon. */
  discordTag: string | null;
  battletag: string | null;
  /** `true` si le BattleTag vient d'un compte Battle.net lié. */
  battletagVerified: boolean;
};

/**
 * Contact d'une engagée tel que la modale, la fenêtre « Contacts » et la page
 * du match le reçoivent : son BattleTag (et s'il est vérifié) **en Overwatch
 * seulement** — hors Overwatch, les deux champs ne sont pas envoyés
 * (`withGameBattletag`, décision de l'utilisateur 38).
 */
export type LaunchSideContact = Omit<LaunchContact, "battletag" | "battletagVerified"> &
  Partial<Pick<LaunchContact, "battletag" | "battletagVerified">>;

function roleRank(roles: readonly TeamRole[]): number {
  if (roles.includes("CAPITAINE")) return 0;
  if (roles.includes("MANAGER")) return 1;
  if (roles.includes("OWNER")) return 2;
  return 3;
}

/** Tag Discord certifié : une date de certification **et** un tag (aussi lu par `CERTIFICATION_PROMPT.md`). */
export function hasVerifiedDiscord(member: Pick<ContactCandidate, "discordVerified" | "discordTag">): boolean {
  return member.discordVerified && Boolean(member.discordTag);
}

/** BattleTag vérifié : un compte Battle.net lié **et** un BattleTag. */
export function hasVerifiedBattletag(member: Pick<ContactCandidate, "blizzardLinked" | "battletag">): boolean {
  return member.blizzardLinked && Boolean(member.battletag);
}

function verifiedKinds(member: ContactCandidate): number {
  return Number(hasVerifiedDiscord(member)) + Number(hasVerifiedBattletag(member));
}

/** Ordre de priorité d'un roster : vérifié d'abord, puis rôle, puis pseudo. */
function compareCandidates(a: ContactCandidate, b: ContactCandidate): number {
  const verifiedA = verifiedKinds(a) > 0 ? 0 : 1;
  const verifiedB = verifiedKinds(b) > 0 ? 0 : 1;
  if (verifiedA !== verifiedB) return verifiedA - verifiedB;
  const rank = roleRank(a.roles) - roleRank(b.roles);
  if (rank !== 0) return rank;
  const kinds = verifiedKinds(b) - verifiedKinds(a);
  if (kinds !== 0) return kinds;
  return a.pseudo.localeCompare(b.pseudo, "fr") || a.userId - b.userId;
}

function toContact(member: ContactCandidate): LaunchContact {
  return {
    userId: member.userId,
    pseudo: member.pseudo,
    roles: [...member.roles],
    discordTag: hasVerifiedDiscord(member) ? member.discordTag : null,
    battletag: member.battletag || null,
    battletagVerified: hasVerifiedBattletag(member),
  };
}

/**
 * Choisit les joueurs d'une équipe à présenter dans la modale de lancement.
 *
 * Priorité : capitaine, manager, propriétaire, puis un joueur — mais un joueur
 * dont le tag Discord **ou** le BattleTag est vérifié passe devant tous ceux qui
 * n'ont rien de vérifié, quel que soit leur rôle.
 *
 * Si le premier choisi n'a qu'**une** des deux vérifications, on cherche un
 * second joueur qui porte l'autre, pour avoir à la fois le contact (Discord) et
 * le profil de jeu (BattleTag). À défaut de toute vérification dans le roster,
 * le premier par rôle est présenté avec ce qu'il a de non vérifié — son
 * BattleTag seulement : un tag Discord non certifié ne sort jamais (règle de
 * `canViewDiscordTag`).
 */
export function pickLaunchContacts(members: readonly ContactCandidate[]): LaunchContact[] {
  if (members.length === 0) return [];
  const sorted = [...members].sort(compareCandidates);
  const primary = sorted[0];
  const contacts = [toContact(primary)];

  const discord = hasVerifiedDiscord(primary);
  const battletag = hasVerifiedBattletag(primary);
  if (discord === battletag) return contacts;

  const missing = discord ? hasVerifiedBattletag : hasVerifiedDiscord;
  const secondary = sorted.slice(1).find(missing);
  if (secondary) contacts.push(toContact(secondary));
  return contacts;
}

// ─────────────────────────────────────────────────────────────────────────────
// Ce que la modale reçoit
// ─────────────────────────────────────────────────────────────────────────────

export type LaunchSide = {
  teamId: number;
  name: string;
  logoUrl: string | null;
  isGhost: boolean;
  /** Entrée solo : l'engagé est un joueur, pas une équipe. */
  isSolo: boolean;
  ready: boolean;
  /**
   * Vide pour une fantôme, et tant que le serveur ne les ouvre pas à ce
   * lecteur — `contactsShown` le dit, jamais la longueur de cette liste.
   */
  contacts: LaunchSideContact[];
  /**
   * Le serveur ouvre-t-il les contacts de cette engagée à ce lecteur
   * (`exposes`) ? Toujours faux pour une fantôme, qui n'en a jamais. La fiche
   * lit cette décision : faux, une note dit quand ils viendront.
   */
  contactsShown: boolean;
};

export type LaunchCaster = {
  userId: number;
  pseudo: string;
  discordTag: string | null;
  /**
   * BattleTag, à inviter dans la partie : **Overwatch seulement** — hors
   * Overwatch, le champ n'est pas envoyé (`withGameBattletag`, décision 35).
   */
  battletag?: string | null;
  /** `true` si le BattleTag vient d'un compte Battle.net lié ; absent avec lui. */
  battletagVerified?: boolean;
  ready: boolean;
  /**
   * Le serveur rend-il ses contacts à ce lecteur (`exposesCaster`) ? La carte
   * lit cette décision plutôt que de la recalculer : faux, une note remplace
   * les deux « — » qui laisseraient croire qu'il n'en a pas.
   */
  contactsShown: boolean;
  /**
   * Cette carte est-elle celle du lecteur ? Sa propre fiche n'a rien à lui
   * dire (ni note « au départ », ni « aucun contact ») ; celle d'un co-caster,
   * si.
   */
  isViewer: boolean;
};

/**
 * L'arbitre désigné tel que la modale le présente : pseudo et, en Overwatch
 * seulement, BattleTag (à ajouter en ami). Rendu aux seules parties du match
 * (équipes, casters) et à l'arbitrage — le public ne lit que « Arbitre
 * désigné » (`BracketMatch.refereeAssigned`).
 */
export type LaunchReferee = {
  userId: number;
  pseudo: string;
  /**
   * Tag Discord certifié : par la lecture d'**un** match (page du match,
   * fenêtre « Contacts ») et aux seules parties du match — joueurs, casters,
   * l'arbitre lui-même (toujours `null` pour lui) —, champ **absent** pour un
   * arbitre sans rôle sur le match et dans la modale de lancement.
   */
  discordTag?: string | null;
  /** Absent hors Overwatch, comme celui d'un caster (`LaunchCaster.battletag`). */
  battletag?: string | null;
  battletagVerified?: boolean;
  ready: boolean;
  /**
   * Les contacts de l'arbitre sont-ils ouverts à ce lecteur (`refereeContactsOpen`) ?
   * Distingue « pas encore » de « aucun contact » pour la note de la fiche.
   */
  contactsShown: boolean;
  /**
   * Le départ ouvrira-t-il à ce lecteur au moins un contact de l'arbitre
   * (tag Discord certifié, BattleTag en Overwatch) qu'il ne lit pas encore ?
   * Posé par le serveur, qui seul connaît ces contacts : un lecteur caster face
   * à un arbitre sans aucun contact (sans tag certifié en Marvel Rivals) n'a rien
   * à relire au départ. Absent : non.
   */
  contactsPending?: boolean;
  /** Cette fiche est-elle celle du lecteur ? */
  isViewer: boolean;
};

/**
 * Partie qui donne un « Prêt » : une des deux engagées, un caster, ou
 * l'arbitre désigné du match (`MATCH_REFEREE`, à ne pas confondre avec le rôle
 * de lecture `REFEREE` d'un membre de l'arbitrage).
 */
export type LaunchViewerRole = "TEAM1" | "TEAM2" | "CASTER" | "MATCH_REFEREE";

/**
 * Rôle du lecteur dans une présentation de match : une partie, ou un arbitre
 * (permission `tournaments`), qui ne lit que les contacts de la carte et n'a
 * pas de « Prêt » à donner.
 */
export type MatchLaunchViewerRole = LaunchViewerRole | "REFEREE";

export type MatchLaunchInfo = {
  matchId: number;
  tournamentId: number;
  tournamentName: string;
  phase: MatchLaunchPhase;
  startAt: string | null;
  lobbyOpenedAt: string | null;
  autoLaunchAt: string | null;
  launchedAt: string | null;
  hostTeamId: number | null;
  team1: LaunchSide;
  team2: LaunchSide;
  /** Casters du match, dans l'ordre d'inscription ; vide sans caster. */
  casters: LaunchCaster[];
  /** Arbitre désigné, `null` sans arbitre (ou arbitre devenu inéligible, tu). */
  referee: LaunchReferee | null;
  /**
   * Un arbitre désigné et éligible crée la partie (`BracketMatch.refereeAssigned`, même règle sur les
   * matchs que la lecture couvre : jamais `COMPLETED`) ; l'hôte ne fait alors que jouer à gauche.
   * La fiche de connexion et les modales (`SideCard`) la lisent ici, avec leurs propres données.
   */
  refereeAssigned: boolean;
  /** Match en autogestion (aucun arbitre : les équipes créent et règlent la partie). */
  selfManaged: boolean;
  /**
   * On invite par BattleTag (Overwatch, `battletagRelevantFor`) : le serveur,
   * qui décide déjà de servir ou de taire les BattleTags, le dit à la page —
   * une seule source pour les consignes d'invitation.
   */
  battletagRelevant: boolean;
  viewer: {
    role: MatchLaunchViewerRole;
    /** Le lecteur peut-il cliquer « Prêt » pour sa partie ? */
    canDeclareReady: boolean;
    /**
     * Le lecteur est-il l'arbitre désigné du match, quel que soit `role` (un
     * arbitre qui caste aussi lit en `CASTER`, mais ses co-casters en arbitre
     * désigné : `casterContactsRole`, serveur) ? Son « Prêt » vaut pour les deux.
     */
    isReferee: boolean;
    /**
     * Le lecteur est-il un des casters inscrits, quel que soit `role` (un
     * joueur du match qui caste reste `TEAM1`/`TEAM2`) ? La modale « Contacts »
     * ne lui parle pas de ses propres contacts.
     */
    isCaster: boolean;
    /**
     * L'action « Contacts » de la carte lui ouvre-t-elle les contacts des
     * engagées avant le départ (joueur du match, ou arbitre — permission
     * `tournaments` —, même inscrit comme caster) ? La modale de lancement ne
     * renvoie à cette action que dans ce cas.
     */
    earlyContacts: boolean;
    /** Sa partie est-elle déjà déclarée prête ? */
    ready: boolean;
  };
};

/**
 * Le match se joue-t-il (lancement ouvert, ou lancé) ? Le temps où ses contacts
 * s'ouvrent à toutes ses parties, caster compris — une seule définition pour le
 * serveur et la carte du match (`exposesMatchContacts`, `exposesCasterContacts`).
 */
export function matchUnderway(phase: MatchLaunchPhase): boolean {
  return phase === "LOBBY" || phase === "LAUNCHED";
}

/**
 * Les contacts des engagées sortent-ils pour ce match ? Dans la modale de
 * lancement, en lancement ou lancé ; par le bouton « Contacts » d'une carte,
 * pour un lecteur « précoce » (`earlyReader`, `readsContactsEarly` : joueur
 * du match ou arbitre), dès que les deux adversaires sont connus — à planifier
 * (décision de l'utilisateur, 2026-10-19) ou programmé — : les parties
 * s'organisent avant l'heure, surtout sans phase de lancement. Le **caster**
 * inscrit, lui, ne les reçoit que **le temps du match** (`matchUnderway`), par
 * la modale comme par la carte : il n'a rien à organiser avec les équipes
 * avant l'heure. Lue par le serveur (`match-launch-info.ts`) et par la carte du
 * match (`launch-strip.ts`), qui n'offre « Contacts » que là où il les rend.
 */
export function exposesMatchContacts(phase: MatchLaunchPhase, earlyReader: boolean): boolean {
  return matchUnderway(phase) || (earlyReader && (phase === "SCHEDULED" || phase === "TO_PLAN"));
}

/**
 * Le lecteur est-il une **partie** du match — joueur d'une des deux engagées,
 * caster inscrit ou arbitre désigné — plutôt qu'un arbitre sans rôle sur lui
 * (rôle `REFEREE`, permission `tournaments`) ? Les infos de connexion de la
 * page du match ne s'adressent qu'aux parties (`MATCH_PAGE_CONNECT.md`) ; le
 * tag Discord de l'arbitre suit la même règle, au serveur (`refereeDiscord`).
 * Le serveur donne `MATCH_REFEREE` ou `CASTER` à qui porte l'un de ces rôles,
 * jamais `REFEREE` : seul le rôle `REFEREE` décide donc.
 */
export function connectionReader(launch: Pick<MatchLaunchInfo, "viewer">): boolean {
  const { viewer } = launch;
  return viewer.role !== "REFEREE";
}

/**
 * Le lecteur lit-il les contacts des engagées avant le départ ? Joueur du match,
 * ou arbitre (permission `tournaments`), même inscrit comme caster. Une seule
 * définition pour le serveur et la carte du match.
 */
export function readsContactsEarly(reader: { playsMatch: boolean; referee: boolean }): boolean {
  return reader.playsMatch || reader.referee;
}

/**
 * Les contacts **du caster** sont-ils rendus à ce lecteur ? Le temps du match
 * (lancement ouvert, ou lancé), et à un arbitre dès que les deux adversaires
 * sont connus — rôle `REFEREE`, ou `MATCH_REFEREE` (l'arbitre désigné, qui les
 * lit comme les autres arbitres, comme le disent l'annonce et le registre T04) :
 * un arbitre qui joue le match lit en joueur (décision de l'utilisateur,
 * 2026-10-21) ; l'arbitre désigné qui caste aussi le match garde le rôle
 * `CASTER` et le serveur rejoue cette règle pour lui en `MATCH_REFEREE`
 * (`casterContactsRole`, décision de l'utilisateur, 2026-11-11). Jamais hors phase (`NONE` : match
 * terminé ou adversaire manquant), même si un appelant l'oubliait.
 *
 * Lue par le serveur seul (`exposesCaster`) : les deux modales n'en lisent que
 * la décision (`LaunchCaster.contactsShown`) et ne la rejouent jamais — deux
 * copies dériveraient, et la fiche montrerait deux « — » ou une note à tort.
 */
export function exposesCasterContacts(phase: MatchLaunchPhase, role: MatchLaunchViewerRole): boolean {
  return matchUnderway(phase) || (phase !== "NONE" && (role === "REFEREE" || role === "MATCH_REFEREE"));
}

/**
 * Le lecteur est-il un caster inscrit ? Son rôle le dit, sauf pour un joueur
 * du match qui caste aussi (`viewer.isCaster`, le rôle de joueur primant). Lu
 * par les deux modales : la note « contacts au départ » ne s'adresse pas à lui.
 */
export function viewerIsCaster(launch: { viewer: Pick<MatchLaunchInfo["viewer"], "role" | "isCaster"> }): boolean {
  return launch.viewer.role === "CASTER" || launch.viewer.isCaster === true;
}

/**
 * Les contacts de ce caster attendent-ils le départ ? Le serveur les tait à ce
 * lecteur (`LaunchCaster.contactsShown`), et la carte n'est pas celle du
 * lecteur lui-même (`isViewer`) — un co-caster, lui, attend ceux des autres
 * comme les équipes.
 */
export function casterCardPending(caster: Pick<LaunchCaster, "contactsShown" | "isViewer">): boolean {
  return !caster.isViewer && !caster.contactsShown;
}

/**
 * Des contacts de caster attendent-ils le départ (`casterCardPending`) ? Une
 * seule règle pour la note « au départ » de `CasterCard` et la relecture de la
 * modale « Contacts » à l'heure de départ.
 */
export function casterContactsPending(launch: {
  casters: readonly Pick<LaunchCaster, "contactsShown" | "isViewer">[];
}): boolean {
  return launch.casters.some(casterCardPending);
}

/**
 * Les contacts de l'arbitre désigné attendent-ils le départ pour ce lecteur ?
 * Un lecteur caster (rôle `CASTER`, staff compris) ne les lit que le temps du
 * match (`refereeContactsOpen`, serveur) : avant, la lecture doit se refaire
 * au départ, même si aucune fiche de caster n'attend (`casterRereadDelay`) —
 * seulement si le départ lui ouvrira quelque chose : le serveur le dit
 * (`LaunchReferee.contactsPending`), le client ne recopie pas sa règle.
 */
export function refereeContactsPending(launch: Pick<MatchLaunchInfo, "referee" | "phase">): boolean {
  return launch.referee?.contactsPending === true && !matchUnderway(launch.phase);
}

/** Le caster a-t-il au moins un contact à montrer (tag Discord ou BattleTag, absent hors Overwatch) ? */
export function casterHasContacts(caster: Pick<LaunchCaster, "discordTag" | "battletag">): boolean {
  return caster.discordTag !== null || (caster.battletag ?? null) !== null;
}

/** Arrivée des contacts du caster : avec au moins un contact, sans, ou aucune. */
export type CasterArrival = "SHOWN" | "EMPTY" | null;

/** Ce que l'annonce garde d'un rendu à l'autre. */
export type CasterArrivalSeen = { pending: boolean; casterId: number; arrival: CasterArrival };

/** Durée de l'annonce d'arrivée : lue, elle ne reste pas en statut périmé. */
export const CASTER_ARRIVAL_ANNOUNCE_MS = 10_000;

/**
 * Étape pure de l'annonce : le nouvel état, ou `null` s'il ne change pas (une
 * relecture identique ne réécrit rien — l'annonce reste figée à l'arrivée).
 * Annonce au seul passage « en attente → montrés » d'un même caster, jamais à
 * l'ouverture ; un autre caster l'efface. Sans caster, l'annonce n'est pas
 * montée du tout (`CasterArrivalStatus`) : son état repart de zéro au retour.
 */
export function nextCasterArrival(
  seen: CasterArrivalSeen,
  caster: LaunchCaster,
  pending: boolean,
): CasterArrivalSeen | null {
  const casterId = caster.userId;
  if (seen.pending === pending && seen.casterId === casterId) return null;
  const arrived = seen.casterId === casterId && seen.pending && caster.contactsShown;
  let arrival: CasterArrival = null;
  if (arrived) arrival = casterHasContacts(caster) ? "SHOWN" : "EMPTY";
  return { pending, casterId, arrival };
}

/**
 * Doit-on ouvrir la modale d'office pour ce match ? Au lancement, pour appeler
 * les « Prêt » ; puis une fois lancé, pour l'annoncer. Clé par phase : fermer la
 * modale du lancement ne fait pas taire l'annonce du départ.
 */
export function launchModalKey(info: Pick<MatchLaunchInfo, "matchId" | "phase">): string {
  return `${info.matchId}:${info.phase}`;
}

export const LAUNCH_ERROR_MESSAGES: Readonly<Record<string, string>> = {
  MATCH_NOT_FOUND: "Match introuvable.",
  MATCH_NOT_IN_LOBBY: "Ce match n'est pas en lancement.",
  MATCH_LAUNCH_FORFEITED: "Le match est clos par forfait : le « Prêt » n'est plus possible.",
  MATCH_NOT_LAUNCHABLE: "Ce match ne peut pas être lancé : ses deux engagées ne sont pas connues ou il est terminé.",
  MATCH_ALREADY_LAUNCHED: "Ce match est déjà lancé.",
  MATCH_NOT_LAUNCHED: "Le match n'est pas encore lancé : toutes les parties doivent se déclarer prêtes.",
  MATCH_NOT_STARTED: "Le match n'a pas encore commencé : le score s'ouvre à son heure de départ.",
  MATCH_NOT_IN_LAUNCH:
    "Le score ne se saisit qu'à partir du lancement du match : planifie-le ou attends son heure de début. Un forfait reste possible.",
  NOT_MATCH_PARTY: "Tu ne joues ni ne castes ce match.",
  NOT_TEAM_READY_ROLE: "Seul le capitaine, un manager ou le propriétaire peut déclarer l'équipe prête.",
  NOT_CASTER: "Caster un match demande le rôle caster.",
  CASTER_IDENTITY_REQUIRED: CAST_IDENTITY_NOTICE,
  CASTER_DISCORD_REQUIRED: CAST_DISCORD_NOTICE,
  CASTER_IS_PLAYER: "Tu joues ce match : tu ne peux pas le caster.",
  STREAM_NOT_FOUND: "Ce stream n'existe plus sur ce match : choisis-en un autre.",
  INVALID_STREAM_URL: "Lien de diffusion non reconnu (Twitch, YouTube ou Kick attendu).",
  STREAM_URL_REQUIRED: "Le lien de ta chaîne est obligatoire pour ouvrir ton propre stream : sans lien, il n'apparaîtrait nulle part.",
  INVALID_CAST_BATTLETAG: "BattleTag de cast invalide : 64 caractères au plus, et des caractères visibles.",
  CAST_STREAM_NOT_OWNED: "Ce stream est celui de l'organisation : son lien se règle dans « Diffusion officielle ».",
  CAST_STREAM_LINK_HELD: "Ce lien est celui d'un co-caster encore sur ce stream : lui seul le change, ou l'arbitre du match.",
  LIVE_TRIGGER_NOT_OWNED: "Ce mode de passage à l'antenne ne t'est pas ouvert : seuls le caster qui le tient, l'arbitre du match ou le staff (arbitrage et diffusion) le changent et le retirent — les casters du match le changent aussi quand aucun caster ne le tient (sauf si le match porte le lien de l'organisation), sans pouvoir le retirer.",
  LIVE_TRIGGER_CHANGED: "Le mode de passage à l'antenne a changé pendant que la fenêtre était ouverte : vérifie le mode actuel, puis choisis de nouveau.",
  INVALID_CAST_SETTINGS: "Réglages de diffusion invalides.",
  MATCH_NOT_CASTABLE: "Ce match ne peut plus être diffusé.",
  MATCH_CAST_CLOSED: "Ce match est joué : son cast ne change plus.",
  MATCH_CAST_SETTINGS_FAILED: "Tes réglages de diffusion n'ont pas pu être enregistrés. Réessaie dans un instant.",
  MATCH_CAST_CLAIM_FAILED: "Ton inscription comme caster n'a pas pu être enregistrée. Réessaie dans un instant.",
  MATCH_CAST_RELEASE_FAILED: "Ton retrait du cast n'a pas pu être enregistré. Réessaie dans un instant.",
  CASTER_IS_PROD: "Tu fais la prod de ce match : tu ne peux pas aussi le caster.",
  CASTER_IS_PLANNED_PROD: "Le planning te tient la prod de ce match : tu ne peux pas aussi le caster.",
  NOT_PROD: "Faire la prod d'un match demande le rôle prod.",
  MATCH_PROD_TAKEN: "Ce match a déjà une prod.",
  PROD_IS_PLAYER: "Ce compte joue ce match : il ne peut pas en faire la prod.",
  PROD_IS_CASTER: "Ce compte caste ce match : il ne peut pas aussi en faire la prod.",
  PROD_CHANGED: "La prod de ce match vient de changer : vérifie qui est placé avant de recommencer.",
  PROD_NOT_ELIGIBLE: "Ce compte n'a plus le rôle prod : il ne peut pas être placé.",
  PROD_UNAVAILABLE: "Ce compte ne peut pas être placé comme prod pour l'instant.",
  PROD_SUSPENDED: "Ton compte est suspendu : tu ne peux pas faire la prod d'un match.",
  NOT_MATCH_PROD: "Tu ne fais pas la prod de ce match.",
  MATCH_PROD_CLAIM_FAILED: "Ta place de prod n'a pas pu être enregistrée. Réessaie dans un instant.",
  MATCH_PROD_RELEASE_FAILED: "Ton retrait de la prod n'a pas pu être enregistré. Réessaie dans un instant.",
  MATCH_PROD_ASSIGN_FAILED: "La prod du match n'a pas pu être enregistrée. Réessaie dans un instant.",
  MATCH_PROD_PANEL_FAILED: "La fenêtre de la prod n'a pas pu être chargée. Réessaie dans un instant.",
  INVALID_CAST_TARGET: "Cible du cast invalide : rouvre la fenêtre et recommence.",

  MATCH_START_AT_REQUIRED: "Fixe d'abord la date de début du match pour le faire passer à l'antenne à l'heure dite.",
  INVALID_LIVE_TRIGGER: "Mode de passage à l'antenne invalide.",
  MATCH_ALREADY_COMPLETED: "Ce match est terminé.",
  NOT_MATCH_CASTER: "Tu ne castes pas ce match.",
  INVALID_HOST_TEAM: "L'équipe hôte doit être l'une des deux engagées du match.",
  TOURNAMENT_NOT_RUNNING: "Le tournoi n'est pas en cours.",
  NOT_REFEREE: "Arbitrer un match demande le rôle arbitre.",
  REFEREE_IDENTITY_REQUIRED: "Pour arbitrer un match Overwatch, certifie ton tag Discord et lie ton compte Battle.net depuis ton profil.",
  REFEREE_DISCORD_REQUIRED: "Pour arbitrer un match Marvel Rivals, certifie ton tag Discord depuis ton profil.",
  REFEREE_IS_PLAYER: "Ce compte joue ce match : il ne peut pas l'arbitrer.",
  REFEREE_OBJECTION: "Ce compte a une opposition retenue à l'arbitrage : il ne peut plus arbitrer de match.",
  REFEREE_OBJECTION_FAILED: "L'opposition est retenue, mais l'arbitre n'a pas pu être retiré de tous ses matchs : retiens-la de nouveau pour réessayer.",
  INVALID_REFEREE_OBJECTION: "Choix invalide pour l'opposition de l'arbitre.",
  USER_NOT_FOUND: "Compte introuvable.",
  MATCH_ALREADY_REFEREED: "Ce match a déjà un arbitre.",
  REFEREE_CHANGED: "L'arbitre de ce match vient de changer : vérifie qui est désigné avant de recommencer.",
  NOT_MATCH_REFEREE: "Tu n'arbitres pas ce match.",
  STAFF_STREAM_FORBIDDEN: "Réservé au staff de l'organisation : son lien, et le mode d'antenne d'un match qui porte ce lien (sauf pour le caster qui tient ce mode). Ton propre lien se règle dans « Configurer ma diffusion ».",
  INVALID_FIRST_MAP: "Nom de carte invalide (64 caractères au plus).",
  INVALID_ROUND: "Tour du tournoi invalide.",
  INVALID_ROUND_MAPS: "Cartes invalides : 9 cartes au plus par tour, 20 au plus par pool, 64 caractères par nom.",
  INVALID_MAP_RULES: "Règle de ban invalide.",
  INVALID_TIEBREAK_MAP: "Nom de map de départage invalide (64 caractères au plus).",
  TIEBREAK_NOT_ALLOWED: "La map de départage ne se règle que sur un tour de play-offs à format de match défini (BO ou FT).",
  INVALID_MAP_POINT_TARGET: "Points par carte invalides : un entier entre 1 et 99.",
  MAP_POINTS_DISABLED: "Le format Duel / Arcade n'est pas activé sur ce tournoi : active-le dans ses réglages avant de régler les points d'un tour.",
  MAP_POINTS_LOCKED: "Points par carte figés : un match concerné porte déjà un score ou a ouvert son lancement.",
  MAP_POINTS_FINISHED: "Le tournoi est terminé : les points par carte d'un tour ne peuvent plus être posés.",
  INVALID_MAP_PICK: "Cette carte ne fait pas partie du pool du tour.",
  NOT_MAP_PICKER: "Seuls l'arbitrage et, en autogestion, les équipes du match choisissent la carte.",
  ROUND_MAPS_SET:
    "Les cartes de ce tour sont réglées pour tout le tour : réinitialise le tour pour saisir la carte match par match.",
  TOURNAMENT_NOT_FOUND: "Tournoi introuvable.",
  CONCURRENT_UPDATE_RETRY: "Une autre modification du tournoi est passée au même moment : rien n'a été enregistré. Réessaie.",
  TOO_MANY_REQUESTS: "Trop de requêtes coup sur coup. Patiente quelques minutes.",
};

/** Message français d'un refus du lancement. */
export function launchErrorMessage(code: string | null | undefined): string {
  // `Object.hasOwn` et non une lecture nue : le code vient du réseau, et
  // `"constructor"` ou `"toString"` rendraient un membre du prototype — une
  // fonction là où l'appelant attend une phrase.
  if (code && Object.hasOwn(LAUNCH_ERROR_MESSAGES, code)) return LAUNCH_ERROR_MESSAGES[code];
  return "L'action n'a pas pu aboutir. Réessaie dans un instant.";
}

/**
 * La modale de lancement doit-elle attendre ? Oui tant qu'un choix de
 * confidentialité est dû et pas encore fait : ouvertes ensemble, les deux
 * modales se disputeraient le piège de focus, et celle de lancement — peinte
 * dessous — l'emporterait, rendant « J'accepte » inatteignable au clavier. Sur
 * la page de la politique, où la modale de confidentialité se tait, rien n'est
 * à attendre.
 */
export function launchModalWaits(input: {
  privacyPending: boolean;
  privacyAnswered: boolean;
  onPrivacyPage: boolean;
}): boolean {
  return input.privacyPending && !input.privacyAnswered && !input.onPrivacyPage;
}

/**
 * Match suivant à présenter depuis « Autre match » : celui qui suit le match
 * affiché dans la liste, en boucle — prendre toujours le premier des autres
 * ferait alterner les deux premiers sans jamais atteindre le troisième.
 * `null` s'il n'y a pas d'autre match.
 */
export function nextLaunchMatchId(matchIds: readonly number[], currentId: number): number | null {
  const others = matchIds.filter((id) => id !== currentId);
  if (others.length === 0) return null;
  const index = matchIds.indexOf(currentId);
  // Identifiants uniques : avec au moins un autre match, le suivant en boucle
  // n'est jamais le match affiché.
  return index === -1 ? others[0] : matchIds[(index + 1) % matchIds.length];
}

/**
 * Événement de fenêtre qui ouvre la modale de lancement sur un match
 * (`detail.matchId`) depuis n'importe quel écran — la carte d'un match sur la
 * fiche du tournoi, par exemple. La modale vit dans la mise en page racine :
 * un événement évite de faire descendre un contexte à travers tout le site.
 */
export const MATCH_LAUNCH_OPEN_EVENT = "bg:match-launch-open";

/** Invite la modale globale à se rafraîchir (après un « Prêt » posé ailleurs). */
export const MATCH_LAUNCH_REFRESH_EVENT = "bg:match-launch-refresh";

/**
 * La confirmation du « Prêt » ne s'affiche qu'en lancement et tant que le lecteur
 * garde le droit de déclarer : un rôle d'équipe retiré en direct (relève du flux)
 * la referme, au lieu de laisser un bouton « Confirmer » voué au refus 403.
 */
export function showsReadyConfirmation(
  confirming: boolean,
  phase: MatchLaunchPhase,
  viewer: { canDeclareReady: boolean },
): boolean {
  return confirming && phase === "LOBBY" && viewer.canDeclareReady;
}

/**
 * L'indice « le capitaine, un manager ou le propriétaire déclare prête » ne
 * s'adresse qu'au joueur d'une engagée qui ne peut pas la déclarer prête lui-même
 * (rôle `TEAM1`/`TEAM2`, `canDeclareReady` faux), en lancement. Un arbitre du
 * staff qui n'est pas l'arbitre désigné (rôle `REFEREE`) n'a pas d'équipe : rien.
 * Caster et arbitre désigné déclarent toujours leur « Prêt ».
 */
export function showsNotLeaderHint(
  phase: MatchLaunchPhase,
  viewer: { role: MatchLaunchViewerRole; canDeclareReady: boolean },
): boolean {
  return phase === "LOBBY" && !viewer.canDeclareReady && NOT_LEADER_HINT_ROLES[viewer.role];
}

/**
 * Rôles auxquels l'indice s'adresse quand ils n'ont pas le « Prêt » : la table
 * couvre tout `MatchLaunchViewerRole`, un rôle ajouté plus tard impose un choix.
 */
const NOT_LEADER_HINT_ROLES = {
  TEAM1: true,
  TEAM2: true,
  CASTER: false,
  MATCH_REFEREE: false,
  REFEREE: false,
} as const satisfies Record<MatchLaunchViewerRole, boolean>;
