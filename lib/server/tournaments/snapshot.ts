/**
 * Instantané partagé d'un tournoi : ce que tout le monde voit de la même façon.
 *
 * # Pourquoi ce module existe
 *
 * Le détail d'un tournoi coûte cher : une dizaine de requêtes, plus une
 * transaction d'entretien (création du plateau, résolution des byes, arbitrage
 * des reports expirés, bascule d'état). Tant que chaque spectateur le
 * reconstruisait pour lui-même, un score rapporté dans un tournoi suivi par cent
 * personnes déclenchait cent fois ce travail **en même temps** — le pool MySQL
 * n'en compte que 25, et la machine est un Raspberry Pi.
 *
 * Or ce détail est presque entièrement le même pour tous. On l'isole donc ici
 * ({@link TournamentSnapshot}), on le calcule **une fois** et on le sert à tout
 * le monde : par le cache à vol unique pour les lectures HTTP, et poussé tel
 * quel dans le flux SSE pour les abonnés. Ce qui dépend du lecteur
 * (`TournamentViewerContext`) est calculé à part, et ne bouge qu'à
 * l'inscription.
 *
 * # Fraîcheur
 *
 * La durée de vie est courte ({@link SNAPSHOT_TTL_MS}) et sert uniquement à
 * absorber les pointes : toute écriture publie un événement, qui invalide
 * l'entrée ({@link invalidateTournamentSnapshot}). Personne ne lit donc un
 * score périmé.
 */
import {
  clipMapPointTargets,
  effectiveMapPointTargets,
  singleMapDisplayScore,
  type RoundMapPointTargets,
  type RoundPointTarget,
} from "@/lib/shared/map-points";
import type { MatchFormat } from "@/lib/shared/match-format";
import { tournamentMatchFormat } from "@/lib/shared/bg-survie/rounds";
import { isTransactionAborted } from "@/lib/server/mysql-errors";
import { failureReason } from "@/lib/server/failure-reason";
import { createHash } from "node:crypto";
import type { PoolConnection, RowDataPacket } from "mysql2/promise";
import type { BracketMatch, TournamentCard, TournamentSnapshot } from "@/lib/shared/types";
import { getDatabase } from "@/lib/server/database";
import { cached, invalidateCached, isCachedOrLoading } from "@/lib/server/cache";
import { loadSoloUserIds } from "@/lib/server/solo-entries-service";
import { toIso } from "@/lib/server/serialization";
import { isSoloTournament } from "@/lib/shared/participants";
import {
  frozenSeedsOf,
  orderByFrozenSeeds,
  registrationsFollowFrozenDraw,
  registrationsFollowRanking,
  seedingSource,
} from "@/lib/shared/seeding";
import { rankEntrantsBySiteRanking } from "@/lib/server/ranking-service";
import { attachMatchMaps, mapCard, mapMatch, type TournamentRow } from "./_internal";
import { loadMapsByMatch } from "./match-maps";
import { loadMatchCasters, loadMatchStreams, type MatchCasterRow } from "./match-casters";
import {
  getMatchRows,
  getRegistrationRows,
  getTournamentListRow,
  loadTournamentRow,
} from "./repository";
import { invalidateTournamentLists } from "./list-cache";
import { invalidateLandingAggregates, invalidateLandingLive } from "@/lib/server/landing-cache";
import { invalidateTeamRankingForScore } from "@/lib/server/ranking-cache";
import { invalidateStats } from "@/lib/server/stats-cache";
import { hasPendingStateTransition, syncTournamentState } from "./state";
import { isRandomDrawDue, randomDrawInputOf } from "@/lib/shared/random-seeding";
import { discardBotLogs, flushBotLogs } from "./bot-logs";
import { releaseWithServerLockWait, rollbackKeepingError } from "./lock-wait";
import { DUE_LAUNCH_SQL } from "./sync-scope";
import { invalidateTournamentPreview } from "./preview-cache";
import { publishTournamentEvent } from "@/lib/server/live";
import { writesRegistrations } from "./state";
import { ACTIONABLE_EXPIRED_REPORT_SQL } from "./score-report-sql";
import { localUploadUrl } from "@/lib/shared/uploads";
import { pickChampion } from "@/lib/shared/tournament-card-summary";
import { computeRunningRatio } from "@/lib/shared/tournament-progress";
import { applyMapRules, roundKeyId, type RoundTiebreak, type TournamentMapRules } from "@/lib/shared/round-maps";
import { loadMapRules } from "./round-maps";
import { applicableTiebreaks, indexBuiltRounds, roundMaxMaps, withoutUnbuiltRounds } from "@/lib/shared/round-plan";
import { forgetLiveRefereeNames, withoutRefereeKeys } from "./referee-names";
import { loadTournamentVoiceInfos } from "./match-voice";

/**
 * Durée de vie d'un instantané. Volontairement courte : elle ne sert qu'à
 * regrouper les lectures d'une même rafale, l'invalidation explicite se
 * chargeant de la justesse.
 */
export const SNAPSHOT_TTL_MS = 3_000;

/** Trame SSE prête à l'emploi, encodée une seule fois pour tous les abonnés. */
export type TournamentSnapshotFrame = {
  snapshot: TournamentSnapshot;
  version: string;
  /** Message SSE complet, déjà sérialisé et encodé en UTF-8. */
  frame: Uint8Array;
  /**
   * L'instantané seul (version comprise), en JSON UTF-8 — une **vue** sur
   * `frame`, sans copie. C'est le morceau lourd de toute trame qui porte
   * l'instantané : la trame de connexion le réutilise tel quel au lieu de
   * resérialiser 238 Ko par lecteur, et la compression du flux
   * (`lib/server/tournament-stream-frames.ts`) ne le comprime qu'une fois.
   */
  snapshotJson: Uint8Array;
};

/**
 * Trame de l'instantané, retrouvée depuis l'instantané lui-même.
 *
 * La route du flux reçoit l'instantané par la porte gardée
 * (`getVisibleTournamentSnapshot`), jamais la trame — c'est voulu, la trame ne
 * consultant pas la visibilité. Mais elle a besoin de ses octets pour composer
 * sa trame de connexion. Cette table les lui rend **à partir d'un instantané
 * qu'elle détient déjà** : elle ne donne accès à rien de plus que ce que la
 * porte gardée a laissé passer. Un instantané qui ne vient pas du cache (un
 * test, un objet recomposé) n'y figure pas, et l'appelant retombe sur la
 * sérialisation.
 */
const frameBySnapshot = new WeakMap<TournamentSnapshot, TournamentSnapshotFrame>();

/** Trame d'un instantané sorti du cache, ou `null` (voir `frameBySnapshot`). */
export function snapshotFrameOf(snapshot: TournamentSnapshot): TournamentSnapshotFrame | null {
  return frameBySnapshot.get(snapshot) ?? null;
}

const encoder = new TextEncoder();

function cacheKey(tournamentId: number): string {
  return `tournament-snapshot:${tournamentId}`;
}

/**
 * L'instantané des membres est-il prêt (ou en cours de calcul) ? Une réponse
 * publique qui le trouve chaud ne coûte que son filtrage et sa sérialisation
 * (`lib/server/spectator-snapshot.ts`).
 */
export function isTournamentSnapshotWarm(tournamentId: number): boolean {
  return isCachedOrLoading(cacheKey(tournamentId));
}

/**
 * Clé de la réponse publique d'un tournoi (`lib/server/spectator-snapshot.ts`).
 * Posée ici pour que l'invalidation ci-dessous l'atteigne sans dépendance
 * circulaire.
 */
export function spectatorSnapshotCacheKey(tournamentId: number): string {
  return `spectator-snapshot:${tournamentId}`;
}

/**
 * Oublie l'instantané d'un tournoi. Appelé à chaque publication d'événement.
 *
 * La réponse publique, elle, **reste** : sa durée de vie, allongée sous la
 * charge, est précisément ce qui protège la machine d'un tournoi animé — chaque
 * score la reconstruirait sinon. Elle ne part qu'avec le tournoi ou une édition
 * du staff ({@link invalidateSpectatorSnapshot}).
 */
export function invalidateTournamentSnapshot(tournamentId: number): void {
  invalidateCached(cacheKey(tournamentId));
  // La lecture directe des pseudos d'arbitre (`loadLiveRefereeNames`) suit
  // chaque écriture du tournoi, comme l'instantané.
  forgetLiveRefereeNames(tournamentId);
}

/** Clé de la carte d'encart d'un tournoi (`publicTournamentCard`), posée ici pour la même raison. */
export function spectatorCardCacheKey(tournamentId: number): string {
  return `spectator-card:${tournamentId}`;
}

/**
 * Oublie la réponse publique d'un tournoi **et** sa carte d'encart : il vient
 * d'être supprimé ou édité par le staff (`updateTournament` : nom, description,
 * dates) — sans cela, l'ancien titre et l'ancienne description restaient servis
 * en aperçu jusqu'à 150 s (copie) et 10 s (carte).
 */
export function invalidateSpectatorSnapshot(tournamentId: number): void {
  invalidateCached(spectatorSnapshotCacheKey(tournamentId));
  invalidateCached(spectatorCardCacheKey(tournamentId));
}

/**
 * Un entretien de tournoi en cours est-il dû ? Deux questions, **une requête** :
 *
 * - un report de score expiré que la résolution peut faire avancer
 *   (`ACTIONABLE_EXPIRED_REPORT_SQL`, le prédicat même du balayage passif) :
 *   un litige déjà escaladé attend un arbitre, et le retenir ouvrait une
 *   transaction d'entretien inutile à chaque reconstruction de l'instantané,
 *   pendant tout le litige ;
 * - un lancement dû (`DUE_LAUNCH_SQL`) : heure de départ atteinte sans
 *   ouverture, ou lancement d'office échu. Sans elle, la relecture que la salle
 *   du flux fait **à l'heure dite** (`nextRoomWakeAt`) rendait un plateau
 *   inchangé : l'ouverture et le départ d'office attendaient qu'un lecteur
 *   passe par la liste des tournois ou par sa modale de lancement.
 *
 * Posées sur la seule ligne du tournoi (clé primaire), les deux sous-requêtes
 * n'ont aucune jointure par match à payer.
 */
async function hasDueRunningMaintenance(
  db: Awaited<ReturnType<typeof getDatabase>>,
  tournamentId: number,
): Promise<boolean> {
  const [rows] = await db.execute<(RowDataPacket & { due: number | null })[]>(
    `SELECT (EXISTS (SELECT 1 FROM bg_matches m
                     WHERE m.tournament_id = t.id AND ${ACTIONABLE_EXPIRED_REPORT_SQL})
             OR EXISTS (SELECT 1 FROM bg_matches m
                        WHERE m.tournament_id = t.id AND ${DUE_LAUNCH_SQL})) AS due
     FROM bg_tournaments t WHERE t.id = ? LIMIT 1`,
    [tournamentId],
  );
  return Number(rows[0]?.due ?? 0) === 1;
}

/** Délai minimal entre deux avertissements d'entretien défait, par tournoi. */
const MAINTENANCE_WARN_INTERVAL_MS = 60_000;

const lastMaintenanceWarn = new Map<number, number>();

/**
 * Journalise un entretien défait par un interblocage : une ligne (code, sans
 * message ni pile) au plus par minute et par tournoi. Ce chemin est celui de **chaque**
 * lecture d'instantané : des centaines de lecteurs d'un tournoi en direct
 * perdraient tous la même course, et pm2 (qu'on n'efface jamais) enflerait
 * d'une pile par lecteur.
 */
export function warnMaintenanceAborted(tournamentId: number, error: unknown, now: number = Date.now()): void {
  const last = lastMaintenanceWarn.get(tournamentId);
  if (last !== undefined && now - last < MAINTENANCE_WARN_INTERVAL_MS) return;
  for (const [id, at] of lastMaintenanceWarn) {
    if (now - at >= MAINTENANCE_WARN_INTERVAL_MS) lastMaintenanceWarn.delete(id);
  }
  lastMaintenanceWarn.set(tournamentId, now);
  console.warn(`[snapshot] entretien du tournoi ${tournamentId} défait (interblocage), rejoué au prochain passage : ${failureReason(error)}`);
}

/**
 * Entretien passif du tournoi avant lecture : plateau manquant, reports
 * expirés, bascule d'état. Renvoie la ligne à jour, ou `null` si le tournoi
 * n'existe pas.
 *
 * La transaction n'est ouverte que si l'un de ces cas se présente — une lecture
 * ordinaire ne coûte donc rien de plus qu'un `SELECT`.
 */
async function loadMaintainedRow(tournamentId: number): Promise<TournamentRow | null> {
  const db = await getDatabase();

  let tournamentRow: TournamentRow | null;
  const readConnection = await db.getConnection();
  try {
    tournamentRow = await loadTournamentRow(readConnection, tournamentId);
  } finally {
    readConnection.release();
  }
  if (!tournamentRow) return null;

  // Une bascule d'état en retard est traitée quel que soit l'état courant.
  // Auparavant l'entretien était réservé aux tournois déjà `RUNNING` : un
  // tournoi dont l'heure de début était passée n'entrait en lice qu'au prochain
  // chargement de la *liste*, si bien que la page du tournoi lui-même restait
  // aux inscriptions jusqu'à ce que quelqu'un aille voir ailleurs. La bascule
  // est désormais déclenchée d'ici, et le vol unique du cache garantit qu'une
  // seule transaction part, même avec cent spectateurs sur la page.
  // `bracket_size` ne décrit que les formats à plateau, et il n'est renseigné
  // que par eux : en `MULTI` la taille vit sur `bg_tournament_phases` et cette
  // colonne reste **définitivement** nulle, si bien que sans ce filtre de format
  // chaque reconstruction d'instantané d'un multi-phases en cours ouvrait une
  // transaction d'entretien — juste ce que ce module promet d'éviter. Même
  // restriction que `findDueMaintenance` (`./sync-scope`), qui pose déjà la
  // condition sur les seuls `SINGLE`/`DOUBLE`.
  const missingBracket =
    (tournamentRow.format === "SINGLE" || tournamentRow.format === "DOUBLE") &&
    tournamentRow.bracket_size === null;

  const needsSync =
    (await hasPendingStateTransition(tournamentRow)) ||
    // Tirage au sort dû sans changement d'état (clôture avancée dans le passé
    // alors que le tournoi attend déjà son départ) : `RANDOM_SEEDING.md`.
    isRandomDrawDue(randomDrawInputOf(tournamentRow)) ||
    (tournamentRow.state === "RUNNING" &&
      (missingBracket || (await hasDueRunningMaintenance(db, tournamentId))));

  if (!needsSync) return tournamentRow;

  const connection = await db.getConnection();
  try {
    await connection.beginTransaction();
    // Verrou du tournoi **en toute première instruction** (`lockTournamentRow`,
    // CLAUDE.md, écrit ici pour ne pas importer `./registration`) quand
    // l'entretien peut écrire les inscrites — avant le départ : tirage au sort,
    // semis au coup d'envoi. Une lecture avant le verrou figerait un état
    // d'avant le travail d'une passe concurrente. L'entretien d'un tournoi en
    // cours garde son ordre (matchs d'abord) : le verrou du tournoi en tête y
    // croiserait les gestes des joueurs, qui verrouillent le match avant lui.
    if (writesRegistrations(tournamentRow.state)) {
      await connection.execute(`SELECT id FROM bg_tournaments WHERE id = ? FOR UPDATE`, [tournamentId]);
    }
    const syncResult = await syncTournamentState(connection, tournamentId);
    await connection.commit();
    // Cette bascule-là aussi peut lancer ou clore un tournoi : le journal
    // Discord ne dépend pas de *qui* a déclenché la synchronisation.
    flushBotLogs(connection);

    // La même bascule déclenchée depuis la liste publie un événement ; ici, non
    // — le tournoi qui démarre parce qu'un spectateur a ouvert sa page laisserait
    // sinon la liste en cache l'annoncer « Inscriptions ». On n'oublie que les
    // listes : l'instantané, lui, est précisément en train d'être reconstruit.
    // `contentChanged` aussi : un plateau créé ou une manche tranchée par le
    // délai change `bracket_size` et l'avancement lus par la liste. L'instantané,
    // lui, n'est pas invalidé — il est justement en train d'être reconstruit,
    // et l'oublier ici jetterait le calcul qu'on vient de faire.
    //
    // Hors l'instantané, on vide **ce que vide `publishUpdatedEvent`** — la même
    // bascule passée par la passe de fond y passe : une manche tranchée par le
    // délai déplace les cotes (rejeu du classement du site), les bilans des
    // fiches et les agrégats de la vitrine, et une clôture y ajoute les points
    // de parcours. Ne vider que les listes laissait ces trois caches sur
    // l'ancien résultat jusqu'à leur expiration, selon le chemin qui avait
    // entretenu le tournoi. (L'appel direct plutôt que `publishUpdatedEvent` :
    // ce dernier jetterait l'instantané en cours et importe ce module.)
    // Un lancement ouvert ou parti ici n'a traversé aucune publication : c'est
    // pourtant d'elles que part le balayage des notifications de départ
    // (`./player-pushes`, étranglé et jamais attendu). Sans ce rappel, la push
    // « déclare-toi prêt » attendait le prochain passage par la liste. Import
    // dynamique, comme dans `./notifications`, qui importe ce module.
    if (syncResult.launchesChanged) {
      // Un lancement d'office ouvre l'antenne d'un match `AUTO`, et l'entretien
      // retire un caster devenu inéligible avec son lien : le match que
      // l'accueil met en avant se relit tout de suite (comme la passe de fond).
      invalidateLandingLive();
      void import("./player-pushes")
        .then(({ dispatchMatchStartNotices }) => dispatchMatchStartNotices())
        .catch(() => undefined);
      // Le brief du salon aussi (`./lobby-brief`) : même ouverture, même raison.
      void import("./lobby-brief")
        .then(({ dispatchLobbyBriefs }) => dispatchLobbyBriefs())
        .catch(() => undefined);
      // Même raison pour l'annonce des lives : un lancement d'office ouvre
      // l'antenne d'un match `AUTO` sans publication.
      void import("./live-announcements")
        .then(({ dispatchLiveAnnouncements }) => dispatchLiveAnnouncements())
        .catch(() => undefined);
    }

    if (syncResult.stateChanged || syncResult.contentChanged) {
      invalidateTournamentLists();
      invalidateLandingAggregates();
      // PNG d'aperçu au plus une fois par fenêtre, comme les scores (`invalidateTeamRankingForScore`).
      invalidateTeamRankingForScore();
      invalidateStats();
    }
    // Un tirage au sort change l'aperçu des lecteurs autorisés, qui ne part pas
    // avec l'instantané (`RANDOM_SEEDING.md`) : l'aperçu est oublié et les flux
    // ouverts sont prévenus. L'instantané, lui, n'est pas invalidé — celui qui
    // se construit lit déjà le tirage validé, et les flux le reçoivent de ce
    // même calcul.
    if (syncResult.randomDrawn) {
      invalidateTournamentPreview(tournamentId);
      publishTournamentEvent({ type: "updated", tournamentId, emittedAt: new Date().toISOString() });
    }

    return syncResult.row;
  } catch (error) {
    await rollbackKeepingError(connection);
    // Interblocage (verrous de `bg_match_maps` pendant la clôture d'un report
    // expiré, `MAP_SCORES.md`) : l'entretien est rejoué au prochain passage, et
    // l'instantané se construit sur l'état d'avant plutôt que de rendre un 500
    // à tous les spectateurs.
    if (isTransactionAborted(error)) {
      // Avalé, mais pas en silence : un entretien défait à répétition se voit
      // dans pm2.
      warnMaintenanceAborted(tournamentId, error);
      return tournamentRow;
    }
    throw error;
  } finally {
    discardBotLogs(connection);
    await releaseWithServerLockWait(connection);
  }
}

/**
 * Empreinte stable du contenu, pour n'envoyer que ce qui a réellement changé :
 * SHA-256 (audit PQ m1 — jamais SHA-1 sur le site), 16 caractères base64url
 * (96 bits) gardés — une collision ferait seulement taire une mise à jour, et
 * 96 bits la rendent hors d'atteinte. Un client ouvert pendant un déploiement
 * reçoit une version neuve, donc un instantané complet, une seule fois.
 */
export function snapshotVersion(payloadJson: string): string {
  return createHash("sha256").update(payloadJson).digest("base64url").slice(0, 16);
}

/**
 * Assemble la trame SSE **sans re-sérialiser l'instantané**.
 *
 * L'empreinte se calcule déjà sur le JSON du contenu ; le repasser dans un
 * `JSON.stringify` d'enveloppe referait le même travail sur les mêmes 238 ko
 * (mesure faite sur un tournoi à 128 équipes, 254 matchs) à chaque
 * construction, sur une machine qui n'en a pas les moyens. On referme donc
 * l'objet déjà sérialisé après y avoir glissé sa version.
 *
 * Assembler du JSON à la main mérite ses garde-fous, et il y en a trois :
 * chaque valeur insérée passe par `JSON.stringify` (rien n'est concaténé sans
 * échappement), le cas de l'objet vide est traité à part, et
 * `tests/lib/server/tournament-snapshot-frame.test.ts` vérifie que la trame se
 * relit bien en l'instantané de départ. Exportée pour ce test.
 */
export function buildFrame(
  tournamentId: number,
  payloadJson: string,
  version: string,
): Uint8Array {
  return encodeSnapshotFrame(tournamentId, payloadJson, version).frame;
}

/**
 * Trame et vue sur l'instantané qu'elle porte. La tête (`data: {…,"snapshot":`)
 * et la queue (`}\n\n`) ne contiennent que des valeurs passées par
 * `JSON.stringify`, l'instantané en occupe tout le milieu.
 */
function encodeSnapshotFrame(
  tournamentId: number,
  payloadJson: string,
  version: string,
): { frame: Uint8Array; snapshotJson: Uint8Array } {
  const encodedVersion = JSON.stringify(version);
  const body = payloadJson.slice(1, -1);
  const snapshotJson = body ? `{${body},"version":${encodedVersion}}` : `{"version":${encodedVersion}}`;
  const head = encoder.encode(
    `data: {"type":"snapshot","tournamentId":${JSON.stringify(tournamentId)},` +
      `"version":${encodedVersion},"snapshot":`,
  );
  const json = encoder.encode(snapshotJson);
  const tail = encoder.encode("}\n\n");

  const frame = new Uint8Array(head.byteLength + json.byteLength + tail.byteLength);
  frame.set(head, 0);
  frame.set(json, head.byteLength);
  frame.set(tail, head.byteLength + json.byteLength);
  return {
    frame,
    snapshotJson: frame.subarray(head.byteLength, head.byteLength + json.byteLength),
  };
}

/**
 * Format Duel / Arcade : points qui gagnent une carte, par match (réglage du
 * tour, sinon du tournoi) et carte par carte (réglage de la carte, sinon celui
 * du match) — dans l'instantané commun, servi par les deux portes
 * (`docs/features/DUEL_ARCADE.md`). Absent quand le format est éteint.
 */
export function attachPointTargets(
  matches: BracketMatch[],
  tournamentTarget: number | null | undefined,
  roundTargets: ReadonlyArray<RoundPointTarget> | null | undefined,
  roundMapTargets?: ReadonlyArray<RoundMapPointTargets> | null,
  /** Cartes au plus d'un match du tour (`roundMaxMaps`) : un réglage au-delà n'est pas servi. */
  maxMaps: (roundNumber: number) => number | null = () => null,
): void {
  if (tournamentTarget == null) return;
  // Un index des réglages de tour, bâti une fois : une recherche linéaire par
  // match rebâtirait la clé de chaque tour pour chacun des ~250 matchs.
  const byRound = new Map<string, number>();
  for (const entry of roundTargets ?? []) byRound.set(roundKeyId(entry), entry.target);
  const mapsByRound = new Map<string, (number | null)[]>();
  for (const entry of roundMapTargets ?? []) mapsByRound.set(roundKeyId(entry), entry.targets);
  // Résolution carte par carte : une fois par tour réglé (les matchs d'un tour
  // partagent N et nombre de cartes), jamais sans réglage — le cas courant.
  const resolved = new Map<string, number[] | null>();
  for (const match of matches) {
    const id = roundKeyId(match);
    match.mapPointTarget = byRound.get(id) ?? tournamentTarget;
    const configured = mapsByRound.get(id);
    if (!configured) continue;
    let perMap = resolved.get(id);
    if (perMap === undefined) {
      perMap = effectiveMapPointTargets(
        match.mapPointTarget,
        clipMapPointTargets(configured, maxMaps(match.roundNumber)),
      );
      resolved.set(id, perMap);
    }
    // Champ omis sans réglage carte par carte (le cas courant) ; un seul tableau
    // partagé par les matchs du tour.
    if (perMap) match.mapPointTargets = perMap;
  }
}

/**
 * Match sur une seule carte : le score de la carte à l'affichage (5–3 plutôt
 * que 1–0), dans l'instantané commun — flux et REST de secours le portent
 * ensemble (`docs/features/MAP_SCORES.md`). Champ posé seulement quand il dit
 * quelque chose.
 */
function attachDisplayScores(
  matches: BracketMatch[],
  card: Pick<TournamentCard, "format" | "matchFormat" | "endurancePlayoffFormat">,
): void {
  // Le format ne dépend que du numéro de manche : une résolution par manche.
  const formats = new Map<number, MatchFormat | null>();
  for (const match of matches) {
    let format = formats.get(match.roundNumber);
    if (format === undefined) {
      format = tournamentMatchFormat(card.format, card.matchFormat, card.endurancePlayoffFormat, match.roundNumber);
      formats.set(match.roundNumber, format);
    }
    const score = singleMapDisplayScore(match, format);
    if (score) match.displayScore = score;
  }
}

/**
 * Réglages de manche des seuls tours que le tournoi jouera (`withoutUnbuiltRounds`) :
 * cartes, départages, points du tour et points carte par carte.
 */
function builtRoundsMapRules(
  rules: TournamentMapRules,
  scope: Parameters<typeof withoutUnbuiltRounds>[1],
  index: Parameters<typeof withoutUnbuiltRounds>[2],
): TournamentMapRules {
  return {
    ...rules,
    rounds: withoutUnbuiltRounds(rules.rounds, scope, index),
    tiebreaks: withoutUnbuiltRounds(rules.tiebreaks, scope, index),
    ...(rules.pointTargets ? { pointTargets: withoutUnbuiltRounds(rules.pointTargets, scope, index) } : {}),
    ...(rules.mapPointTargets ? { mapPointTargets: withoutUnbuiltRounds(rules.mapPointTargets, scope, index) } : {}),
  };
}

async function buildSnapshot(tournamentId: number): Promise<TournamentSnapshotFrame | null> {
  const tournament = await loadMaintainedRow(tournamentId);
  if (!tournament) return null;

  const db = await getDatabase();
  const connection = await db.getConnection();
  try {
    const cardRow = await getTournamentListRow(connection, tournamentId);
    if (!cardRow) return null;

    const card = mapCard(cardRow);
    const registrations = await getRegistrationRows(connection, tournamentId);
    const matches = await getMatchRows(connection, tournamentId);

    // Engagés qui sont des joueurs : l'interface lie alors vers leur profil.
    const soloUserIds = isSoloTournament(tournament.participant_type)
      ? await loadSoloUserIds(
          connection,
          registrations.map((row) => Number(row.team_id)),
        )
      : {};

    const phasesDetail =
      card.format === "MULTI"
        ? await (await import("./phases")).loadPhasesForDetail(connection, tournamentId)
        : null;

    // La vue Survie sert aussi à l'intérieur d'un tournoi multi-phases : sans
    // ces métadonnées, une phase en survie retomberait sur l'affichage générique
    // en arbre, privant les équipes du classement et du report de score.
    const survivalPhaseId =
      phasesDetail?.phases.find(
        (phase) => phase.id === phasesDetail.currentPhaseId && phase.format === "SURVIVAL",
      )?.id ?? null;

    // Borne de la fenêtre d'annulation des abandons, tirée des matchs déjà
    // chargés : chaque instantané épargne une relecture de `bg_matches`.
    const { lastInputRoundOf } = await import("./forfeit-window");

    const loadSurvival = async () => {
      if (card.format === "SURVIVAL") {
        return (await import("./survival")).loadSurvivalMeta(connection, tournamentId, 0, lastInputRoundOf(matches, 0));
      }
      if (survivalPhaseId !== null) {
        return (await import("./survival")).loadSurvivalMeta(
          connection,
          tournamentId,
          survivalPhaseId,
          lastInputRoundOf(matches, survivalPhaseId),
        );
      }
      return null;
    };
    const survival = await loadSurvival();

    // Même raison que pour la survie ci-dessus : la vue Suisse sert aussi à
    // l'intérieur d'une phase, sinon une ronde suisse en `MULTI` n'afficherait
    // ni classement ni départages.
    const swissPhaseId =
      phasesDetail?.phases.find(
        (phase) => phase.id === phasesDetail.currentPhaseId && phase.format === "SWISS",
      )?.id ?? null;

    const endurance =
      card.format === "BG_SURVIE"
        ? await (await import("./bg-survie/meta")).loadEnduranceMeta(connection, tournamentId)
        : null;

    const loadSwiss = async () => {
      if (card.format === "SWISS") {
        return (await import("./swiss")).loadSwissMeta(connection, tournamentId, 0, lastInputRoundOf(matches, 0));
      }
      if (swissPhaseId !== null) {
        return (await import("./swiss")).loadSwissMeta(
          connection,
          tournamentId,
          swissPhaseId,
          lastInputRoundOf(matches, swissPhaseId),
        );
      }
      return null;
    };
    const swiss = await loadSwiss();

    const source = seedingSource(card.format, Number(tournament.manual_seeding ?? 0) === 1, card.randomSeeding);
    const registrationRows: TournamentSnapshot["registrations"] = registrations.map((row) => ({
      teamId: Number(row.team_id),
      teamName: row.team_name,
      logoUrl: localUploadUrl(row.logo_url),
      seed: row.seed === null ? null : Number(row.seed),
      registeredAt: toIso(row.registered_at)!,
      finalRank: row.final_rank === null ? null : Number(row.final_rank),
    }));

    // Avant le coup d'envoi d'un tournoi seedé par le classement du site, la
    // liste des inscrites **est** ce classement : chaque nouvelle engagée y
    // prend sa place de cote, et non la dernière. Même tri que l'aperçu du
    // plateau et que le moteur au lancement (`rankEntrantsBySiteRanking`, que
    // `loadEntrantsBySiteRanking` appelle), sur les lignes déjà lues — lecture
    // mutualisée (`transactional: false`), l'instantané n'écrivant rien. Le
    // rang affiché est renuméroté de 1 à N, comme celui de l'aperçu. Une cote
    // qui bouge ailleurs (score d'un autre tournoi) est rattrapée par le
    // battement d'entretien de la salle, qui relit l'instantané.
    // Une fois lancé, le tirage est fait : la liste suit les têtes de série que
    // le moteur a **figées** au coup d'envoi, lues dans les classements déjà
    // chargés ci-dessus (`frozenSeedsOf`, aucune requête de plus), et non la
    // cote du moment ni la colonne `seed` (ordre d'arrivée). Ainsi
    // `registrations[].seed` est, dans tous les cas, la tête de série réelle —
    // celle que trient les sections de manche et qu'affichent les écrans.
    const loadOrderedRegistrations = async () => {
      if (registrationsFollowRanking(source, card.state)) {
        return (
          await rankEntrantsBySiteRanking(connection, registrationRows, { transactional: false })
        ).map((row, index) => ({ ...row, seed: index + 1 }));
      }
      if (registrationsFollowFrozenDraw(source, card.state)) {
        return orderByFrozenSeeds(
          registrationRows,
          frozenSeedsOf({
            format: card.format,
            swiss,
            survival,
            endurance,
            phases: phasesDetail?.phases ?? null,
            phaseStandings: phasesDetail?.phaseStandings ?? null,
          }),
        );
      }
      return registrationRows;
    };
    const orderedRegistrations = await loadOrderedRegistrations();

    // Détail map par map, d'une requête pour tout le plateau — dans
    // l'instantané commun, donc servi à l'identique par le flux et par le REST
    // de secours (`docs/features/MAP_SCORES.md`).
    // Casters et streams, une lecture chacun pour tout le plateau — dans
    // l'instantané commun eux aussi (`docs/features/MATCH_LAUNCH.md`).
    const matchIds = matches.map((row) => Number(row.id));
    const { streamsByMatch, castersByMatch } = await loadCastersAndStreams(connection, matchIds);
    // Cartes par manche et règles de ban, dans l'instantané commun : flux et
    // REST de secours les portent ensemble (`docs/features/ROUND_MAPS.md`).
    const loadedMapRules = await loadMapRules(connection, tournamentId, tournament);
    // Les réglages des tours que le tournoi ne jouera jamais (plan
    // dimensionné sur la capacité avant le départ) ne partent pas dans chaque
    // instantané (`withoutUnbuiltRounds`) ; l'index des tours créés est bâti une fois.
    const builtIndex = indexBuiltRounds(
      matches.map((row) => ({
        phaseId: Number(row.phase_id ?? 0),
        bracket: String(row.bracket),
        roundNumber: Number(row.round_number),
      })),
    );
    const storedMapRules = builtRoundsMapRules(
      loadedMapRules,
      { format: card.format, phases: phasesDetail?.phases ?? null },
      builtIndex,
    );
    // Map de départage : celles des seuls tours éligibles (play-offs à format
    // défini) — un réglage resté d'un format changé depuis n'est pas montré.
    const activeTiebreaks = applicableTiebreaks(storedMapRules.tiebreaks, {
      format: card.format,
      matchFormat: card.matchFormat,
      endurancePlayoffFormat: card.endurancePlayoffFormat,
      phases: phasesDetail?.phases ?? null,
    });
    // Les inactives restent portées : le staff peut les retirer (`RoundMapsDialog`).
    // Champ omis quand rien n'est périmé (le cas courant) : les spectateurs ne le portent pas.
    const mapRules = {
      ...storedMapRules,
      tiebreaks: activeTiebreaks,
      ...staleTiebreaksField(storedMapRules.tiebreaks, activeTiebreaks),
    };
    const mappedMatches = attachMatchMaps(
      applyMapRules(matches.map((row) =>
        mapMatch(row, {
          game: tournament.game,
          casters: castersByMatch.get(Number(row.id)),
          streams: streamsByMatch.get(Number(row.id)),
        }),
      ), mapRules),
      await loadMapsByMatch(connection, matchIds),
    );
    attachPointTargets(mappedMatches, card.mapPointTarget, mapRules.pointTargets, mapRules.mapPointTargets, (roundNumber) =>
      roundMaxMaps(card, roundNumber),
    );
    attachDisplayScores(mappedMatches, card);
    // Salons vocaux d'équipe : une lecture pour tout le plateau, aucune
    // option éteinte, hors tournoi en cours ni avant sa publication (`docs/features/MATCH_VOICE.md`).
    // Dans l'instantané commun — l'état de chaque salon, jamais qui —, servi
    // par les deux portes.
    // Horloge de la base, comme le balayage.
    const voiceByMatch = await loadTournamentVoiceInfos(connection, card, mappedMatches);
    if (voiceByMatch.size > 0) {
      for (const match of mappedMatches) match.voice = voiceByMatch.get(match.id) ?? null;
    }
    const phases = phasesDetail?.phases ?? null;
    const currentPhaseId = phasesDetail?.currentPhaseId ?? null;

    // Le résumé que la liste lit par lots (`./list-summary`), rejoué ici sur
    // les lignes déjà chargées et par les **mêmes** règles : la carte d'un
    // tournoi dit la même chose dans la liste et dans la fiche.
    const summarizedCard: TournamentCard = {
      ...card,
      champion:
        card.state === "FINISHED"
          ? pickChampion(
              registrationRows.map((row) => ({
                teamId: row.teamId,
                name: row.teamName,
                finalRank: row.finalRank,
              })),
            )
          : null,
      runningProgress:
        card.state === "RUNNING"
          ? computeRunningRatio({
              format: card.format,
              matches: mappedMatches,
              swiss,
              survivalStandings: survival?.standings ?? null,
              enduranceStandings: endurance?.standings ?? null,
              enduranceProgress:
                card.format === "BG_SURVIE" && endurance
                  ? {
                      currentRound: endurance.currentRound,
                      maxRounds: endurance.maxRounds,
                      playoffSize: endurance.playoffSize,
                      playoffsStarted: endurance.playoffsStarted,
                    }
                  : null,
              phases,
              currentPhaseId,
            })
          : null,
    };

    const payload: Omit<TournamentSnapshot, "version"> = {
      card: summarizedCard,
      // Tournoi terminé : un match resté non joué (reset de grande finale
      // inutile, fin forcée) ne nomme plus son arbitre — l'affichage aux
      // membres ne dure pas au-delà du tournoi.
      matches: card.state === "FINISHED" ? withoutRefereeKeys(mappedMatches) : mappedMatches,
      registrations: orderedRegistrations,
      survival,
      swiss,
      endurance,
      phases,
      currentPhaseId,
      phaseStandings: phasesDetail?.phaseStandings ?? {},
      soloUserIds,
      seedingSource: source,
      mapRules,
    };

    const payloadJson = JSON.stringify(payload);
    const version = snapshotVersion(payloadJson);
    const snapshot: TournamentSnapshot = { ...payload, version };

    const encoded = encodeSnapshotFrame(tournamentId, payloadJson, version);
    const result: TournamentSnapshotFrame = { snapshot, version, ...encoded };
    frameBySnapshot.set(snapshot, result);
    return result;
  } finally {
    connection.release();
  }
}

/** `{ staleTiebreaks }` quand des réglages stockés ne sont plus actifs, `{}` sinon. */
function staleTiebreaksField(stored: readonly RoundTiebreak[], active: readonly RoundTiebreak[]): { staleTiebreaks?: RoundTiebreak[] } {
  const activeKeys = new Set(active.map(roundKeyId));
  const stale = stored.filter((entry) => !activeKeys.has(roundKeyId(entry)));
  return stale.length > 0 ? { staleTiebreaks: stale } : {};
}

/**
 * Instantané du tournoi, mutualisé.
 *
 * Les appels concurrents partagent le même calcul : cent lecteurs réveillés par
 * le même événement ne produisent qu'une passe en base.
 */
export async function getTournamentSnapshotFrame(
  tournamentId: number,
): Promise<TournamentSnapshotFrame | null> {
  return cached(cacheKey(tournamentId), SNAPSHOT_TTL_MS, () => buildSnapshot(tournamentId));
}

/** Instantané seul, sans la trame SSE. */
export async function getTournamentSnapshot(
  tournamentId: number,
): Promise<TournamentSnapshot | null> {
  const frame = await getTournamentSnapshotFrame(tournamentId);
  return frame?.snapshot ?? null;
}

/**
 * Streams et casters du plateau, une lecture chacun. Tout caster tient un
 * stream (`stream_id`, clé étrangère) : sans stream, aucun caster à lire.
 * Deux lectures séparées : un caster qui ouvre son stream entre elles serait
 * rendu sur un stream absent. Le cas, rare, relit les streams — le caster lu
 * tient un stream déjà écrit (clé étrangère).
 */
async function loadCastersAndStreams(connection: PoolConnection, matchIds: number[]) {
  let streamsByMatch = await loadMatchStreams(connection, matchIds);
  let castersByMatch =
    streamsByMatch.size === 0 ? new Map<number, MatchCasterRow[]>() : await loadMatchCasters(connection, matchIds);
  if (castersOnUnreadStream(streamsByMatch, castersByMatch)) {
    streamsByMatch = await loadMatchStreams(connection, matchIds);
    // Un caster parti (et son stream effacé) entre la lecture des casters et
    // la relecture n'est pas rendu sur un stream absent.
    castersByMatch = castersOnReadStreams(streamsByMatch, castersByMatch);
  }
  return { streamsByMatch, castersByMatch };
}

/** Les casters dont le stream figure dans la lecture des streams, les autres écartés. */
export function castersOnReadStreams<C extends { streamId: number | null }>(
  streams: ReadonlyMap<number, readonly { id: number }[]>,
  casters: ReadonlyMap<number, readonly C[]>,
): Map<number, C[]> {
  const kept = new Map<number, C[]>();
  for (const [matchId, list] of casters) {
    const known = new Set((streams.get(matchId) ?? []).map((stream) => stream.id));
    const shown = list.filter((caster) => caster.streamId === null || known.has(caster.streamId));
    if (shown.length > 0) kept.set(matchId, shown);
  }
  return kept;
}

/**
 * Un caster lu tient-il un stream que la lecture des streams, faite avant, n'a
 * pas vu (ouvert entre les deux lectures de l'instantané) ?
 */
export function castersOnUnreadStream(
  streams: ReadonlyMap<number, readonly { id: number }[]>,
  casters: ReadonlyMap<number, readonly { streamId: number | null }[]>,
): boolean {
  for (const [matchId, list] of casters) {
    const known = new Set((streams.get(matchId) ?? []).map((stream) => stream.id));
    if (list.some((caster) => caster.streamId !== null && !known.has(caster.streamId))) return true;
  }
  return false;
}
