import { describe, expect, it } from "@jest/globals";
import { discordInline } from "@/lib/shared/discord-text";
import {
  contentReportPush,
  issueReportPush,
  loginCodeAlertPush,
  matchReminderPush,
  matchScheduleClearedPush,
  matchScheduledStaffPush,
  matchStartPush,
  matchWithdrawnPush,
  moderationPush,
  privacyChangePush,
  refereeAlertPush,
  scoreToConfirmPush,
  staffReportPush,
  stripMarkdown,
  teamJoinRequestPush,
  tournamentStaffMessagePush,
  tournamentStartPush,
} from "@/lib/shared/push-messages";

const SIDE = {
  tournamentId: 7,
  tournamentName: "Coupe BlueGenji",
  matchId: 31,
  teamName: "Les Renards",
  opponentName: "Team Nova",
};

describe("matchStartPush", () => {
  it("appelle les « Prêt » en lancement, et mène au match", () => {
    const content = matchStartPush(SIDE, "LOBBY");
    expect(content.title).toBe("Ton match commence");
    expect(content.body).toContain("Les Renards contre Team Nova");
    expect(content.body).toContain("Ton équipe doit se déclarer prête");
    expect(content.url).toBe("/tournois/7#match-31");
  });

  it("annonce le départ sous la même étiquette, pour remplacer l'appel", () => {
    const lobby = matchStartPush(SIDE, "LOBBY");
    const launched = matchStartPush(SIDE, "LAUNCHED");
    expect(launched.title).toBe("Ton match est lancé");
    expect(launched.tag).toBe(lobby.tag);
  });
});

describe("matchReminderPush", () => {
  it("dit le délai, l'adversaire et l'heure de Paris", () => {
    const content = matchReminderPush(
      { ...SIDE, bracket: "UPPER", roundNumber: 2, startAt: "2026-09-10T18:00:00Z" },
      "P1D",
    );
    expect(content.title).toBe("Match dans moins de 24 heures");
    expect(content.body).toContain("Manche 2");
    expect(content.body).toContain("20:00");
    expect(content.tag).not.toBe(matchStartPush(SIDE, "LOBBY").tag);
  });

  it("annonce un horaire sans délai", () => {
    expect(matchReminderPush({ ...SIDE, bracket: "UPPER", roundNumber: 1, startAt: new Date() }, null).title).toBe(
      "Match programmé",
    );
  });

  it("annonce un horaire changé, en français et en anglais", () => {
    const side = { ...SIDE, bracket: "UPPER", roundNumber: 1, startAt: "2026-09-10T18:00:00Z" };
    expect(matchReminderPush(side, null, "fr", { rescheduled: true }).title).toBe("Match reprogrammé");
    expect(
      matchReminderPush(side, null, "fr", { rescheduled: true, previousStartAt: "2026-09-08T18:00:00Z" }).body,
    ).toMatch(/^Nouveau coup d'envoi : jeudi 10 septembre à 20:00 \(heure de Paris\), au lieu du mardi 8 septembre à 20:00\. /);
    const en = matchReminderPush(side, null, "en", { rescheduled: true, previousStartAt: "2026-09-08T18:00:00Z" });
    expect(en.title).toBe("Match rescheduled");
    // Le changement d'abord : c'est la fin d'un corps trop long qui se coupe.
    expect(en.body).toMatch(/^New kickoff: Thursday, September 10 at 20:00 \(Paris time\), instead of Tuesday, September 8 at 20:00\. /);
    expect(en.url).toBe("/en/tournois/7#match-31");
    // Un palier garde son titre et son corps : le changement ne vaut que pour l'annonce.
    const reminder = matchReminderPush(side, "P1D", "fr", { rescheduled: true, previousStartAt: "2026-09-08T18:00:00Z" });
    expect(reminder.title).toBe("Match dans moins de 24 heures");
    expect(reminder.body).not.toContain("au lieu du");
  });
});

describe("corps d'un changement d'horaire trop long", () => {
  it("garde l'ancienne date et le retrait quand la fin du corps est coupée", () => {
    const long = {
      ...SIDE,
      teamName: "Les Renards Argentés du Grand Nord",
      opponentName: "Team Nova Interstellaire Unie",
      tournamentName: "Coupe BlueGenji d'automne — édition des champions",
      bracket: "LOWER",
      roundNumber: 2,
      startAt: "2026-09-10T18:00:00Z",
    };
    for (const locale of ["fr", "en"] as const) {
      const moved = matchReminderPush(long, null, locale, { rescheduled: true, previousStartAt: "2026-09-08T18:00:00Z" });
      expect(moved.body.slice(0, 140)).toMatch(/au lieu du mardi 8 septembre|instead of Tuesday, September 8/);
      const cleared = matchScheduleClearedPush(long, locale);
      expect(cleared.body.slice(0, 140)).toMatch(/est retiré|has been removed/);
    }
  });
});

describe("matchScheduleClearedPush", () => {
  const side = { ...SIDE, bracket: "LOWER", roundNumber: 2, startAt: "2026-09-10T18:00:00Z" };

  it("dit l'horaire retiré, en français, et remplace l'annonce sur l'appareil", () => {
    expect(matchScheduleClearedPush(side)).toEqual({
      title: "Horaire du match retiré",
      body: "L'horaire du jeudi 10 septembre à 20:00 (heure de Paris) est retiré : un nouvel horaire te sera annoncé. Les Renards contre Team Nova · Coupe BlueGenji, Tableau perdants · manche 2.",
      url: "/tournois/7#match-31",
      tag: matchReminderPush(side, null).tag,
    });
  });

  it("se rédige en anglais et mène à la page anglaise", () => {
    const content = matchScheduleClearedPush(side, "en");
    expect(content.title).toBe("Match time removed");
    expect(content.body).toBe(
      "The time set for Thursday, September 10 at 20:00 (Paris time) has been removed: a new time will be announced. Les Renards vs Team Nova · Coupe BlueGenji, Lower bracket · round 2.",
    );
    expect(content.url).toBe("/en/tournois/7#match-31");
  });

  it("ne nomme aucun joueur en tournoi individuel", () => {
    for (const locale of ["fr", "en"] as const) {
      const content = matchScheduleClearedPush({ ...side, teamName: "Kiro", opponentName: "Nova", solo: true }, locale);
      expect(`${content.title} ${content.body}`).not.toMatch(/Kiro|Nova/);
    }
  });
});

describe("matchWithdrawnPush", () => {
  const side = { ...SIDE, bracket: "UPPER", roundNumber: 3, swiss: true, startAt: "2026-09-10T18:00:00Z" };

  it("dit à l'engagée retirée que l'horaire ne la concerne plus, et remplace l'annonce", () => {
    expect(matchWithdrawnPush(side)).toEqual({
      title: "Match retiré de ton programme",
      body: "Le tournoi a été mis à jour et tu ne joues plus ce match : l'horaire du jeudi 10 septembre à 20:00 (heure de Paris) ne te concerne plus. Les Renards contre Team Nova · Coupe BlueGenji, Ronde 3.",
      url: "/tournois/7#match-31",
      tag: matchReminderPush(side, null).tag,
    });
  });

  it("se rédige en anglais et mène à la page anglaise", () => {
    const content = matchWithdrawnPush(side, "en");
    expect(content.title).toBe("Match removed from your schedule");
    expect(content.body).toBe(
      "The tournament has been updated and you no longer play this match: the time set for Thursday, September 10 at 20:00 (Paris time) no longer applies to you. Les Renards vs Team Nova · Coupe BlueGenji, Round 3.",
    );
    expect(content.url).toBe("/en/tournois/7#match-31");
  });

  it("ne nomme aucun joueur en tournoi individuel", () => {
    for (const locale of ["fr", "en"] as const) {
      const content = matchWithdrawnPush({ ...side, teamName: "Kiro", opponentName: "Nova", solo: true }, locale);
      expect(`${content.title} ${content.body}`).not.toMatch(/Kiro|Nova/);
    }
  });
});

describe("matchScheduledStaffPush", () => {
  const FIRST = { rescheduled: false };
  const input = {
    tournamentId: 7,
    tournamentName: "Coupe BlueGenji",
    matchId: 31,
    team1Name: "Les Renards",
    team2Name: "Team Nova",
    solo: false,
    bracket: "LOWER",
    roundNumber: 2,
    startAt: "2026-09-10T18:00:00Z",
  };

  it("nomme les deux équipes, la manche et l'heure de Paris, et mène au match", () => {
    const content = matchScheduledStaffPush(input, FIRST);
    expect(content).toEqual({
      title: "Match programmé",
      body: "Les Renards contre Team Nova · Coupe BlueGenji, Tableau perdants · manche 2. Coup d'envoi jeudi 10 septembre à 20:00 (heure de Paris).",
      url: "/tournois/7#match-31",
      tag: "rencontre-31-schedule",
    });
    // Étiquette distincte : un arbitre qui joue ce match garde sa version joueur.
    expect(content.tag).not.toBe(matchReminderPush({ ...SIDE, ...input }, null).tag);
  });

  it("dit « reprogrammé » quand la date en remplace une autre", () => {
    expect(matchScheduledStaffPush(input, { rescheduled: true }).title).toBe("Match reprogrammé");
  });

  it("se rédige en anglais", () => {
    const content = matchScheduledStaffPush(input, { rescheduled: true, previousStartAt: "2026-09-08T18:00:00Z" }, "en");
    expect(content.title).toBe("Match rescheduled");
    expect(content.body).toBe(
      "New kickoff: Thursday, September 10 at 20:00 (Paris time), instead of Tuesday, September 8 at 20:00. Les Renards vs Team Nova · Coupe BlueGenji, Lower bracket · round 2.",
    );
    expect(content.url).toBe("/en/tournois/7#match-31");
    expect(matchScheduledStaffPush(input, FIRST, "en").title).toBe("Match scheduled");
  });

  it("écrit « TBD » pour une place encore vide, comme le plateau et le journal", () => {
    expect(matchScheduledStaffPush({ ...input, team2Name: null }, FIRST).body).toContain("Les Renards contre TBD");
    expect(matchScheduledStaffPush({ ...input, team1Name: null }, FIRST, "en").body).toContain("TBD vs Team Nova");
  });

  it("ne nomme aucun joueur en tournoi individuel", () => {
    for (const locale of ["fr", "en"] as const) {
      const content = matchScheduledStaffPush({ ...input, team1Name: "Kiro", team2Name: "Nova", solo: true }, FIRST, locale);
      expect(`${content.title} ${content.body}`).not.toMatch(/Kiro|Nova/);
    }
    expect(matchScheduledStaffPush({ ...input, solo: true }, FIRST).body).toMatch(/^Un match · /);
    expect(matchScheduledStaffPush({ ...input, solo: true }, FIRST, "en").body).toMatch(/^A match · /);
  });
});

describe("tournoi individuel", () => {
  const solo = { ...SIDE, teamName: "Kiro", opponentName: "Nova", solo: true };

  it("ne nomme aucun joueur : un engagé y est un pseudo", () => {
    for (const content of [
      matchStartPush(solo, "LOBBY"),
      matchStartPush(solo, "LAUNCHED"),
      scoreToConfirmPush(solo),
      matchReminderPush({ ...solo, bracket: "UPPER", roundNumber: 1, startAt: "2026-09-10T18:00:00Z" }, "P1D"),
      matchReminderPush({ ...solo, bracket: "UPPER", roundNumber: 1, startAt: "2026-09-10T18:00:00Z" }, null, "fr", { rescheduled: true }),
      matchScheduledStaffPush(
        { ...solo, team1Name: "Kiro", team2Name: "Nova", bracket: "UPPER", roundNumber: 1, startAt: "2026-09-10T18:00:00Z" },
        { rescheduled: true },
      ),
    ]) {
      expect(content.body).not.toContain("Kiro");
      expect(content.body).not.toContain("Nova");
      expect(content.title).not.toContain("Nova");
    }
    expect(scoreToConfirmPush(solo).body).toContain("Ton adversaire a saisi");
    expect(matchStartPush(solo, "LOBBY").body).toContain("Ton match · Coupe BlueGenji");
  });
});

describe("rédacteurs", () => {
  it("score à confirmer : nomme l'adversaire qui a saisi", () => {
    const content = scoreToConfirmPush(SIDE);
    expect(content.body).toContain("Team Nova a saisi");
    expect(content.url).toBe("/tournois/7#match-31");
  });

  it("coup d'envoi : mène au tournoi", () => {
    expect(tournamentStartPush({ tournamentId: 7, tournamentName: "Coupe" }).url).toBe("/tournois/7");
  });

  it("demande d'adhésion : mène à la fiche, sans nommer le joueur", () => {
    const content = teamJoinRequestPush({ teamId: 5, teamName: "Les Glaciers" });
    expect(content.url).toBe("/equipes/5");
    expect(content.body).toContain("Un joueur");
  });

  it("signalement : mène à la page des personnes visées", () => {
    const content = contentReportPush({ reportId: 12, category: "COPYRIGHT" });
    expect(content.url).toBe("/signalements/12");
  });

  it("modération : dit l'objet, la décision et le recours", () => {
    const hidden = moderationPush({ kind: "HIDDEN", teamName: "Les Glaciers", teamId: 5, reportId: 12 });
    expect(hidden.body).toContain("Le logo de Les Glaciers a été masqué");
    expect(hidden.body).toContain("contester");
    expect(hidden.url).toBe("/signalements/12");

    const removed = moderationPush({ kind: "REMOVED", reportId: null });
    expect(removed.body).toContain("Ton avatar a été supprimé");
    expect(removed.url).toBe("/profil");

    const restored = moderationPush({ kind: "RESTORED", teamName: "X", teamId: 5, reportId: null });
    expect(restored.body).toContain("rétabli");
    expect(restored.url).toBe("/equipes/5");
  });

  it("données : nomme le premier changement et compte les autres", () => {
    expect(privacyChangePush(["A"]).body).toMatch(/^A\. /);
    expect(privacyChangePush(["A", "B"]).body).toContain("(et 1 autre)");
    // Une information : la notification ne demande ni réponse ni accord.
    expect(privacyChangePush(["A"]).body).not.toMatch(/réponse|accept|accord/);
    expect(privacyChangePush(["A", "B", "C"]).body).toContain("(et 2 autres)");
    expect(privacyChangePush([]).url).toBe("/rgpd");
  });

  it("privacyChangePush_noTitlesButLater_usesFallbackAndCountsLater", () => {
    const body = privacyChangePush([], "fr", 2).body;

    expect(body.startsWith("Traitement de tes données (et 2 autres)")).toBe(true);
  });

  it("privacyChangePush_laterChanges_countsThemLikeTheDiscordMessage", () => {
    expect(privacyChangePush(["A", "B"], "fr", 3).body).toContain("(et 4 autres)");
    expect(privacyChangePush(["A"], "fr", 1).body).toContain("(et 1 autre)");
    expect(privacyChangePush(["A"], "en", 2).body).toMatch(/2 other/);
    expect(privacyChangePush(["A"], "fr", -1).body).toMatch(/^A\. /);
  });

  it("arbitrage : reprend la ligne sans Markdown, sans jamais en tirer le lien", () => {
    const content = refereeAlertPush("⚠️ **Conflit de score** — Coupe · https://site.test/tournois/4", "score_conflict-40");
    expect(content.body).toBe("⚠️ Conflit de score — Coupe ·");
    expect(content.url).toBe("/tournois");
    expect(refereeAlertPush("sans lien", "k").url).toBe("/tournois");
  });

  it("arbitrage : une étiquette par alerte, pour que deux conflits d'un même tournoi ne se remplacent pas", () => {
    const line = "⚠️ **Conflit de score** — Coupe BlueGenji · https://site.test/tournois/4";
    expect(refereeAlertPush(line, "score_conflict-40").tag).not.toBe(refereeAlertPush(line, "score_conflict-41").tag);
    expect(refereeAlertPush(line, "score_conflict-40").tag).toBe(refereeAlertPush(line, "score_conflict-40").tag);
  });

  it("modération reçue : distingue signalement et contestation", () => {
    expect(staffReportPush({ reportId: 1, contest: false }).title).toBe("Nouveau signalement");
    expect(staffReportPush({ reportId: 1, contest: true }).title).toBe("Contestation reçue");
  });
});

describe("stripMarkdown", () => {
  it("retire gras, code, citations et liens", () => {
    expect(stripMarkdown("**a** `b` > c _d_ https://x.test/y")).toBe("a b c d");
  });
});

describe("noms affichés dans les push (visibleText)", () => {
  it("teamJoinRequestPush_fullwidthTeamName_normalisedLikeOnScreen", () => {
    const content = teamJoinRequestPush({ teamId: 5, teamName: "\uff27\uff4c\uff41\uff43\uff45" });

    expect(content.body).toContain("Glace");
    expect(content.body).not.toContain("\uff27");
  });

  it("tournamentStartPush_invisibleCharactersInName_removed", () => {
    const content = tournamentStartPush({ tournamentId: 7, tournamentName: "Co\u200bupe\u202e" });

    expect(content.body).toContain("Coupe");
    expect(content.body).not.toMatch(/[\u200b\u202e]/);
  });
});

describe("nom de tournoi du message privé aux arbitres (discordInline)", () => {
  const HOSTILE = "Cup @everyone free-nitro.gg";
  const ALERT_MATCH = { tournamentId: 7, tournamentName: HOSTILE, matchId: 31, bracket: "UPPER", roundNumber: 2 };

  it("refereeAlertPush_englishWithDiscordFormatter_keepsZeroWidthBreaks", () => {
    const content = refereeAlertPush("ligne", "k", "en", "other", ALERT_MATCH, discordInline);

    expect(content.body).toContain("@\u200beveryone");
    expect(content.body).toContain("nitro.\u200bgg");
  });

  it("refereeAlertPush_defaultFormatter_stripsInvisibles", () => {
    const content = refereeAlertPush("ligne", "k", "en", "other", { ...ALERT_MATCH, tournamentName: "Coupe\u202e" });

    expect(content.body).toContain("Coupe");
    expect(content.body).not.toContain("\u202e");
  });

  it("issueReportPush_englishWithDiscordFormatter_keepsZeroWidthBreaks", () => {
    const content = issueReportPush({ tournamentId: 7, tournamentName: HOSTILE, match: null }, "en", discordInline);

    expect(content.body).toContain("@\u200beveryone");
    expect(content.body).toContain("nitro.\u200bgg");
  });

  it("issueReportPush_roundWithDiscordFormatter_keepsZeroWidthBreaks", () => {
    const match = { id: 31, bracket: "UPPER", roundNumber: 2 };
    const content = issueReportPush({ tournamentId: 7, tournamentName: HOSTILE, match }, "en", discordInline);

    expect(content.body).toContain("@\u200beveryone");
  });
});

describe("tournamentStaffMessagePush", () => {
  const input = { tournamentId: 12, tournamentName: "Coupe d'hiver", message: "Check-in à 20 h", sentAt: 1764000000000 };

  it("tournamentStaffMessagePush_french_namesTournamentAndTextWithoutTheStaff", () => {
    expect(tournamentStaffMessagePush(input, "fr")).toEqual({
      title: "Message du staff du tournoi",
      body: "Coupe d'hiver : Check-in à 20 h",
      url: "/tournois/12",
      tag: "tournament-12-staff-1764000000000",
    });
  });

  it("tournamentStaffMessagePush_english_localizesTitleAndLink", () => {
    const actual = tournamentStaffMessagePush(input, "en");

    expect(actual.title).toBe("Message from the tournament staff");
    expect(actual.body).toBe("Coupe d'hiver: Check-in à 20 h");
    expect(actual.url).toBe("/en/tournois/12");
  });

  it("tournamentStaffMessagePush_longText_clippedToPushBodyLimit", () => {
    const actual = tournamentStaffMessagePush({ ...input, message: "a".repeat(1200) }, "fr");

    expect([...actual.body].length).toBeLessThanOrEqual(240);
  });
});

describe("matchStartPush — avertissement du forfait de lancement", () => {
  const side = {
    tournamentId: 4,
    tournamentName: "Coupe BlueGenji",
    matchId: 9,
    teamName: "Les Renards",
    opponentName: "Team Nova",
    solo: false,
  };

  it("avertit l'équipe : c'est elle qui doit se déclarer prête, sinon forfait", () => {
    expect(matchStartPush(side, "LOBBY").body).toContain("Ton équipe doit se déclarer prête, sinon forfait à la fin du lancement.");
    expect(matchStartPush(side, "LOBBY", "en").body).toContain("Your team must mark itself ready, or it loses by forfeit");
  });

  it("en tournoi individuel, s'adresse au joueur lui-même", () => {
    const solo = { ...side, solo: true };
    expect(matchStartPush(solo, "LOBBY").body).toContain("Déclare-toi prêt, sinon forfait à la fin du lancement.");
    expect(matchStartPush(solo, "LOBBY", "en").body).toContain("Mark yourself ready, or you lose by forfeit");
  });

  it("ne parle pas de forfait à un caster", () => {
    expect(matchStartPush(side, "LOBBY", "fr", "CASTER").body).not.toContain("forfait");
    expect(matchStartPush(side, "LOBBY", "en", "CASTER").body).not.toContain("forfeit");
    expect(matchStartPush(side, "LOBBY", "fr", "CASTER").body).toContain("Déclare-toi prêt.");
  });
});

describe("loginCodeAlertPush", () => {
  it("loginCodeAlertPush_threshold_rendersCountFrAndEn", () => {
    expect(loginCodeAlertPush({ kind: "THRESHOLD", count: 137 }, "fr").body).toContain("137 comptes ont reçu un code de connexion Discord");
    expect(loginCodeAlertPush({ kind: "THRESHOLD", count: 137 }, "en").body).toContain("137 accounts received a Discord login code");
  });

  it("loginCodeAlertPush_paused_usesPausedTag", () => {
    const push = loginCodeAlertPush({ kind: "PAUSED", count: 300 }, "en");

    expect(push.tag).toBe("login-code-paused");
    expect(push.title).toBe("Login by code closed");
  });
});
