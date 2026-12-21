/**
 * Déclenchement du journal Discord : quoi journaliser, et quand l'envoyer.
 *
 * La rédaction vit dans le module pur `lib/shared/bot-logs.ts`. Ici, deux
 * problèmes bien concrets, que chaque appelant résoudrait sinon à sa façon :
 *
 * **1. Ne rien annoncer qui n'ait été écrit.** Les évènements naissent au cœur
 * d'une transaction (l'inscription s'insère, le match se clôt, le tournoi passe
 * « en cours »), et une transaction peut encore échouer après coup. On y
 * *réserve* donc une ligne — {@link queueBotLog} — que seul un commit convertit
 * en message ({@link flushBotLogs}), un échec la jetant avec le reste
 * ({@link discardBotLogs}). Un tournoi n'est jamais annoncé lancé par une
 * transaction qui a fini par rendre la main sur une erreur.
 *
 * **2. Ne pas faire porter la rédaction au moteur.** Une entrée en attente n'est
 * qu'un *renvoi* — « le match 42 s'est terminé » —, jamais un texte : les noms,
 * l'effectif et la championne sont relus **après** le commit, sur le pool. Le
 * moteur n'a donc aucun `JOIN` d'affichage à traîner sur ses chemins chauds, et
 * la ligne parle de l'état réellement enregistré (le classement final n'est
 * écrit qu'après la clôture, par exemple).
 *
 * **3. Choisir le canal une seule fois.** Tous les évènements ne vont pas au
 * même endroit : ceux qui appellent une intervention humaine partent au canal
 * arbitre (`POST /internal/notify/referees` : messages privés au rôle configuré
 * par `/set-referee-role`, plus une trace que le bot pose lui-même dans le canal
 * de logs), les autres au journal (`POST /internal/log`). Le tri est une règle
 * pure et unique — `lib/shared/referee-alerts.ts` — appliquée ici, à l'envoi :
 * aucun appelant ne le connaît, et un évènement ajouté demain est classé sans
 * qu'on touche au moteur. Chaque entrée part par **exactement un** transport,
 * ce qui interdit le doublon : le point d'entrée arbitre écrivant déjà dans le
 * canal de logs, l'y envoyer aussi par `sendBotLog` afficherait la ligne deux
 * fois dans le même salon.
 *
 * L'envoi lui-même reste au meilleur effort, comme tout ce qui passe par le
 * canal interne : ni la lecture ni l'écriture ne doivent échouer parce que le
 * bot dort. Un rôle arbitre non configuré n'y change rien — le bot répond 200
 * et se contente du log.
 */
import type { PoolConnection, RowDataPacket } from "mysql2/promise";
import { flushBotLogBatch, isBotCircuitOpen, pushRefereeAlert, sendBotLog } from "@/lib/server/bot-integration";
import { notifyStaff } from "@/lib/server/notify";
import { refereeAlertPush, type RefereeAlertKind, type RefereeAlertMatch } from "@/lib/shared/push-messages";
import { discordInline } from "@/lib/shared/discord-text";
import { staffAlertDm } from "@/lib/server/staff-alert-dm";
import { notifyTournamentStart } from "./player-pushes";
import { discardDepartedNotices, flushDepartedNotices } from "./departed-notices";
import { discardAutoValidatedNotices, flushAutoValidatedNotices } from "./auto-validated-notices";
import { discardCastChanges, flushCastChanges } from "./cast-notices";
import { discardRefereeChanges, flushRefereeChanges } from "./referee-notices";
import { discardProdChanges, flushProdChanges } from "./prod-notices";
import { getDatabase } from "@/lib/server/database";
import { isTransactionAbortedOn } from "@/lib/server/mysql-errors";
import { botLogTournamentId } from "@/lib/shared/bot-log-batch";
import {
  formatEndurancePenaltyLiftedLog,
  formatEndurancePenaltyLog,
  formatForfeitLog,
  formatMatchResultLog,
  formatRegistrationLog,
  formatTournamentCreatedLog,
  formatTournamentFinishedLog,
  formatTournamentStartedLog,
  formatUnderfilledTournamentLog,
  type BotEventKind,
} from "@/lib/shared/bot-logs";
import { SCORE_REPORT_TIMEOUT_MINUTES } from "@/lib/shared/constants";
import { staffAuditLine, type LogEntrant } from "@/lib/shared/log-privacy";
import { toParticipantType } from "@/lib/shared/participants";
import {
  BOT_EVENT_LOG_CATEGORIES,
  botEventChannel,
  formatNoRefereeAlert,
  formatRoundNoRefereeAlert,
  ROUND_ALERT_LISTED_MATCHES,
  formatScoreConflictAlert,
  formatStalledScoreReportAlert,
  type BotEventChannel,
  type RefereeAlertContext,
} from "@/lib/shared/referee-alerts";
import { tournamentPageUrl } from "./app-url";
import { STALLED_ALERT_KEY } from "./score-report-sql";
import { isSwissRound } from "./swiss-round-sql";
import { MATCH_LOG_COLUMNS_SQL, MATCH_LOG_FROM_SQL, type MatchLogRow as SubjectRow } from "./match-log-subject";
import { chunkIds, sqlPlaceholders } from "@/lib/server/sql-placeholders";
import { DeadlineError, createInFlightGate, createLimiter, mapInBatches, withDeadline, type InFlightGate } from "@/lib/shared/in-batches";
import { clearTransactionStates, createTransactionState } from "./transaction-state";

/**
 * Évènement réservé pendant une transaction.
 *
 * Rien qu'un renvoi vers une ligne de la base : la résolution des noms est
 * faite après le commit (voir l'en-tête du module).
 */
export type PendingBotLog =
  | { kind: "tournament_created"; tournamentId: number }
  | { kind: "registration"; tournamentId: number; teamId: number; byStaff: boolean }
  | { kind: "forfeit"; tournamentId: number; teamId: number }
  // `staffValidated` : tranché par « Valider le résultat » (`markResultValidatedByStaff`).
  // `deadlineForfeit` : double forfait d'une date butoir passée (`markDeadlineForfeit`).
  // `launchForfeit` : forfait d'une engagée pas prête à l'échéance du lancement (`markLaunchForfeit`).
  | { kind: "match_finished"; matchId: number; staffValidated?: boolean; deadlineForfeit?: boolean; launchForfeit?: boolean }
  | { kind: "score_conflict"; matchId: number; claimId?: number }
  | { kind: "score_report_stalled"; matchId: number; claimId?: number }
  // `pairing` : l'appariement lancé — une alerte par appariement, pas par match.
  // `roundMatchIds` : alerte d'une manche sans horaire, qui liste les matchs
  // réservés ensemble (`queueRoundNoRefereeAlert`), chacun sous sa propre clé —
  // `roundClaimIds`, leurs réservations ; `matchId` est le premier listé.
  | {
      kind: "match_no_referee";
      matchId: number;
      pairing: string;
      roundMatchIds?: number[];
      roundClaimIds?: number[];
      claimId?: number;
    }
  | { kind: "tournament_started"; tournamentId: number }
  | { kind: "tournament_finished"; tournamentId: number }
  | { kind: "tournament_underfilled"; tournamentId: number }
  // Les deux seules entrées qui portent leur substance plutôt qu'un renvoi. Le
  // motif et le montant sont **l'action elle-même**, pas un état à relire ; et
  // la ligne d'une pénalité retirée n'existe plus au moment de la résolution,
  // qui suit le commit. L'engagé, lui, reste un renvoi : c'est son nom
  // d'aujourd'hui qu'il faut écrire.
  | {
      kind: "endurance_penalty";
      tournamentId: number;
      teamId: number;
      points: number;
      reason: string;
    }
  | { kind: "endurance_penalty_lifted"; tournamentId: number; teamId: number; points: number };

/**
 * Garde de compilation : les natures d'entrée sont **exactement** celles que le
 * tri connaît (`BotEventKind`). Une entrée inventée ici sans être classée dans
 * `lib/shared/referee-alerts.ts` — ou l'inverse — ne compile pas, et le canal
 * d'un nouvel évènement ne peut donc pas rester indécis.
 */
type AssertSameKinds = [
  PendingBotLog["kind"] extends BotEventKind ? true : never,
  BotEventKind extends PendingBotLog["kind"] ? true : never,
];
const KINDS_MATCH: AssertSameKinds = [true, true];
// eslint-disable-next-line sonarjs/void-use -- voir le NOSONAR ci-dessous
void KINDS_MATCH; // NOSONAR typescript:S3735 — assertion de type à la compilation, marquée utilisée

/**
 * Une ligne prête à partir, le canal qui doit la porter, et l'entrée dont elle
 * vient.
 *
 * L'entrée voyage jusqu'au transport parce qu'un envoi qui échoue peut avoir à
 * **défaire** ce que sa mise en file avait réservé (voir `flushBotLogs`).
 */
export interface ResolvedBotLog {
  entry: PendingBotLog;
  channel: BotEventChannel;
  message: string;
  /** Manche d'une alerte arbitre : le push la nomme et y mène (lot 9-3). */
  refereeMatch?: RefereeAlertMatch;
  /**
   * Alerte d'une manche : matchs listés qui ne se relisent plus (sortis de
   * l'alerte). Leur réservation est rendue même si l'alerte part — sinon ils ne
   * seraient jamais signalés.
   */
  droppedMatchIds?: number[];
  /**
   * Tournoi relu d'une entrée de match (résultat) : sa ligne rejoint le lot du
   * journal de son tournoi (`LOG_BATCHING.md`), pas le lot commun.
   */
  tournamentId?: number;
}

/** Ligne de journal d'une entrée de match, avec le tournoi relu. */
type ResolvedMatchLine = { message: string; tournamentId: number };

/** Ligne d'une alerte arbitre, avec sa manche relue (et, pour une manche, ses matchs sortis). */
type ResolvedRefereeLine = { message: string; refereeMatch: RefereeAlertMatch; droppedMatchIds?: number[] };

/**
 * Clés de réservation des alertes arbitre, par nature d'évènement.
 *
 * Déclarées ici, où vit `claimRefereeAlert`, parce que trois endroits doivent
 * les connaître : le moteur, qui réserve avant de mettre en file ;
 * `flushBotLogs`, qui rend la réservation si l'alerte n'est pas partie ; et
 * `finalizeMatch`, qui les efface toutes quand la manche est enfin tranchée.
 *
 * **Les deux alertes arbitre sont réservées**, pas seulement l'escalade. Le
 * conflit de score naît d'une écriture, mais rien n'interdit de la refaire :
 * tant que la manche n'est pas tranchée, les deux engagées peuvent resaisir
 * leur score autant de fois qu'elles veulent, et chaque désaccord ferait sonner
 * le téléphone de tous les arbitres. Une ligne de journal supportait cette
 * répétition ; un message privé, non.
 */
export const CONFLICT_ALERT_KEY = "SCORE_CONFLICT";

/**
 * Clé de l'avertissement « lancé sans arbitre ni autogestion » : une par
 * **appariement** (`launchPairingKey`) — un match réapparié qui repart sans
 * décision avertit de nouveau. `bg_referee_alerts.alert_key` tient 32
 * caractères : l'appariement est coupé au-delà, sans autre effet qu'une clé
 * moins fine sur des identifiants que la base n'atteindra pas.
 */
export function noRefereeAlertKey(pairing: string): string {
  return `NO_REFEREE:${pairing}`.slice(0, 32);
}

/** Clé de réservation de l'escalade « délai dépassé, toujours pas tranché » (`./score-report-sql`). */
export { STALLED_ALERT_KEY };

/**
 * Les entrées qui réservent une alerte arbitre.
 *
 * `queueRefereeAlert` ne prend qu'elles : une entrée de journal n'a pas de
 * réservation à porter, et le type l'empêche d'y entrer par distraction.
 */
export type RefereeAlertEntry = Extract<
  PendingBotLog,
  { kind: "score_conflict" | "score_report_stalled" | "match_no_referee" }
>;

/**
 * Clé de réservation d'un évènement, ou `null` s'il n'en réserve aucune.
 *
 * Une seule fonction pour tout le module : c'est elle qui garantit que ce que
 * le moteur réserve est exactement ce que le flush sait rendre.
 */
export function refereeAlertKey(entry: PendingBotLog): string | null {
  switch (entry.kind) {
    case "score_conflict":
      return CONFLICT_ALERT_KEY;
    case "score_report_stalled":
      return STALLED_ALERT_KEY;
    case "match_no_referee":
      return noRefereeAlertKey(entry.pairing);
    default:
      return null;
  }
}

/**
 * Une réservation se retire par **son identifiant de ligne**, jamais par sa
 * paire `(match_id, alert_key)`.
 *
 * La libération peut arriver trente secondes après la réservation — c'est la
 * fenêtre que s'accorde le bot pour lire les membres du rôle —, et un autre
 * balayage a pu, entre-temps, reposer la même paire de clés puis remettre son
 * alerte. Effacer « la réservation de cette manche » emporterait alors celle
 * d'un autre, qui, lui, avait bel et bien alerté.
 */
const RELEASE_ALERT_SQL = `DELETE FROM bg_referee_alerts WHERE id = ?`;

/**
 * Plafond d'entrées retenues par transaction.
 *
 * Une transaction ordinaire en produit une ou deux ; les rares qui en produisent
 * plus (le dernier match d'un tournoi : fin de match **et** clôture) restent loin
 * du compte. Le plafond vise l'autre cas : le `seed`, qui rejoue des milliers de
 * matchs sur une même connexion sans jamais vider la file. Il borne l'empreinte
 * mémoire sans rien changer au fonctionnement nominal.
 */
export const MAX_PENDING_PER_TRANSACTION = 32;

/**
 * Files en attente, indexées par connexion.
 *
 * Un état de transaction (`./transaction-state`) : la file suit la transaction
 * sans que le module ait à connaître son cycle de vie, et une connexion oubliée
 * n'empêche pas sa file d'être collectée.
 */
const pending = createTransactionState<PendingBotLog[]>(() => []);

/**
 * Manches tranchées par la transaction en cours, dont les réservations d'alerte
 * seront à effacer après le commit.
 *
 * Un **ensemble à part**, et non la trace `match_finished` de la file : celle-ci
 * est plafonnée, et un balayage chargé l'abandonne (`queueBotLog` rend alors
 * `false`). Perdre une ligne de journal ne coûte qu'une ligne d'historique ;
 * perdre le nettoyage laisserait la clé `SCORE_CONFLICT` posée pour la vie du
 * plateau, et plus aucun désaccord né après cet arbitrage n'alerterait
 * quiconque. Le ménage n'a pas à dépendre du sort d'une ligne d'affichage.
 */
const resolvedMatches = createTransactionState<Set<number>>(() => new Set());

/**
 * Manches tranchées par « Valider le résultat » dans la transaction en cours :
 * leur ligne « Match terminé » le dit (`markResultValidatedByStaff`).
 */
const staffValidatedMatches = createTransactionState<Set<number>>(() => new Set());

/**
 * Manches closes en double forfait par le balayage des dates butoir dans la
 * transaction en cours : leur ligne « Match terminé » en dit la raison
 * (`markDeadlineForfeit`).
 */
const deadlineForfeitMatches = createTransactionState<Set<number>>(() => new Set());

/**
 * Manches closes par forfait faute de « Prêt » à l'échéance du lancement
 * (`./launch-forfeit`) dans la transaction en cours (`markLaunchForfeit`).
 */
const launchForfeitMatches = createTransactionState<Set<number>>(() => new Set());

/**
 * Ordre des passages : chaque `flushBotLogs` range ses lignes de journal
 * **après** celles du passage précédent, c'est-à-dire dans l'ordre des commits.
 * Sans lui, deux transactions rapprochées (score de la finale, puis clôture par
 * le balayage) résoudraient leurs lignes en parallèle, et le résultat de la
 * finale pourrait rejoindre un lot parti après « Tournoi terminé ». Seule la
 * mise au lot (instantanée) attend : les alertes aux arbitres et les envois au
 * bot se font hors de ce tour.
 *
 * Le tour vit sur `globalThis`, comme les lots : Next charge le module une fois
 * par bundle (routes, instrumentation), et deux copies auraient deux tours.
 */
const logOrderState = globalThis as typeof globalThis & {
  __bgBotLogOrder?: Promise<void>;
  /** Tours déjà rendus : le passage suivant ne pose pas de minuteur pour les attendre. */
  __bgBotLogSettled?: WeakSet<Promise<void>>;
};
const settledTurns = (logOrderState.__bgBotLogSettled ??= new WeakSet<Promise<void>>());

/**
 * Attente maximale du passage précédent : une lecture bloquée ne retient pas le
 * journal, et un arrêt propre (1,2 s) trouve la ligne déjà au lot.
 */
export const BOT_LOG_ORDER_WAIT_MS = 1_000;

/** Attente maximale de l'envoi des lots d'un tournoi avant une alerte : le bot lent ne la retient pas. */
export const ALERT_FLUSH_WAIT_MS = 2_000;

function waitAtMost(promise: Promise<void>, ms: number): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  const deadline = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, ms);
    timer.unref?.();
  });
  return Promise.race([promise, deadline]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

/** Deux entrées identiques dans une même transaction ne font qu'une ligne. */
function entryKey(entry: PendingBotLog): string {
  return JSON.stringify(entry);
}

/**
 * Réserve une ligne de journal, à envoyer si — et seulement si — la transaction
 * en cours aboutit.
 *
 * @returns `true` si l'évènement est retenu (une entrée identique déjà en file
 *          compte comme retenue : elle produira la même ligne), `false` s'il est
 *          **abandonné** parce que la file a atteint son plafond. Un appelant
 *          qui a réservé quelque chose en base avant de mettre en file doit
 *          lire ce retour : sans quoi la réservation serait consommée sans
 *          qu'aucun message ne parte, et jamais rejouée.
 */
export function queueBotLog(connection: PoolConnection, entry: PendingBotLog): boolean {
  const queue = pending.ensure(connection);
  // Le dédoublonnage passe **avant** le plafond : une entrée déjà en file est
  // retenue, elle n'est pas perdue, et l'annoncer perdue ferait rendre une
  // réservation encore utile.
  if (queue.some((existing) => entryKey(existing) === entryKey(entry))) return true;
  if (queue.length >= MAX_PENDING_PER_TRANSACTION) return false;
  queue.push(entry);
  return true;
}

/**
 * Note que la transaction en cours vient de trancher une manche : ses
 * réservations d'alerte seront effacées après le commit.
 *
 * En mémoire et **synchrone** : rien à écrire ici, donc aucun verrou de plus sur
 * le chemin le plus chaud du moteur (`finalizeMatch`). L'effacement suit le
 * commit, sur le pool (`clearRefereeAlertsOnPool`).
 */
export function markMatchResolved(connection: PoolConnection, matchId: number): void {
  resolvedMatches.ensure(connection).add(matchId);
}

/**
 * Note que la transaction en cours vient de trancher une manche par « Valider
 * le résultat » : sa ligne « Match terminé » le mentionne, au lieu d'une ligne
 * 🛠️ à part qui relisait le match et partait dans un autre lot, dans un ordre
 * quelconque. En mémoire et synchrone, comme `markMatchResolved`.
 */
export function markResultValidatedByStaff(connection: PoolConnection, matchId: number): void {
  staffValidatedMatches.ensure(connection).add(matchId);
  // La manche tranchée a déjà sa ligne (`finalizeMatch`) ; sinon, elle l'obtient,
  // même file pleine : c'est la seule trace du geste au journal.
  const entry: PendingBotLog = { kind: "match_finished", matchId };
  if (!queueBotLog(connection, entry)) pending.peek(connection)?.push(entry);
}

/**
 * Note que la transaction en cours vient de clore une manche en double
 * forfait faute d'horaire avant sa date butoir (`./schedule-deadline`) : sa
 * ligne « Match terminé » le dit — la seule trace, sur Discord, d'un forfait
 * qu'aucun arbitre n'a prononcé. En mémoire et synchrone.
 */
export function markDeadlineForfeit(connection: PoolConnection, matchId: number): void {
  deadlineForfeitMatches.ensure(connection).add(matchId);
}

/**
 * Note que la transaction en cours vient de clore une manche par forfait d'une
 * engagée (ou des deux) pas prête à l'échéance du lancement : sa ligne « Match
 * terminé » en dit la raison. En mémoire et synchrone.
 */
export function markLaunchForfeit(connection: PoolConnection, matchId: number): void {
  launchForfeitMatches.ensure(connection).add(matchId);
}

/** Jette les lignes réservées : la transaction n'a pas abouti. */
export function discardBotLogs(connection: PoolConnection): void {
  pending.discard(connection);
  // Les avis aux engagées retirées suivent la même transaction.
  discardDepartedNotices(connection);
  discardAutoValidatedNotices(connection);
  // Comme les casters désinscrits d'office par l'entretien des lancements.
  discardCastChanges(connection);
  discardRefereeChanges(connection);
  discardProdChanges(connection);
  // Les manches notées tranchées ne l'ont pas été : leurs réservations gardent
  // tout leur objet, et le prochain entretien les retrouvera telles quelles.
  resolvedMatches.discard(connection);
  staffValidatedMatches.discard(connection);
  deadlineForfeitMatches.discard(connection);
  launchForfeitMatches.discard(connection);
  // Et toute autre file « après commit » (`./transaction-state`), branchée ici ou non.
  clearTransactionStates(connection);
}

/**
 * Tournoi d'une ligne : celui relu pour un résultat de match ou pour la
 * manche d'une alerte, sinon celui de l'entrée.
 */
function batchTournamentOf({ entry, tournamentId, refereeMatch }: ResolvedBotLog): number | null {
  return botLogTournamentId(
    tournamentId ?? refereeMatch?.tournamentId ?? ("tournamentId" in entry ? entry.tournamentId : null),
  );
}

/**
 * Range une ligne du journal dans le lot de son tournoi — jamais le lot
 * commun, pour qu'un « tournoi terminé » ne passe pas devant le résultat de
 * sa finale. Les catégories ont des lots (et des minuteurs) séparés, d'où
 * deux vidages : avant « Tournoi terminé », **tous** les lots du tournoi
 * partent (dans l'ordre de leur première ligne) — résultats, lancement,
 * forfait qui le clôt ; avant un résultat, le lot `tournament` part, pour
 * qu'un lancement qui attend son silence ne paraisse pas après les
 * résultats. Synchrone : les lots quittent l'attente sur-le-champ.
 */
function deliverLog(resolved: ResolvedBotLog): void {
  const { entry, message } = resolved;
  const batchTournamentId = batchTournamentOf(resolved);
  const category = BOT_EVENT_LOG_CATEGORIES[entry.kind];
  if (batchTournamentId !== null) {
    if (entry.kind === "tournament_finished") void flushBotLogBatch({ tournamentId: batchTournamentId });
    else if (category === "results") void flushBotLogBatch({ tournamentId: batchTournamentId, category: "tournament" });
  }
  sendBotLog(message, { tournamentId: batchTournamentId, category });
  // Le coup d'envoi est une ligne de journal pour le staff, et une
  // notification pour les joueurs engagés — la seule qui n'ait pas de
  // message privé Discord : elle naît au même point de passage unique.
  if (entry.kind === "tournament_started") {
    void notifyTournamentStart(entry.tournamentId).catch(() => undefined);
  }
}

/**
 * Avant une alerte du canal arbitre, qui s'écrit aussi au salon du journal :
 * les lignes du tournoi en attente partent d'abord, pour qu'un désaccord ne s'y
 * lise pas plusieurs minutes avant les lignes qui l'expliquent. Ne lève jamais.
 */
async function flushTournamentBeforeAlert(
  resolved: ResolvedBotLog,
  preFlushed: Map<number, Promise<void>>,
): Promise<void> {
  const tournamentId = batchTournamentOf(resolved);
  if (tournamentId === null) return;
  // Une seule attente par tournoi et par passage : les alertes suivantes du
  // même tournoi trouvent le vidage déjà fait (ou déjà borné) et ne paient pas
  // chacune la fenêtre de ALERT_FLUSH_WAIT_MS.
  let waited = preFlushed.get(tournamentId);
  if (!waited) {
    // Meilleur effort : l'alerte part même si le journal n'a pas suivi.
    const flushed = (async () => flushBotLogBatch({ tournamentId }))().catch(() => undefined);
    waited = waitAtMost(flushed, ALERT_FLUSH_WAIT_MS);
    preFlushed.set(tournamentId, waited);
  }
  await waited;
}

/**
 * Range les lignes de journal d'un passage **à son tour** (`previousTurn` : le
 * passage commité juste avant, attendu au plus BOT_LOG_ORDER_WAIT_MS depuis le
 * commit), puis rend le tour. Les alertes n'attendent pas
 * ce tour : l'appelant les envoie sans lui.
 */
async function deliverLogLinesInTurn(
  resolved: readonly ResolvedBotLog[],
  previousWait: Promise<void> | null,
  releaseTurn: () => void,
): Promise<void> {
  try {
    // `previousWait` court depuis le commit, en parallèle de la lecture des lignes.
    if (previousWait) await previousWait;
    for (const line of resolved) {
      if (line.channel !== "REFEREE") {
        try {
          deliverLog(line);
        } catch {
          // Meilleur effort : une ligne perdue n'emporte pas les suivantes.
        }
      }
    }
  } finally {
    releaseTurn();
  }
}

/**
 * Envoie les lignes réservées par la transaction qui vient d'aboutir.
 *
 * **Sans attendre** : la résolution des noms et l'appel au bot se poursuivent en
 * arrière-plan, pour ne pas ajouter au temps de réponse d'un report de score le
 * délai d'un bot lent. Ne lève jamais.
 *
 * À appeler juste après le commit ; `discardBotLogs` couvre le chemin d'échec.
 */
export function flushBotLogs(connection: PoolConnection): void {
  // Les avis aux engagées retirées par une correction partent avec le journal.
  flushDepartedNotices(connection);
  // Comme les avis de validation d'office d'un score (`./auto-validated-notices`).
  flushAutoValidatedNotices(connection);
  // Et les casters désinscrits d'office par l'entretien (`./cast-notices`).
  flushCastChanges(connection);
  flushRefereeChanges(connection);
  // Et la prod devenue joueuse du match (`./prod-notices`).
  flushProdChanges(connection);
  const validated = staffValidatedMatches.take(connection);
  const deadlineForfeits = deadlineForfeitMatches.take(connection);
  const launchForfeits = launchForfeitMatches.take(connection);
  const queue = (pending.take(connection) ?? []).map((entry) => {
    if (entry.kind !== "match_finished") return entry;
    let marked: PendingBotLog = entry;
    if (validated?.has(entry.matchId)) marked = { ...marked, staffValidated: true };
    if (deadlineForfeits?.has(entry.matchId)) marked = { ...marked, deadlineForfeit: true };
    if (launchForfeits?.has(entry.matchId)) marked = { ...marked, launchForfeit: true };
    return marked;
  });
  const settled = resolvedMatches.take(connection) ?? new Set<number>();
  // Chaque file a pris le sien : une file qui n'aurait pas été vidée ici ne
  // part pas avec une transaction suivante sur le même objet connexion
  // (`./transaction-state`).
  clearTransactionStates(connection);
  if (queue.length === 0 && settled.size === 0) return;
  // Le tour de ce passage, pris **au commit** (synchrone) : l'ordre des commits.
  // Un passage qui ne porte que des alertes n'a aucune ligne à ranger : il ne
  // prend pas de tour, et ne fait donc ni attendre ni attendre les autres.
  const hasLogLines = queue.some((entry) => entry.kind !== "score_report_stalled" && botEventChannel(entry.kind) !== "REFEREE");
  const previousTurn = logOrderState.__bgBotLogOrder ?? Promise.resolve();
  let releaseTurn: () => void = () => undefined;
  // Le plus souvent le tour précédent est déjà rendu : pas de minuteur pour rien.
  const previousWait =
    hasLogLines && !settledTurns.has(previousTurn) ? waitAtMost(previousTurn, BOT_LOG_ORDER_WAIT_MS) : null;
  if (hasLogLines) {
    const turn: Promise<void> = new Promise<void>((resolve) => {
      // Une lecture qui traîne ne retient pas les passages suivants : le tour est
      // rendu au bout de BOT_LOG_ORDER_WAIT_MS, ses lignes rejoignent leur lot
      // dès qu'elles sont résolues.
      const timer = setTimeout(() => releaseTurn(), BOT_LOG_ORDER_WAIT_MS);
      timer.unref?.();
      releaseTurn = () => {
        clearTimeout(timer);
        settledTurns.add(turn);
        resolve();
      };
    });
    logOrderState.__bgBotLogOrder = turn;
  }

  // Une manche dont le désaccord vient d'être annoncé n'a pas besoin de son
  // escalade dans la même seconde : le téléphone de l'arbitre sonne déjà, et
  // deux messages d'affilée ne diraient pas deux choses. La règle est posée
  // **ici**, sur la file entière, et non chez celui qui réserve : les deux
  // évènements peuvent arriver dans un ordre ou dans l'autre selon le passage
  // d'entretien qui les produit, et une garde posée à la réservation ne verrait
  // que l'un des deux ordres.
  //
  // L'escalade passe donc **en dernier**, et ne se tait que si le conflit de sa
  // manche a été *effectivement remis*. Se taire sur la seule présence du
  // conflit dans la file ne suffirait pas : si celui-ci n'était finalement pas
  // remis — bot qui bat de l'aile, manche réappariée entre-temps —, l'arbitre
  // n'aurait rien reçu du tout, et l'escalade aurait gardé une réservation qui
  // l'empêcherait de repartir un jour.
  const escalations = queue.filter((entry) => entry.kind === "score_report_stalled");
  const rest = queue.filter((entry) => entry.kind !== "score_report_stalled");
  // Les alertes se résolvent à part : elles n'attendent pas les lectures des
  // lignes du journal (jusqu'à une file entière de résultats).
  const restAlerts = rest.filter((entry) => botEventChannel(entry.kind) === "REFEREE");
  const restLines = rest.filter((entry) => botEventChannel(entry.kind) !== "REFEREE");

  void (async () => {
    // Ce qui a été **effectivement remis** aux arbitres, repéré par la clé de
    // l'entrée. Tout le reste — non remis, mais aussi non *résolu* : ligne
    // effacée entre-temps, engagé sans nom, erreur MySQL passagère — doit rendre
    // sa réservation, sans quoi elle serait consommée en silence et aucun
    // passage ultérieur ne réessaierait.
    const delivered = new Set<string>();
    /** Manches dont le désaccord vient d'être annoncé, et remis. */
    const announcedConflicts = new Set<number>();
    /** Vidages avant alerte déjà lancés par ce passage, par tournoi. */
    const preFlushed = new Map<number, Promise<void>>();
    /**
     * Matchs lus par ce vidage : l'escalade reprend la lecture de l'alerte de sa
     * manche au lieu d'une troisième, tant qu'elle est récente
     * ({@link MATCH_READ_REUSE_MS}).
     */
    const reads: MatchReads = new Map();

    /** Envoie une alerte déjà rédigée aux arbitres, et dit s'ils l'ont reçue. */
    async function deliver(resolved: ResolvedBotLog): Promise<void> {
      const { entry, channel, message, refereeMatch } = resolved;
      // Seules les alertes passent ici (les lignes de journal suivent le tour,
      // les escalades sont toutes du canal arbitre).
      if (channel !== "REFEREE") return;

      // Les alertes de ce chemin écrivent au bot sans passer par `sendBotLog`
      // (qui vide lui-même le lot de ses propres lignes d'alerte) : un seul
      // vidage, ici.
      await flushTournamentBeforeAlert(resolved, preFlushed);

      // Le coupe-circuit est respecté ici, contrairement au signalement d'un
      // problème : personne n'attend cette réponse, et un bot éteint ferait
      // sinon patienter chaque envoi de fond sur la fenêtre de 30 s que
      // demande la lecture des membres du rôle.
      //
      // « Remis » veut dire *le bot a accepté et posté*, pas *un arbitre a lu*.
      // Le point d'entrée écrit d'abord dans le canal de logs, puis démarche le
      // rôle : un bilan à `sent: 0` — rôle non configuré, messages privés
      // fermés — décrit une trace bel et bien posée, la seule qui soit durable.
      // Rejouer sur ce critère reposterait cette trace à chaque balayage, pour
      // toujours. Un `null` (bot injoignable, coupe-circuit ouvert) dit que
      // rien n'est parti sur Discord — mais si le push a joint au moins un
      // arbitre, l'alerte est remise aussi : rendre la réservation la ferait
      // repartir à chaque passage tant que le bot reste éteint, soit un push à
      // chaque arbitre toutes les quelques secondes pour un litige qui, la
      // saisie étant verrouillée (`docs/features/SCORE_DISPUTE_LOCK.md`), dure
      // jusqu'à l'arbitrage.
      let sent = false;
      try {
        const report = await notifyStaff({
          topic: "REFEREE_ALERT",
          discord: () =>
            pushRefereeAlert(message, "referee-alert", {
              honourCircuit: true,
              // Messages privés aux arbitres : bilingues, le bot ne connaît pas
              // leur compte du site (`BOT_DM_LANGUAGE.md`).
              dmMessage: staffAlertDm(
                message,
                refereeAlertPush(
                  message,
                  refereePushKey(entry),
                  "en",
                  refereeAlertKind(entry),
                  refereeMatch ?? null,
                  discordInline,
                ),
              ),
            }),
          push: (locale) =>
            refereeAlertPush(message, refereePushKey(entry), locale, refereeAlertKind(entry), refereeMatch ?? null),
        });
        sent = report.discord !== null || report.pushed > 0;
      } catch {
        sent = false;
      }
      if (!sent) return;
      delivered.add(entryKey(entry));
      if (entry.kind === "score_conflict") announcedConflicts.add(entry.matchId);
    }

    // Les lignes du journal rejoignent leur lot à leur tour (ordre des
    // commits), en arrière-plan ; les alertes partent sans attendre ce tour, et
    // passent devant les lectures de lignes qui attendent une place (`resolveSlot`).
    if (hasLogLines) {
      void resolveBotLogs(restLines, reads)
        .catch((): ResolvedBotLog[] => [])
        .then((lines) => deliverLogLinesInTurn(lines, previousWait, releaseTurn));
    }
    const resolvedAlerts = await resolveBotLogs(restAlerts, reads);

    /** Réservations des matchs sortis d'une alerte de manche pourtant remise. */
    const droppedClaims: number[] = [];
    for (const resolved of resolvedAlerts) {
      await deliver(resolved);
      if (delivered.has(entryKey(resolved.entry))) droppedClaims.push(...droppedClaimIds(resolved));
    }

    // Le téléphone de l'arbitre vient de sonner pour cette manche : un second
    // message dans la même seconde ne dirait pas une seconde chose. L'escalade est
    // écartée **avant** d'être relue et rédigée, et sa réservation est **gardée** —
    // la rendre ferait repartir l'escalade au balayage suivant, soit le doublon
    // qu'on vient d'éviter ; et si la manche est tranchée, `finalizeMatch`
    // l'effacera de toute façon.
    const pendingEscalations = escalations.filter((entry) => {
      if (!announcedConflicts.has(refereeAlertMatchId(entry))) return true;
      delivered.add(entryKey(entry));
      return false;
    });
    // Les remises qui précèdent ont pu durer (fenêtre du bot) : `loadMatch` ne reprend
    // que les lectures récentes, un match changé entre-temps est relu.
    for (const resolved of await resolveBotLogs(pendingEscalations, reads)) {
      await deliver(resolved);
    }

    // Rendre la réservation choisit le risque du doublon plutôt que celui du
    // silence, et c'est le bon sens du risque pour une alerte qui ne se répète
    // pas d'elle-même : il n'y a pas de palier suivant pour la rattraper.
    for (const entry of queue) {
      if (delivered.has(entryKey(entry))) continue;
      for (const claimId of refereeAlertClaimIds(entry)) await releaseRefereeAlertOnPool(claimId);
    }
    for (const claimId of droppedClaims) await releaseRefereeAlertOnPool(claimId);

    // La manche est tranchée : ses réservations n'ont plus d'objet, et un
    // désaccord qui renaîtrait après arbitrage doit pouvoir alerter de nouveau.
    // L'effacement se fait **après le commit**, sur le pool, et non dans la
    // transaction du moteur : `finalizeMatch` est le point de passage de tous
    // les matchs tranchés, et y poser un `DELETE` de plus ferait tenir un verrou
    // de plus sur son chemin le plus chaud — jusqu'à l'interblocage avec le
    // balayage qui, lui, réserve.
    //
    // La liste vient de `markMatchResolved`, jamais des entrées `match_finished`
    // de la file : celle-ci est plafonnée, et une manche tranchée par un
    // balayage chargé perdrait alors son ménage — donc sa clé `SCORE_CONFLICT`,
    // pour toujours. Elle n'est donc pas plafonnée non plus, d'où un effacement
    // **par lots** : un balayage qui tranche deux cents manches doit coûter
    // quelques requêtes, pas deux cents allers-retours au pool.
    await clearRefereeAlertsOnPool(settled);
  })().catch(() => undefined);
}

/**
 * Réservations portées par une entrée, aucune si elle n'en a pas — évènement
 * de journal, ou alerte mise en file sans passer par `queueRefereeAlert` ;
 * plusieurs pour l'alerte d'une manche (une par match listé).
 */
function refereeAlertClaimIds(entry: PendingBotLog): number[] {
  switch (entry.kind) {
    case "match_no_referee":
      if (entry.roundClaimIds) return entry.roundClaimIds;
      return entry.claimId === undefined ? [] : [entry.claimId];
    case "score_conflict":
    case "score_report_stalled":
      return entry.claimId === undefined ? [] : [entry.claimId];
    default:
      return [];
  }
}

/** Réservations des matchs qu'une alerte de manche a dû taire (`droppedMatchIds`). */
function droppedClaimIds(resolved: ResolvedBotLog): number[] {
  const { entry, droppedMatchIds } = resolved;
  if (entry.kind !== "match_no_referee" || !droppedMatchIds?.length || !entry.roundMatchIds || !entry.roundClaimIds) {
    return [];
  }
  const claims = entry.roundClaimIds;
  return entry.roundMatchIds.flatMap((matchId, index) =>
    droppedMatchIds.includes(matchId) && claims[index] !== undefined ? [claims[index]] : [],
  );
}

/**
 * Manche d'une entrée qui réserve une alerte.
 *
 * Les deux natures concernées portent un `matchId` ; le `switch` est là pour
 * que TypeScript le sache, pas pour trancher quoi que ce soit.
 */
/**
 * Étiquette push d'une alerte d'arbitrage : sa nature et sa manche quand elle
 * en a une. Stable d'un envoi à l'autre (la réservation, `claimId`, n'y entre
 * pas) — une alerte renvoyée après un échec du bot remplace la précédente sans
 * resonner — et **totale** : une nature d'alerte sans manche ajoutée demain ne
 * doit pas faire échouer son propre envoi.
 */
function refereePushKey(entry: PendingBotLog): string {
  if (entry.kind === "match_no_referee" && entry.roundMatchIds) return `${entry.kind}-round-${entry.matchId}`;
  return "matchId" in entry ? `${entry.kind}-${entry.matchId}` : entry.kind;
}

/** Nature d'une alerte d'arbitrage, pour la rédiger hors du français du journal (lot 9-3). */
function refereeAlertKind(entry: PendingBotLog): RefereeAlertKind {
  if (entry.kind === "match_no_referee" && entry.roundMatchIds) return "match_no_referee_round";
  return entry.kind === "score_conflict" || entry.kind === "score_report_stalled" || entry.kind === "match_no_referee"
    ? entry.kind
    : "other";
}

function refereeAlertMatchId(entry: PendingBotLog): number {
  switch (entry.kind) {
    case "score_conflict":
    case "score_report_stalled":
    case "match_no_referee":
      return entry.matchId;
    default:
      throw new Error("NO_MATCH_ID");
  }
}

/**
 * Une manche a-t-elle **déjà** une réservation sous cette clé ?
 *
 * Lecture cohérente, sans verrou — et c'est tout l'intérêt : le constat qui
 * produit l'escalade se refait à *chaque* entretien, donc à chaque
 * reconstruction d'instantané tant que la manche est bloquée. Réserver de
 * nouveau y serait sans effet (la clé unique le rejette), mais chaque
 * `INSERT IGNORE` prend une intention de verrou sur l'index et consomme un
 * `AUTO_INCREMENT`, dans la transaction du moteur. Un `SELECT` ne fait ni l'un
 * ni l'autre.
 *
 * Ce n'est **pas** la garantie d'unicité : deux transactions simultanées peuvent
 * toutes deux ne rien voir. C'est l'index unique qui tranche cette course, comme
 * avant — cette lecture n'écarte que le cas nominal, celui qui se répète.
 */
async function refereeAlertExists(
  connection: PoolConnection,
  matchId: number,
  alertKey: string,
): Promise<boolean> {
  const [rows] = await connection.execute<RowDataPacket[]>(
    `SELECT 1 FROM bg_referee_alerts WHERE match_id = ? AND alert_key = ? LIMIT 1`,
    [matchId, alertKey],
  );
  return rows.length > 0;
}

/**
 * Réserve une alerte arbitre pour une manche, **dans la transaction en cours**.
 *
 * Certaines alertes ne naissent pas d'une écriture mais d'un constat répété à
 * chaque passage d'entretien — « ce report a dépassé son délai et personne n'a
 * tranché ». Sans marque, l'arbitre recevrait le même message à chaque lecture
 * de la page. La ligne `bg_referee_alerts (match_id, alert_key)` porte donc une
 * clé unique, et seule l'insertion qui gagne réserve l'envoi.
 *
 * Elle est écrite sur la **connexion de la transaction**, et non sur le pool :
 * la réservation et l'évènement sont ainsi validés ou annulés ensemble — un
 * rollback ne consomme pas l'alerte, contrairement aux rappels de match, dont
 * la réservation précède un envoi hors transaction.
 *
 * La table suit la manche (`ON DELETE CASCADE`) : un plateau régénéré —
 * réappariement d'une ronde suisse, correction de score au Tournoi annuel — efface ses
 * matchs, donc ses réservations.
 *
 * @returns L'identifiant de la ligne réservée (c'est à nous d'alerter), ou
 *          `null` si un autre passage l'a prise. L'identifiant, et non un
 *          booléen : c'est **cette ligne-là** qu'il faudra rendre si l'alerte
 *          ne part pas, et pas celle qu'un autre balayage aura posée depuis.
 */
export async function claimRefereeAlert(
  connection: PoolConnection,
  matchId: number,
  alertKey: string,
): Promise<number | null> {
  const [result] = await connection.execute(
    `INSERT IGNORE INTO bg_referee_alerts (match_id, alert_key) VALUES (?, ?)`,
    [matchId, alertKey],
  );
  const written = result as { affectedRows?: number; insertId?: number };
  return written.affectedRows === 1 ? Number(written.insertId) : null;
}

/**
 * Rend une réservation d'alerte **dans la transaction en cours**.
 *
 * Le pendant de `claimRefereeAlert`, pour le cas où la mise en file échoue
 * après coup : la réservation et son abandon sont alors validés ou annulés
 * ensemble, et le prochain balayage retrouve la manche vierge.
 */
export async function releaseRefereeAlert(
  connection: PoolConnection,
  claimId: number,
): Promise<void> {
  await connection.execute(RELEASE_ALERT_SQL, [claimId]);
}

/**
 * Efface, **après le commit**, les réservations d'une manche tranchée.
 *
 * C'est ce qui rend la réservation du conflit temporaire plutôt que définitive :
 * un désaccord qui renaît après un arbitrage — correction de score sur une
 * archive — doit pouvoir alerter à nouveau. Sans cet effacement, « une alerte
 * par manche » vaudrait pour la vie du plateau.
 *
 * Sur le pool, jamais dans la transaction du moteur : `finalizeMatch` est le
 * point de passage de **tous** les matchs tranchés, et y poser un `DELETE` de
 * plus ferait tenir un verrou de plus jusqu'au commit, sur son chemin le plus
 * chaud — jusqu'à l'interblocage avec le balayage qui, lui, réserve. Meilleur
 * effort : au pire, la manche garde des réservations sans objet.
 *
 * Par **lots**, parce que rien ne borne le nombre de manches qu'une transaction
 * peut trancher : `syncVisibleTournaments` en ouvre une seule pour tous les
 * tournois non terminés, et une manche tranchée n'a le plus souvent aucune
 * réservation à effacer. Une requête par manche ferait payer au pool le prix
 * d'un ménage qui, en régime normal, ne trouve rien.
 */
const CLEAR_ALERTS_CHUNK = 200;

async function clearRefereeAlertsOnPool(matchIds: ReadonlySet<number>): Promise<void> {
  if (matchIds.size === 0) return;
  for (const chunk of chunkIds([...matchIds], CLEAR_ALERTS_CHUNK)) {
    await afterFlushSlot(async () => {
      try {
        const db = await getDatabase();
        await db.execute(`DELETE FROM bg_referee_alerts WHERE match_id IN (${sqlPlaceholders(chunk.length)})`, chunk);
      } catch {
        // Meilleur effort.
      }
    });
  }
}

/**
 * Retire de la file les alertes d'une manche que la transaction vient de
 * trancher.
 *
 * Les deux évènements peuvent naître du même appel : `reportMatchScore` ouvre
 * par `syncTournamentState`, dont l'entretien peut réserver une escalade sur la
 * manche M, puis le report reçu clôt M s'il concorde avec celui de l'adversaire.
 * Sans ce retrait, le commit annoncerait aux arbitres qu'une rencontre
 * `COMPLETED` « n'est toujours pas tranchée ».
 *
 * En mémoire seulement, et **synchrone** : la file vit sur la connexion, c'est
 * elle qui décide de ce qui part, et la nettoyer ne doit rien coûter au moteur.
 * L'effacement en base suit le commit (`clearRefereeAlertsOnPool`).
 */
export function dropQueuedRefereeAlerts(connection: PoolConnection, matchId: number): void {
  const queue = pending.peek(connection);
  if (!queue) return;
  const kept = queue.filter(
    (entry) =>
      !(
        (entry.kind === "score_conflict" || entry.kind === "score_report_stalled") &&
        entry.matchId === matchId
      ),
  );
  if (kept.length !== queue.length) queue.splice(0, queue.length, ...kept);
}

/**
 * Réserve une alerte arbitre sans jamais faire échouer la transaction qui
 * l'appelle.
 *
 * Une notification est au meilleur effort de bout en bout, et le moteur ne doit
 * pas rendre un 500 sur un report de score parce qu'un `INSERT` d'alerte a
 * heurté un verrou — ou parce que la table manque, la migration de
 * `database/schema/notifications.ts` avalant ses erreurs. En cas d'échec on renonce à alerter, ce
 * qui est exactement l'état d'avant cette fonctionnalité.
 *
 * @returns `true` si la réservation est acquise **et** l'entrée mise en file.
 */
export async function queueRefereeAlert(
  connection: PoolConnection,
  entry: RefereeAlertEntry,
): Promise<boolean> {
  const alertKey = refereeAlertKey(entry);
  // Le type d'entrée le garantit ; la lecture ne coûte rien et évite un `!`.
  if (alertKey === null) return queueBotLog(connection, entry);

  // Réserver ce qu'on sait ne pas pouvoir envoyer, puis rendre la réservation,
  // ferait tourner une pompe d'`INSERT`/`DELETE` pendant toute la panne — le
  // constat qui produit l'escalade se refait à chaque lecture de la page. Le
  // coupe-circuit se referme au bout de sa temporisation, et le balayage suivant
  // réservera pour de bon.
  if (isBotCircuitOpen()) return false;

  let claimId: number | null;
  try {
    // Le cas nominal d'une manche bloquée est celui du *retour* : la réservation
    // est déjà posée, et le sera jusqu'à l'arbitrage. On le règle par une
    // lecture, pas par une écriture rejetée.
    if (await refereeAlertExists(connection, entry.matchId, alertKey)) return false;
    claimId = await claimRefereeAlert(connection, entry.matchId, alertKey);
  } catch (error) {
    // Un interblocage n'est pas une écriture manquée : InnoDB vient d'annuler
    // la **transaction entière** de l'appelant. L'avaler laisserait le moteur
    // poursuivre — propager une qualifiée, commiter — sur une transaction
    // défaite, et rendre un 200 pour un report de score qui n'existe plus.
    if (await isTransactionAbortedOn(connection, error)) throw error;

    // Tout le reste laisse la transaction debout : la réservation est seulement
    // inaccessible — table absente, verrou dépassé. Le conflit part quand même,
    // **sans marque** : c'est une alerte par report, donc une par action d'un
    // joueur, comme avant que ce canal n'existe. Une escalade, elle, se tait :
    // née d'un constat refait à chaque entretien, elle partirait en boucle.
    return entry.kind === "score_conflict" ? queueBotLog(connection, entry) : false;
  }
  if (claimId === null) return false;

  // La file est plafonnée : un balayage chargé peut abandonner l'entrée. La
  // réservation serait alors consommée sans qu'aucune alerte ne parte, et aucun
  // passage ultérieur ne réessaierait — on la rend.
  if (queueBotLog(connection, { ...entry, claimId })) return true;
  try {
    await releaseRefereeAlert(connection, claimId);
  } catch {
    // Meilleur effort : au pire, cette manche n'aura pas son alerte.
  }
  return false;
}

/**
 * Réserve et met en file **une** alerte pour des matchs sans horaire d'une même
 * manche, entrés en lancement sans arbitre ni autogestion (`MATCH_REFEREE.md`
 * § Avertissement).
 *
 * Chaque match garde **sa** réservation, sous la même clé qu'un match planifié
 * (`NO_REFEREE:<appariement>`, sur sa propre ligne, déjà verrouillée par
 * l'entretien) : un match déjà signalé n'est jamais relisté, un match de la
 * manche entré en lancement plus tard part dans une alerte de suite qui ne
 * liste que lui, un réappariement alerte de nouveau, et la clôture d'un match
 * (`clearRefereeAlertsOnPool`) n'efface que la sienne. Seuls les matchs
 * réservés **ici** sont listés.
 *
 * Même contrat que `queueRefereeAlert` : un interblocage remonte, toute autre
 * erreur de réservation arrête la liste à ce qui est déjà réservé (le reste
 * est retenté au passage suivant), et une file pleine rend les réservations.
 *
 * @returns `true` si l'alerte est mise en file.
 */
export async function queueRoundNoRefereeAlert(
  connection: PoolConnection,
  matches: readonly { matchId: number; pairing: string }[],
): Promise<boolean> {
  if (matches.length === 0 || isBotCircuitOpen()) return false;
  const claimed = await claimRoundAlerts(connection, matches);
  const first = claimed[0];
  if (!first) return false;
  const roundClaimIds = claimed.map((match) => match.claimId);
  // Un seul match réservé (alerte de suite, ou manche d'un seul match) : son
  // texte et son étiquette push sont ceux d'un match, pas d'une manche.
  const entry: PendingBotLog =
    claimed.length === 1
      ? { kind: "match_no_referee", matchId: first.matchId, pairing: first.pairing, claimId: first.claimId }
      : {
          kind: "match_no_referee",
          matchId: first.matchId,
          pairing: first.pairing,
          roundMatchIds: claimed.map((match) => match.matchId),
          roundClaimIds,
        };
  if (queueBotLog(connection, entry)) return true;
  await releaseRoundClaims(connection, roundClaimIds);
  return false;
}

/**
 * Réserve l'alerte de chaque match, dans l'ordre : un match déjà alerté est
 * sauté, une erreur arrête la liste à ce qui est réservé, un interblocage remonte.
 */
async function claimRoundAlerts(
  connection: PoolConnection,
  matches: readonly { matchId: number; pairing: string }[],
): Promise<{ matchId: number; pairing: string; claimId: number }[]> {
  const claimed: { matchId: number; pairing: string; claimId: number }[] = [];
  for (const match of matches) {
    const alertKey = noRefereeAlertKey(match.pairing);
    try {
      if (await refereeAlertExists(connection, match.matchId, alertKey)) continue;
      const claimId = await claimRefereeAlert(connection, match.matchId, alertKey);
      if (claimId !== null) claimed.push({ ...match, claimId });
    } catch (error) {
      if (await isTransactionAbortedOn(connection, error)) throw error;
      break;
    }
  }
  return claimed;
}

/**
 * File pleine : chaque réservation est rendue, une erreur sur l'une n'empêche
 * pas les suivantes ; un interblocage, lui, remonte (la transaction de
 * l'appelant est défaite).
 */
async function releaseRoundClaims(connection: PoolConnection, claimIds: readonly number[]): Promise<void> {
  for (const claimId of claimIds) {
    try {
      await releaseRefereeAlert(connection, claimId);
    } catch (error) {
      if (await isTransactionAbortedOn(connection, error)) throw error;
      // Meilleur effort : au pire, ce match n'aura pas son alerte.
    }
  }
}

/**
 * Rend une réservation d'alerte **après le commit**, sur le pool.
 *
 * C'est le chemin de `flushBotLogs` : la transaction est close depuis longtemps
 * quand on apprend que le bot n'a rien reçu. Meilleur effort, comme tout ce
 * chemin — une réservation qu'on n'arrive pas à rendre laisse simplement la
 * manche sans escalade, ce qui est l'état d'avant.
 */
async function releaseRefereeAlertOnPool(claimId: number): Promise<void> {
  await afterFlushSlot(async () => {
    try {
      const db = await getDatabase();
      await db.execute(RELEASE_ALERT_SQL, [claimId]);
    } catch {
      // Meilleur effort.
    }
  });
}

/**
 * Écritures d'après remise (réservations rendues, réservations des manches tranchées
 * effacées) en même temps, au plus, pour **tout le module** : chaque vidage en fait une à
 * la fois, mais les vidages qui se chevauchent (une base lente, un commit après l'autre)
 * en feraient autant que de vidages. Avec les lectures de résolution
 * ({@link BOT_LOG_RESOLVE_UNSETTLED_MAX} × {@link ROUND_ALERT_READ_CONCURRENCY}), au plus
 * 17 des 25 connexions du pool vont au journal du bot.
 */
export const BOT_LOG_AFTER_FLUSH_SLOTS = 2;

/** Borne partagée de {@link BOT_LOG_AFTER_FLUSH_SLOTS}. */
const afterFlushSlot = createLimiter(BOT_LOG_AFTER_FLUSH_SLOTS);

/**
 * Entrées résolues en même temps par **un** appel de `resolveBotLogs` : assez pour
 * ne plus enchaîner les allers-retours, assez peu pour laisser des connexions au
 * pool pendant un balayage.
 */
export const BOT_LOG_RESOLVE_CONCURRENCY = 4;

/**
 * Matchs relus en même temps par une alerte de manche (`resolveRoundNoRefereeLog`) :
 * la plus gourmande des résolutions, aucune autre ne tient plus de lectures à la fois.
 */
export const ROUND_ALERT_READ_CONCURRENCY = 3;

/**
 * Résolutions en cours en même temps pour **tout le module** — tous vidages et tous
 * passages confondus (chaque commit lance le sien, lignes et alertes tournent
 * ensemble). Chacune tient au plus {@link ROUND_ALERT_READ_CONCURRENCY} lectures,
 * et les résolutions abandonnées au délai mais encore en cours sont comptées en plus
 * ({@link BOT_LOG_RESOLVE_INFLIGHT_MAX}), et celles qu'un abandon a oubliées aussi, jusqu'à
 * leur retour ({@link BOT_LOG_RESOLVE_UNSETTLED_MAX}) : 5 × 3 = 15 connexions au pire pour
 * les **lectures de résolution**, plus {@link BOT_LOG_AFTER_FLUSH_SLOTS} pour les écritures
 * d'après remise (réservations rendues ou effacées) : au moins huit des 25 du pool restent
 * aux requêtes des joueurs quand la base ralentit, quel que soit le nombre de vidages qui
 * se chevauchent — `bot-logs.test.ts` le vérifie sur les constantes.
 */
export const BOT_LOG_RESOLVE_SLOTS = 3;

/**
 * Résolutions **en cours** en même temps, au plus, y compris celles que le délai
 * ({@link BOT_LOG_RESOLVE_TIMEOUT_MS}) a abandonnées sans que leur requête soit revenue :
 * elles rendent leur place du limiteur mais continuent de tenir leurs connexions.
 * Passé ce nombre, toute résolution est refusée sans rien lire (ligne ignorée,
 * réservation d'alerte rendue et rejouée au balayage suivant) — une base figée ne
 * reçoit pas de nouvelles requêtes toutes les 30 s.
 */
export const BOT_LOG_RESOLVE_INFLIGHT_MAX = BOT_LOG_RESOLVE_SLOTS + 1;

/**
 * Résolutions dont la requête n'est pas revenue, au plus, **oubliées comprises**
 * ({@link BOT_LOG_RESOLVE_ABANDON_MS}) : une résolution oubliée rend sa place parmi
 * {@link BOT_LOG_RESOLVE_INFLIGHT_MAX} mais tient encore sa connexion, elle compte ici
 * jusqu'à son vrai retour (une connexion morte lève une erreur en une douzaine de minutes
 * au plus, sondes TCP du pool `DB_KEEPALIVE_INITIAL_DELAY_MS`, et la place revient). Un
 * abandon ne fait donc jamais dépasser la part du pool réservée aux résolutions ; en
 * retour, cinq résolutions bloquées arrêtent journal et alertes jusqu'au retour de l'une
 * d'elles (refus journalisés). Le plafond compte des résolutions, pas des connexions :
 * plusieurs résolutions qui attendent une même lecture partagée ({@link MatchReads}) y
 * comptent chacune — plus tôt atteint, jamais dépassé.
 */
export const BOT_LOG_RESOLVE_UNSETTLED_MAX = BOT_LOG_RESOLVE_INFLIGHT_MAX + 1;

/**
 * Lignes de journal en attente d'une place, au plus : au-delà, une ligne de plus est
 * ignorée (meilleur effort, comme une résolution qui échoue) plutôt que de garder
 * sans fin ses fermetures en mémoire pendant une panne. Les alertes ne sont jamais refusées.
 */
export const BOT_LOG_RESOLVE_QUEUE_MAX = 200;

/**
 * Borne partagée de {@link BOT_LOG_RESOLVE_SLOTS}. Les alertes et escalades (canal
 * arbitre) passent devant les lignes de journal qui attendent : le téléphone de
 * l'arbitre ne sonne pas après tout l'arriéré du journal (sans l'affamer : le
 * limiteur sert une ligne après quelques alertes de suite).
 */
const resolveSlot = createLimiter(BOT_LOG_RESOLVE_SLOTS, BOT_LOG_RESOLVE_QUEUE_MAX);

/**
 * Durée au-delà de laquelle une résolution abandonnée dont la requête n'est toujours pas
 * revenue cesse d'être comptée ({@link BOT_LOG_RESOLVE_INFLIGHT_MAX}), compté à partir du
 * délai de la résolution : une requête lente ne tient pas une des places comptées
 * au-delà, dans la limite de {@link BOT_LOG_RESOLVE_UNSETTLED_MAX} (qu'elle continue
 * d'occuper jusqu'à son retour). Bien au-delà du délai d'une résolution, et l'oubli est
 * journalisé.
 */
export const BOT_LOG_RESOLVE_ABANDON_MS = 5 * 60_000;

/** Délai entre deux lignes de journal « résolution refusée » (une panne ne remplit pas pm2). */
const SHED_LOG_COOLDOWN_MS = 60_000;

/** Journal « résolution refusée » d'un compte : une ligne par minute au plus, le reste compté. */
type ShedLog = { pending: number; lastAt: number; timer?: ReturnType<typeof setTimeout> };

/** Écrit le compte des refus en attente, s'il y en a. */
function writeShedLine(log: ShedLog, now: number): void {
  if (log.pending === 0) return;
  console.error(`[bot-logs] BOT_LOG_RESOLUTION_SHED (${log.pending})`);
  log.pending = 0;
  log.lastAt = now;
}

/**
 * Journal des résolutions refusées faute de place, propre à un compte (passé à
 * `createInFlightGate` comme `onShed`) : une ligne au journal par minute, au plus, avec
 * le compte ; les refus tus pendant la minute sont écrits à sa fin, jamais perdus.
 *
 * @returns La fonction à appeler à chaque refus.
 */
function createShedLogger(): () => void {
  const log: ShedLog = { pending: 0, lastAt: Number.NEGATIVE_INFINITY };
  return () => {
    log.pending += 1;
    const now = Date.now();
    const wait = log.lastAt + SHED_LOG_COOLDOWN_MS - now;
    if (wait <= 0) {
      writeShedLine(log, now);
      return;
    }
    if (log.timer !== undefined) return;
    log.timer = setTimeout(() => {
      log.timer = undefined;
      writeShedLine(log, Date.now());
    }, wait);
    if (typeof log.timer === "object" && log.timer !== null && "unref" in log.timer) log.timer.unref();
  };
}

/**
 * Crée un compte de résolutions en cours, aux bornes du module : {@link resolveBotLogs}
 * prend celui du module, un test le sien.
 *
 * @param onForgotten Appelé quand une résolution est oubliée (journal).
 * @returns Un compte vide.
 */
export function createResolveGate(onForgotten: () => void = () => undefined): InFlightGate {
  return createInFlightGate(
    BOT_LOG_RESOLVE_INFLIGHT_MAX,
    BOT_LOG_RESOLVE_ABANDON_MS,
    onForgotten,
    BOT_LOG_RESOLVE_UNSETTLED_MAX,
    createShedLogger(),
  );
}

/**
 * Compte des résolutions commencées dont la requête n'est pas revenue (abandonnées au
 * délai ou non, oubliées comprises), pour tout le module.
 */
const resolveGate = createResolveGate(() => {
  console.error("[bot-logs] BOT_LOG_RESOLUTION_FORGOTTEN");
});

/**
 * Durée au-delà de laquelle une résolution rend sa place ({@link withDeadline}) : une
 * requête qui ne revient jamais (connexion morte) ne bloque pas, à elle seule, une place du
 * journal et toutes les alertes du site jusqu'à son redémarrage. Une résolution
 * normale prend quelques millisecondes. Son résultat tardif est perdu : pour une
 * alerte, la réservation est rendue comme pour toute alerte non remise et le
 * balayage suivant la rejoue (rien n'est perdu) ; pour une ligne de journal, c'est
 * le meilleur effort d'une résolution qui échoue.
 */
export const BOT_LOG_RESOLVE_TIMEOUT_MS = 30_000;

/**
 * Âge au-delà duquel une lecture d'un vidage n'est plus reprise par l'escalade :
 * les remises d'alertes qui la précèdent peuvent attendre le bot ~30 s, un match
 * changé (réapparié, supprimé, renommé) entre-temps doit être relu.
 */
export const MATCH_READ_REUSE_MS = 5_000;

/**
 * Lecture d'un match gardée par un vidage, avec l'instant où elle a commencé. Si elle
 * échoue, la reprise ({@link loadMatch}) est faite **une fois** et partagée entre tous
 * les attentifs, pas une par attentif sur une base déjà en peine.
 */
export type MatchRead = {
  startedAt: number;
  reading: Promise<MatchLogRow | null>;
  retry?: Promise<MatchLogRow | null>;
};

/**
 * Matchs déjà lus pendant un vidage (`flushBotLogs`), par identifiant : l'escalade
 * reprend la lecture faite pour l'alerte de la même manche au lieu de la refaire,
 * si elle est récente ({@link MATCH_READ_REUSE_MS}, vérifié par `loadMatch`). Propre à un vidage — jamais gardé d'un
 * vidage à l'autre.
 */
export type MatchReads = Map<number, MatchRead>;

/**
 * Traduit des entrées en lignes de journal, en relisant la base.
 *
 * Exporté pour les tests : c'est là que vit tout ce qui peut se tromper de nom,
 * d'effectif ou de championne. Une entrée qui ne se résout pas (match effacé
 * entre-temps, bye, engagé sans nom) est **silencieusement ignorée** — un
 * journal manquant vaut mieux qu'un journal faux, et rien ici ne justifie de
 * remonter une erreur.
 *
 * Quelques entrées à la fois ({@link BOT_LOG_RESOLVE_CONCURRENCY}), pas une par
 * une : un balayage qui clôt ~200 matchs ne fait plus ~200 allers-retours en
 * file. Chaque résultat garde la place de son entrée, l'ordre des lignes reste
 * celui des commits.
 *
 * @param entries Entrées à traduire.
 * @param reads Matchs déjà lus pendant ce vidage, partagés entre ses passages.
 * @param gate Compte des résolutions en cours (celui du module ; un compte propre en test).
 */
export async function resolveBotLogs(
  entries: readonly PendingBotLog[],
  reads: MatchReads = new Map(),
  gate: InFlightGate = resolveGate,
): Promise<ResolvedBotLog[]> {
  const slots = await mapInBatches(entries, BOT_LOG_RESOLVE_CONCURRENCY, async (entry): Promise<ResolvedBotLog | null> => {
    try {
      const resolved = await resolveSlot(
        () => resolveWithinDeadline(entry, reads, gate),
        botEventChannel(entry.kind) === "REFEREE",
      );
      const line = typeof resolved === "string" ? { message: resolved } : resolved;
      return line?.message ? { entry, channel: botEventChannel(entry.kind), ...line } : null;
    } catch {
      // Meilleur effort : une ligne perdue n'emporte pas les suivantes.
      return null;
    }
  });
  return slots.filter((line): line is ResolvedBotLog => line !== null);
}

/**
 * Une résolution, bornée à {@link BOT_LOG_RESOLVE_TIMEOUT_MS}. Au délai, son signal
 * est levé (une alerte de manche ne lance plus de lecture) ; si sa requête court
 * encore, elle reste comptée en cours ({@link BOT_LOG_RESOLVE_INFLIGHT_MAX}) jusqu'à son
 * retour, ou au plus {@link BOT_LOG_RESOLVE_ABANDON_MS} après le délai ; oubliée, elle
 * compte encore dans {@link BOT_LOG_RESOLVE_UNSETTLED_MAX} jusqu'à son retour. L'horloge
 * d'abandon n'est lancée qu'au délai : une résolution normale ne pose qu'un minuteur.
 * Une résolution refusée faute de place est journalisée (code seul, une ligne par minute au plus).
 */
function resolveWithinDeadline(
  entry: PendingBotLog,
  reads: MatchReads,
  gate: InFlightGate,
): Promise<string | ResolvedRefereeLine | ResolvedMatchLine | null> {
  // Un refus est journalisé par le compte lui-même (`onShed`).
  const ticket = gate.tryEnter();
  if (!ticket) return Promise.resolve(null);
  const leave = (): void => ticket.leave();
  const running = withDeadline((signal) => {
    const work = resolveOne(entry, reads, signal);
    work.then(leave, leave);
    return work;
  }, BOT_LOG_RESOLVE_TIMEOUT_MS);
  running.catch((error: unknown) => {
    if (error instanceof DeadlineError) ticket.expire();
  });
  return running;
}

type TournamentLogRow = RowDataPacket & {
  id: number;
  name: string;
  format: string;
  game: string;
  max_teams: number;
  participant_type: string | null;
  start_at: Date | string | null;
  organizer_id: number | null;
  organizer_pseudo: string | null;
  registered_teams: number;
  champion_name: string | null;
};

/**
 * Tout ce qu'une ligne de journal peut avoir à dire d'un tournoi, en une
 * lecture : son identité, son effectif, et sa championne s'il en a une.
 */
async function loadTournament(tournamentId: number): Promise<TournamentLogRow | null> {
  const db = await getDatabase();
  const [rows] = await db.execute<TournamentLogRow[]>(
    `SELECT
        t.id,
        t.name,
        t.format,
        t.game,
        t.max_teams,
        t.participant_type,
        t.start_at,
        u.id AS organizer_id,
        u.pseudo AS organizer_pseudo,
        (SELECT COUNT(*) FROM bg_tournament_registrations r WHERE r.tournament_id = t.id)
          AS registered_teams,
        (SELECT c.name
           FROM bg_tournament_registrations w
           JOIN bg_teams c ON c.id = w.team_id
          WHERE w.tournament_id = t.id AND w.final_rank = 1
          LIMIT 1) AS champion_name
       FROM bg_tournaments t
       LEFT JOIN bg_users u ON u.id = t.organizer_user_id
      WHERE t.id = ?
      LIMIT 1`,
    [tournamentId],
  );
  return rows[0] ?? null;
}

/**
 * Un engagé tel que le journal le reçoit : son nom, et le type de son tournoi —
 * qui décide s'il peut partir sur Discord (`lib/shared/log-privacy.ts`).
 */
function logEntrant(name: string, tournament: TournamentLogRow): LogEntrant {
  return { name, participantType: toParticipantType(tournament.participant_type) };
}

async function loadEntrantName(teamId: number): Promise<string | null> {
  const db = await getDatabase();
  const [rows] = await db.execute<(RowDataPacket & { name: string })[]>(
    `SELECT name FROM bg_teams WHERE id = ? LIMIT 1`,
    [teamId],
  );
  return rows[0]?.name ?? null;
}

/** Ligne d'un match relu pour le journal (exportée pour les tests). */
export type MatchLogRow = SubjectRow & {
  team1_score: number | null;
  team2_score: number | null;
  forfeit_team_id: number | null;
  double_forfeit: number | null;
  is_bye: number | null;
  status?: string | null;
  referee_user_id?: number | null;
  self_managed?: number | null;
  /**
   * Format Duel / Arcade : points des cartes retenues (« 5-3,2-5 »), lus
   * seulement quand le format est allumé (`docs/features/DUEL_ARCADE.md`).
   */
  final_map_points?: string | null;
};

/**
 * Relit un match, une seule fois par vidage (`reads`) : une lecture en échec n'est
 * pas gardée, la suivante réessaie. Une lecture reprise qui échoue est refaite une
 * fois pour tous ceux qui l'attendaient déjà (`retry`), pas une fois par attentif.
 */
function loadMatch(matchId: number, reads: MatchReads): Promise<MatchLogRow | null> {
  const known = reads.get(matchId);
  // Une lecture de plus de {@link MATCH_READ_REUSE_MS} (partie tard, ou restée en attente
  // d'une place) n'est pas reprise : le match a pu être réapparié ou renommé depuis.
  if (known && Date.now() - known.startedAt <= MATCH_READ_REUSE_MS) {
    // Reprise partagée : une seule relecture pour tous ceux qui attendaient la même lecture.
    return known.reading.catch(() => (known.retry ??= readMatch(matchId)));
  }
  const reading = readMatch(matchId);
  const read: MatchRead = { startedAt: Date.now(), reading };
  reads.set(matchId, read);
  reading.catch(() => {
    if (reads.get(matchId) === read) reads.delete(matchId);
  });
  return reading;
}

async function readMatch(matchId: number): Promise<MatchLogRow | null> {
  const db = await getDatabase();
  const [rows] = await db.execute<MatchLogRow[]>(
    `SELECT
        ${MATCH_LOG_COLUMNS_SQL},
        m.team1_score,
        m.team2_score,
        m.forfeit_team_id,
        m.double_forfeit,
        m.is_bye,
        m.status,
        m.referee_user_id,
        m.self_managed,
        CASE WHEN tr.map_point_target IS NULL THEN NULL ELSE (
          SELECT GROUP_CONCAT(CONCAT(mm.team1_score, '-', mm.team2_score) ORDER BY mm.map_number SEPARATOR ',')
            FROM bg_match_maps mm
           WHERE mm.match_id = m.id AND mm.source = 'FINAL'
        ) END AS final_map_points
       ${MATCH_LOG_FROM_SQL}`,
    [matchId],
  );
  return rows[0] ?? null;
}

/**
 * Ce qu'une alerte arbitre a besoin de savoir d'une rencontre bloquée.
 *
 * Une manche dont un adversaire manque n'a pas d'alerte à produire : il n'y a
 * rien à arbitrer entre une équipe et une case vide, et le message ne saurait
 * pas quoi nommer.
 */
async function loadRefereeAlertContext(
  matchId: number,
  reads: MatchReads,
  openOnly = false,
): Promise<RefereeAlertContext | null> {
  const match = await loadMatch(matchId, reads);
  if (!match?.team1_name || !match.team2_name) return null;
  // Alerte « sans arbitre » d'une manche : un match joué, arbitré ou passé en
  // autogestion entre la file et l'envoi n'est plus sans arbitre — ni listé, ni compté.
  if (openOnly && !stillWithoutReferee(match)) return null;
  const participantType = toParticipantType(match.participant_type);
  return {
    tournament: { id: Number(match.tournament_id), name: match.tournament_name },
    tournamentUrl: tournamentPageUrl(Number(match.tournament_id)),
    matchId: Number(match.id),
    bracket: String(match.bracket),
    roundNumber: Number(match.round_number),
    swiss: isSwissRound(match),
    team1: { name: match.team1_name, participantType },
    team2: { name: match.team2_name, participantType },
  };
}

async function resolveTournamentCreatedLog(
  entry: Extract<PendingBotLog, { kind: "tournament_created" }>,
): Promise<string | null> {
  const tournament = await loadTournament(entry.tournamentId);
  if (!tournament) return null;
  const message = formatTournamentCreatedLog({
    tournament: { id: Number(tournament.id), name: tournament.name },
    format: tournament.format,
    game: tournament.game,
    maxTeams: Number(tournament.max_teams),
    participantType: toParticipantType(tournament.participant_type),
    startAt: tournament.start_at,
  });
  // L'organisateur n'est pas nommé sur Discord ; il l'est dans pm2.
  if (tournament.organizer_id !== null && tournament.organizer_pseudo !== null) {
    console.info(
      staffAuditLine(message, {
        id: Number(tournament.organizer_id),
        pseudo: tournament.organizer_pseudo,
      }),
    );
  }
  return message;
}

/**
 * Lit un tournoi et un engagé en même temps, et ne rend la main (résultat ou première
 * erreur) qu'une fois **les deux** requêtes revenues : une résolution reste comptée
 * ({@link BOT_LOG_RESOLVE_INFLIGHT_MAX}) tant qu'une de ses lectures tient une connexion,
 * même si l'autre a déjà échoué.
 */
async function loadTournamentAndEntrant(
  tournamentId: number,
  teamId: number,
): Promise<[TournamentLogRow | null, string | null]> {
  const [tournament, entrantName] = await Promise.allSettled([loadTournament(tournamentId), loadEntrantName(teamId)]);
  if (tournament.status === "rejected") throw tournament.reason;
  if (entrantName.status === "rejected") throw entrantName.reason;
  return [tournament.value, entrantName.value];
}

async function resolveRegistrationLog(
  entry: Extract<PendingBotLog, { kind: "registration" }>,
): Promise<string | null> {
  const [tournament, entrantName] = await loadTournamentAndEntrant(entry.tournamentId, entry.teamId);
  if (!tournament || !entrantName) return null;
  return formatRegistrationLog({
    tournament: { id: Number(tournament.id), name: tournament.name },
    entrant: logEntrant(entrantName, tournament),
    registeredTeams: Number(tournament.registered_teams),
    maxTeams: Number(tournament.max_teams),
    byStaff: entry.byStaff,
  });
}

async function resolveForfeitLog(
  entry: Extract<PendingBotLog, { kind: "forfeit" }>,
): Promise<string | null> {
  const [tournament, entrantName] = await loadTournamentAndEntrant(entry.tournamentId, entry.teamId);
  if (!tournament || !entrantName) return null;
  return formatForfeitLog({
    tournament: { id: Number(tournament.id), name: tournament.name },
    entrant: logEntrant(entrantName, tournament),
  });
}

async function resolveMatchFinishedLog(
  entry: Extract<PendingBotLog, { kind: "match_finished" }>,
  reads: MatchReads,
): Promise<ResolvedMatchLine | null> {
  const match = await loadMatch(entry.matchId, reads);
  // Un bye ou un match fantôme porte un score posé par le moteur, pas saisi
  // par une équipe : il n'a rien à raconter (et il y en a autant que
  // d'effectifs impairs).
  if (!match || Number(match.is_bye ?? 0) === 1) return null;
  if (!match.team1_name || !match.team2_name) return null;
  // Un forfait arbitré ne porte aucun score : c'est le seul cas où leur
  // absence décrit un match bel et bien tranché.
  const forfeit = match.forfeit_team_id !== null;
  // Le double forfait non plus : il se clôt sans le moindre score.
  const doubleForfeit = Number(match.double_forfeit ?? 0) === 1;
  if (!forfeit && !doubleForfeit && (match.team1_score === null || match.team2_score === null)) {
    return null;
  }
  const message = formatMatchResultLog({
    tournament: { id: Number(match.tournament_id), name: match.tournament_name },
    bracket: String(match.bracket),
    roundNumber: Number(match.round_number),
    swiss: isSwissRound(match),
    team1: { name: match.team1_name, participantType: toParticipantType(match.participant_type) },
    team2: { name: match.team2_name, participantType: toParticipantType(match.participant_type) },
    team1Score: match.team1_score === null ? null : Number(match.team1_score),
    team2Score: match.team2_score === null ? null : Number(match.team2_score),
    forfeit,
    doubleForfeit,
    staffValidated: entry.staffValidated === true,
    deadlineForfeit: entry.deadlineForfeit === true,
    launchForfeit: entry.launchForfeit === true,
    mapPoints: forfeit || doubleForfeit ? null : parseLoggedMapPoints(match.final_map_points),
  });
  return { message, tournamentId: Number(match.tournament_id) };
}

/**
 * Points des cartes d'un match en format Duel / Arcade, lus de la colonne
 * agrégée (« 5-3,2-5 ») : rien d'illisible ne part vers Discord.
 */
export function parseLoggedMapPoints(raw: string | null | undefined): Array<{ team1Score: number; team2Score: number }> | null {
  if (!raw) return null;
  const maps: Array<{ team1Score: number; team2Score: number }> = [];
  for (const part of String(raw).split(",")) {
    const match = /^(\d{1,2})-(\d{1,2})$/.exec(part);
    if (!match) return null;
    maps.push({ team1Score: Number(match[1]), team2Score: Number(match[2]) });
  }
  return maps.length > 0 ? maps : null;
}

/** La manche d'une alerte, telle que le push la nomme. */
function refereeMatchOf(context: RefereeAlertContext): RefereeAlertMatch {
  return {
    tournamentId: context.tournament.id,
    tournamentName: context.tournament.name,
    matchId: context.matchId,
    bracket: context.bracket,
    roundNumber: context.roundNumber,
    swiss: context.swiss,
  };
}

async function resolveScoreConflictLog(
  entry: Extract<PendingBotLog, { kind: "score_conflict" }>,
  reads: MatchReads,
): Promise<ResolvedRefereeLine | null> {
  const context = await loadRefereeAlertContext(entry.matchId, reads);
  return context === null ? null : { message: formatScoreConflictAlert(context), refereeMatch: refereeMatchOf(context) };
}

async function resolveScoreReportStalledLog(
  entry: Extract<PendingBotLog, { kind: "score_report_stalled" }>,
  reads: MatchReads,
): Promise<ResolvedRefereeLine | null> {
  const context = await loadRefereeAlertContext(entry.matchId, reads);
  return context === null
    ? null
    : {
        message: formatStalledScoreReportAlert(context, SCORE_REPORT_TIMEOUT_MINUTES),
        refereeMatch: refereeMatchOf(context),
      };
}

async function resolveNoRefereeLog(
  entry: Extract<PendingBotLog, { kind: "match_no_referee" }>,
  reads: MatchReads,
  signal?: AbortSignal,
): Promise<ResolvedRefereeLine | null> {
  if (entry.roundMatchIds) return resolveRoundNoRefereeLog(entry.roundMatchIds, reads, signal);
  const context = await loadRefereeAlertContext(entry.matchId, reads);
  return context === null ? null : { message: formatNoRefereeAlert(context), refereeMatch: refereeMatchOf(context) };
}

/**
 * L'alerte d'une manche sans horaire : une ligne qui liste ses matchs, le push
 * mène au premier. Un match relu sans ses deux engagées sort de la liste (et
 * du compte) — sa réservation est rendue (`droppedMatchIds`) ; sans aucun,
 * rien ne part. Les matchs au-delà de la liste sont relus en base : un match
 * tranché, supprimé, arbitré ou passé en autogestion avant l'envoi ne compte
 * plus, et rend lui aussi sa réservation.
 */
async function resolveRoundNoRefereeLog(
  matchIds: readonly number[],
  reads: MatchReads,
  signal?: AbortSignal,
): Promise<ResolvedRefereeLine | null> {
  const listed = matchIds.slice(0, ROUND_ALERT_LISTED_MATCHES);
  // Lectures bornées ({@link ROUND_ALERT_READ_CONCURRENCY}) : plusieurs alertes de
  // manche se résolvent en même temps, chacune ne prend que quelques connexions. Une
  // lecture en échec arrête les suivantes (une base en peine n'en reçoit pas d'autres,
  // dont on jetterait le résultat), comme le délai de la résolution (`signal`).
  const contexts = await mapInBatches(
    listed,
    ROUND_ALERT_READ_CONCURRENCY,
    (matchId) => loadRefereeAlertContext(matchId, reads, true),
    { failFast: true, signal },
  );
  if (signal?.aborted) return null;
  const found = contexts.filter((context): context is RefereeAlertContext => context !== null);
  const first = found[0];
  if (!first) return null;
  const beyond = matchIds.slice(ROUND_ALERT_LISTED_MATCHES);
  const openBeyond = await openMatchIds(beyond);
  const droppedMatchIds = [
    ...listed.filter((_matchId, index) => contexts[index] === null),
    ...beyond.filter((matchId) => !openBeyond.has(matchId)),
  ];
  const total = found.length + openBeyond.size;
  return {
    message: formatRoundNoRefereeAlert({
      tournament: first.tournament,
      tournamentUrl: first.tournamentUrl,
      bracket: first.bracket,
      roundNumber: first.roundNumber,
      swiss: first.swiss,
      matches: found.map(({ matchId, team1, team2 }) => ({ matchId, team1, team2 })),
      total,
    }),
    refereeMatch: { ...refereeMatchOf(first), matchCount: total },
    ...(droppedMatchIds.length > 0 ? { droppedMatchIds } : {}),
  };
}

/** Le match relu est-il encore à jouer, sans arbitre ni autogestion ? (alerte d'une manche) */
function stillWithoutReferee(match: MatchLogRow): boolean {
  return match.status !== "COMPLETED" && (match.referee_user_id ?? null) === null && Number(match.self_managed ?? 0) !== 1;
}

/**
 * Ceux de ces matchs qui existent encore, restent à jouer et sont toujours sans
 * arbitre ni autogestion (alerte d'une manche, au-delà de la liste) ; les
 * autres sortent du compte et rendent leur réservation.
 */
async function openMatchIds(matchIds: readonly number[]): Promise<Set<number>> {
  if (matchIds.length === 0) return new Set();
  const db = await getDatabase();
  const [rows] = await db.execute<(RowDataPacket & { id: number })[]>(
    `SELECT id FROM bg_matches
      WHERE id IN (${sqlPlaceholders(matchIds.length)}) AND status <> 'COMPLETED'
        AND referee_user_id IS NULL AND self_managed = 0`,
    [...matchIds],
  );
  return new Set(rows.map((row) => Number(row.id)));
}

async function resolveTournamentStartedLog(
  entry: Extract<PendingBotLog, { kind: "tournament_started" }>,
): Promise<string | null> {
  const tournament = await loadTournament(entry.tournamentId);
  if (!tournament) return null;
  return formatTournamentStartedLog({
    tournament: { id: Number(tournament.id), name: tournament.name },
    format: tournament.format,
    registeredTeams: Number(tournament.registered_teams),
    participantType: toParticipantType(tournament.participant_type),
  });
}

async function resolveTournamentFinishedLog(
  entry: Extract<PendingBotLog, { kind: "tournament_finished" }>,
): Promise<string | null> {
  const tournament = await loadTournament(entry.tournamentId);
  if (!tournament) return null;
  return formatTournamentFinishedLog({
    tournament: { id: Number(tournament.id), name: tournament.name },
    champion:
      tournament.champion_name === null ? null : logEntrant(tournament.champion_name, tournament),
  });
}

async function resolveTournamentUnderfilledLog(
  entry: Extract<PendingBotLog, { kind: "tournament_underfilled" }>,
): Promise<string | null> {
  const tournament = await loadTournament(entry.tournamentId);
  if (!tournament) return null;
  return formatUnderfilledTournamentLog({
    tournament: { id: Number(tournament.id), name: tournament.name },
    registeredTeams: Number(tournament.registered_teams),
    participantType: toParticipantType(tournament.participant_type),
  });
}

async function resolveEndurancePenaltyLog(
  entry: Extract<PendingBotLog, { kind: "endurance_penalty" }>,
): Promise<string | null> {
  const [tournament, entrantName] = await loadTournamentAndEntrant(entry.tournamentId, entry.teamId);
  if (!tournament || !entrantName) return null;
  return formatEndurancePenaltyLog({
    tournament: { id: Number(tournament.id), name: tournament.name },
    entrant: logEntrant(entrantName, tournament),
    points: entry.points,
    reason: entry.reason,
  });
}

async function resolveEndurancePenaltyLiftedLog(
  entry: Extract<PendingBotLog, { kind: "endurance_penalty_lifted" }>,
): Promise<string | null> {
  const [tournament, entrantName] = await loadTournamentAndEntrant(entry.tournamentId, entry.teamId);
  if (!tournament || !entrantName) return null;
  return formatEndurancePenaltyLiftedLog({
    tournament: { id: Number(tournament.id), name: tournament.name },
    entrant: logEntrant(entrantName, tournament),
    points: entry.points,
  });
}

async function resolveOne(
  entry: PendingBotLog,
  reads: MatchReads,
  signal?: AbortSignal,
): Promise<string | ResolvedRefereeLine | ResolvedMatchLine | null> {
  switch (entry.kind) {
    case "tournament_created":
      return resolveTournamentCreatedLog(entry);
    case "registration":
      return resolveRegistrationLog(entry);
    case "forfeit":
      return resolveForfeitLog(entry);
    case "match_finished":
      return resolveMatchFinishedLog(entry, reads);
    case "score_conflict":
      return resolveScoreConflictLog(entry, reads);
    case "score_report_stalled":
      return resolveScoreReportStalledLog(entry, reads);
    case "match_no_referee":
      return resolveNoRefereeLog(entry, reads, signal);
    case "tournament_started":
      return resolveTournamentStartedLog(entry);
    case "tournament_finished":
      return resolveTournamentFinishedLog(entry);
    case "tournament_underfilled":
      return resolveTournamentUnderfilledLog(entry);
    case "endurance_penalty":
      return resolveEndurancePenaltyLog(entry);
    case "endurance_penalty_lifted":
      return resolveEndurancePenaltyLiftedLog(entry);
  }
}
