import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";

/**
 * L'instantané partagé est la pièce maîtresse de la refonte : c'est lui qui fait
 * qu'un score rapporté devant cent spectateurs coûte **un** calcul et non cent.
 *
 * Cette propriété-là ne peut pas être vérifiée depuis `tournament-broadcast`,
 * qui remplace ce module par un bouchon : son « ne calcule qu'une fois pour
 * toute la salle » prouve seulement que la salle n'appelle qu'une fois. On
 * exerce donc ici le vrai module, base bouchonnée — comme le fait déjà
 * `state-running-maintenance.test.ts`.
 */
jest.mock("@/lib/server/tournaments/repository");
jest.mock("@/lib/server/tournaments/state");
jest.mock("@/lib/server/tournaments/list-cache");
jest.mock("@/lib/server/landing-cache");
jest.mock("@/lib/server/ranking-cache");
jest.mock("@/lib/server/stats-cache");
jest.mock("@/lib/server/solo-entries-service");
jest.mock("@/lib/server/database");
// Les formats à classement chargent leurs métadonnées : hors sujet ici, et elles
// exigeraient une vraie base.
jest.mock("@/lib/server/tournaments/swiss");
jest.mock("@/lib/server/tournaments/bg-survie/meta");
// Le classement du site rejoue tout `bg_matches` : bouchonné, seul compte ici
// l'ordre qu'il rend.
jest.mock("@/lib/server/ranking-service");
jest.mock("@/lib/server/tournaments/player-pushes");
jest.mock("@/lib/server/tournaments/match-maps");
jest.mock("@/lib/server/tournaments/match-casters");
jest.mock("@/lib/server/tournaments/round-maps");

import {
  attachPointTargets,
  castersOnReadStreams,
  castersOnUnreadStream,
  getTournamentSnapshot,
  getTournamentSnapshotFrame,
  invalidateTournamentSnapshot,
  snapshotFrameOf,
  SNAPSHOT_TTL_MS,
} from "@/lib/server/tournaments/snapshot";
import { STATE_CATCH_UP_MS } from "@/lib/server/tournament-broadcast";
import {
  getMatchRows,
  getRegistrationRows,
  getTournamentListRow,
  loadTournamentRow,
} from "@/lib/server/tournaments/repository";
import { hasPendingStateTransition, syncTournamentState, writesRegistrations } from "@/lib/server/tournaments/state";
import * as live from "@/lib/server/live";
import { invalidateTournamentLists } from "@/lib/server/tournaments/list-cache";
import { invalidateLandingAggregates, invalidateLandingLive } from "@/lib/server/landing-cache";
import { invalidateTeamRanking, invalidateTeamRankingForScore } from "@/lib/server/ranking-cache";
import { invalidateStats } from "@/lib/server/stats-cache";
import { getDatabase } from "@/lib/server/database";
import { loadMapsByMatch } from "@/lib/server/tournaments/match-maps";
import { loadMatchCasters, loadMatchStreams } from "@/lib/server/tournaments/match-casters";
import { loadMapRules } from "@/lib/server/tournaments/round-maps";
import { EMPTY_MAP_RULES, type RoundKey } from "@/lib/shared/round-maps";
import { loadSwissMeta } from "@/lib/server/tournaments/swiss";
import { loadEnduranceMeta } from "@/lib/server/tournaments/bg-survie/meta";
import { rankEntrantsBySiteRanking } from "@/lib/server/ranking-service";
import { clearCache } from "@/lib/server/cache";
import { dispatchMatchStartNotices } from "@/lib/server/tournaments/player-pushes";
// Simulé pour toute la suite (`tests/setup-env.cjs`) : on vérifie ici qu'il est déclenché.
import { dispatchLobbyBriefs } from "@/lib/server/tournaments/lobby-brief";
import type { TournamentListRow, TournamentRow } from "@/lib/server/tournaments/_internal";
import { fakePool } from "../../helpers/sql-double";
import { bracketMatch } from "../../helpers/bracket-match";
import { ACTIONABLE_EXPIRED_REPORT_SQL } from "@/lib/server/tournaments/score-report-sql";
import type { RowOverrides } from "../../helpers/row-overrides";
import {
  matchRow,
  registrationRow,
  tournamentListRow,
  tournamentRow,
} from "../../helpers/tournament-rows";

const TOURNAMENT_ID = 5;

/** Ligne de tournoi en cours, plateau déjà construit : aucun entretien requis. */
function runningRow(overrides: RowOverrides<TournamentRow> = {}): TournamentRow {
  const past = new Date(Date.now() - 86_400_000);
  return tournamentRow({
    id: TOURNAMENT_ID,
    state: "RUNNING",
    format: "SINGLE",
    participant_type: "TEAM",
    finished_at: null,
    registration_open_at: past,
    registration_close_at: past,
    start_at: past,
    bracket_size: 8,
    ...overrides,
  });
}

/** Ligne de liste, telle que `mapCard` l'attend. */
function listRow(overrides: RowOverrides<TournamentListRow> = {}): TournamentListRow {
  const past = new Date(Date.now() - 86_400_000);
  return tournamentListRow({
    id: TOURNAMENT_ID,
    name: "Tournoi",
    state: "RUNNING",
    start_visibility_at: past,
    registration_open_at: past,
    registration_close_at: past,
    start_at: past,
    bracket_size: 8,
    created_at: past,
    registered_teams: 2,
    ...overrides,
  });
}

/**
 * Connexion bouchonnée : le module en emprunte une pour lire, et une seconde
 * (transactionnelle) quand l'entretien s'impose.
 */
const connection = {
  release: jest.fn(),
  beginTransaction: jest.fn(async () => undefined),
  commit: jest.fn(async () => undefined),
  rollback: jest.fn(async () => undefined),
  // Verrou du tournoi pris en première instruction de l'entretien.
  execute: jest.fn(async (_sql: string) => [[{ id: 1 }]]),
  // Délai de verrou court (`withShortLockWait`).
  query: jest.fn(async (_sql: string) => [[]]),
};
let expiredRows: unknown[] = [];

beforeEach(() => {
  jest.clearAllMocks();
  clearCache();
  expiredRows = [];

  jest.mocked(loadMapsByMatch).mockResolvedValue(new Map());
  jest.mocked(loadMapRules).mockResolvedValue(EMPTY_MAP_RULES);
  jest.mocked(loadMatchCasters).mockResolvedValue(new Map());
  jest.mocked(loadMatchStreams).mockResolvedValue(new Map());
  jest.mocked(getDatabase).mockResolvedValue(fakePool({
    getConnection: jest.fn(async () => connection),
    execute: jest.fn(async () => [expiredRows]),
  }));

  jest.mocked(loadTournamentRow).mockResolvedValue(runningRow());
  jest.mocked(hasPendingStateTransition).mockResolvedValue(false);
  jest.mocked(syncTournamentState).mockResolvedValue({
    row: runningRow(),
    stateChanged: false,
    contentChanged: false,
    launchesChanged: false,
  });
  jest.mocked(getTournamentListRow).mockResolvedValue(listRow());
  jest.mocked(getRegistrationRows).mockResolvedValue([]);
  jest.mocked(getMatchRows).mockResolvedValue([]);
  jest.mocked(loadSwissMeta).mockResolvedValue(null);
  jest.mocked(loadEnduranceMeta).mockResolvedValue(null);
});

afterEach(() => {
  clearCache();
  jest.restoreAllMocks();
});

describe("getTournamentSnapshotFrame — mutualisation", () => {
  it("ne construit qu'un instantané pour cent lecteurs simultanés", async () => {
    // La propriété qui justifie toute la refonte : avant, chacun reconstruisait
    // le détail pour lui-même — cent fois le même travail, en même temps, sur un
    // pool de 25 connexions.
    const readers = Array.from({ length: 100 }, () => getTournamentSnapshotFrame(TOURNAMENT_ID));
    const frames = await Promise.all(readers);

    expect(getTournamentListRow).toHaveBeenCalledTimes(1);
    // Tous repartent avec exactement la même trame, encodée une seule fois.
    for (const frame of frames) expect(frame).toBe(frames[0]);
  });

  it("resert l'instantané en cache aux lectures suivantes", async () => {
    await getTournamentSnapshotFrame(TOURNAMENT_ID);
    await getTournamentSnapshotFrame(TOURNAMENT_ID);

    expect(getTournamentListRow).toHaveBeenCalledTimes(1);
  });

  it("le reconstruit dès qu'une écriture l'invalide", async () => {
    // C'est ce qui permet une durée de vie confortable sans jamais afficher un
    // score périmé.
    await getTournamentSnapshotFrame(TOURNAMENT_ID);
    invalidateTournamentSnapshot(TOURNAMENT_ID);
    await getTournamentSnapshotFrame(TOURNAMENT_ID);

    expect(getTournamentListRow).toHaveBeenCalledTimes(2);
  });

  it("porte une empreinte qui suit le contenu", async () => {
    const first = await getTournamentSnapshotFrame(TOURNAMENT_ID);

    invalidateTournamentSnapshot(TOURNAMENT_ID);
    jest.mocked(getTournamentListRow).mockResolvedValue(
      listRow({ registered_teams: 3 }),
    );
    const second = await getTournamentSnapshotFrame(TOURNAMENT_ID);

    expect(second!.version).not.toBe(first!.version);
  });

  it("rend null pour un tournoi inexistant", async () => {
    jest.mocked(loadTournamentRow).mockResolvedValue(null);
    expect(await getTournamentSnapshot(TOURNAMENT_ID)).toBeNull();
  });

  it("expire avant le rattrapage d'une bascule manquée par la salle", () => {
    // Relire avant l'expiration resservirait le même instantané périmé.
    expect(STATE_CATCH_UP_MS).toBeGreaterThan(SNAPSHOT_TTL_MS);
  });

  it("expose l'instantané encodé comme une vue sur la trame, sans copie", async () => {
    // La trame de connexion et la compression du flux réutilisent ces octets :
    // ils doivent redonner exactement l'instantané, version comprise.
    const frame = (await getTournamentSnapshotFrame(TOURNAMENT_ID))!;
    expect(frame.snapshotJson.buffer).toBe(frame.frame.buffer);
    expect(JSON.parse(new TextDecoder().decode(frame.snapshotJson))).toEqual(
      JSON.parse(JSON.stringify(frame.snapshot)),
    );
  });

  it("retrouve la trame depuis l'instantané qu'elle a produit, et seulement lui", async () => {
    const frame = (await getTournamentSnapshotFrame(TOURNAMENT_ID))!;
    expect(snapshotFrameOf(frame.snapshot)).toBe(frame);
    // Un objet recomposé (un test, une copie) n'y figure pas : l'appelant
    // retombe alors sur la sérialisation.
    expect(snapshotFrameOf({ ...frame.snapshot })).toBeNull();
  });
});

describe("getTournamentSnapshotFrame — entretien à la lecture", () => {
  it("n'ouvre aucune transaction quand il n'y a rien à faire", async () => {
    await getTournamentSnapshotFrame(TOURNAMENT_ID);
    expect(syncTournamentState).not.toHaveBeenCalled();
  });

  it("déclenche une bascule d'état en retard, quel que soit l'état courant", async () => {
    // Auparavant l'entretien était réservé aux tournois déjà `RUNNING` : la page
    // d'un tournoi dont l'heure de début était passée restait aux inscriptions
    // jusqu'à ce que quelqu'un aille charger la liste.
    jest.mocked(loadTournamentRow).mockResolvedValue(
      runningRow({ state: "REGISTRATION" }),
    );
    jest.mocked(hasPendingStateTransition).mockResolvedValue(true);

    await getTournamentSnapshotFrame(TOURNAMENT_ID);

    expect(syncTournamentState).toHaveBeenCalled();
  });

  // Tirage au sort (`RANDOM_SEEDING.md`) : dû sans changement d'état.
  describe("tirage au sort", () => {
    const HOUR = 3_600_000;
    const waitingRow = () =>
      runningRow({
        state: "UPCOMING",
        registration_close_at: new Date(Date.now() - HOUR),
        start_at: new Date(Date.now() + HOUR),
        random_seeding: 1,
        random_seeding_drawn_at: null,
      });

    beforeEach(() => {
      jest.mocked(writesRegistrations).mockImplementation((state) => state === "UPCOMING" || state === "REGISTRATION");
    });

    it("entretient un tirage dû, verrou du tournoi en première instruction", async () => {
      jest.mocked(loadTournamentRow).mockResolvedValue(waitingRow());
      const order: string[] = [];
      connection.execute.mockImplementation(async (sql: string) => {
        order.push(/FOR UPDATE/.test(sql) ? "lock" : sql);
        return [[{ id: 1 }]];
      });
      jest.mocked(syncTournamentState).mockImplementation(async () => {
        order.push("sync");
        return { row: waitingRow(), stateChanged: false, contentChanged: true, launchesChanged: false, randomDrawn: true };
      });
      const publish = jest.spyOn(live, "publishTournamentEvent");

      await getTournamentSnapshotFrame(TOURNAMENT_ID);

      expect(order).toEqual(["lock", "sync"]);
      // Les flux ouverts relisent l'aperçu, sans jeter l'instantané en cours.
      expect(publish).toHaveBeenCalledWith(expect.objectContaining({ type: "updated", tournamentId: TOURNAMENT_ID }));
      expect(getTournamentListRow).toHaveBeenCalledTimes(1);
    });

    it("ne prévient personne quand l'entretien n'a rien tiré", async () => {
      jest.mocked(loadTournamentRow).mockResolvedValue(waitingRow());
      const publish = jest.spyOn(live, "publishTournamentEvent");

      await getTournamentSnapshotFrame(TOURNAMENT_ID);

      expect(syncTournamentState).toHaveBeenCalled();
      expect(publish).not.toHaveBeenCalled();
    });

    it("n'entretient rien pour un tirage déjà fait", async () => {
      jest.mocked(loadTournamentRow).mockResolvedValue(
        runningRow({ ...waitingRow(), random_seeding_drawn_at: new Date() }),
      );
      await getTournamentSnapshotFrame(TOURNAMENT_ID);
      expect(syncTournamentState).not.toHaveBeenCalled();
    });

    it("ne prend pas le verrou du tournoi en tête de l'entretien d'un tournoi en cours", async () => {
      jest.mocked(loadTournamentRow).mockResolvedValue(runningRow({ bracket_size: null }));
      connection.execute.mockClear();

      await getTournamentSnapshotFrame(TOURNAMENT_ID);

      expect(syncTournamentState).toHaveBeenCalled();
      expect(connection.execute).not.toHaveBeenCalled();
    });
  });

  it("construit le plateau manquant d'un tournoi en cours", async () => {
    jest.mocked(loadTournamentRow).mockResolvedValue(
      runningRow({ bracket_size: null }),
    );

    await getTournamentSnapshotFrame(TOURNAMENT_ID);

    expect(syncTournamentState).toHaveBeenCalled();
  });

  it.each<TournamentRow["format"]>(["MULTI", "SWISS", "BG_SURVIE"])(
    "n'ouvre aucune transaction pour un tournoi %s dont `bracket_size` est nul",
    async (format) => {
      // `bracket_size` ne décrit que les formats à plateau, et seul l'un d'eux
      // le renseigne : en `MULTI` la taille vit sur `bg_tournament_phases`, si
      // bien que cette colonne reste **définitivement** nulle. Sans filtre de
      // format, chaque reconstruction d'instantané d'un multi-phases en cours
      // ouvrait une transaction d'entretien — juste ce que ce module promet
      // d'éviter.
      jest.mocked(loadTournamentRow).mockResolvedValue(
        runningRow({ format, bracket_size: null }),
      );

      await getTournamentSnapshotFrame(TOURNAMENT_ID);

      expect(syncTournamentState).not.toHaveBeenCalled();
    },
  );

  it("arbitre un report de score expiré", async () => {
    expiredRows = [{ due: 1 }];

    await getTournamentSnapshotFrame(TOURNAMENT_ID);

    expect(syncTournamentState).toHaveBeenCalled();
  });

  // Poules : les scores prennent le tournoi d'abord ; l'entretien matchs d'abord
  // s'interbloquait avec eux (`GROUP_STAGE.md` § Verrous).
  it.each([
    { phase: 12, locks: ["FROM bg_tournaments", "FROM bg_matches FORCE INDEX (idx_bg_matches_phase_round)"] },
    { phase: null, locks: [] },
  ])("report expiré, phase de poules $phase : verrous pris avant l'entretien", async ({ phase, locks }) => {
    expiredRows = [{ due: 1, group_phase_id: phase }];
    connection.execute.mockClear();
    connection.execute.mockImplementation(async () => [[{ id: 1 }]]);

    await getTournamentSnapshotFrame(TOURNAMENT_ID);

    const syncAt = jest.mocked(syncTournamentState).mock.invocationCallOrder[0];
    const before = connection.execute.mock.calls.filter((_, index) => connection.execute.mock.invocationCallOrder[index] < syncAt);
    expect(before).toHaveLength(locks.length);
    locks.forEach((table, index) => {
      expect(before[index][0]).toContain(table);
      expect(before[index][0]).toContain("FOR UPDATE");
    });
  });

  it.each(["ER_LOCK_DEADLOCK", "ER_CHECKREAD"])("%s pendant l'entretien : l'instantané sort sur l'état d'avant", async (code) => {
    expiredRows = [{ due: 1 }];
    jest.spyOn(console, "warn").mockImplementation(() => undefined);
    jest.mocked(syncTournamentState).mockRejectedValue(Object.assign(new Error("contention"), { code }));

    await expect(getTournamentSnapshotFrame(TOURNAMENT_ID)).resolves.not.toBeNull();
    expect(connection.rollback).toHaveBeenCalledTimes(1);
  });

  it("entretient un lancement dû : c'est la lecture que la salle fait à l'heure dite", async () => {
    // Heure de départ atteinte sans ouverture, ou lancement d'office échu : la
    // salle se réveille à cet instant (`nextRoomWakeAt`) et relit l'instantané,
    // qui doit donc jouer l'entretien — sinon il rendait un plateau inchangé.
    const execute = jest.fn(async (sql: string) =>
      sql.includes("AS due") ? [[{ due: 1 }]] : [[]],
    );
    jest.mocked(getDatabase).mockResolvedValue(
      fakePool({ getConnection: jest.fn(async () => connection), execute }),
    );

    await getTournamentSnapshotFrame(TOURNAMENT_ID);

    expect(syncTournamentState).toHaveBeenCalled();
    const dueQueries = execute.mock.calls.map(([sql]) => sql).filter((sql) => sql.includes("AS due"));
    // Une seule requête pour les deux entretiens, posée sur la ligne du
    // tournoi ; même condition de lancement que le balayage passif.
    expect(dueQueries).toHaveLength(1);
    expect(dueQueries[0]).toContain("score_deadline_at <= NOW()");
    // Un litige déjà escaladé n'ouvre pas d'entretien : il attend un arbitre.
    expect(dueQueries[0]).toContain(ACTIONABLE_EXPIRED_REPORT_SQL);
    expect(dueQueries[0]).toContain("t.referee_scheduling = 0");
    expect(dueQueries[0]).toContain("lobby_opened_at IS NULL");
    expect(dueQueries[0]).not.toContain("JOIN");
  });

  it("déclenche les notifications de départ quand la lecture ouvre un lancement", async () => {
    jest.mocked(dispatchMatchStartNotices).mockResolvedValue(0);
    expiredRows = [{ due: 1 }];
    jest.mocked(syncTournamentState).mockResolvedValue({
      row: runningRow(),
      stateChanged: false,
      contentChanged: false,
      launchesChanged: true,
    });

    await getTournamentSnapshotFrame(TOURNAMENT_ID);
    // Import dynamique, jamais attendu : on laisse la promesse se résoudre.
    await new Promise((resolve) => setImmediate(resolve));

    expect(dispatchMatchStartNotices).toHaveBeenCalledTimes(1);
    // Le brief du salon part de la même ouverture.
    expect(dispatchLobbyBriefs).toHaveBeenCalledTimes(1);
    // Le direct de l'accueil se relit aussitôt (lancement d'office, caster retiré).
    expect(invalidateLandingLive).toHaveBeenCalledTimes(1);
  });

  it("ne relance pas les notifications quand aucun lancement n'a bougé", async () => {
    expiredRows = [{ due: 1 }];
    await getTournamentSnapshotFrame(TOURNAMENT_ID);
    await new Promise((resolve) => setImmediate(resolve));
    expect(dispatchMatchStartNotices).not.toHaveBeenCalled();
    expect(dispatchLobbyBriefs).not.toHaveBeenCalled();
    expect(invalidateLandingLive).not.toHaveBeenCalled();
  });

  it("n'entretient pas quand aucun lancement n'est dû", async () => {
    await getTournamentSnapshotFrame(TOURNAMENT_ID);
    expect(syncTournamentState).not.toHaveBeenCalled();
  });

  it("fait connaître aux listes une bascule déclenchée à la lecture", async () => {
    // La même bascule déclenchée depuis la liste publie un événement ; sans ce
    // pendant, un tournoi démarré parce qu'un spectateur a ouvert sa page
    // resterait annoncé « Inscriptions » dans la liste en cache.
    jest.mocked(hasPendingStateTransition).mockResolvedValue(true);
    jest.mocked(syncTournamentState).mockResolvedValue({
      row: runningRow(),
      stateChanged: true,
      contentChanged: false,
      launchesChanged: false,
    });

    await getTournamentSnapshotFrame(TOURNAMENT_ID);

    expect(invalidateTournamentLists).toHaveBeenCalled();
  });

  it("fait connaître aux listes un plateau créé à la lecture", async () => {
    // Le moteur ne publie plus depuis le fond de sa transaction : il rend
    // `contentChanged`, et c'est ici — après le commit — que la liste apprend
    // que `bracket_size` a bougé.
    jest.mocked(loadTournamentRow).mockResolvedValue(
      runningRow({ bracket_size: null }),
    );
    jest.mocked(syncTournamentState).mockResolvedValue({
      row: runningRow({ bracket_size: 8 }),
      stateChanged: false,
      contentChanged: true,
      launchesChanged: false,
    });

    await getTournamentSnapshotFrame(TOURNAMENT_ID);

    expect(invalidateTournamentLists).toHaveBeenCalled();
  });

  it("vide aussi classement, bilans et vitrine quand une manche est tranchée à la lecture", async () => {
    // Même mesure que `publishUpdatedEvent`, qu'emprunte la même bascule passée
    // par la passe de fond : sans quoi le classement du site et la vitrine
    // garderaient l'ancien résultat selon le chemin qui a entretenu le tournoi.
    jest.mocked(hasPendingStateTransition).mockResolvedValue(true);
    jest.mocked(syncTournamentState).mockResolvedValue({
      row: runningRow(),
      stateChanged: false,
      contentChanged: true,
      launchesChanged: false,
    });

    await getTournamentSnapshotFrame(TOURNAMENT_ID);

    // PNG d'aperçu au plus une fois par fenêtre : jamais le vidage complet.
    expect(invalidateTeamRankingForScore).toHaveBeenCalled();
    expect(invalidateTeamRanking).not.toHaveBeenCalled();
    expect(invalidateStats).toHaveBeenCalled();
    expect(invalidateLandingAggregates).toHaveBeenCalled();
  });

  it("vide classement, bilans et vitrine sur une bascule d'état (clôture comprise)", async () => {
    jest.mocked(hasPendingStateTransition).mockResolvedValue(true);
    jest.mocked(syncTournamentState).mockResolvedValue({
      row: runningRow(),
      stateChanged: true,
      contentChanged: false,
      launchesChanged: false,
    });

    await getTournamentSnapshotFrame(TOURNAMENT_ID);

    // PNG d'aperçu au plus une fois par fenêtre : jamais le vidage complet.
    expect(invalidateTeamRankingForScore).toHaveBeenCalled();
    expect(invalidateTeamRanking).not.toHaveBeenCalled();
    expect(invalidateStats).toHaveBeenCalled();
    expect(invalidateLandingAggregates).toHaveBeenCalled();
  });

  it("ne touche pas aux listes pour un simple lancement de match", async () => {
    // Un lancement ne change que ce plateau, qui est justement en train d'être
    // reconstruit : aucune carte de la liste ne le montre.
    jest.mocked(hasPendingStateTransition).mockResolvedValue(true);
    jest.mocked(syncTournamentState).mockResolvedValue({
      row: runningRow(),
      stateChanged: false,
      contentChanged: false,
      launchesChanged: true,
    });

    await getTournamentSnapshotFrame(TOURNAMENT_ID);

    expect(invalidateTournamentLists).not.toHaveBeenCalled();
    expect(invalidateTeamRankingForScore).not.toHaveBeenCalled();
    expect(invalidateStats).not.toHaveBeenCalled();
    expect(invalidateLandingAggregates).not.toHaveBeenCalled();
  });

  it("ne touche pas aux listes quand rien n'a basculé", async () => {
    jest.mocked(hasPendingStateTransition).mockResolvedValue(true);

    await getTournamentSnapshotFrame(TOURNAMENT_ID);

    expect(invalidateTournamentLists).not.toHaveBeenCalled();
  });
});

describe("getTournamentSnapshot — provenance de l'ordre de seeding", () => {
  it("annonce l'ordre d'inscription pour un format à plateau", async () => {
    const snapshot = await getTournamentSnapshot(TOURNAMENT_ID);
    expect(snapshot?.seedingSource).toBe("REGISTRATION");
  });

  it("annonce le classement du site pour un format à classement", async () => {
    jest.mocked(loadTournamentRow).mockResolvedValue(runningRow({ format: "SWISS" }));
    jest.mocked(syncTournamentState).mockResolvedValue({
      row: runningRow({ format: "SWISS" }),
      stateChanged: false,
      contentChanged: false,
      launchesChanged: false,
    });
    jest.mocked(getTournamentListRow).mockResolvedValue(listRow({ format: "SWISS" }));

    const snapshot = await getTournamentSnapshot(TOURNAMENT_ID);
    expect(snapshot?.seedingSource).toBe("RANKING");
  });

  it("annonce l'ordre du staff dès que manual_seeding est posé, format à classement compris", async () => {
    // Sans quoi l'interface continuerait d'avertir « ce n'est pas le tirage »
    // alors que le staff vient précisément de le fixer.
    jest.mocked(loadTournamentRow).mockResolvedValue(
      runningRow({ format: "SWISS", manual_seeding: 1 }),
    );
    jest.mocked(syncTournamentState).mockResolvedValue({
      row: runningRow({ format: "SWISS", manual_seeding: 1 }),
      stateChanged: false,
      contentChanged: false,
      launchesChanged: false,
    });
    jest.mocked(getTournamentListRow).mockResolvedValue(listRow({ format: "SWISS" }));

    const snapshot = await getTournamentSnapshot(TOURNAMENT_ID);
    expect(snapshot?.seedingSource).toBe("MANUAL");
  });
});

describe("getTournamentSnapshot — inscrites rangées par le classement du site", () => {
  /** Tournoi aux inscriptions (ou clos, selon `state`), dans le format donné. */
  function preLaunch(
    format: TournamentRow["format"],
    state: TournamentRow["state"] = "REGISTRATION",
    manualSeeding = 0,
  ) {
    const row = runningRow({ format, state, manual_seeding: manualSeeding, bracket_size: null });
    jest.mocked(loadTournamentRow).mockResolvedValue(row);
    jest.mocked(syncTournamentState).mockResolvedValue({
      row,
      stateChanged: false,
      contentChanged: false,
      launchesChanged: false,
    });
    jest.mocked(getTournamentListRow).mockResolvedValue(listRow({ format, state }));
  }

  // Ordre d'arrivée : Alpha, Beta, Gamma (seeds 1, 2, 3).
  const arrivals = [
    registrationRow({ team_id: 1, team_name: "Alpha", seed: 1 }),
    registrationRow({ team_id: 2, team_name: "Beta", seed: 2 }),
    registrationRow({ team_id: 3, team_name: "Gamma", seed: 3 }),
  ];

  beforeEach(() => {
    jest.mocked(getRegistrationRows).mockResolvedValue(arrivals);
    // Classement du site : Gamma, Alpha, Beta.
    const rank: Record<string, number> = { Gamma: 0, Alpha: 1, Beta: 2 };
    jest.mocked(rankEntrantsBySiteRanking).mockImplementation(async (_connection, entrants) =>
      [...entrants].sort((a, b) => rank[a.teamName] - rank[b.teamName]),
    );
  });

  /** Classement suisse chargé par l'instantané : il porte les rangs figés au lancement. */
  function frozenSwiss(seeds: Array<[number, number]>) {
    jest.mocked(loadSwissMeta).mockResolvedValue({
      cancellableForfeitTeamIds: [],
      totalRounds: 3,
      currentRound: 1,
      pointsForWin: 3,
      pointsForDraw: 1,
      pointsForLoss: 0,
      pointsForBye: 3,
      tiebreakers: [],
      standings: seeds.map(([teamId, seed]) => ({
        teamId,
        teamName: `Équipe ${teamId}`,
        logoUrl: null,
        seed,
        points: 0,
        wins: 0,
        draws: 0,
        losses: 0,
        byes: 0,
        buchholz: 0,
        status: "ACTIVE",
        rank: seed,
      })),
    });
  }

  const order = (snapshot: Awaited<ReturnType<typeof getTournamentSnapshot>>) =>
    snapshot?.registrations.map((reg) => [reg.teamName, reg.seed]);

  it.each<[TournamentRow["format"], TournamentRow["state"]]>([
    ["BG_SURVIE", "REGISTRATION"],
    ["BG_SURVIE", "UPCOMING"],
    ["SWISS", "REGISTRATION"],
    ["SWISS", "UPCOMING"],
  ])("range une %s en %s dans l'ordre du classement, rangs renumérotés", async (format, state) => {
    preLaunch(format, state);

    const snapshot = await getTournamentSnapshot(TOURNAMENT_ID);

    expect(order(snapshot)).toEqual([
      ["Gamma", 1],
      ["Alpha", 2],
      ["Beta", 3],
    ]);
    // Lecture mutualisée : l'instantané n'écrit rien, il n'a pas à rejouer
    // tout `bg_matches` à chaque construction.
    // Double partiel de connexion : Jest 30 confronte les arguments à la
    // signature simulée, d'où le `as never` (cf. CLAUDE.md, « Tests »).
    // Les lignes déjà lues sont triées telles quelles : pas de seconde lecture
    // des inscriptions.
    expect(rankEntrantsBySiteRanking).toHaveBeenCalledWith(
      connection as never,
      expect.arrayContaining([expect.objectContaining({ teamName: "Alpha" })]),
      { transactional: false },
    );
  });

  it("garde l'ordre d'arrivée d'un format à plateau", async () => {
    preLaunch("SINGLE");

    const snapshot = await getTournamentSnapshot(TOURNAMENT_ID);

    expect(order(snapshot)).toEqual([
      ["Alpha", 1],
      ["Beta", 2],
      ["Gamma", 3],
    ]);
    expect(rankEntrantsBySiteRanking).not.toHaveBeenCalled();
  });

  it("garde l'ordre saisi par le staff", async () => {
    preLaunch("BG_SURVIE", "REGISTRATION", 1);

    const snapshot = await getTournamentSnapshot(TOURNAMENT_ID);

    expect(snapshot?.seedingSource).toBe("MANUAL");
    expect(order(snapshot)?.map(([name]) => name)).toEqual(["Alpha", "Beta", "Gamma"]);
    expect(rankEntrantsBySiteRanking).not.toHaveBeenCalled();
  });

  it("suit, une fois lancé, les rangs figés au coup d'envoi et non la cote du moment", async () => {
    // Les matchs du tournoi font bouger les cotes : le tirage, lui, est fait.
    preLaunch("SWISS", "RUNNING");
    frozenSwiss([[2, 1], [3, 2], [1, 3]]);

    const snapshot = await getTournamentSnapshot(TOURNAMENT_ID);

    expect(order(snapshot)).toEqual([
      ["Beta", 1],
      ["Gamma", 2],
      ["Alpha", 3],
    ]);
    expect(rankEntrantsBySiteRanking).not.toHaveBeenCalled();
  });

  it("range en dernier, sans rang, une engagée absente du tirage figé", async () => {
    preLaunch("SWISS", "FINISHED");
    frozenSwiss([[3, 1]]);

    const snapshot = await getTournamentSnapshot(TOURNAMENT_ID);

    // Alpha puis Beta gardent leur ordre d'arrivée, après la seule rangée.
    expect(order(snapshot)).toEqual([
      ["Gamma", 1],
      ["Alpha", null],
      ["Beta", null],
    ]);
  });

  it("garde l'ordre saisi par le staff une fois lancé, sans relire le tirage", async () => {
    preLaunch("SWISS", "RUNNING", 1);
    frozenSwiss([[3, 1], [2, 2], [1, 3]]);

    const snapshot = await getTournamentSnapshot(TOURNAMENT_ID);

    expect(order(snapshot)).toEqual([
      ["Alpha", 1],
      ["Beta", 2],
      ["Gamma", 3],
    ]);
  });

  it("porte les mêmes rangs figés dans la trame du flux que dans la lecture REST", async () => {
    preLaunch("SWISS", "RUNNING");
    frozenSwiss([[3, 1], [1, 2], [2, 3]]);

    const frame = (await getTournamentSnapshotFrame(TOURNAMENT_ID))!;
    const streamed = JSON.parse(new TextDecoder().decode(frame.snapshotJson)) as {
      registrations: Array<{ teamName: string; seed: number | null }>;
    };
    const rest = await getTournamentSnapshot(TOURNAMENT_ID);

    const expected = [
      ["Gamma", 1],
      ["Alpha", 2],
      ["Beta", 3],
    ];
    expect(streamed.registrations.map((reg) => [reg.teamName, reg.seed])).toEqual(expected);
    expect(order(rest)).toEqual(expected);
  });
});

describe("getTournamentSnapshot — résumé de la carte", () => {
  // Les mêmes règles que la liste (`list-summary.ts`), rejouées sur les lignes
  // que l'instantané a déjà chargées : la carte dit la même chose aux deux.

  it("nomme le vainqueur d'un tournoi terminé", async () => {
    jest.mocked(getTournamentListRow).mockResolvedValue(
      listRow({ state: "FINISHED", finished_at: new Date("2026-09-01T20:00:00.000Z") }),
    );
    jest.mocked(getRegistrationRows).mockResolvedValue([
      registrationRow({ team_id: 1, team_name: "Alpha", final_rank: 2 }),
      registrationRow({ team_id: 2, team_name: "Beta", final_rank: 1 }),
    ]);

    const snapshot = await getTournamentSnapshot(TOURNAMENT_ID);

    expect(snapshot?.card.finishedAt).toBe("2026-09-01T20:00:00.000Z");
    expect(snapshot?.card.champion).toEqual({ teamId: 2, name: "Beta" });
    expect(snapshot?.card.runningProgress).toBeNull();
  });

  it("situe le déroulement d'un tournoi en cours", async () => {
    jest.mocked(getMatchRows).mockResolvedValue([
      matchRow({ id: 1, status: "COMPLETED" }),
      matchRow({ id: 2, status: "READY" }),
      matchRow({ id: 3, round_number: 2, status: "PENDING" }),
      matchRow({ id: 4, round_number: 2, status: "PENDING" }),
    ]);
    jest.mocked(getRegistrationRows).mockResolvedValue([
      // Un rang final résiduel ne sacre personne tant que le tournoi court.
      registrationRow({ team_id: 1, team_name: "Alpha", final_rank: 1 }),
    ]);

    const snapshot = await getTournamentSnapshot(TOURNAMENT_ID);

    expect(snapshot?.card.runningProgress).toBeCloseTo(1 / 4);
    expect(snapshot?.card.champion).toBeNull();
  });

  it("ne résume rien avant le coup d'envoi", async () => {
    jest.mocked(getTournamentListRow).mockResolvedValue(listRow({ state: "REGISTRATION" }));

    const snapshot = await getTournamentSnapshot(TOURNAMENT_ID);

    expect(snapshot?.card.champion).toBeNull();
    expect(snapshot?.card.runningProgress).toBeNull();
    expect(snapshot?.card.finishedAt).toBeNull();
  });
});

describe("getTournamentSnapshot — casters et streams (porte commune du flux et du REST)", () => {
  const eligibility = {
    discord_verified_at: "2026-10-01 10:00:00",
    discord_pseudo: "voix",
    blizzard_sub: "sub",
    overwatch_battletag: "Voix#1",
    is_deleted: 0,
    is_admin: 0,
    platform_roles_json: JSON.stringify(["CASTER"]),
  };

  it("porte chaque caster et chaque stream du match, lus en une passe pour tout le plateau", async () => {
    jest.mocked(getMatchRows).mockResolvedValue([
      matchRow({ id: 1, status: "READY", live_url: "https://twitch.tv/match" }),
      matchRow({ id: 2, status: "READY" }),
    ]);
    jest.mocked(loadMatchCasters).mockResolvedValue(
      new Map([
        [1, [
          { matchId: 1, userId: 9, streamId: 11, readyAt: null, pseudo: "Voix", eligibility },
          { matchId: 1, userId: 12, streamId: 12, readyAt: null, pseudo: "Écho", eligibility },
        ]],
      ]),
    );
    jest.mocked(loadMatchStreams).mockResolvedValue(
      new Map([
        [1, [
          { id: 11, matchId: 1, liveUrl: "https://twitch.tv/match", staff: true },
          { id: 12, matchId: 1, liveUrl: "https://kick.com/echo", staff: false },
        ]],
      ]),
    );

    const snapshot = await getTournamentSnapshot(TOURNAMENT_ID);

    expect(loadMatchCasters).toHaveBeenCalledTimes(1);
    expect(loadMatchStreams).toHaveBeenCalledTimes(1);
    expect(jest.mocked(loadMatchCasters).mock.calls[0][1]).toEqual([1, 2]);
    const [casted, bare] = snapshot?.matches ?? [];
    expect(casted.liveUrl).toBe("https://twitch.tv/match");
    expect(casted.streams).toEqual([
      { id: 11, liveUrl: "https://twitch.tv/match", staff: true },
      { id: 12, liveUrl: "https://kick.com/echo", staff: false },
    ]);
    expect(casted.casters.map((caster) => [caster.userId, caster.pseudo, caster.streamId])).toEqual([
      [9, "Voix", 11],
      [12, "Écho", 12],
    ]);
    expect(bare.casters).toEqual([]);
    expect(bare.streams).toEqual([]);
  });

  it("ne lit pas les casters quand aucun stream n'existe sur le plateau : tout caster tient un stream", async () => {
    jest.mocked(getMatchRows).mockResolvedValue([matchRow({ id: 1, status: "READY" })]);

    const snapshot = await getTournamentSnapshot(TOURNAMENT_ID);

    expect(loadMatchStreams).toHaveBeenCalledTimes(1);
    expect(loadMatchCasters).not.toHaveBeenCalled();
    expect(snapshot?.matches[0].casters).toEqual([]);
  });

  it("getTournamentSnapshot_casterOnStreamOpenedBetweenReads_rereadsStreamsOnce", async () => {
    // Le caster a ouvert son stream entre la lecture des streams et celle des casters.
    jest.mocked(getMatchRows).mockResolvedValue([matchRow({ id: 1, status: "READY" })]);
    jest.mocked(loadMatchStreams)
      .mockResolvedValueOnce(new Map([[1, [{ id: 5, matchId: 1, liveUrl: null, staff: true }]]]))
      .mockResolvedValueOnce(
        new Map([[1, [
          { id: 5, matchId: 1, liveUrl: null, staff: true },
          { id: 6, matchId: 1, liveUrl: "https://kick.com/voix", staff: false },
        ]]]),
      );
    jest.mocked(loadMatchCasters).mockResolvedValue(
      new Map([[1, [{ matchId: 1, userId: 9, streamId: 6, readyAt: null, pseudo: "Voix", eligibility }]]]),
    );

    const snapshot = await getTournamentSnapshot(TOURNAMENT_ID);

    expect(loadMatchStreams).toHaveBeenCalledTimes(2);
    expect(snapshot?.matches[0].streams.map((stream) => stream.id)).toEqual([5, 6]);
    expect(snapshot?.matches[0].casters.map((caster) => caster.streamId)).toEqual([6]);
  });

  it("tait un caster devenu inéligible d'un match pas encore lancé", async () => {
    jest.mocked(getMatchRows).mockResolvedValue([matchRow({ id: 1, status: "READY" })]);
    jest.mocked(loadMatchStreams).mockResolvedValue(
      new Map([[1, [{ id: 11, matchId: 1, liveUrl: null, staff: false }]]]),
    );
    jest.mocked(loadMatchCasters).mockResolvedValue(
      new Map([
        [1, [
          { matchId: 1, userId: 9, streamId: 11, readyAt: null, pseudo: "Voix", eligibility },
          { matchId: 1, userId: 12, streamId: 11, readyAt: null, pseudo: "Écho", eligibility: { ...eligibility, platform_roles_json: null } },
        ]],
      ]),
    );

    const snapshot = await getTournamentSnapshot(TOURNAMENT_ID);

    expect(snapshot?.matches[0].casters.map((caster) => caster.userId)).toEqual([9]);
  });
});

describe("castersOnUnreadStream", () => {
  it("castersOnUnreadStream_casterStreamAbsentFromRead_returnsTrue", () => {
    const streams = new Map([[1, [{ id: 5 }]]]);
    const casters = new Map([[1, [{ streamId: 6 }]]]);

    expect(castersOnUnreadStream(streams, casters)).toBe(true);
  });

  it("castersOnUnreadStream_allCasterStreamsRead_returnsFalse", () => {
    const streams = new Map([[1, [{ id: 5 }, { id: 6 }]]]);
    const casters = new Map([[1, [{ streamId: 5 }, { streamId: 6 }]]]);

    expect(castersOnUnreadStream(streams, casters)).toBe(false);
  });

  it("castersOnUnreadStream_casterOnMatchWithNoStreamRead_returnsTrue", () => {
    const streams = new Map([[1, [{ id: 5 }]]]);
    const casters = new Map([[2, [{ streamId: 7 }]]]);

    expect(castersOnUnreadStream(streams, casters)).toBe(true);
  });
});

describe("castersOnReadStreams", () => {
  it("castersOnReadStreams_streamDeletedBeforeReread_dropsItsCaster", () => {
    // Le caster du stream 6 est parti (stream effacé) avant la relecture.
    const streams = new Map([[1, [{ id: 5 }]]]);
    const casters = new Map([[1, [{ streamId: 5, userId: 9 }, { streamId: 6, userId: 12 }]]]);

    expect(castersOnReadStreams(streams, casters)).toEqual(new Map([[1, [{ streamId: 5, userId: 9 }]]]));
  });

  it("castersOnReadStreams_casterWithoutStreamId_kept", () => {
    const streams = new Map([[1, [{ id: 5 }]]]);
    const casters = new Map([[1, [{ streamId: null }]]]);

    expect(castersOnReadStreams(streams, casters)).toEqual(new Map([[1, [{ streamId: null }]]]));
  });

  it("castersOnReadStreams_matchWithoutStream_dropsMatchEntry", () => {
    const casters = new Map([[2, [{ streamId: 7 }]]]);

    expect(castersOnReadStreams(new Map(), casters).size).toBe(0);
  });

  it("castersOnReadStreams_allStreamsRead_keepsEveryCaster", () => {
    const streams = new Map([[1, [{ id: 5 }, { id: 6 }]]]);
    const casters = new Map([[1, [{ streamId: 5 }, { streamId: 6 }]]]);

    expect(castersOnReadStreams(streams, casters)).toEqual(casters);
  });
});

describe("getTournamentSnapshot — score affiché d'un match sur une seule carte", () => {
  const BO1 = { match_format_type: "BO", match_format_value: 1 } as const;
  const final = (team1Score: number, team2Score: number) => ({
    final: [{ mapNumber: 1, replayCode: "", team1Score, team2Score }],
    team1: [],
    team2: [],
  });

  function playedMatch() {
    return matchRow({ id: 1, status: "COMPLETED", team1_score: 1, team2_score: 0, winner_team_id: 11, team1_id: 11, team2_id: 12 });
  }

  it("getTournamentSnapshot_bo1WithMapPoints_carriesTheMapScore", async () => {
    jest.mocked(getTournamentListRow).mockResolvedValue(listRow(BO1));
    jest.mocked(getMatchRows).mockResolvedValue([playedMatch()]);
    jest.mocked(loadMapsByMatch).mockResolvedValue(new Map([[1, final(5, 3)]]));

    const [match] = (await getTournamentSnapshot(TOURNAMENT_ID))?.matches ?? [];

    expect(match.displayScore).toEqual({ team1: 5, team2: 3 });
    // Le score du match, que lisent classements et départages, reste 1–0.
    expect([match.team1Score, match.team2Score]).toEqual([1, 0]);
  });

  it("getTournamentSnapshot_severalMatchesSameRound_eachCarriesItsMapScore", async () => {
    jest.mocked(getTournamentListRow).mockResolvedValue(listRow(BO1));
    jest.mocked(getMatchRows).mockResolvedValue([
      playedMatch(),
      matchRow({ id: 2, status: "COMPLETED", team1_score: 0, team2_score: 1, winner_team_id: 14, team1_id: 13, team2_id: 14 }),
    ]);
    jest.mocked(loadMapsByMatch).mockResolvedValue(new Map([[1, final(5, 3)], [2, final(2, 5)]]));

    const matches = (await getTournamentSnapshot(TOURNAMENT_ID))?.matches ?? [];

    expect(matches.map((match) => match.displayScore)).toEqual([{ team1: 5, team2: 3 }, { team1: 2, team2: 5 }]);
  });

  it("getTournamentSnapshot_roundOverride_onlyThatRoundFollowsIt", async () => {
    jest.mocked(getTournamentListRow).mockResolvedValue(listRow({ map_point_target: 5 }));
    jest.mocked(getMatchRows).mockResolvedValue([
      matchRow({ id: 1, round_number: 1 }),
      matchRow({ id: 2, round_number: 2 }),
    ]);
    jest.mocked(loadMapRules).mockResolvedValue({
      ...EMPTY_MAP_RULES,
      pointTargets: [{ phaseId: 0, bracket: "UPPER", roundNumber: 2, target: 7 }],
    });

    const matches = (await getTournamentSnapshot(TOURNAMENT_ID))?.matches ?? [];

    expect(matches.map((match) => match.mapPointTarget)).toEqual([5, 7]);
  });

  it("getTournamentSnapshot_bo3_noDisplayScore", async () => {
    jest.mocked(getTournamentListRow).mockResolvedValue(listRow({ match_format_type: "BO", match_format_value: 3 }));
    jest.mocked(getMatchRows).mockResolvedValue([playedMatch()]);
    jest.mocked(loadMapsByMatch).mockResolvedValue(new Map([[1, final(5, 3)]]));

    const [match] = (await getTournamentSnapshot(TOURNAMENT_ID))?.matches ?? [];

    expect(match.displayScore).toBeUndefined();
  });

  it("getTournamentSnapshot_bo1WithoutMapDetail_noDisplayScore", async () => {
    jest.mocked(getTournamentListRow).mockResolvedValue(listRow(BO1));
    jest.mocked(getMatchRows).mockResolvedValue([playedMatch()]);

    const [match] = (await getTournamentSnapshot(TOURNAMENT_ID))?.matches ?? [];

    expect(match.displayScore).toBeUndefined();
  });
});

describe("attachPointTargets", () => {
  const ROUND_ONE = { phaseId: 0, bracket: "UPPER" as const, roundNumber: 1 };

  it("attachPointTargets_perMapRound_setsEffectiveTargetsPerMap", () => {
    const match = bracketMatch({ phaseId: 0, bracket: "UPPER", roundNumber: 1 });

    attachPointTargets([match], 5, [], [{ ...ROUND_ONE, targets: [null, 3, 7] }]);

    expect(match.mapPointTarget).toBe(5);
    expect(match.mapPointTargets).toEqual([5, 3, 7]);
  });

  it("attachPointTargets_perMapOnOtherRound_leavesFieldNull", () => {
    const match = bracketMatch({ phaseId: 0, bracket: "UPPER", roundNumber: 2 });

    attachPointTargets([match], 5, [{ ...ROUND_ONE, roundNumber: 2, target: 4 }], [{ ...ROUND_ONE, targets: [3] }]);

    expect(match.mapPointTarget).toBe(4);
    expect(match.mapPointTargets).toBeNull();
  });

  it("attachPointTargets_maxMapsBelowStored_clipsPerMap", () => {
    const match = bracketMatch({ phaseId: 0, bracket: "UPPER", roundNumber: 1 });

    attachPointTargets([match], 5, [], [{ ...ROUND_ONE, targets: [null, 3, 7] }], () => 2);

    expect(match.mapPointTargets).toEqual([5, 3]);
  });

  it("attachPointTargets_onlyMapsBeyondFormat_leavesFieldNull", () => {
    const match = bracketMatch({ phaseId: 0, bracket: "UPPER", roundNumber: 1 });

    attachPointTargets([match], 5, [], [{ ...ROUND_ONE, targets: [null, 3] }], () => 1);

    expect(match.mapPointTargets).toBeNull();
  });

  it("attachPointTargets_noPerMapSettings_neverResolvesMaxMaps", () => {
    const matches = [1, 2, 3].map((roundNumber) => bracketMatch({ phaseId: 0, bracket: "UPPER", roundNumber }));
    const maxMaps = jest.fn<(round: RoundKey) => number | null>(() => 3);

    attachPointTargets(matches, 5, [], [], maxMaps);

    expect(maxMaps).not.toHaveBeenCalled();
    expect(matches.map((match) => match.mapPointTarget)).toEqual([5, 5, 5]);
  });

  it("attachPointTargets_manyMatchesOneRound_resolvesOnceAndSharesArray", () => {
    const matches = [1, 2, 3].map(() => bracketMatch({ phaseId: 0, bracket: "UPPER", roundNumber: 1 }));
    const maxMaps = jest.fn<(round: RoundKey) => number | null>(() => 3);

    attachPointTargets(matches, 5, [], [{ ...ROUND_ONE, targets: [null, 3] }], maxMaps);

    expect(maxMaps).toHaveBeenCalledTimes(1);
    expect(matches[0].mapPointTargets).toEqual([5, 3]);
    expect(matches[1].mapPointTargets).toBe(matches[0].mapPointTargets);
    expect(matches[2].mapPointTargets).toBe(matches[0].mapPointTargets);
  });

  it("attachPointTargets_formatOff_setsNothing", () => {
    const match = bracketMatch({ phaseId: 0, bracket: "UPPER", roundNumber: 1 });

    attachPointTargets([match], null, [], [{ ...ROUND_ONE, targets: [3] }]);

    expect(match.mapPointTarget).toBeNull();
    expect(match.mapPointTargets).toBeNull();
  });
});
