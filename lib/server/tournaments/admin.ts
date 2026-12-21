import type { PoolConnection, ResultSetHeader, RowDataPacket } from "mysql2/promise";
import type { MatchStatus, PhaseFormat, TournamentFormat } from "@/lib/shared/types";
import { dependentMatches, hasScoreInput, type MatchScoreState } from "@/lib/shared/match-lock";
import { isMatchPlayed } from "@/lib/shared/match-outcome";
import { isScoreEntryOpen, launchPairingKey } from "@/lib/shared/match-launch";
import { toIso } from "@/lib/server/serialization";
import { matchWinnerSide, sideTeamIds, type MatchFormat } from "@/lib/shared/match-format";
import { MatchRow } from "./_internal";
import { forfeitMatchScores, loadTournamentMatchRules, reopenTournament } from "./repository";
import { matchRoundKey } from "./map-points";
import { checkMapList, type MatchMapInput } from "@/lib/shared/match-maps";
import { clearMapSets, loadStoredMapSet, rewriteMapSet } from "./match-maps";
import { finalizeMatch } from "./scoring";
import { tryAutoResolveByes } from "./byes";
import { detachDownstreamOutcome } from "./bracket-cascade";
import { SINGLE_REPORT_SQL } from "./score-report-sql";
import { laterRoundsHaveScoreInput } from "./bg-survie/round-progress";
import { withShortLockWait } from "./lock-wait";
import { nullableId } from "@/lib/shared/nullable-id";
import { assertForfeitBelongsToMatch, assertMatchSavable, mapEntryOf } from "./save-guard";

interface DependentMatchRow extends RowDataPacket {
  id: number;
  bracket?: string;
  round_number: number;
  team1_id: number | null;
  team2_id: number | null;
  team1_score: number | null;
  team2_score: number | null;
  winner_team_id: number | null;
  forfeit_team_id: number | null;
  double_forfeit: number | null;
  team1_reported_at: string | null;
  team2_reported_at: string | null;
}

const DEPENDENT_COLUMNS = `id, bracket, round_number, team1_id, team2_id, team1_score, team2_score,
   winner_team_id, forfeit_team_id, double_forfeit, status, team1_reported_at, team2_reported_at`;

/** Mêmes colonnes, qualifiées par l'alias `m` (requêtes avec jointure). */
const DEPENDENT_COLUMNS_M = DEPENDENT_COLUMNS.split(",")
  .map((column) => `m.${column.trim()}`)
  .join(", ");

function toMatchScoreState(row: DependentMatchRow): MatchScoreState {
  return {
    id: Number(row.id),
    bracket: row.bracket,
    roundNumber: Number(row.round_number),
    team1Id: row.team1_id === null ? null : Number(row.team1_id),
    team2Id: row.team2_id === null ? null : Number(row.team2_id),
    team1Score: row.team1_score === null ? null : Number(row.team1_score),
    team2Score: row.team2_score === null ? null : Number(row.team2_score),
    winnerTeamId: row.winner_team_id === null ? null : Number(row.winner_team_id),
    forfeitTeamId: row.forfeit_team_id === null ? null : Number(row.forfeit_team_id),
    doubleForfeit: row.status === "COMPLETED" && Number(row.double_forfeit ?? 0) === 1,
    decided: row.status === "COMPLETED",
    hasPendingReport: row.team1_reported_at !== null || row.team2_reported_at !== null,
    nextWinnerMatchId: null,
    nextLoserMatchId: null,
  };
}

/**
 * Refuse la modification d'un score dès que la manche suivante porte la moindre
 * saisie — un score (même 0), un vainqueur, un forfait ou un report en attente.
 * La règle vaut aussi pour les admins : réécrire un résultat amont changerait
 * les participants d'un match déjà entamé.
 *
 * La liste des matchs dépendants suit le format : liens de bracket en
 * élimination simple/double, rounds ultérieurs en survie et en ronde suisse (où
 * les appariements sont recalculés depuis le classement). Voir
 * `lib/shared/match-lock.ts`, partagé avec l'interface.
 */
export async function checkDownstreamMatchesHaveNoScores(
  connection: PoolConnection,
  match: MatchRow,
): Promise<void> {
  const [currentRows] = await connection.execute<CurrentMatchRow[]>(
    `SELECT m.round_number, m.status, m.next_winner_match_id, m.next_loser_match_id,
            m.tournament_id, m.phase_id, t.format
     FROM bg_matches m
     JOIN bg_tournaments t ON t.id = m.tournament_id
     WHERE m.id = ?
     LIMIT 1`,
    [match.id],
  );

  const current = currentRows[0];
  // Match indécis : rien n'a encore été propagé, la saisie reste ouverte.
  //
  // « Indécis » se lit sur le **statut**, et non sur l'absence de vainqueur : un
  // match nul est terminé sans en avoir un (`lib/shared/match-outcome.ts`).
  // Lu sur `winner_team_id`, ce garde-fou sortait ici sur toute rencontre close
  // par une égalité — l'arbitrage pouvait donc réécrire un 2-2 de la manche 1
  // alors que la manche 2 était déjà jouée, exactement ce que le verrou
  // interdit, et exactement ce que l'interface annonçait comme verrouillé
  // (`isScoreEditLocked` juge, lui, sur `decided`).
  if (!current || !isMatchPlayed({ status: current.status })) return;

  if (await dependentsHaveScoreInput(connection, current, Number(match.id))) {
    throw new Error("CANNOT_MODIFY_COMPLETED_DEPENDENT_MATCHES");
  }
}

/** Ligne du match corrigé, telle que la lit le verrou. */
type CurrentMatchRow = RowDataPacket & {
  round_number: number;
  status: MatchStatus;
  next_winner_match_id: number | null;
  next_loser_match_id: number | null;
  tournament_id: number;
  phase_id: number | null;
  format: TournamentFormat;
};


/** Un match dépendant de celui-ci porte-t-il la moindre saisie ? */
function dependentsHaveScoreInput(
  connection: PoolConnection,
  current: CurrentMatchRow,
  matchId: number,
): Promise<boolean> {
  if (current.format === "MULTI") return multiPhaseDependentsHaveInput(connection, current, matchId);

  // Survie, ronde suisse et BlueGenji Survie n'ont aucun lien de bracket : les
  // appariements de tout tour ultérieur sont recalculés depuis le classement (ou,
  // en play-off d'endurance, depuis les vainqueurs du tour amont), donc tout ce
  // qui suit dépend de ce résultat. Sans `BG_SURVIE` ici, le mode retombait sur
  // la branche des liens `next_*_match_id` — que son moteur ne renseigne jamais —
  // et le serveur n'opposait donc **aucun** verrou, là où l'interface masquait
  // pourtant le bouton d'édition (`lib/shared/match-lock.ts` classe bien les
  // trois formats ensemble).
  if (current.format === "SURVIVAL" || current.format === "SWISS" || current.format === "BG_SURVIE") {
    return laterRoundsHaveInput(connection, current);
  }
  return bracketDependentsHaveInput(connection, current, matchId);
}

async function multiPhaseDependentsHaveInput(
  connection: PoolConnection,
  current: CurrentMatchRow,
  matchId: number,
): Promise<boolean> {
  // Multi-phases : la règle dépend du format de CHAQUE phase et une phase
  // ultérieure dépend toujours de celle-ci. On délègue au module partagé
  // (`lib/shared/match-lock.ts`) pour que serveur et interface appliquent
  // exactement le même verrou, plutôt que de réécrire la règle en SQL.
  const [rows] = await connection.execute<
    (DependentMatchRow & {
      phase_id: number;
      phase_position: number | null;
      next_winner_match_id: number | null;
      next_loser_match_id: number | null;
    })[]
  >(
    `SELECT ${DEPENDENT_COLUMNS_M}, m.phase_id, p.position AS phase_position,
            m.next_winner_match_id, m.next_loser_match_id
     FROM bg_matches m
     LEFT JOIN bg_tournament_phases p ON p.id = m.phase_id
     WHERE m.tournament_id = ?`,
    [Number(current.tournament_id)],
  );

  const [phaseRows] = await connection.execute<
    (RowDataPacket & { format: PhaseFormat })[]
  >(`SELECT format FROM bg_tournament_phases WHERE id = ? LIMIT 1`, [
    Number(current.phase_id ?? 0),
  ]);

  const states = rows.map((row) => ({
    ...toMatchScoreState(row),
    phaseId: Number(row.phase_id ?? 0),
    phasePosition: nullableId(row.phase_position),
    nextWinnerMatchId: nullableId(row.next_winner_match_id),
    nextLoserMatchId: nullableId(row.next_loser_match_id),
  }));

  const self = states.find((s) => s.id === matchId);
  if (!self) return false;

  return dependentsOrFreshHaveInput(connection, dependentMatches(self, states, "MULTI", phaseRows[0]?.format));
}

/**
 * Les dépendants portent-ils une saisie — dans l'image de la transaction, puis,
 * s'ils y paraissent vierges, **relus sous verrou** ? L'image est figée par la
 * lecture jointe de {@link checkDownstreamMatchesHaveNoScores} : un report
 * concurrent, écrit sous le verrou du match aval et pas encore commité, y est
 * invisible, et la correction réécrirait un résultat dont dépend un match
 * entamé. La relecture verrouillante attend ce report et voit sa saisie une
 * fois commitée. Seules les lignes dépendantes sont verrouillées (par
 * identifiant), sous attente bornée ({@link withShortLockWait}) ; la structure
 * des liens, elle, ne bouge pas sous un report.
 */
async function dependentsOrFreshHaveInput(
  connection: PoolConnection,
  dependents: readonly MatchScoreState[],
): Promise<boolean> {
  if (dependents.some(hasScoreInput)) return true;
  if (dependents.length === 0) return false;
  const ids = dependents.map((dependent) => dependent.id);
  return withShortLockWait(connection, async () => {
    const [rows] = await connection.query<DependentMatchRow[]>(
      `SELECT ${DEPENDENT_COLUMNS} FROM bg_matches WHERE id IN (?) FOR UPDATE`,
      [ids],
    );
    return rows.map(toMatchScoreState).some(hasScoreInput);
  });
}

/**
 * Manches ultérieures de la phase du match : la règle partagée
 * (`laterRoundsHaveScoreInput`), d'abord en lecture d'**instantané** — une
 * saisie déjà visible suffit à refuser, sans rien verrouiller —, puis, si elle
 * n'en voit aucune, **verrouillée** : un report concurrent pas encore commité
 * échappe à l'image de la transaction (voir {@link dependentsOrFreshHaveInput}).
 * L'image vient d'être prise par la lecture jointe qui précède : sous MariaDB
 * (`innodb_snapshot_isolation`), seule une écriture commitée dans cet
 * intervalle de quelques millisecondes vaut un `ER_CHECKREAD`, rejoué
 * (`retryOnDeadlock`) ; l'attente du verrou est bornée.
 */
async function laterRoundsHaveInput(connection: PoolConnection, current: CurrentMatchRow): Promise<boolean> {
  const scope = {
    tournamentId: Number(current.tournament_id),
    phaseId: Number(current.phase_id ?? 0),
    afterRound: Number(current.round_number),
  };
  if (await laterRoundsHaveScoreInput(connection, scope)) return true;
  return laterRoundsHaveScoreInput(connection, { ...scope, lock: true });
}

async function bracketDependentsHaveInput(
  connection: PoolConnection,
  current: CurrentMatchRow,
  matchId: number,
): Promise<boolean> {
  // Élimination : les cibles de bracket, **à travers** les rencontres que le
  // moteur a closes d'office. Un double forfait vide un créneau, l'exemption
  // qui en naît fait monter l'adversaire d'un tour, et corriger le résultat
  // amont défait toute cette chaîne (`./bracket-cascade.ts`) : c'est la
  // première rencontre réellement disputée au bout qui doit verrouiller, pas
  // la cible directe, qui n'a jamais été jouée. Le parcours vit dans le module
  // partagé, pour que l'interface cache le bouton exactement là où le serveur
  // refuse.
  if (current.next_winner_match_id === null && current.next_loser_match_id === null) return false;

  const [rows] = await connection.execute<
    (DependentMatchRow & {
      next_winner_match_id: number | null;
      next_loser_match_id: number | null;
    })[]
  >(
    `SELECT ${DEPENDENT_COLUMNS}, next_winner_match_id, next_loser_match_id
     FROM bg_matches
     WHERE tournament_id = ? AND phase_id = ?`,
    [Number(current.tournament_id), Number(current.phase_id ?? 0)],
  );

  const states = rows.map((row) => ({
    ...toMatchScoreState(row),
    nextWinnerMatchId: nullableId(row.next_winner_match_id),
    nextLoserMatchId: nullableId(row.next_loser_match_id),
  }));
  // Le point de départ du parcours se lit sur la ligne déjà chargée : seuls
  // ses liens d'aval comptent, et ils y sont.
  const self: MatchScoreState = {
    id: matchId,
    roundNumber: Number(current.round_number),
    team1Id: null,
    team2Id: null,
    team1Score: null,
    team2Score: null,
    winnerTeamId: null,
    forfeitTeamId: null,
    decided: true,
    hasPendingReport: false,
    nextWinnerMatchId: nullableId(current.next_winner_match_id),
    nextLoserMatchId: nullableId(current.next_loser_match_id),
  };

  return dependentsOrFreshHaveInput(connection, dependentMatches(self, states, current.format));
}

/**
 * Score à inscrire pour un forfait ponctuel — celui qu'un arbitre déclare sur
 * **une** rencontre, sans que l'équipe quitte le tournoi.
 *
 * Le forfait n'est pas une rencontre blanche : il vaut le score plein du format
 * (FT3 → 3-0). L'écrire en base plutôt que de le laisser à `NULL` est ce qui le
 * fait compter partout de la même façon — bilan de maps des fiches, affichage
 * de la manche, barème d'endurance — sans que chaque lecteur ait à redécouvrir
 * la règle. Le chiffre lui-même vit dans `repository.ts`, partagé avec les
 * abandons des trois modes qui en connaissent un.
 */
async function forfeitScores(
  connection: PoolConnection,
  tournamentId: number,
  match: MatchRow,
  forfeitTeamId: number,
): Promise<{ team1Score: number; team2Score: number }> {
  return forfeitMatchScores(
    connection,
    tournamentId,
    forfeitTeamId === Number(match.team1_id),
    matchRoundKey(match),
  );
}

/**
 * Le forfait déclaré porte-t-il sur une des deux engagées de ce match ?
 *
 * L'interface ne propose que les deux boutons, mais la route accepte n'importe
 * quel entier positif : sans ce contrôle, un `forfeitTeamId` étranger passait en
 * base, et `adminResolveMatch` en déduisait un vainqueur par défaut — l'équipe 1
 * gagnait parce qu'aucune des deux n'était celle qui « déclarait forfait ».
 */
/**
 * Refuse de noter un **score** sur un match qui n'est pas encore entré en
 * lancement — à planifier, ou en attente de son heure
 * (`SCORE_ENTRY_CLOSED_PHASES`, `lib/shared/match-launch.ts`). La règle vaut
 * pour l'arbitrage comme pour les joueurs, quelle que soit l'option du tournoi :
 * un score posé là décrirait une rencontre qui n'a pas pu avoir lieu, et
 * verrouillerait la manche précédente (`match-lock`).
 *
 * Seuls les **scores** sont concernés : un forfait se prononce à tout moment
 * (l'équipe absente n'a pas à attendre l'heure pour être constatée absente), et
 * un match terminé reste corrigible — sa phase est `NONE`.
 *
 * L'option du tournoi (« Horaires par l'arbitrage ») arrive avec les règles de
 * la manche (`loadTournamentMatchRules`), lues une fois par saisie : la ligne
 * du match est déjà verrouillée seule (MariaDB, pas de `FOR UPDATE` sur
 * jointure), et une option basculée entre-temps n'ouvre au pire que ce
 * qu'elle ouvrait juste avant.
 *
 * @throws `MATCH_NOT_IN_LAUNCH`
 */
function assertScoreEntryOpen(match: MatchRow, refereeScheduling: boolean): void {
  const team1Id = match.team1_id === null ? null : Number(match.team1_id);
  const team2Id = match.team2_id === null ? null : Number(match.team2_id);
  // Un lancement posé pour un autre appariement ne lance pas celui-ci
  // (`currentLaunchState`) : même lecture que le report d'un joueur.
  const launchedAt =
    launchPairingKey(team1Id, team2Id) === (match.launch_pairing ?? null)
      ? toIso(match.launched_at ?? null)
      : null;
  const open = isScoreEntryOpen(
    {
      status: match.status,
      team1Id,
      team2Id,
      startAt: toIso(match.start_at ?? null),
      launchedAt,
      refereeScheduling,
    },
    Date.now(),
  );
  if (!open) throw new Error("MATCH_NOT_IN_LAUNCH");
}

/** Maps saisies par l'arbitrage, et qui les a saisies. */
export type AdminMapEntry = { maps: ReadonlyArray<MatchMapInput>; userId: number };

/**
 * Saisie d'arbitrage : un forfait nominatif, ou le détail map par map — seule
 * façon de poser un score (`docs/features/MAP_SCORES.md`), aucun score à la main.
 */
export type AdminScoreEntry = { forfeitTeamId: number } | AdminMapEntry;

/** Ce que « Valider le résultat » accepte en plus : le double forfait. */
export type AdminResolveEntry = AdminScoreEntry | { doubleForfeit: true };

function isForfeitEntry(entry: AdminResolveEntry): entry is { forfeitTeamId: number } {
  return "forfeitTeamId" in entry;
}

function isDoubleForfeitEntry(entry: AdminResolveEntry): entry is { doubleForfeit: true } {
  return "doubleForfeit" in entry && entry.doubleForfeit === true;
}

/**
 * Contrôle d'une saisie map par map de l'arbitrage : fenêtre de saisie
 * ({@link assertScoreEntryOpen}), puis maps contre le format de la manche et le
 * jeu du tournoi (`checkMapList`, la règle du report d'équipe — code de replay
 * facultatif pour l'arbitrage). Une seule lecture du tournoi pour les deux.
 * Rend le score dérivé et le format lu, pour en déduire le vainqueur sans
 * relire le tournoi.
 */
async function checkAdminMaps(
  connection: PoolConnection,
  match: MatchRow,
  maps: ReadonlyArray<MatchMapInput>,
  decisive: boolean,
): Promise<{ format: MatchFormat | null; score: { team1: number; team2: number } }> {
  const { format, game, refereeScheduling, pointTarget, pointTargets } = await loadTournamentMatchRules(
    connection,
    Number(match.tournament_id),
    matchRoundKey(match),
  );
  assertScoreEntryOpen(match, refereeScheduling);
  const check = checkMapList(format, game, maps, { decisive, requireReplayCode: false, pointTarget, pointTargets });
  if (check.error) throw new Error(check.error);
  return { format, score: check.score };
}

/**
 * Effet d'un « Enregistrer » sur la validation d'office d'un report seul :
 * `paused`, elle est suspendue ; `pausedNow`, c'est **cette** saisie qui l'a
 * suspendue (elle ne l'était pas) — l'alerte d'un arbitre qui joue la manche
 * ne part qu'à ce moment-là, pas à chaque nouvelle saisie.
 */
export type AutoValidationPause = { paused: boolean; pausedNow: boolean };

/**
 * Ce qu'« Enregistrer » rend à son appelant : l'effet sur la validation
 * d'office, et la ligne du match **lue sous verrou** (tournoi, engagées,
 * instants de report) — l'appelant n'a pas à la relire.
 */
export type AdminSaveResult = AutoValidationPause & { saved: MatchRow };

/**
 * Note l'avancement d'une rencontre (« Enregistrer ») sans la trancher. Dit si
 * la saisie **suspend** la validation d'office d'un report seul
 * ({@link pauseAutoValidation}).
 */
export async function adminSaveMatchScores(
  connection: PoolConnection,
  matchId: number,
  entry: AdminScoreEntry,
): Promise<AdminSaveResult> {
  const [matches] = await connection.execute<MatchRow[]>(
    `SELECT
      id,
      tournament_id,
      round_number,
      phase_id,
      bracket,
      team1_id,
      team2_id,
      next_winner_match_id,
      next_loser_match_id,
      status,
      winner_team_id,
      start_at,
      launched_at,
      launch_pairing,
      team1_reported_at,
      team2_reported_at,
      score_validation_paused_at IS NOT NULL AS score_validation_paused
     FROM bg_matches
     WHERE id = ?
     LIMIT 1
     FOR UPDATE`,
    [matchId],
  );
  // Lecture **verrouillante** (table seule, MariaDB) : un réordonnancement du
  // seeding (`./seeding`) verrouille les matchs du tournoi avant de juger sa
  // fenêtre puis détruit le plateau. Lu sans verrou, ce match paraissait encore
  // là, l'`UPDATE` attendait la fin du réordonnancement puis ne touchait plus
  // aucune ligne — et la route annonçait un succès. Sous verrou, l'arbitrage
  // attend et reçoit `MATCH_NOT_FOUND`, ou passe avant et ferme la fenêtre.

  if (matches.length === 0) throw new Error("MATCH_NOT_FOUND");
  const match = matches[0];

  // Deux engagés en place, et pas encore tranché (`assertMatchSavable`).
  //
  // Cette route n'écrit que les scores : elle ne recalcule ni le vainqueur ni la
  // suite du plateau. Appliquée à un match déjà tranché, elle le laissait donc
  // affiché « 2-1 » pour l'équipe portée perdante, la qualifiée du tour suivant
  // restant l'ancienne — deux vérités contradictoires en base, sans une erreur.
  // Corriger un résultat acquis passe par `adminResolveMatch`, qui refait le
  // travail en entier.
  //
  // « Tranché » se lit sur le **statut**, pas sur la présence d'un vainqueur :
  // un match nul n'en a pas et est pourtant terminé. Sur `winner_team_id`, il
  // échappait à cette garde — un 2-2 se réécrivait en 3-0 en gardant
  // `status = COMPLETED` et `winner_team_id = NULL`, si bien que la carte
  // annonçait « 3 – 0 » sous la mention « Match nul » et que le rejeu
  // d'endurance en tirait trois maps **de chaque côté**, soit zéro point net.
  assertMatchSavable(match);

  // Pas de verrou aval (`checkDownstreamMatchesHaveNoScores`) : il ne protège
  // qu'un match joué, et seul `COMPLETED` l'est (`isMatchPlayed`) — refusé
  // juste au-dessus. Sa lecture jointe ne servait à rien, sous le verrou du
  // tournoi, à chaque map enregistrée.

  if (isForfeitEntry(entry)) {
    const { forfeitTeamId } = entry;
    assertForfeitBelongsToMatch(match, forfeitTeamId);

    const scores = await forfeitScores(
      connection,
      Number(match.tournament_id),
      match,
      forfeitTeamId,
    );

    await connection.execute(
      `UPDATE bg_matches
       SET team1_score = ?,
           team2_score = ?,
           forfeit_team_id = ?
       WHERE id = ?`,
      [scores.team1Score, scores.team2Score, forfeitTeamId, matchId],
    );
    // Un forfait n'a pas de maps jouées : un détail noté plus tôt ne le décrit
    // plus, que le client ait envoyé des maps ou non.
    await clearMapSets(connection, [matchId], ["FINAL"]);
    return { ...(await pauseAutoValidation(connection, match)), saved: match };
  }

  // Sauvegarde **map par map** : le score se dérive des maps, contrôlées sans
  // exiger un match terminé (l'arbitrage note l'avancement).
  const { maps, userId } = mapEntryOf(entry);
  const { score: derived } = await checkAdminMaps(connection, match, maps, false);
  await connection.execute(
    `UPDATE bg_matches
     SET team1_score = ?,
         team2_score = ?,
         forfeit_team_id = NULL
     WHERE id = ?`,
    [derived.team1, derived.team2, matchId],
  );
  await replaceFinalMaps(connection, matchId, maps, userId);
  return { ...(await pauseAutoValidation(connection, match)), saved: match };
}

/**
 * Réécrit le résultat retenu (`FINAL`) d'un match **dont la ligne est
 * verrouillée par cette transaction**. Sans jeu existant — le cas ordinaire
 * d'une première saisie —, l'insertion part seule (`knownEmpty`) : la lecture
 * verrouillante de l'effacement posait sinon, sur l'intervalle vide qu'il
 * partage avec les matchs voisins, un verrou tenu jusqu'au commit
 * (réconciliations comprises), et le premier report d'un match voisin
 * l'attendait ou s'interbloquait.
 *
 * Un jeu déjà là (saisie map par map, de la deuxième map) se réécrit par clé
 * primaire (`rewriteMapSet`) : seule la map ajoutée s'insère, rien ne verrouille
 * l'intervalle du match voisin.
 *
 * Le jeu se lit **sans verrou** (`loadStoredMapSet`), et il est exact : tout
 * écrivain de `FINAL` tient le verrou du match, que cette transaction a pris
 * **avant** sa première lecture ordinaire (son image est donc postérieure au
 * dernier écrivain, et aucun ne peut plus passer avant le commit).
 */
async function replaceFinalMaps(
  connection: PoolConnection,
  matchId: number,
  maps: ReadonlyArray<MatchMapInput>,
  userId: number,
): Promise<void> {
  const stored = await loadStoredMapSet(connection, matchId, "FINAL");
  await rewriteMapSet(connection, matchId, "FINAL", stored, maps, userId);
}

/**
 * « Enregistrer » sur un match où **une seule** engagée a reporté : la
 * validation d'office est suspendue, sans quoi le score du déclarant
 * remplaçait à l'échéance ce que l'arbitre venait de noter (décision du
 * 2026-10-20, `docs/features/SCORE_DISPUTE_LOCK.md` § Arbitre et report seul).
 * Rien ailleurs : un litige garde son escalade, un match sans proposition n'a
 * rien à suspendre. Ligne déjà verrouillée par l'appelant : un balayage
 * concurrent attend ce commit, puis sa condition (`claimAutoValidation`) relit
 * la suspension et ne touche rien.
 */
async function pauseAutoValidation(connection: PoolConnection, match: MatchRow): Promise<AutoValidationPause> {
  const [result] = await connection.execute<ResultSetHeader>(
    `UPDATE bg_matches m
        SET m.score_validation_paused_at = NOW()
      WHERE m.id = ?
        AND m.status = 'AWAITING_CONFIRMATION'
        AND m.winner_team_id IS NULL
        AND ${SINGLE_REPORT_SQL}`,
    [match.id],
  );
  const paused = result.affectedRows > 0;
  // Ligne lue sous verrou par l'appelant : l'état d'avant ne bouge pas d'ici là.
  return { paused, pausedNow: paused && Number(match.score_validation_paused ?? 0) !== 1 };
}

/**
 * Tranche une rencontre par l'arbitrage : des maps (le score s'en dérive), un
 * forfait nominatif (`forfeitTeamId`) ou un **double forfait** (`doubleForfeit`),
 * exclusifs.
 *
 * Le double forfait (`lib/shared/double-forfeit.ts`) clôt la rencontre sans
 * vainqueur, sans perdant nommé et sans score : chaque moteur y lit une défaite
 * pour les deux. Dans un tableau à élimination, personne ne monte — le créneau
 * d'aval reste vide et devient une exemption —, et corriger un résultat défait
 * d'abord ce que l'ancien avait fait descendre (`./bracket-cascade.ts`).
 */
export async function adminResolveMatch(
  connection: PoolConnection,
  matchId: number,
  entry: AdminResolveEntry,
): Promise<void> {
  const [matches] = await connection.execute<MatchRow[]>(
    `SELECT
      id,
      tournament_id,
      round_number,
      team1_id,
      team2_id,
      next_winner_match_id,
      next_winner_slot,
      next_loser_match_id,
      next_loser_slot,
      winner_team_id,
      phase_id,
      bracket,
      status,
      start_at,
      launched_at,
      launch_pairing
     FROM bg_matches
     WHERE id = ?
     LIMIT 1
     FOR UPDATE`,
    [matchId],
  );
  // Verrouillante pour la même raison qu'`adminSaveMatchScores` : sans elle, un
  // résultat validé pendant un réordonnancement du seeding se perdait en silence.

  if (matches.length === 0) throw new Error("MATCH_NOT_FOUND");
  const match = matches[0];
  if (match.team1_id === null || match.team2_id === null) throw new Error("MATCH_NOT_READY");

  await checkDownstreamMatchesHaveNoScores(connection, match);

  const tournamentId = Number(match.tournament_id);

  const { winnerTeamId, loserTeamId, resultTeam1Score, resultTeam2Score } = await resolveAdminOutcome(
    connection,
    tournamentId,
    match,
    entry,
  );
  const forfeitTeamId = isForfeitEntry(entry) ? entry.forfeitTeamId : undefined;
  const doubleForfeit = isDoubleForfeitEntry(entry);

  // Effets en cascade : ce que l'**ancien** résultat avait fait descendre dans
  // le tableau (une équipe dans un créneau, ou une exemption close d'office
  // faute d'équipe) est défait avant que le nouveau ne soit propagé. Sans effet
  // hors élimination — un match sans lien d'aval n'a rien propagé.
  const reopened = await detachDownstreamOutcome(connection, match, { winnerTeamId, loserTeamId });

  if (reopened > 0) await reopenAfterCascade(connection, tournamentId, match);

  await finalizeMatch(connection, tournamentId, match, {
    team1Score: resultTeam1Score,
    team2Score: resultTeam2Score,
    winnerTeamId,
    loserTeamId,
  });

  await connection.execute(
    `UPDATE bg_matches SET forfeit_team_id = ?, double_forfeit = ? WHERE id = ?`,
    [forfeitTeamId ?? null, doubleForfeit ? 1 : 0, matchId],
  );

  // Détail map par map du résultat retenu (`docs/features/MAP_SCORES.md`) :
  // les maps de l'arbitre sur un score, **rien** sur un forfait — y compris
  // celui qu'une engagée déclare (`./player-forfeit`), dont le score plein
  // pourrait sinon coïncider avec un détail noté plus tôt.
  // Lecture sans verrou (`clearMapSets`) : le forfait déclaré par une engagée
  // passe ici sans rejeu sur interblocage.
  if ("maps" in entry) await replaceFinalMaps(connection, matchId, entry.maps, entry.userId);
  else await clearMapSets(connection, [matchId], ["FINAL"]);

  await tryAutoResolveByes(connection, tournamentId);
}

/** Issue d'une rencontre tranchée par l'arbitrage, avant propagation. */
type AdminOutcome = {
  winnerTeamId: number | null;
  loserTeamId: number | null;
  resultTeam1Score: number | null;
  resultTeam2Score: number | null;
};

/**
 * Déduit l'issue du geste d'arbitrage — double forfait, forfait nominatif ou
 * maps — après l'avoir contrôlé.
 */
async function resolveAdminOutcome(
  connection: PoolConnection,
  tournamentId: number,
  match: MatchRow,
  entry: AdminResolveEntry,
): Promise<AdminOutcome> {
  let winnerTeamId: number | null;
  let loserTeamId: number | null;
  let resultTeam1Score: number | null;
  let resultTeam2Score: number | null;

  if (isDoubleForfeitEntry(entry)) {
    winnerTeamId = null;
    loserTeamId = null;
    // Pas de score, et surtout pas 0-0 : un 0-0 clos sans vainqueur est un
    // **match nul** partout où l'on relit les colonnes (classement du site,
    // fiches, capital d'endurance). Sans score, l'assiette du classement
    // (`playedMatchSql`) l'écarte d'elle-même — aucune rencontre n'a eu lieu.
    resultTeam1Score = null;
    resultTeam2Score = null;
  } else if (isForfeitEntry(entry)) {
    const { forfeitTeamId } = entry;
    assertForfeitBelongsToMatch(match, forfeitTeamId);

    winnerTeamId =
      forfeitTeamId === Number(match.team1_id) ? Number(match.team2_id) : Number(match.team1_id);
    loserTeamId =
      forfeitTeamId === Number(match.team1_id) ? Number(match.team1_id) : Number(match.team2_id);

    // Score plein du format, et non `NULL` : un forfait se compte comme une
    // victoire 3-0 (en FT3), partout où le score d'une manche est relu.
    const scores = await forfeitScores(connection, tournamentId, match, forfeitTeamId);
    resultTeam1Score = scores.team1Score;
    resultTeam2Score = scores.team2Score;
  } else {
    // Résultat **map par map** : le score se dérive des maps, qui doivent
    // décrire un match terminé (vainqueur, ou nul là où le format l'admet).
    // Le vainqueur — ou son absence — vient de `matchWinnerSide`, unique
    // implémentation de la règle : ni vainqueur ni perdant sur un nul, donc
    // rien à propager.
    const { maps } = mapEntryOf(entry);
    const { format, score: derived } = await checkAdminMaps(connection, match, maps, true);
    const side = matchWinnerSide(format, derived.team1, derived.team2);
    ({ winnerTeamId, loserTeamId } = sideTeamIds(side, match.team1_id, match.team2_id));
    resultTeam1Score = derived.team1;
    resultTeam2Score = derived.team2;
  }

  return { winnerTeamId, loserTeamId, resultTeam1Score, resultTeam2Score };
}

/**
 * Une exemption rouverte peut appartenir à un tournoi **déjà clos** : c'est
 * même le cas ordinaire — un double forfait en demi-finale fait de la finale
 * une exemption, et le tableau se termine dans la même transaction. Corriger
 * ce double forfait rouvre la finale ; le tournoi doit repartir avec elle,
 * sinon il resterait « terminé » sur une rencontre que plus personne ne peut
 * saisir (`reportMatchScore` exige `RUNNING`, l'entretien ne visite que
 * `RUNNING`). Il se reclôt de lui-même si le tableau est de nouveau complet.
 */
async function reopenAfterCascade(
  connection: PoolConnection,
  tournamentId: number,
  match: MatchRow,
): Promise<void> {
  const phaseId = Number(match.phase_id ?? 0);
  const phaseFinished =
    phaseId > 0 &&
    (
      await connection.execute<(RowDataPacket & { state: string })[]>(
        `SELECT state FROM bg_tournament_phases WHERE id = ? LIMIT 1`,
        [phaseId],
      )
    )[0][0]?.state === "FINISHED";

  if (await reopenTournament(connection, tournamentId)) {
    // Dans un tournoi multi-phases clos, la phase du match est la dernière :
    // elle doit repartir elle aussi, `reconcilePhases` n'avançant qu'une
    // phase `RUNNING` d'un tournoi en cours.
    if (phaseFinished) {
      await connection.execute(
        `UPDATE bg_tournament_phases SET state = 'RUNNING', finished_at = NULL WHERE id = ?`,
        [phaseId],
      );
    }
  } else if (phaseFinished) {
    // Tournoi en cours, phase du match **déjà close** : une phase suivante a
    // été lancée sur ses qualifiées. Rouvrir une rencontre ici la laisserait
    // à jamais « à jouer » — `reconcilePhases` ne relit que la phase
    // courante — et les qualifiées ne suivraient pas. On refuse : la
    // correction passe par un retour en arrière, qui défait la phase suivante.
    throw new Error("CANNOT_MODIFY_COMPLETED_DEPENDENT_MATCHES");
  }
}
