import { describe, expect, it } from "@jest/globals";
import type { TournamentGame } from "@/lib/shared/types";
import {
  allPartiesReady,
  unreadyTeamsAtDeadline,
  launchDeadlineNotice,
  autoLaunchAt,
  canDeclareTeamReady,
  canPlayersReportScore,
  castBeforeLaunch,
  connectionReader,
  launchedForCurrentPairing,
  castBlockReason,
  identityBlockIsDiscordOnly,
  identityComplete,
  currentLaunchState,
  exposesCasterContacts,
  isAutoLaunchDue,
  LAUNCH_AUTO_DELAY_MINUTES,
  LAUNCH_ERROR_MESSAGES,
  launchErrorMessage,
  launchModalKey,
  launchModalWaits,
  launchPairingKey,
  launchReadiness,
  launchStateIsCurrent,
  matchLaunchPhase,
  nextLaunchMatchId,
  nextLaunchPhaseChangeAt,
  isScoreEntryOpen,
  SCORE_ENTRY_CLOSED_PHASES,
  pickLaunchContacts,
  readyCount,
  type ContactCandidate,
  type MatchLaunchInfo,
  type MatchLaunchInput,
} from "@/lib/shared/match-launch";

const NOW = Date.parse("2026-09-24T20:00:00.000Z");
const HOUR = 3_600_000;

function input(overrides: Partial<MatchLaunchInput> = {}): MatchLaunchInput {
  return {
    status: "READY",
    team1Id: 1,
    team2Id: 2,
    startAt: null,
    launchedAt: null,
    refereeScheduling: false,
    ...overrides,
  };
}

function member(overrides: Partial<ContactCandidate> = {}): ContactCandidate {
  return {
    userId: 1,
    pseudo: "Joueur",
    roles: ["DPS"],
    discordTag: null,
    discordVerified: false,
    battletag: null,
    blizzardLinked: false,
    ...overrides,
  };
}

describe("matchLaunchPhase", () => {
  it("n'a rien à lancer sur un match à venir, terminé ou sans ses deux engagées", () => {
    expect(matchLaunchPhase(input({ status: "PENDING" }), NOW)).toBe("NONE");
    expect(matchLaunchPhase(input({ status: "COMPLETED" }), NOW)).toBe("NONE");
    expect(matchLaunchPhase(input({ team2Id: null }), NOW)).toBe("NONE");
    expect(matchLaunchPhase(input({ team1Id: null }), NOW)).toBe("NONE");
  });

  it("attend l'heure de début d'un match programmé", () => {
    const startAt = new Date(NOW + HOUR).toISOString();
    expect(matchLaunchPhase(input({ startAt }), NOW)).toBe("SCHEDULED");
  });

  it("entre en lancement à l'heure dite, bornes comprises", () => {
    const startAt = new Date(NOW).toISOString();
    expect(matchLaunchPhase(input({ startAt }), NOW)).toBe("LOBBY");
    expect(matchLaunchPhase(input({ startAt: new Date(NOW - HOUR).toISOString() }), NOW)).toBe(
      "LOBBY",
    );
  });

  it("entre en lancement dès qu'il est jouable s'il n'a pas d'horaire", () => {
    expect(matchLaunchPhase(input(), NOW)).toBe("LOBBY");
  });

  it("est lancé dès que `launched_at` est posé, même avant l'heure", () => {
    const startAt = new Date(NOW + HOUR).toISOString();
    expect(matchLaunchPhase(input({ startAt, launchedAt: new Date(NOW).toISOString() }), NOW)).toBe(
      "LAUNCHED",
    );
  });

  it("compte pour lancé un report déjà en attente de confirmation", () => {
    // Il n'existe que parce qu'on a joué — et c'est l'état des matchs en
    // cours au déploiement.
    expect(matchLaunchPhase(input({ status: "AWAITING_CONFIRMATION" }), NOW)).toBe("LAUNCHED");
  });

  it("traite une heure illisible comme absente", () => {
    expect(matchLaunchPhase(input({ startAt: "pas une date" }), NOW)).toBe("LOBBY");
  });
});

describe("matchLaunchPhase — planification par l'arbitrage", () => {
  const planned = (overrides: Partial<MatchLaunchInput> = {}) =>
    input({ refereeScheduling: true, ...overrides });

  it("met « à planifier » un match jouable sans horaire, au lieu de le lancer", () => {
    expect(matchLaunchPhase(planned(), NOW)).toBe("TO_PLAN");
  });

  it("traite une heure illisible comme absente : à planifier", () => {
    expect(matchLaunchPhase(planned({ startAt: "pas une date" }), NOW)).toBe("TO_PLAN");
  });

  it("passe « en attente de départ » une fois planifié, puis en lancement à l'heure", () => {
    expect(matchLaunchPhase(planned({ startAt: new Date(NOW + HOUR).toISOString() }), NOW)).toBe(
      "SCHEDULED",
    );
    expect(matchLaunchPhase(planned({ startAt: new Date(NOW).toISOString() }), NOW)).toBe("LOBBY");
  });

  it("ne touche ni un match lancé, ni un report en attente, ni un match sans engagées", () => {
    expect(matchLaunchPhase(planned({ launchedAt: new Date(NOW).toISOString() }), NOW)).toBe(
      "LAUNCHED",
    );
    expect(matchLaunchPhase(planned({ status: "AWAITING_CONFIRMATION" }), NOW)).toBe("LAUNCHED");
    expect(matchLaunchPhase(planned({ team2Id: null }), NOW)).toBe("NONE");
    expect(matchLaunchPhase(planned({ status: "COMPLETED" }), NOW)).toBe("NONE");
  });

  it("ne pose aucune minuterie sur un match à planifier : seule une écriture l'en sort", () => {
    expect(nextLaunchPhaseChangeAt(planned(), NOW)).toBeNull();
  });
});

describe("isScoreEntryOpen — aucun score avant le lancement", () => {
  it("ferme la saisie à planifier et en attente de départ, quelle que soit l'option", () => {
    expect(SCORE_ENTRY_CLOSED_PHASES).toEqual(["TO_PLAN", "SCHEDULED"]);
    expect(isScoreEntryOpen(input({ refereeScheduling: true }), NOW)).toBe(false);
    expect(isScoreEntryOpen(input({ startAt: new Date(NOW + HOUR).toISOString() }), NOW)).toBe(false);
    expect(
      isScoreEntryOpen(input({ refereeScheduling: true, startAt: new Date(NOW + HOUR).toISOString() }), NOW),
    ).toBe(false);
  });

  it("l'ouvre dès le lancement, une fois lancé, et sur un match terminé (correction)", () => {
    expect(isScoreEntryOpen(input(), NOW)).toBe(true);
    expect(isScoreEntryOpen(input({ launchedAt: new Date(NOW).toISOString() }), NOW)).toBe(true);
    expect(isScoreEntryOpen(input({ status: "COMPLETED", refereeScheduling: true }), NOW)).toBe(true);
  });

  it("nomme le refus en français", () => {
    expect(launchErrorMessage("MATCH_NOT_IN_LAUNCH")).toMatch(/lancement/);
    expect(launchErrorMessage("MATCH_NOT_IN_LAUNCH")).toMatch(/forfait/);
  });
});

describe("canPlayersReportScore", () => {
  it("n'a pas besoin de l'option : seul un match lancé s'ouvre aux joueurs", () => {
    const base = { status: "READY" as const, team1Id: 1, team2Id: 2, startAt: null };
    expect(canPlayersReportScore({ ...base, launchedAt: null }, NOW)).toBe(false);
    expect(canPlayersReportScore({ ...base, launchedAt: new Date(NOW).toISOString() }, NOW)).toBe(true);
  });
});

describe("nextLaunchPhaseChangeAt", () => {
  it("donne l'heure de début d'un match programmé, seule frontière d'horloge", () => {
    const startAt = new Date(NOW + HOUR).toISOString();
    expect(nextLaunchPhaseChangeAt(input({ startAt }), NOW)).toBe(NOW + HOUR);
  });

  it("n'a aucune frontière hors de la phase programmée", () => {
    expect(nextLaunchPhaseChangeAt(input(), NOW)).toBeNull();
    expect(nextLaunchPhaseChangeAt(input({ status: "COMPLETED" }), NOW)).toBeNull();
  });
});

describe("canPlayersReportScore", () => {
  it("n'ouvre le report qu'à un match lancé", () => {
    expect(canPlayersReportScore(input(), NOW)).toBe(false);
    expect(canPlayersReportScore(input({ launchedAt: new Date(NOW).toISOString() }), NOW)).toBe(true);
    expect(canPlayersReportScore(input({ status: "AWAITING_CONFIRMATION" }), NOW)).toBe(true);
  });

  it("le refuse à un match terminé ou programmé", () => {
    expect(canPlayersReportScore(input({ status: "COMPLETED" }), NOW)).toBe(false);
    const startAt = new Date(NOW + HOUR).toISOString();
    expect(canPlayersReportScore(input({ startAt }), NOW)).toBe(false);
  });
});

describe("lancement d'office", () => {
  it("part quinze minutes après l'ouverture du lancement", () => {
    expect(LAUNCH_AUTO_DELAY_MINUTES).toBe(15);
    const opened = new Date(NOW).toISOString();
    expect(autoLaunchAt(opened)).toBe(new Date(NOW + 15 * 60_000).toISOString());
    expect(isAutoLaunchDue(opened, NOW + 15 * 60_000 - 1)).toBe(false);
    expect(isAutoLaunchDue(opened, NOW + 15 * 60_000)).toBe(true);
  });

  it("n'a pas de délai tant que le lancement n'est pas ouvert", () => {
    expect(autoLaunchAt(null)).toBeNull();
    expect(isAutoLaunchDue(null, NOW)).toBe(false);
    expect(autoLaunchAt("illisible")).toBeNull();
  });
});

describe("unreadyTeamsAtDeadline — forfait à l'échéance du lancement", () => {
  it("rend null quand les deux engagées sont prêtes (le match part)", () => {
    expect(unreadyTeamsAtDeadline({ team1Ready: true, team2Ready: true })).toBeNull();
  });

  it("désigne la seule engagée qui n'est pas prête", () => {
    expect(unreadyTeamsAtDeadline({ team1Ready: false, team2Ready: true })).toBe("TEAM1");
    expect(unreadyTeamsAtDeadline({ team1Ready: true, team2Ready: false })).toBe("TEAM2");
  });

  it("rend BOTH quand aucune ne l'est (double forfait)", () => {
    expect(unreadyTeamsAtDeadline({ team1Ready: false, team2Ready: false })).toBe("BOTH");
  });

  it("ignore casters et arbitre : seules les engagées comptent", () => {
    const readiness = { team1Ready: true, team2Ready: true, casters: [{ userId: 1, ready: false }], referee: { ready: false } };
    expect(allPartiesReady(readiness)).toBe(false);
    expect(unreadyTeamsAtDeadline(readiness)).toBeNull();
  });
});

describe("launchDeadlineNotice — libellé de l'échéance dans la modale", () => {
  const bothReady = { team1Ready: true, team2Ready: true };
  const onlyTeam2 = { team1Ready: false, team2Ready: true };

  it("annonce le départ quand les deux engagées sont prêtes, à tout lecteur", () => {
    for (const role of ["TEAM1", "TEAM2", "CASTER", "MATCH_REFEREE", "REFEREE"]) {
      expect(launchDeadlineNotice(role, bothReady)).toBe("START");
    }
  });

  it("avertit l'équipe pas prête de son propre forfait", () => {
    expect(launchDeadlineNotice("TEAM1", onlyTeam2)).toBe("OWN_FORFEIT");
    expect(launchDeadlineNotice("TEAM2", { team1Ready: true, team2Ready: false })).toBe("OWN_FORFEIT");
  });

  it("dit seulement que l'absente perdra, à l'équipe prête, au caster et à l'arbitre", () => {
    expect(launchDeadlineNotice("TEAM2", onlyTeam2)).toBe("FORFEIT");
    expect(launchDeadlineNotice("CASTER", onlyTeam2)).toBe("FORFEIT");
    expect(launchDeadlineNotice("MATCH_REFEREE", { team1Ready: false, team2Ready: false })).toBe("FORFEIT");
  });
});

describe("launchPairingKey / currentLaunchState", () => {
  const stored = {
    launchPairing: "10:20",
    lobbyOpenedAt: "a",
    launchedAt: "b",
    team1ReadyAt: "c",
    team2ReadyAt: "d",
  };

  it("forme l'empreinte comme le `CONCAT` du SQL, et n'en a pas sans les deux engagées", () => {
    expect(launchPairingKey(10, 20)).toBe("10:20");
    expect(launchPairingKey(20, 10)).toBe("20:10");
    expect(launchPairingKey(null, 20)).toBeNull();
  });

  it("garde l'état posé pour l'appariement courant", () => {
    expect(currentLaunchState(stored, 10, 20)).toBe(stored);
  });

  it("efface ce qui a été posé pour un autre appariement — match réécrit sur place", () => {
    const cleared = currentLaunchState(stored, 10, 30);
    expect(cleared).toEqual({
      launchPairing: "10:20",
      lobbyOpenedAt: null,
      launchedAt: null,
      team1ReadyAt: null,
      team2ReadyAt: null,
    });
    expect(launchStateIsCurrent("10:20", 10, 30)).toBe(false);
    // Les équipes qui échangent leurs créneaux forment aussi un autre appariement.
    expect(currentLaunchState(stored, 20, 10).launchedAt).toBeNull();
  });

  it("ne reconnaît aucun état sans empreinte, ni sans les deux engagées", () => {
    expect(currentLaunchState({ ...stored, launchPairing: null }, 10, 20).team1ReadyAt).toBeNull();
    expect(currentLaunchState(stored, 10, null).launchedAt).toBeNull();
    expect(launchStateIsCurrent(null, 10, 20)).toBe(false);
    expect(launchStateIsCurrent("10:", 10, null)).toBe(false);
    expect(launchStateIsCurrent("10:20", 10, 20)).toBe(true);
  });
});

describe("launchReadiness / allPartiesReady / readyCount", () => {
  const base = {
    team1ReadyAt: null,
    team2ReadyAt: null,
    team1IsGhost: false,
    team2IsGhost: false,
    casters: [],
  };

  it("sans caster, les deux équipes suffisent", () => {
    const readiness = launchReadiness({ ...base, team1ReadyAt: "t", team2ReadyAt: "t" });
    expect(readiness.casters).toEqual([]);
    expect(allPartiesReady(readiness)).toBe(true);
    expect(readyCount(readiness)).toEqual({ ready: 2, expected: 2 });
  });

  it("attend le caster quand il est inscrit", () => {
    const readiness = launchReadiness({
      ...base,
      team1ReadyAt: "t",
      team2ReadyAt: "t",
      casters: [{ userId: 9, readyAt: null }],
    });
    expect(allPartiesReady(readiness)).toBe(false);
    expect(readyCount(readiness)).toEqual({ ready: 2, expected: 3 });
    expect(
      allPartiesReady(
        launchReadiness({ ...base, team1ReadyAt: "t", team2ReadyAt: "t", casters: [{ userId: 9, readyAt: "t" }] }),
      ),
    ).toBe(true);
  });

  it("attend chaque co-caster, sans plafond", () => {
    const casters = [
      { userId: 9, readyAt: "t" },
      { userId: 10, readyAt: null },
      { userId: 11, readyAt: "t" },
    ];
    const readiness = launchReadiness({ ...base, team1ReadyAt: "t", team2ReadyAt: "t", casters });
    expect(readiness.casters).toEqual([
      { userId: 9, ready: true },
      { userId: 10, ready: false },
      { userId: 11, ready: true },
    ]);
    expect(allPartiesReady(readiness)).toBe(false);
    expect(readyCount(readiness)).toEqual({ ready: 4, expected: 5 });
    const all = casters.map((caster) => ({ ...caster, readyAt: "t" }));
    expect(allPartiesReady(launchReadiness({ ...base, team1ReadyAt: "t", team2ReadyAt: "t", casters: all }))).toBe(true);
  });

  it("compte une fantôme prête d'office — personne ne cliquerait pour elle", () => {
    const readiness = launchReadiness({ ...base, team1IsGhost: true, team2IsGhost: true });
    expect(readiness.team1Ready).toBe(true);
    expect(allPartiesReady(readiness)).toBe(true);
  });


  it("attend l'équipe qui n'a pas cliqué", () => {
    expect(allPartiesReady(launchReadiness({ ...base, team1ReadyAt: "t" }))).toBe(false);
  });

  it("launchReadiness_refereeWhoCasts_countedOnce", () => {
    const readiness = launchReadiness({
      ...base,
      team1ReadyAt: "t",
      team2ReadyAt: "t",
      casters: [{ userId: 9, readyAt: "t" }],
      referee: { readyAt: "t", userId: 9 },
    });

    expect(readiness.referee).toEqual({ ready: true, userId: 9 });
    expect(readyCount(readiness)).toEqual({ ready: 3, expected: 3 });
  });

  it("launchReadiness_refereeWithoutUserId_staysAnonymous", () => {
    const readiness = launchReadiness({ ...base, referee: { readyAt: null } });

    expect(readiness.referee).toEqual({ ready: false });
  });
});

describe("canDeclareTeamReady", () => {
  it("donne le « Prêt » au capitaine, au manager et au propriétaire", () => {
    expect(canDeclareTeamReady(["CAPITAINE"])).toBe(true);
    expect(canDeclareTeamReady(["MANAGER"])).toBe(true);
    expect(canDeclareTeamReady(["OWNER"])).toBe(true);
    expect(canDeclareTeamReady(["DPS", "CAPITAINE"])).toBe(true);
  });

  it("le refuse aux rôles purement sportifs et à une liste absente", () => {
    expect(canDeclareTeamReady(["DPS", "TANK", "HEAL", "COACH"])).toBe(false);
    expect(canDeclareTeamReady([])).toBe(false);
    expect(canDeclareTeamReady(null)).toBe(false);
    expect(canDeclareTeamReady(undefined)).toBe(false);
  });
});

describe("castBlockReason", () => {
  const verified = { discordVerified: true, blizzardLinked: true };

  it("laisse caster qui a la permission et une identité vérifiée", () => {
    expect(castBlockReason(true, verified, "OW")).toBeNull();
  });

  it("refuse sans la permission `live`, avant toute question d'identité", () => {
    expect(castBlockReason(false, verified, "OW")).toBe("NOT_CASTER");
  });

  it("exige le tag Discord certifié ET le compte Battle.net", () => {
    expect(castBlockReason(true, { discordVerified: false, blizzardLinked: true }, "OW")).toBe(
      "CASTER_IDENTITY_REQUIRED",
    );
    expect(castBlockReason(true, { discordVerified: true, blizzardLinked: false }, "OW")).toBe(
      "CASTER_IDENTITY_REQUIRED",
    );
    expect(castBlockReason(true, { discordVerified: false, blizzardLinked: false }, "OW")).toBe(
      "CASTER_IDENTITY_REQUIRED",
    );
  });
});

describe("castBlockReason — Battle.net seulement en Overwatch (décision du 2026-11-03)", () => {
  it("castBlockReason_marvelRivalsWithoutBattlenet_allowsCasting", () => {
    expect(castBlockReason(true, { discordVerified: true, blizzardLinked: false }, "MR")).toBeNull();
  });

  it("castBlockReason_marvelRivalsWithoutDiscord_stillRefused", () => {
    expect(castBlockReason(true, { discordVerified: false, blizzardLinked: true }, "MR")).toBe("CASTER_DISCORD_REQUIRED");
  });

  it("castBlockReason_marvelRivalsWithoutPermission_stillRefused", () => {
    expect(castBlockReason(false, { discordVerified: true, blizzardLinked: false }, "MR")).toBe("NOT_CASTER");
  });

  it("castBlockReason_overwatchWithoutBattlenet_stillRefused", () => {
    expect(castBlockReason(true, { discordVerified: true, blizzardLinked: false }, "OW")).toBe("CASTER_IDENTITY_REQUIRED");
  });
});

describe("pickLaunchContacts", () => {
  it("ne rend rien pour un roster vide", () => {
    expect(pickLaunchContacts([])).toEqual([]);
  });

  it("suit l'ordre des rôles à vérifications égales : capitaine, manager, propriétaire, joueur", () => {
    const roster = [
      member({ userId: 4, pseudo: "Joueur", roles: ["DPS"] }),
      member({ userId: 3, pseudo: "Proprio", roles: ["OWNER"] }),
      member({ userId: 2, pseudo: "Manager", roles: ["MANAGER"] }),
      member({ userId: 1, pseudo: "Capitaine", roles: ["CAPITAINE"] }),
    ];
    expect(pickLaunchContacts(roster).map((c) => c.pseudo)).toEqual(["Capitaine"]);
    expect(pickLaunchContacts(roster.slice(0, 3)).map((c) => c.pseudo)).toEqual(["Manager"]);
    expect(pickLaunchContacts(roster.slice(0, 2)).map((c) => c.pseudo)).toEqual(["Proprio"]);
    expect(pickLaunchContacts(roster.slice(0, 1)).map((c) => c.pseudo)).toEqual(["Joueur"]);
  });

  it("fait passer un joueur vérifié devant un capitaine qui ne l'est pas", () => {
    const contacts = pickLaunchContacts([
      member({ userId: 1, pseudo: "Capitaine", roles: ["CAPITAINE"], discordTag: "cap", battletag: "Cap#1" }),
      member({
        userId: 2,
        pseudo: "Verifie",
        roles: ["DPS"],
        discordTag: "verif",
        discordVerified: true,
        battletag: "Verif#1",
        blizzardLinked: true,
      }),
    ]);
    expect(contacts.map((c) => c.pseudo)).toEqual(["Verifie"]);
  });

  it("entre deux vérifiés, reprend l'ordre des rôles", () => {
    const contacts = pickLaunchContacts([
      member({ userId: 1, pseudo: "Joueur", roles: ["DPS"], discordTag: "a", discordVerified: true, battletag: "A#1", blizzardLinked: true }),
      member({ userId: 2, pseudo: "Manager", roles: ["MANAGER"], discordTag: "b", discordVerified: true }),
    ]);
    // Le manager n'a que Discord : on lui adjoint un porteur du BattleTag.
    expect(contacts.map((c) => c.pseudo)).toEqual(["Manager", "Joueur"]);
  });

  it("adjoint un second joueur quand le premier n'a que Discord de vérifié", () => {
    const contacts = pickLaunchContacts([
      member({ userId: 1, pseudo: "Capitaine", roles: ["CAPITAINE"], discordTag: "cap", discordVerified: true, battletag: "Cap#1" }),
      member({ userId: 2, pseudo: "Tank", roles: ["TANK"], battletag: "Tank#1", blizzardLinked: true }),
      member({ userId: 3, pseudo: "Heal", roles: ["HEAL"], discordTag: "heal", discordVerified: true }),
    ]);
    expect(contacts.map((c) => c.pseudo)).toEqual(["Capitaine", "Tank"]);
    expect(contacts[0]).toMatchObject({ discordTag: "cap", battletag: "Cap#1", battletagVerified: false });
    expect(contacts[1]).toMatchObject({ discordTag: null, battletag: "Tank#1", battletagVerified: true });
  });

  it("adjoint un second joueur quand le premier n'a que le BattleTag de vérifié", () => {
    const contacts = pickLaunchContacts([
      member({ userId: 1, pseudo: "Capitaine", roles: ["CAPITAINE"], battletag: "Cap#1", blizzardLinked: true }),
      member({ userId: 2, pseudo: "Dps", roles: ["DPS"], discordTag: "dps", discordVerified: true }),
    ]);
    expect(contacts.map((c) => c.pseudo)).toEqual(["Capitaine", "Dps"]);
  });

  it("préfère, pour le second, le meilleur rôle parmi les porteurs de la vérification manquante", () => {
    const contacts = pickLaunchContacts([
      member({ userId: 1, pseudo: "Capitaine", roles: ["CAPITAINE"], discordTag: "cap", discordVerified: true }),
      member({ userId: 2, pseudo: "Dps", roles: ["DPS"], battletag: "Dps#1", blizzardLinked: true }),
      member({ userId: 3, pseudo: "Proprio", roles: ["OWNER"], battletag: "Pro#1", blizzardLinked: true }),
    ]);
    expect(contacts.map((c) => c.pseudo)).toEqual(["Capitaine", "Proprio"]);
  });

  it("ne rend qu'un joueur quand le premier a les deux vérifications", () => {
    const contacts = pickLaunchContacts([
      member({ userId: 1, pseudo: "Complet", roles: ["CAPITAINE"], discordTag: "c", discordVerified: true, battletag: "C#1", blizzardLinked: true }),
      member({ userId: 2, pseudo: "Autre", roles: ["DPS"], battletag: "A#1", blizzardLinked: true }),
    ]);
    expect(contacts.map((c) => c.pseudo)).toEqual(["Complet"]);
  });

  it("ne rend qu'un joueur quand personne ne porte la vérification manquante", () => {
    const contacts = pickLaunchContacts([
      member({ userId: 1, pseudo: "Capitaine", roles: ["CAPITAINE"], discordTag: "cap", discordVerified: true }),
      member({ userId: 2, pseudo: "Dps", roles: ["DPS"], battletag: "Dps#1" }),
    ]);
    expect(contacts.map((c) => c.pseudo)).toEqual(["Capitaine"]);
  });

  it("sans aucune vérification, présente le premier par rôle, BattleTag non vérifié et jamais le Discord", () => {
    const contacts = pickLaunchContacts([
      member({ userId: 2, pseudo: "Dps", roles: ["DPS"], discordTag: "dps", battletag: "Dps#1" }),
      member({ userId: 1, pseudo: "Capitaine", roles: ["CAPITAINE"], discordTag: "cap", battletag: "Cap#1" }),
    ]);
    expect(contacts).toEqual([
      {
        userId: 1,
        pseudo: "Capitaine",
        roles: ["CAPITAINE"],
        discordTag: null,
        battletag: "Cap#1",
        battletagVerified: false,
      },
    ]);
  });

  it("ne tient pas pour vérifié un compte Battle.net rattaché sans BattleTag", () => {
    const contacts = pickLaunchContacts([
      member({ userId: 1, pseudo: "Vide", roles: ["CAPITAINE"], blizzardLinked: true }),
    ]);
    expect(contacts[0]).toMatchObject({ battletag: null, battletagVerified: false });
  });

  it("départage deux joueurs identiques par pseudo, de façon stable", () => {
    const contacts = pickLaunchContacts([
      member({ userId: 2, pseudo: "Beta", roles: ["DPS"] }),
      member({ userId: 1, pseudo: "Alpha", roles: ["DPS"] }),
    ]);
    expect(contacts[0].pseudo).toBe("Alpha");
  });

  it("ne modifie pas la liste reçue", () => {
    const roster = [member({ userId: 2, pseudo: "B" }), member({ userId: 1, pseudo: "A" })];
    pickLaunchContacts(roster);
    expect(roster.map((m) => m.pseudo)).toEqual(["B", "A"]);
  });
});

describe("launchModalKey", () => {
  it("distingue les phases d'un même match : fermer le lancement ne tait pas le départ", () => {
    expect(launchModalKey({ matchId: 4, phase: "LOBBY" })).not.toBe(
      launchModalKey({ matchId: 4, phase: "LAUNCHED" }),
    );
  });
});

describe("launchModalWaits", () => {
  it("attend qu'un choix de confidentialité dû soit fait", () => {
    expect(launchModalWaits({ privacyPending: true, privacyAnswered: false, onPrivacyPage: false })).toBe(true);
  });

  it("s'ouvre une fois le choix fait, ou sans choix dû", () => {
    expect(launchModalWaits({ privacyPending: true, privacyAnswered: true, onPrivacyPage: false })).toBe(false);
    expect(launchModalWaits({ privacyPending: false, privacyAnswered: false, onPrivacyPage: false })).toBe(false);
  });

  it("n'attend pas sur la page de la politique, où la modale de confidentialité se tait", () => {
    expect(launchModalWaits({ privacyPending: true, privacyAnswered: false, onPrivacyPage: true })).toBe(false);
  });
});

describe("nextLaunchMatchId", () => {
  it("parcourt tous les matchs en boucle, sans alterner entre les deux premiers", () => {
    const ids = [1, 2, 3];
    expect(nextLaunchMatchId(ids, 1)).toBe(2);
    expect(nextLaunchMatchId(ids, 2)).toBe(3);
    expect(nextLaunchMatchId(ids, 3)).toBe(1);
  });

  it("n'a pas de suivant quand le match est seul", () => {
    expect(nextLaunchMatchId([4], 4)).toBeNull();
    expect(nextLaunchMatchId([], 4)).toBeNull();
  });

  it("repart du premier quand le match affiché n'est plus dans la liste", () => {
    expect(nextLaunchMatchId([5, 6], 9)).toBe(5);
  });
});

describe("launchErrorMessage", () => {
  it("rend un message français pour chaque refus connu", () => {
    for (const code of Object.keys(LAUNCH_ERROR_MESSAGES)) {
      expect(launchErrorMessage(code)).toBe(LAUNCH_ERROR_MESSAGES[code]);
    }
    expect(launchErrorMessage("CASTER_IDENTITY_REQUIRED")).toMatch(/Battle\.net/);
  });

  it("retombe sur un message générique pour un code inconnu ou absent", () => {
    expect(launchErrorMessage("QUELQUE_CHOSE")).toMatch(/Réessaie/);
    expect(launchErrorMessage(null)).toMatch(/Réessaie/);
  });

  it.each(["constructor", "toString", "__proto__", "hasOwnProperty", "valueOf"])(
    "ne rend jamais un membre du prototype (%s)",
    (code) => {
      const message = launchErrorMessage(code);
      expect(typeof message).toBe("string");
      expect(message).toMatch(/Réessaie/);
    },
  );
});

// MATCH-PAGE-CONNECT : les infos de connexion de la page du match aux seules
// parties du match, jamais à un arbitre sans rôle sur lui.
describe("connectionReader", () => {
  const reader = (overrides: Partial<MatchLaunchInfo["viewer"]>): Pick<MatchLaunchInfo, "viewer"> => ({
    viewer: { role: "TEAM1", canDeclareReady: true, isReferee: false, isCaster: false, earlyContacts: true, ready: false, ...overrides },
  });

  it("connectionReader_playerOfEitherTeam_true", () => {
    expect(connectionReader(reader({ role: "TEAM1" }))).toBe(true);
    expect(connectionReader(reader({ role: "TEAM2" }))).toBe(true);
  });

  it("connectionReader_registeredCaster_true", () => {
    expect(connectionReader(reader({ role: "CASTER", isCaster: true, earlyContacts: false }))).toBe(true);
  });

  it("connectionReader_assignedReferee_true", () => {
    expect(connectionReader(reader({ role: "MATCH_REFEREE", isReferee: true }))).toBe(true);
  });

  it("connectionReader_refereeWithoutRoleOnMatch_false", () => {
    expect(connectionReader(reader({ role: "REFEREE", canDeclareReady: false }))).toBe(false);
  });
});

describe("exposesCasterContacts (EF-31)", () => {
  it("exposesCasterContacts_matchRefereeBeforeLobby_true", () => {
    expect(exposesCasterContacts("SCHEDULED", "MATCH_REFEREE")).toBe(true);
  });

  it("exposesCasterContacts_platformRefereeBeforeLobby_true", () => {
    expect(exposesCasterContacts("TO_PLAN", "REFEREE")).toBe(true);
  });

  it("exposesCasterContacts_matchRefereeWithoutLaunchPhase_false", () => {
    expect(exposesCasterContacts("NONE", "MATCH_REFEREE")).toBe(false);
  });

  it("exposesCasterContacts_teamBeforeLobby_false", () => {
    expect(exposesCasterContacts("SCHEDULED", "TEAM1")).toBe(false);
  });

  it("exposesCasterContacts_anyRoleInLobby_true", () => {
    expect(exposesCasterContacts("LOBBY", "TEAM1")).toBe(true);
  });
});

describe("identityComplete / identityBlockIsDiscordOnly — dispense nommée, jamais par défaut (revue sécurité #545)", () => {
  const discordOnly = { discordVerified: true, blizzardLinked: false };
  // Valeur hors du type : une ligne lue sans sa colonne `game` (le défaut corrigé dans `lockLaunchMatch`).
  const unknownGame = JSON.parse('"XX"') as TournamentGame;

  it("identityComplete_unknownGame_requiresBattlenet", () => {
    expect(identityComplete(discordOnly, unknownGame)).toBe(false);
  });

  it("castBlockReason_unknownGame_identityCode", () => {
    expect(castBlockReason(true, discordOnly, unknownGame)).toBe("CASTER_IDENTITY_REQUIRED");
  });

  it("identityComplete_marvelRivalsDiscordOnly_complete", () => {
    expect(identityComplete(discordOnly, "MR")).toBe(true);
  });

  it("identityBlockIsDiscordOnly_marvelRivals_true", () => {
    expect(identityBlockIsDiscordOnly("MR")).toBe(true);
  });

  it("identityBlockIsDiscordOnly_overwatch_false", () => {
    expect(identityBlockIsDiscordOnly("OW")).toBe(false);
  });
});

describe("castBeforeLaunch — la condition du cast se rejoue jusqu'au lancement", () => {
  it("castBeforeLaunch_readyNotLaunched_true", () => {
    expect(castBeforeLaunch({ status: "READY", launched_at: null })).toBe(true);
  });

  it("castBeforeLaunch_launched_false", () => {
    expect(castBeforeLaunch({ status: "READY", launched_at: new Date("2026-11-05T20:00:00Z") })).toBe(false);
  });

  it("castBeforeLaunch_launchedOnPreviousPairing_true", () => {
    // Réappariement pas encore adopté : le lancement d'avant ne vaut pas pour ce match.
    const launched = new Date("2026-11-05T20:00:00Z");
    expect(castBeforeLaunch({ status: "READY", launched_at: launched, launch_pairing: "5:9", team1_id: 7, team2_id: 5 })).toBe(true);
  });

  it("castBeforeLaunch_launchedOnCurrentPairing_false", () => {
    const launched = new Date("2026-11-05T20:00:00Z");
    expect(castBeforeLaunch({ status: "READY", launched_at: launched, launch_pairing: "7:5", team1_id: 7, team2_id: 5 })).toBe(false);
  });

  it("castBeforeLaunch_completed_false", () => {
    expect(castBeforeLaunch({ status: "COMPLETED" })).toBe(false);
  });
});

describe("launchedForCurrentPairing — règle commune du lancement de l'appariement courant", () => {
  const launched = new Date("2026-11-05T20:00:00Z");

  it("launchedForCurrentPairing_notLaunched_false", () => {
    expect(launchedForCurrentPairing({ launched_at: null, launch_pairing: "7:5", team1_id: 7, team2_id: 5 })).toBe(false);
  });

  it("launchedForCurrentPairing_launchedWithoutPairingInRead_true", () => {
    expect(launchedForCurrentPairing({ launched_at: launched })).toBe(true);
  });

  it("launchedForCurrentPairing_launchedOnPreviousPairing_false", () => {
    expect(launchedForCurrentPairing({ launched_at: launched, launch_pairing: "5:9", team1_id: 7, team2_id: 5 })).toBe(false);
  });

  it("launchedForCurrentPairing_launchedOnCurrentPairing_true", () => {
    expect(launchedForCurrentPairing({ launched_at: launched, launch_pairing: "7:5", team1_id: 7, team2_id: 5 })).toBe(true);
  });
});
