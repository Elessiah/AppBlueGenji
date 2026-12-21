import { describe, expect, it } from "@jest/globals";
import {
  forwardedSearch,
  jitteredDelayMs,
  joinHrefFor,
  spectatorUnavailableRetryMs,
  withRedirectAnchor,
  memberTournamentPath,
  parsePollAfterMs,
  parseTournamentId,
  SPECTATOR_CACHE_TTL_MS,
  SPECTATOR_HIDDEN_USER_ID,
  SPECTATOR_LOAD_THRESHOLDS,
  SPECTATOR_MAX_COPY_AGE_MS,
  SPECTATOR_MAX_POLL_MS,
  SPECTATOR_MIN_POLL_MS,
  SPECTATOR_NOT_FOUND_RECHECK_MINUTES,
  SPECTATOR_NOT_FOUND_RETRY_MS,
  SPECTATOR_PRE_LAUNCH_POLL_MS,
  SPECTATOR_RUNNING_POLL_MS,
  SPECTATOR_VIEWER_CONTEXT,
  spectatorCacheTtlMs,
  spectatorFreshnessMs,
  spectatorLoadLevel,
  spectatorPollIntervalMs,
  spectatorRetryDelayMs,
  spectatorSnapshot,
  spectatorTournamentPath,
  tournamentIdFromMemberPath,
  tournamentIdFromSpectatorPath,
  type SpectatorLoadSignals,
} from "@/lib/shared/spectator-view";
import { REFRESH_CADENCE } from "@/lib/shared/refresh-tiers";
import type { MatchMapResult } from "@/lib/shared/match-maps";
import type {
  BracketMatch,
  EnduranceMeta,
  EndurancePenaltyRow,
  EnduranceStandingRow,
  MatchCaster,
  MatchScoreReport,
  SurvivalMeta,
  SurvivalStandingRow,
  SwissMeta,
  SwissStandingRow,
  TournamentCard,
  TournamentPhase,
  TournamentPhaseStanding,
  TournamentSnapshot,
} from "@/lib/shared/types";
import { bracketMatch, matchCaster } from "../../helpers/bracket-match";
import { tournamentSnapshot } from "../../helpers/tournament-detail";
import { tournamentCard } from "../../helpers/tournament-card";

const calm: SpectatorLoadSignals = { eventLoopDelayMs: 5, openStreams: 10, spectatorReadsPerMinute: 30 };

describe("chemins de la fiche", () => {
  it("nomme la page sans compte et la fiche connectée, sans préfixe de langue", () => {
    expect(spectatorTournamentPath(12)).toBe("/suivre/tournois/12");
    expect(memberTournamentPath(12)).toBe("/tournois/12");
  });

  it("n'accepte qu'un entier strictement positif, comme la fiche connectée (`Number(params.id)`)", () => {
    expect(parseTournamentId("42")).toBe(42);
    // Même lecture que la fiche connectée : un lien qu'elle ouvre est redirigé pareil.
    expect(parseTournamentId("12.0")).toBe(12);
    expect(parseTournamentId("0")).toBeNull();
    expect(parseTournamentId("-3")).toBeNull();
    expect(parseTournamentId("4.2")).toBeNull();
    expect(parseTournamentId("../secrets")).toBeNull();
    expect(parseTournamentId("")).toBeNull();
    expect(parseTournamentId("9007199254740993")).toBeNull();
  });

  it("ne reconnaît que la fiche d'un tournoi dans l'espace connecté", () => {
    expect(tournamentIdFromMemberPath("/tournois/7")).toBe(7);
    expect(tournamentIdFromMemberPath("/tournois/7/")).toBe(7);
    expect(tournamentIdFromMemberPath("/tournois/7.0")).toBe(7);
    expect(tournamentIdFromMemberPath("/tournois/")).toBeNull();
    expect(tournamentIdFromMemberPath("/tournois/7//")).toBeNull();
    expect(tournamentIdFromMemberPath("/xtournois/7")).toBeNull();
    // Liste, création, édition : restent derrière la connexion.
    expect(tournamentIdFromMemberPath("/tournois")).toBeNull();
    expect(tournamentIdFromMemberPath("/tournois/creer")).toBeNull();
    expect(tournamentIdFromMemberPath("/tournois/7/modifier")).toBeNull();
    expect(tournamentIdFromMemberPath("/equipes/7")).toBeNull();
    expect(tournamentIdFromMemberPath(null)).toBeNull();
    expect(tournamentIdFromMemberPath(undefined)).toBeNull();
  });
});

describe("retour vers l'espace connecté", () => {
  it("reconnaît la page sans compte d'un tournoi, et elle seule", () => {
    expect(tournamentIdFromSpectatorPath("/suivre/tournois/12")).toBe(12);
    expect(tournamentIdFromSpectatorPath("/suivre/tournois/12/")).toBe(12);
    expect(tournamentIdFromSpectatorPath("/tournois/12")).toBeNull();
    expect(tournamentIdFromSpectatorPath("/suivre/tournois/abc")).toBeNull();
    expect(tournamentIdFromSpectatorPath(null)).toBeNull();
  });

  it("fait ramener « Rejoindre » à la fiche connectée depuis la page sans compte", () => {
    expect(joinHrefFor("/suivre/tournois/12")).toBe("/connexion?redirect=%2Ftournois%2F12");
  });

  it("fait suivre la requête, jamais un fragment de chemin", () => {
    expect(joinHrefFor("/suivre/tournois/12", "?utm=x")).toBe("/connexion?redirect=%2Ftournois%2F12%3Futm%3Dx");
    expect(joinHrefFor("/suivre/tournois/12", "//evil.test")).toBe("/connexion?redirect=%2Ftournois%2F12");
  });

  it("ajoute l'ancre du match à la destination, côté navigateur", () => {
    const href = joinHrefFor("/suivre/tournois/12");
    expect(withRedirectAnchor(href, "#match-5")).toBe("/connexion?redirect=%2Ftournois%2F12%23match-5");
    expect(withRedirectAnchor(href, "")).toBe(href);
    expect(withRedirectAnchor(href, "#")).toBe(href);
    // Hors page sans compte, la connexion seule ne prend pas d'ancre.
    expect(withRedirectAnchor("/connexion", "#match-5")).toBe("/connexion");
  });

  it("garde la page de connexion seule partout ailleurs", () => {
    expect(joinHrefFor("/")).toBe("/connexion");
    expect(joinHrefFor("/classement")).toBe("/connexion");
    expect(joinHrefFor(null)).toBe("/connexion");
  });
});

describe("attente après une base injoignable", () => {
  it("double la cadence d'un tournoi en cours, au niveau de charge du moment", () => {
    expect(spectatorUnavailableRetryMs(0)).toBe(2 * SPECTATOR_RUNNING_POLL_MS);
    expect(spectatorUnavailableRetryMs(1)).toBe(4 * SPECTATOR_RUNNING_POLL_MS);
    expect(spectatorUnavailableRetryMs(3)).toBe(SPECTATOR_MAX_POLL_MS);
  });
});

describe("requête qui suit une redirection", () => {
  it("reprend une requête", () => {
    expect(forwardedSearch("?utm_source=discord")).toBe("?utm_source=discord");
  });

  it("ignore tout ce qui n'en est pas une", () => {
    expect(forwardedSearch("//evil.test")).toBe("");
    expect(forwardedSearch("")).toBe("");
    expect(forwardedSearch(null)).toBe("");
    expect(forwardedSearch(undefined)).toBe("");
  });
});

describe("niveau de charge", () => {
  it("reste calme sous tous les seuils, et quand la boucle n'est pas encore mesurée", () => {
    expect(spectatorLoadLevel(calm)).toBe(0);
    expect(spectatorLoadLevel({ ...calm, eventLoopDelayMs: null })).toBe(0);
  });

  it("monte d'un cran à chaque seuil franchi, signal par signal", () => {
    const [l1, l2, l3] = SPECTATOR_LOAD_THRESHOLDS.eventLoopDelayMs;
    expect(spectatorLoadLevel({ ...calm, eventLoopDelayMs: l1 - 1 })).toBe(0);
    expect(spectatorLoadLevel({ ...calm, eventLoopDelayMs: l1 })).toBe(1);
    expect(spectatorLoadLevel({ ...calm, eventLoopDelayMs: l2 })).toBe(2);
    expect(spectatorLoadLevel({ ...calm, eventLoopDelayMs: l3 })).toBe(3);
    expect(spectatorLoadLevel({ ...calm, openStreams: SPECTATOR_LOAD_THRESHOLDS.openStreams[1] })).toBe(2);
    expect(
      spectatorLoadLevel({ ...calm, spectatorReadsPerMinute: SPECTATOR_LOAD_THRESHOLDS.spectatorReadsPerMinute[2] }),
    ).toBe(3);
  });

  it("retient le plus haut des signaux : un seul suffit à ralentir", () => {
    expect(
      spectatorLoadLevel({
        eventLoopDelayMs: SPECTATOR_LOAD_THRESHOLDS.eventLoopDelayMs[0],
        openStreams: SPECTATOR_LOAD_THRESHOLDS.openStreams[2],
        spectatorReadsPerMinute: 0,
      }),
    ).toBe(3);
  });

  it("ignore une mesure aberrante plutôt que de s'y fier", () => {
    expect(spectatorLoadLevel({ ...calm, eventLoopDelayMs: Number.NaN })).toBe(0);
  });
});

describe("cadence de relecture", () => {
  it("passe toujours après le palier spectateur connecté", () => {
    expect(SPECTATOR_RUNNING_POLL_MS).toBeGreaterThan(REFRESH_CADENCE.STANDARD.pushCoalesceMs);
  });

  it("suit l'état du tournoi au calme", () => {
    expect(spectatorPollIntervalMs("RUNNING", 0)).toBe(SPECTATOR_RUNNING_POLL_MS);
    expect(spectatorPollIntervalMs("REGISTRATION", 0)).toBe(SPECTATOR_PRE_LAUNCH_POLL_MS);
    expect(spectatorPollIntervalMs("UPCOMING", 0)).toBe(SPECTATOR_PRE_LAUNCH_POLL_MS);
  });

  it("relit un tournoi terminé au plafond : le staff peut encore le rouvrir", () => {
    expect(spectatorPollIntervalMs("FINISHED", 0)).toBe(SPECTATOR_MAX_POLL_MS);
    expect(spectatorPollIntervalMs("FINISHED", 3)).toBe(SPECTATOR_MAX_POLL_MS);
  });

  it("s'allonge avec la charge, sans dépasser le plafond", () => {
    expect(spectatorPollIntervalMs("RUNNING", 1)).toBe(2 * SPECTATOR_RUNNING_POLL_MS);
    expect(spectatorPollIntervalMs("RUNNING", 2)).toBe(4 * SPECTATOR_RUNNING_POLL_MS);
    expect(spectatorPollIntervalMs("RUNNING", 3)).toBe(10 * SPECTATOR_RUNNING_POLL_MS);
    expect(spectatorPollIntervalMs("REGISTRATION", 3)).toBe(SPECTATOR_MAX_POLL_MS);
  });

  it("annonce un âge maximal qui compte la gigue et le cache partagé", () => {
    expect(spectatorFreshnessMs(30_000, SPECTATOR_CACHE_TTL_MS)).toBe(33_000 + SPECTATOR_CACHE_TTL_MS);
    // La durée de vie est celle de la réponse servie, reçue peut-être sous une charge plus forte.
    expect(spectatorFreshnessMs(30_000, spectatorCacheTtlMs(3))).toBe(33_000 + 10 * SPECTATOR_CACHE_TTL_MS);
  });

  it("garde un tournoi terminé l'âge déclaré entier, jamais au-delà", () => {
    expect(SPECTATOR_MAX_COPY_AGE_MS).toBe(150_000);
    expect(spectatorCacheTtlMs(0, "FINISHED")).toBe(SPECTATOR_MAX_COPY_AGE_MS);
    expect(spectatorCacheTtlMs(3, "FINISHED")).toBe(SPECTATOR_MAX_COPY_AGE_MS);
    expect(spectatorCacheTtlMs(0, "RUNNING")).toBe(SPECTATOR_CACHE_TTL_MS);
    for (const level of [0, 1, 2, 3] as const) {
      expect(spectatorCacheTtlMs(level, "RUNNING")).toBeLessThanOrEqual(SPECTATOR_MAX_COPY_AGE_MS);
    }
  });

  it("allonge aussi la durée de vie de la réponse partagée", () => {
    expect(spectatorCacheTtlMs(0)).toBe(SPECTATOR_CACHE_TTL_MS);
    expect(spectatorCacheTtlMs(3)).toBe(10 * SPECTATOR_CACHE_TTL_MS);
    // Une réponse ne vit jamais plus longtemps que l'attente d'un visiteur au calme ne le justifie.
    expect(spectatorCacheTtlMs(0)).toBeLessThan(SPECTATOR_RUNNING_POLL_MS);
  });
});

describe("tournoi introuvable", () => {
  it("est relu au plafond, et l'attente annoncée couvre la gigue", () => {
    expect(SPECTATOR_NOT_FOUND_RETRY_MS).toBe(SPECTATOR_MAX_POLL_MS);
    // 10 min + 10 % de gigue au plus : la page promet 11 minutes, pas 10.
    expect(SPECTATOR_NOT_FOUND_RECHECK_MINUTES).toBe(11);
  });
});

describe("relecture côté client", () => {
  it("lit l'intervalle accordé, borné des deux côtés", () => {
    expect(parsePollAfterMs("30000")).toBe(30_000);
    expect(parsePollAfterMs("0")).toBe(SPECTATOR_MIN_POLL_MS);
    expect(parsePollAfterMs("-5")).toBe(SPECTATOR_MIN_POLL_MS);
    expect(parsePollAfterMs("99999999")).toBe(SPECTATOR_MAX_POLL_MS);
  });

  it("retombe sur la cadence de base devant un en-tête absent ou illisible", () => {
    expect(parsePollAfterMs(null)).toBe(SPECTATOR_RUNNING_POLL_MS);
    expect(parsePollAfterMs("bientôt")).toBe(SPECTATOR_RUNNING_POLL_MS);
  });

  it("recule après un échec : le double de la dernière attente, jamais moins que Retry-After", () => {
    expect(spectatorRetryDelayMs(30_000, "120")).toBe(120_000);
    // Un Retry-After répété à l'identique ne fige pas le recul.
    expect(spectatorRetryDelayMs(60_000, "60")).toBe(120_000);
    expect(spectatorRetryDelayMs(120_000, "60")).toBe(240_000);
    expect(spectatorRetryDelayMs(30_000, null)).toBe(60_000);
    expect(spectatorRetryDelayMs(60_000, null)).toBe(120_000);
    expect(spectatorRetryDelayMs(30_000, "n'importe")).toBe(60_000);
    expect(spectatorRetryDelayMs(500_000, null)).toBe(SPECTATOR_MAX_POLL_MS);
  });

  it("étale les relectures de ±10 %", () => {
    expect(jitteredDelayMs(30_000, () => 0)).toBe(27_000);
    expect(jitteredDelayMs(30_000, () => 0.5)).toBe(30_000);
    expect(jitteredDelayMs(30_000, () => 1)).toBe(33_000);
  });
});

describe("ce que lit le visiteur sans compte", () => {
  const maps = [
    { mapNumber: 1, replayCode: "ABC123", team1Score: 2, team2Score: 1 },
    { mapNumber: 2, replayCode: "", team1Score: 0, team2Score: 2 },
  ];
  const report = { team1Score: 1, team2Score: 0, reportedAt: "2026-10-01T10:00:00.000Z", maps };

  it("ne publie que le lien de rediffusion que l'interface montre", () => {
    const url = "https://www.youtube.com/watch?v=abcdefghijk";
    const snapshot = tournamentSnapshot({
      matches: [
        // Rouvert par un retour en arrière : plus joué, le lien est masqué.
        bracketMatch({ id: 1, status: "READY", team1Id: 1, team2Id: 2, replayUrl: url }),
        bracketMatch({ id: 2, status: "COMPLETED", team1Id: 1, team2Id: 2, winnerTeamId: 1, replayUrl: url }),
      ],
    });
    const [reopened, played] = spectatorSnapshot(snapshot).matches;
    expect(reopened.replayUrl).toBeNull();
    expect(played.replayUrl).toBe(url);
  });

  it("spectatorSnapshot_voice_hidesChannelStates", () => {
    const snapshot = tournamentSnapshot({
      matches: [bracketMatch({ id: 1, voice: { team1State: "OPEN", team2State: "FAILED" } })],
    });
    expect(spectatorSnapshot(snapshot).matches[0].voice).toBeNull();
  });

  it("spectatorSnapshot_officialBroadcastLink_hidden", () => {
    const snapshot = tournamentSnapshot({ matches: [bracketMatch({ id: 1, officialBroadcastLink: true })] });
    expect(spectatorSnapshot(snapshot).matches[0].officialBroadcastLink).toBe(false);
  });

  it("garde les codes de replay du résultat retenu (D74), vide ceux d'une proposition", () => {
    const pendingMaps = [{ mapNumber: 1, replayCode: "PENDING9", team1Score: 2, team2Score: 0 }];
    const snapshot = tournamentSnapshot({
      matches: [bracketMatch({ id: 1, maps, team1Report: { ...report, maps: pendingMaps }, team2Report: null })],
    });
    const out = spectatorSnapshot(snapshot);
    // Résultat retenu : codes publics, map sans code laissée vide.
    expect(out.matches[0].maps.map((map) => map.replayCode)).toEqual(["ABC123", ""]);
    // Les scores restent : c'est le résultat du match.
    expect(out.matches[0].maps.map((map) => [map.team1Score, map.team2Score])).toEqual([[2, 1], [0, 2]]);
    // Une proposition en attente n'est pas un résultat : son détail ne sort pas.
    expect(out.matches[0].team1Report?.maps).toEqual([]);
    expect(out.matches[0].team2Report).toBeNull();
    expect(JSON.stringify(out)).not.toContain("PENDING9");
  });

  it("ne publie aucun code avant que la map soit jouée", () => {
    const out = spectatorSnapshot(tournamentSnapshot({ matches: [bracketMatch({ id: 1, maps: [] })] }));
    expect(out.matches[0].maps).toEqual([]);
  });

  it("retire les « Prêt » d'un lancement, engagés et casters, et l'empreinte de l'arbitre", () => {
    const snapshot = tournamentSnapshot({
      matches: [
        bracketMatch({
          id: 1,
          team1Ready: true,
          team2Ready: true,
          refereeAssigned: true,
          refereeKey: "empreinte-1",
          casters: [matchCaster({ ready: true })],
        }),
      ],
    });
    const [match] = spectatorSnapshot(snapshot).matches;
    expect([match.team1Ready, match.team2Ready, match.casters[0].ready]).toEqual([false, false, false]);
    // Sans compte : « Arbitre désigné », ni pseudo ni empreinte (décision 52).
    expect(match.refereeAssigned).toBe(true);
    expect(match.refereeKey).toBeNull();
    // L'instantané des membres n'est pas touché.
    expect(snapshot.matches[0].team1Ready).toBe(true);
  });

  it("tait l'instant des bascules « prêt » : ni updatedAt ni ouverture du salon", () => {
    const snapshot = tournamentSnapshot({
      matches: [bracketMatch({ id: 1, updatedAt: "2026-01-01T10:00:07.000Z", lobbyOpenedAt: "2026-01-01T09:58:41.000Z" })],
    });
    const [match] = spectatorSnapshot(snapshot).matches;
    expect(match.updatedAt).toBe("");
    expect(match.lobbyOpenedAt).toBeNull();
    // L'instantané des membres garde les deux.
    expect(snapshot.matches[0].updatedAt).toBe("2026-01-01T10:00:07.000Z");
    expect(snapshot.matches[0].lobbyOpenedAt).toBe("2026-01-01T09:58:41.000Z");
  });

  it("garde la proposition de score signalée, sans ses chiffres", () => {
    const snapshot = tournamentSnapshot({
      matches: [bracketMatch({ id: 1, team1Report: report, team2Report: { ...report, team1Score: 0, team2Score: 3 } })],
    });
    const [match] = spectatorSnapshot(snapshot).matches;
    const hidden = { team1Score: 0, team2Score: 0, reportedAt: report.reportedAt, maps: [] };
    expect(match.team1Report).toEqual(hidden);
    expect(match.team2Report).toEqual(hidden);
    expect(snapshot.matches[0].team1Report?.team1Score).toBe(1);
  });

  it("efface la date d'inscription d'un joueur en individuel, pas celle d'une équipe", () => {
    const at = "2026-10-01T10:00:00.000Z";
    const row = { teamName: "Alpha", logoUrl: null, seed: null, registeredAt: at, finalRank: null };
    const snapshot = tournamentSnapshot({
      soloUserIds: { 4: 9 },
      registrations: [
        { ...row, teamId: 3 },
        { ...row, teamId: 4 },
      ],
    });
    const out = spectatorSnapshot(snapshot);
    expect(out.registrations.map((registration) => registration.registeredAt)).toEqual([at, ""]);
    expect(Object.keys(out.registrations[0]).sort()).toEqual(Object.keys(REGISTRATION_FIELDS).sort());
    expect(JSON.stringify(out.registrations[1])).not.toContain("2026-10-01");
  });

  it("masque qui caste sans masquer qui est inscrit, garde les entrées solo", () => {
    const snapshot = tournamentSnapshot({
      soloUserIds: { 4: 9 },
      matches: [
        bracketMatch({
          id: 1,
          casters: [
            matchCaster({ userId: 33, pseudo: "Caster", ready: true }),
            matchCaster({ userId: 34, pseudo: "CoCaster", streamId: 2 }),
          ],
        }),
      ],
    });
    const out = spectatorSnapshot(snapshot);
    // Le podium est public : un joueur solo garde sa marche sur la page sans compte.
    expect(out.soloUserIds).toEqual({ 4: 9 });
    // Les casters sont inscrits (leur « Prêt » effacé avec les autres),
    // sans dire quels comptes — deux co-casters restent deux.
    expect(out.matches[0].casters).toEqual([
      { userId: SPECTATOR_HIDDEN_USER_ID, pseudo: "Caster", streamId: 1, ready: false },
      { userId: SPECTATOR_HIDDEN_USER_ID - 1, pseudo: "CoCaster", streamId: 2, ready: false },
    ]);
    expect(JSON.stringify(out)).not.toMatch(/"userId":3[34]\b/);
    expect(out.matches[0].casters.map((caster) => caster.userId)).not.toContain(SPECTATOR_VIEWER_CONTEXT.viewerUserId);
    expect(spectatorSnapshot(tournamentSnapshot({ matches: [bracketMatch()] })).matches[0].casters).toEqual([]);
  });

  it("garde les sanctions, sans leur arbitre ni leur motif", () => {
    const penalty = {
      id: 1,
      teamId: 4,
      teamName: "Alpha",
      round: 2,
      points: 3,
      reason: "Retard de Nova",
      authorPseudo: "Arbitre",
      createdAt: null,
      removable: false,
    };
    const endurance: EnduranceMeta = {
      cancellableForfeitTeamIds: [],
      startPoints: 9,
      winDelta: 1,
      lossDelta: 1,
      forfeitMaps: 3,
      playoffSize: 8,
      maxRounds: null,
      earlyExit: false,
      currentRound: 2,
      playoffsStarted: false,
      rounds: [1, 2],
      penalties: [penalty],
      standings: [],
    };
    const snapshot = tournamentSnapshot({ endurance });
    const out = spectatorSnapshot(snapshot).endurance!.penalties[0];
    expect(out).toMatchObject({ teamId: 4, teamName: "Alpha", round: 2, points: 3, reason: "", authorPseudo: null });
    expect(spectatorSnapshot(tournamentSnapshot({ endurance: null })).endurance).toBeNull();
  });

  it("ne touche pas l'instantané partagé avec les membres", () => {
    const snapshot = tournamentSnapshot({ matches: [bracketMatch({ maps })] });
    spectatorSnapshot(snapshot);
    expect(snapshot.matches[0].maps[0].replayCode).toBe("ABC123");
  });

  it("garde la version, qui sert d'empreinte à la relecture", () => {
    expect(spectatorSnapshot(tournamentSnapshot({ version: "v9" })).version).toBe("v9");
  });

  it("ne donne aucun droit au lecteur", () => {
    expect(SPECTATOR_VIEWER_CONTEXT).toMatchObject({
      preview: null,
      canRegister: false,
      canRegisterEntrant: false,
      registrationBlock: null,
      myTeamId: null,
      canCreateReportsForTeamIds: [],
      isAdmin: false,
      canDelete: false,
      canCancelForfeit: false,
      canManageLive: false,
      castBlock: "NOT_CASTER",
      matchProposals: [],
    });
    // Aucun compte ne porte l'identifiant 0 : personne n'est reconnu caster.
    expect(SPECTATOR_VIEWER_CONTEXT.viewerUserId).toBe(0);
    expect(Object.isFrozen(SPECTATOR_VIEWER_CONTEXT)).toBe(true);
  });
});

/**
 * Inventaire des champs de la réponse publique : `spectatorSnapshot` recopie
 * l'instantané des membres et n'efface que ce qu'il connaît. Chaque champ doit
 * donc être classé ici — un champ ajouté à l'un de ces types casse le contrôle
 * de types tant qu'on n'a pas décidé s'il part en public ou s'il est retiré.
 */
type Disposition = "public" | "retiré" | "parcouru";

const SNAPSHOT_FIELDS = {
  card: "public",
  currentPhaseId: "public",
  endurance: "parcouru",
  matches: "parcouru",
  phaseStandings: "public",
  phases: "public",
  registrations: "public",
  seedingSource: "public",
  // Cartes par manche et règles de ban (ROUND_MAPS.md) : aucune donnée personnelle.
  mapRules: "public",
  // Marche du podium d'une entrée solo (public, déclaré au RGPD).
  soloUserIds: "public",
  survival: "public",
  swiss: "public",
  version: "public",
} as const satisfies Record<keyof TournamentSnapshot, Disposition>;

const MATCH_FIELDS = {
  bracket: "public",
  // `userId` remplacé et « Prêt » effacé ; pseudo (à l'antenne) et stream publics.
  casters: "parcouru",
  prod: "parcouru",
  doubleForfeit: "public",
  forfeitTeamId: "public",
  hostTeamId: "public",
  firstBanTeamId: "public",
  refereeAssigned: "public",
  // Empreinte opaque de la désignation : retirée sans compte (décision 52).
  refereeKey: "retiré",
  selfManaged: "public",
  firstMap: "public",
  // Cartes choisies dans un pool (noms de cartes, aucune donnée personnelle).
  mapPicks: "public",
  id: "public",
  launchedAt: "public",
  liveStartedAt: "public",
  liveTrigger: "public",
  // Le caster maître du mode d'antenne est un compte : retiré, comme les casters.
  liveTriggerCasterId: "retiré",
  // Dirait qu'un caster a été tu : retiré sans compte.
  liveUrl: "public",
  // Dirait si la chaîne du staff est celle d'un membre : retiré (revue #575).
  officialBroadcastLink: "retiré",
  streams: "public",
  lobbyOpenedAt: "public",
  loserTeamId: "public",
  mapPointTarget: "public",
  mapPointTargets: "public",
  // Score de la carte unique d'un BO1 : les scores des cartes sont publics.
  displayScore: "public",
  maps: "parcouru",
  matchNumber: "public",
  nextLoserMatchId: "public",
  nextLoserSlot: "public",
  nextWinnerMatchId: "public",
  nextWinnerSlot: "public",
  phaseId: "public",
  phasePosition: "public",
  replayUrl: "public",
  roundNumber: "public",
  scoreDeadlineAt: "public",
  scoreAutoValidationPaused: "public",
  startAt: "public",
  scheduleDeadlineAt: "public",
  status: "public",
  team1Id: "public",
  team1Name: "public",
  team1Placeholder: "public",
  team1Ready: "retiré",
  team1Report: "parcouru",
  team1Score: "public",
  team2Id: "public",
  team2Name: "public",
  team2Placeholder: "public",
  team2Ready: "retiré",
  team2Report: "parcouru",
  team2Score: "public",
  tournamentId: "public",
  updatedAt: "public",
  // Salons vocaux (MATCH_VOICE.md) : le verrou part, le remplissage est retiré.
  voice: "parcouru",
  winnerTeamId: "public",
} as const satisfies Record<keyof BracketMatch, Disposition>;

const MAP_FIELDS = {
  mapNumber: "public",
  replayCode: "retiré",
  team1Score: "public",
  team2Score: "public",
} as const satisfies Record<keyof MatchMapResult, Disposition>;

const REPORT_FIELDS = {
  maps: "retiré",
  // La proposition reste signalée (en attente, en litige), sans ses chiffres.
  reportedAt: "public",
  team1Score: "retiré",
  team2Score: "retiré",
} as const satisfies Record<keyof MatchScoreReport, Disposition>;

const PENALTY_FIELDS = {
  authorPseudo: "retiré",
  createdAt: "public",
  id: "public",
  points: "public",
  reason: "retiré",
  removable: "public",
  round: "public",
  teamId: "public",
  teamName: "public",
} as const satisfies Record<keyof EndurancePenaltyRow, Disposition>;

const CASTER_FIELDS = {
  pseudo: "public",
  ready: "retiré",
  streamId: "public",
  userId: "retiré",
} as const satisfies Record<keyof MatchCaster, Disposition>;

type RegistrationRow = TournamentSnapshot["registrations"][number];

const REGISTRATION_FIELDS = {
  finalRank: "public",
  logoUrl: "public",
  // Celle d'une équipe reste ; celle d'un joueur en individuel est effacée.
  registeredAt: "parcouru",
  seed: "public",
  teamId: "public",
  teamName: "public",
} as const satisfies Record<keyof RegistrationRow, Disposition>;

/*
 * Types recopiés en bloc : aucun champ n'y est retiré. Les classer ici force
 * la décision pour tout champ ajouté, sans quoi il partirait en public sans
 * qu'aucun contrôle ne le signale.
 */
const CARD_FIELDS = {
  champion: "public",
  description: "public",
  endurancePlayoffFormat: "public",
  finishedAt: "public",
  format: "public",
  game: "public",
  hasThirdPlaceMatch: "public",
  id: "public",
  image: "public",
  launchPhase: "public",
  liveUrl: "public",
  mapPointTarget: "public",
  matchFormat: "public",
  maxTeams: "public",
  name: "public",
  participantType: "public",
  phases: "public",
  refereeScheduling: "public",
  registeredTeams: "public",
  registrationCloseAt: "public",
  registrationFilters: "public",
  registrationOpenAt: "public",
  runningProgress: "public",
  startAt: "public",
  startVisibilityAt: "public",
  state: "public",
  survivalRoundsBeforeFirstCut: "public",
  survivalRoundsPerCut: "public",
  teamVoiceChannels: "public",
  matchCheckIn: "public",
  // Règle du tournoi et date du tirage au sort (RANDOM_SEEDING.md) : publiques.
  randomSeeding: "public",
  randomSeedingDrawnAt: "public",
} as const satisfies Record<keyof TournamentCard, Disposition>;

const PHASE_FIELDS = {
  entrants: "public",
  finishedAt: "public",
  finalFormat: "public",
  format: "public",
  groupCount: "public",
  groupQualifiers: "public",
  hasThirdPlaceMatch: "public",
  id: "public",
  matchFormat: "public",
  maxRounds: "public",
  name: "public",
  position: "public",
  qualifierMode: "public",
  qualifierValue: "public",
  qualifiers: "public",
  startedAt: "public",
  state: "public",
  survivalRoundsBeforeFirstCut: "public",
  survivalRoundsPerCut: "public",
  swissTotalRounds: "public",
} as const satisfies Record<keyof TournamentPhase, Disposition>;

const PHASE_STANDING_FIELDS = {
  forfeited: "public",
  groupIndex: "public",
  logoUrl: "public",
  qualified: "public",
  rank: "public",
  seed: "public",
  teamId: "public",
  teamName: "public",
} as const satisfies Record<keyof TournamentPhaseStanding, Disposition>;

const SURVIVAL_FIELDS = {
  barrageRounds: "public",
  cancellableForfeitTeamIds: "public",
  currentRound: "public",
  roundsBeforeFirstCut: "public",
  roundsPerCut: "public",
  standings: "public",
} as const satisfies Record<keyof SurvivalMeta, Disposition>;

const SURVIVAL_ROW_FIELDS = {
  eliminatedRound: "public",
  logoUrl: "public",
  losses: "public",
  rank: "public",
  seed: "public",
  status: "public",
  teamId: "public",
  teamName: "public",
  wins: "public",
} as const satisfies Record<keyof SurvivalStandingRow, Disposition>;

const SWISS_FIELDS = {
  cancellableForfeitTeamIds: "public",
  currentRound: "public",
  pointsForBye: "public",
  pointsForDraw: "public",
  pointsForLoss: "public",
  pointsForWin: "public",
  standings: "public",
  tiebreakers: "public",
  totalRounds: "public",
} as const satisfies Record<keyof SwissMeta, Disposition>;

const SWISS_ROW_FIELDS = {
  buchholz: "public",
  byes: "public",
  draws: "public",
  logoUrl: "public",
  losses: "public",
  points: "public",
  rank: "public",
  seed: "public",
  status: "public",
  teamId: "public",
  teamName: "public",
  wins: "public",
} as const satisfies Record<keyof SwissStandingRow, Disposition>;

const ENDURANCE_FIELDS = {
  cancellableForfeitTeamIds: "public",
  currentRound: "public",
  earlyExit: "public",
  forfeitMaps: "public",
  lossDelta: "public",
  maxRounds: "public",
  penalties: "parcouru",
  playoffSize: "public",
  playoffsStarted: "public",
  rounds: "public",
  standings: "public",
  startPoints: "public",
  winDelta: "public",
} as const satisfies Record<keyof EnduranceMeta, Disposition>;

const ENDURANCE_ROW_FIELDS = {
  draws: "public",
  eliminatedRound: "public",
  logoUrl: "public",
  losses: "public",
  penaltyPoints: "public",
  points: "public",
  rank: "public",
  rounds: "public",
  seed: "public",
  status: "public",
  teamId: "public",
  teamName: "public",
  wins: "public",
} as const satisfies Record<keyof EnduranceStandingRow, Disposition>;

describe("inventaire des types recopiés en bloc", () => {
  it("couvre la carte de la fabrique de test", () => {
    expect(Object.keys(CARD_FIELDS).sort()).toEqual(Object.keys(tournamentCard()).sort());
  });

  it("ne classe rien en « retiré » que `spectatorSnapshot` laisserait passer", () => {
    const wholesale = [
      CARD_FIELDS,
      PHASE_FIELDS,
      PHASE_STANDING_FIELDS,
      SURVIVAL_FIELDS,
      SURVIVAL_ROW_FIELDS,
      SWISS_FIELDS,
      SWISS_ROW_FIELDS,
      ENDURANCE_ROW_FIELDS,
    ];
    for (const fields of wholesale) {
      expect(Object.values(fields).every((disposition) => disposition === "public")).toBe(true);
    }
  });
});

describe("inventaire des champs publics", () => {
  it("couvre exactement les champs des fabriques de test", () => {
    expect(Object.keys(SNAPSHOT_FIELDS).sort()).toEqual(Object.keys(tournamentSnapshot()).sort());
    expect(Object.keys(MATCH_FIELDS).sort()).toEqual(Object.keys(bracketMatch()).sort());
  });

  it("n'ajoute aucun champ, à aucun niveau", () => {
    const maps: MatchMapResult[] = [{ mapNumber: 1, replayCode: "ABC123", team1Score: 2, team2Score: 1 }];
    const report: MatchScoreReport = { team1Score: 2, team2Score: 1, reportedAt: "2026-01-01T00:00:00.000Z", maps };
    const snapshot = tournamentSnapshot({
      matches: [bracketMatch({ maps, casters: [matchCaster({ userId: 7 })], team1Report: report, team2Report: report })],
    });
    const out = spectatorSnapshot(snapshot);
    expect(Object.keys(out).sort()).toEqual(Object.keys(snapshot).sort());
    const match = out.matches[0];
    expect(Object.keys(match).sort()).toEqual(Object.keys(snapshot.matches[0]).sort());
    expect(Object.keys(match.maps[0]).sort()).toEqual(Object.keys(MAP_FIELDS).sort());
    expect(Object.keys(match.casters[0]).sort()).toEqual(Object.keys(CASTER_FIELDS).sort());
    expect(Object.keys(match.team1Report!).sort()).toEqual(Object.keys(REPORT_FIELDS).sort());
  });

  it("garde la forme d'une sanction", () => {
    const penalty: EndurancePenaltyRow = {
      id: 1,
      teamId: 4,
      teamName: "Alpha",
      round: 2,
      points: 3,
      reason: "Motif",
      authorPseudo: "Arbitre",
      createdAt: null,
      removable: false,
    };
    const endurance: EnduranceMeta = {
      cancellableForfeitTeamIds: [],
      startPoints: 9,
      winDelta: 1,
      lossDelta: 1,
      forfeitMaps: 3,
      playoffSize: 8,
      maxRounds: null,
      earlyExit: false,
      currentRound: 2,
      playoffsStarted: false,
      rounds: [1, 2],
      penalties: [penalty],
      standings: [],
    };
    const meta = spectatorSnapshot(tournamentSnapshot({ endurance })).endurance!;
    expect(Object.keys(meta).sort()).toEqual(Object.keys(ENDURANCE_FIELDS).sort());
    expect(Object.keys(meta.penalties[0]).sort()).toEqual(Object.keys(PENALTY_FIELDS).sort());
  });
});
