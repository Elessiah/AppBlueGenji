import { describe, expect, it, jest } from "@jest/globals";
import {
  CHECK_IN_INVITE_URL,
  CHECK_IN_REMINDER_KEY,
  ISSUE_REPORT_MAX_LENGTH,
  ISSUE_REPORT_MIN_LENGTH,
  MATCH_REMINDER_HORIZON_MS,
  MATCH_REMINDER_LOOKAHEAD_MS,
  MATCH_REMINDER_OFFSETS,
  MATCH_SEEN_KEY,
  MATCH_TOLD_KEY,
  buildIssueReportMessage,
  buildMatchReminderMessage,
  buildMatchScheduleAnnouncement,
  buildMatchScheduleClearedNotice,
  buildMatchWithdrawnNotice,
  MATCH_DM_SETTINGS_PATH,
  matchDmOptOutLine,
  dueMatchReminders,
  formatMatchStart,
  matchRoundLabel,
  isCheckInOpen,
  normalizeIssueReportMessage,
  openedMatchReminders,
  type MatchReminderContext,
} from "@/lib/shared/discord-notifications";

const START = new Date("2026-09-10T18:00:00Z");
const MINUTE = 60_000;

/** Instant situé `minutes` avant le coup d'envoi. */
function before(minutes: number): Date {
  return new Date(START.getTime() - minutes * MINUTE);
}

describe("dueMatchReminders", () => {
  it("ne déclenche rien hors de toute fenêtre", () => {
    expect(dueMatchReminders(START, before(24 * 60 + 1))).toEqual([]);
    expect(dueMatchReminders(START, before(7 * 24 * 60))).toEqual([]);
  });

  it("déclenche le palier 24 h à son ouverture, jusqu'à l'ouverture du palier 10 h", () => {
    expect(dueMatchReminders(START, before(24 * 60)).map((o) => o.key)).toEqual(["P1D"]);
    expect(dueMatchReminders(START, before(10 * 60 + 1)).map((o) => o.key)).toEqual(["P1D"]);
  });

  it("a deux paliers, 24 h puis 10 h (check-in) : plus de rappel « une semaine » ni « 1 h avant »", () => {
    expect(MATCH_REMINDER_OFFSETS.map((o) => o.key)).toEqual(["P1D", "PT10H"]);
    expect(MATCH_REMINDER_OFFSETS.map((o) => o.minutesBefore)).toEqual([24 * 60, 10 * 60]);
    expect(CHECK_IN_REMINDER_KEY).toBe("PT10H");
    expect(dueMatchReminders(START, before(10 * 60)).map((o) => o.key)).toEqual(["PT10H"]);
    expect(dueMatchReminders(START, before(60)).map((o) => o.key)).toEqual(["PT10H"]);
    expect(dueMatchReminders(START, before(1)).map((o) => o.key)).toEqual(["PT10H"]);
  });

  it("envoie le palier 10 h même quand les 24 h sont déjà parties, et rien une fois les deux envoyés", () => {
    expect(dueMatchReminders(START, before(5 * 60), ["P1D"]).map((o) => o.key)).toEqual(["PT10H"]);
    expect(dueMatchReminders(START, before(60), ["P1D", "PT10H"])).toEqual([]);
    expect(dueMatchReminders(START, before(30), ["PT10H"])).toEqual([]);
  });

  it("n'envoie qu'un seul rappel pour un match programmé à la dernière minute", () => {
    // Le piège : sans fenêtres, les deux paliers seraient dus d'un coup.
    expect(dueMatchReminders(START, before(30)).map((o) => o.key)).toEqual(["PT10H"]);
  });

  it("ne déclenche plus rien une fois le match commencé", () => {
    expect(dueMatchReminders(START, START)).toEqual([]);
    expect(dueMatchReminders(START, new Date(START.getTime() + MINUTE))).toEqual([]);
  });

  it("saute un palier déjà envoyé", () => {
    expect(dueMatchReminders(START, before(24 * 60), ["P1D"])).toEqual([]);
  });

  it("accepte une date sous forme de chaîne", () => {
    expect(dueMatchReminders(START.toISOString(), before(60)).map((o) => o.key)).toEqual(["PT10H"]);
  });

  it("ne déclenche rien sans horaire ni sur une date illisible", () => {
    expect(dueMatchReminders(null, before(60))).toEqual([]);
    expect(dueMatchReminders("pas une date", before(60))).toEqual([]);
  });

  it("expose un horizon égal au plus grand palier", () => {
    expect(MATCH_REMINDER_HORIZON_MS).toBe(24 * 60 * MINUTE);
  });

  it("lit une journée plus loin que l'horizon, pour que le premier palier soit atteignable", () => {
    // Une fenêtre de lecture égale à l'horizon ferait découvrir chaque manche à
    // la seconde où le palier 24 h s'ouvre : il ne partirait jamais.
    expect(MATCH_REMINDER_LOOKAHEAD_MS).toBeGreaterThan(MATCH_REMINDER_HORIZON_MS);
    expect(MATCH_REMINDER_LOOKAHEAD_MS).toBe(2 * 24 * 60 * MINUTE);
  });

  it("garde les paliers ordonnés du plus lointain au plus proche", () => {
    const minutes = MATCH_REMINDER_OFFSETS.map((o) => o.minutesBefore);
    expect([...minutes].sort((a, b) => b - a)).toEqual(minutes);
  });
});

describe("openedMatchReminders", () => {
  it("ne retient rien tant qu'aucune fenêtre n'est ouverte", () => {
    expect(openedMatchReminders(START, before(3 * 24 * 60))).toEqual([]);
  });

  it("retient le palier 24 h dès son ouverture", () => {
    expect(openedMatchReminders(START, before(24 * 60)).map((o) => o.key)).toEqual(["P1D"]);
  });

  it("retient les deux paliers pour une date posée à cinq heures ou trente minutes, le seul 24 h à douze heures", () => {
    expect(openedMatchReminders(START, before(12 * 60)).map((o) => o.key)).toEqual(["P1D"]);
    expect(openedMatchReminders(START, before(5 * 60)).map((o) => o.key)).toEqual(["P1D", "PT10H"]);
    expect(openedMatchReminders(START, before(30)).map((o) => o.key)).toEqual(["P1D", "PT10H"]);
  });

  it("ne retient rien une fois le match commencé", () => {
    // Le balayage ne lit que des manches à venir, mais quelques millisecondes
    // séparent sa lecture de sa décision : on n'annonce pas un match en cours.
    expect(openedMatchReminders(START, START)).toEqual([]);
    expect(openedMatchReminders(START, new Date(START.getTime() + MINUTE))).toEqual([]);
  });

  it("ne retient rien sans horaire ni sur une date illisible", () => {
    expect(openedMatchReminders(null, before(60))).toEqual([]);
    expect(openedMatchReminders("pas une date", before(60))).toEqual([]);
  });

  it("expose des marques d'observation et d'envoi distinctes des paliers, tenant en huit caractères", () => {
    const keys = MATCH_REMINDER_OFFSETS.map((o) => o.key as string);
    expect(keys).not.toContain(MATCH_SEEN_KEY);
    expect(keys).not.toContain(MATCH_TOLD_KEY);
    expect(MATCH_TOLD_KEY).not.toBe(MATCH_SEEN_KEY);
    expect(MATCH_TOLD_KEY.length).toBeLessThanOrEqual(8);
  });
});

describe("buildMatchScheduleAnnouncement", () => {
  const context = {
    tournamentName: "Coupe BlueGenji",
    tournamentUrl: "https://bluegenji.fr/tournois/7",
    teamName: "Les Renards",
    opponentName: "Team Nova",
    roundLabel: "Manche 2",
    startAt: START,
  };

  it("porte la date plutôt qu'un délai, et annonce le prochain rappel", () => {
    const message = buildMatchScheduleAnnouncement(context, [MATCH_REMINDER_OFFSETS[0]]);
    expect(message).toContain("**Match programmé**");
    expect(message).toContain("20:00");
    expect(message).toContain("Prochain rappel : 24 heures avant le coup d'envoi.");
  });

  it("ne promet aucun rappel quand il n'en reste plus", () => {
    const message = buildMatchScheduleAnnouncement(context, []);
    expect(message).not.toContain("Prochain rappel");
    expect(message).toContain("**Les Renards** contre **Team Nova**");
  });

  it("dit « reprogrammé » quand la date en remplace une autre", () => {
    const message = buildMatchScheduleAnnouncement(context, [], {
      rescheduled: true,
      previousStartAt: "2026-09-08T18:00:00Z",
    });
    expect(message).toContain("**Match reprogrammé**");
    expect(message).not.toContain("**Match programmé**");
    expect(message).toContain("Nouveau coup d'envoi : jeudi 10 septembre à 20:00 (heure de Paris), au lieu du mardi 8 septembre à 20:00");
    // Date effacée puis reposée : « reprogrammé », sans ancienne date à citer.
    expect(buildMatchScheduleAnnouncement(context, [], { rescheduled: true })).not.toContain("au lieu du");
  });

  it("ne nomme aucun joueur en tournoi individuel", () => {
    const solo = { ...context, teamName: "Kiro", opponentName: "Nova", solo: true };
    for (const message of [
      buildMatchScheduleAnnouncement(solo, [MATCH_REMINDER_OFFSETS[0]], { rescheduled: true }),
      buildMatchReminderMessage(MATCH_REMINDER_OFFSETS[0], solo),
    ]) {
      expect(message).toContain("**Ton match**");
      expect(message).not.toMatch(/Kiro|Nova/);
      expect(message).toContain("Coupe BlueGenji");
    }
  });
});

describe("buildMatchWithdrawnNotice", () => {
  const context = {
    tournamentName: "Coupe BlueGenji",
    tournamentUrl: "https://bluegenji.fr/tournois/7",
    teamName: "Les Renards",
    opponentName: "Team Nova",
    roundLabel: "Manche 2",
    startAt: START,
  };

  it("dit à l'engagée retirée que l'horaire reçu ne la concerne plus", () => {
    const message = buildMatchWithdrawnNotice(context);
    expect(message.split("\n")[0]).toBe("**Match retiré de ton programme**");
    expect(message).toContain("Coupe BlueGenji · Manche 2");
    expect(message).toContain("**Les Renards** contre **Team Nova**");
    expect(message).toContain("Le tournoi a été mis à jour et tu ne joues plus ce match : l'horaire du ");
    expect(message).toContain("(heure de Paris) ne te concerne plus.");
    expect(message).toContain("https://bluegenji.fr/tournois/7");
  });

  it("ne nomme aucun joueur en tournoi individuel, et neutralise un nom piégé", () => {
    const solo = buildMatchWithdrawnNotice({ ...context, teamName: "Kiro", opponentName: "Nova", solo: true });
    expect(solo).toContain("**Ton match**");
    expect(solo).not.toMatch(/Kiro|Nova/);
    expect(buildMatchWithdrawnNotice({ ...context, teamName: "@everyone", tournamentUrl: null })).not.toContain(
      "@everyone",
    );
  });
});

describe("buildMatchScheduleClearedNotice", () => {
  const context = {
    tournamentName: "Coupe BlueGenji",
    tournamentUrl: "https://bluegenji.fr/tournois/7",
    teamName: "Les Renards",
    opponentName: "Team Nova",
    roundLabel: "Manche 2",
    startAt: START,
  };

  it("dit l'horaire retiré, la manche et les deux engagées", () => {
    const message = buildMatchScheduleClearedNotice(context);
    expect(message.split("\n")[0]).toBe("**Horaire du match retiré**");
    expect(message).toContain("Coupe BlueGenji · Manche 2");
    expect(message).toContain("**Les Renards** contre **Team Nova**");
    expect(message).toContain("L'horaire du ");
    expect(message).toContain("un nouvel horaire te sera annoncé.");
    expect(message).toContain("(heure de Paris) est retiré");
    expect(message).toContain("https://bluegenji.fr/tournois/7");
  });

  it("ne nomme aucun joueur en tournoi individuel, et neutralise un nom piégé", () => {
    const solo = buildMatchScheduleClearedNotice({ ...context, teamName: "Kiro", opponentName: "Nova", solo: true });
    expect(solo).toContain("**Ton match**");
    expect(solo).not.toMatch(/Kiro|Nova/);
    expect(buildMatchScheduleClearedNotice({ ...context, teamName: "@everyone", tournamentUrl: null })).not.toContain(
      "**@everyone**",
    );
  });
});

describe("buildMatchReminderMessage", () => {
  const context = {
    tournamentName: "Coupe BlueGenji",
    tournamentUrl: "https://bluegenji.fr/tournois/7",
    teamName: "Les Renards",
    opponentName: "Team Nova",
    roundLabel: "Manche 2",
    startAt: START,
  };

  it("nomme le palier, les deux engagées et l'horaire", () => {
    const message = buildMatchReminderMessage(MATCH_REMINDER_OFFSETS[0], context);
    expect(message).toContain("dans moins de 24 heures");
    expect(message).toContain("Coupe BlueGenji · Manche 2");
    expect(message).toContain("**Les Renards** contre **Team Nova**");
    expect(message).toContain("https://bluegenji.fr/tournois/7");
  });

  it("omet le lien quand l'app ignore son URL publique", () => {
    const message = buildMatchReminderMessage(MATCH_REMINDER_OFFSETS[0], {
      ...context,
      tournamentUrl: null,
    });
    expect(message).not.toContain("http");
    expect(message).toContain("dans moins de 24 heures");
  });
});

describe("formatMatchStart", () => {
  it("rend l'heure de Paris, pas celle du serveur", () => {
    // 18:00 UTC en septembre = 20:00 à Paris.
    expect(formatMatchStart(START)).toContain("20:00");
  });

  it("garde son formateur : un balayage de rappels n'en reconstruit pas un par engagé", () => {
    formatMatchStart(START);
    const spy = jest.spyOn(Intl, "DateTimeFormat");
    const first = formatMatchStart(START);
    const second = formatMatchStart("2026-12-24T19:30:00Z");
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
    // Même texte qu'un formateur neuf : le cache ne change rien à la date dite.
    const fresh = new Intl.DateTimeFormat("fr-FR", {
      weekday: "long",
      day: "numeric",
      month: "long",
      hour: "2-digit",
      minute: "2-digit",
      timeZone: "Europe/Paris",
    });
    expect(first).toBe(fresh.format(new Date(START)));
    expect(second).toBe(fresh.format(new Date("2026-12-24T19:30:00Z")));
  });
});

describe("matchRoundLabel", () => {
  it("distingue les parties de plateau", () => {
    expect(matchRoundLabel("UPPER", 3)).toBe("Manche 3");
    expect(matchRoundLabel("LOWER", 2)).toBe("Tableau perdants · manche 2");
    expect(matchRoundLabel("GRAND", 1)).toBe("Grande finale");
    expect(matchRoundLabel("THIRD_PLACE", 4)).toBe("Petite finale");
  });

  it("dit « Ronde N » en ronde suisse, comme la vue suisse du site", () => {
    expect(matchRoundLabel("UPPER", 3, true)).toBe("Ronde 3");
    expect(matchRoundLabel("UPPER", 3, false)).toBe("Manche 3");
    // Les autres parties de plateau gardent leur nom : une ronde suisse n'en a pas.
    expect(matchRoundLabel("LOWER", 2, true)).toBe("Tableau perdants · manche 2");
    expect(matchRoundLabel("GRAND", 1, true)).toBe("Grande finale");
  });

  it("retombe sur la manche pour un plateau inconnu", () => {
    expect(matchRoundLabel("AUTRE", 5)).toBe("Manche 5");
  });

  it("numérote l'arbre final du Tournoi annuel depuis 1, pas depuis 1000", () => {
    expect(matchRoundLabel("UPPER", 999)).toBe("Manche 999");
    expect(matchRoundLabel("UPPER", 1000)).toBe("Play-offs · tour 1");
    expect(matchRoundLabel("UPPER", 1002)).toBe("Play-offs · tour 3");
    expect(matchRoundLabel("THIRD_PLACE", 1002)).toBe("Petite finale");
  });
});

describe("normalizeIssueReportMessage", () => {
  it("rogne les bords d'un message valide", () => {
    expect(normalizeIssueReportMessage("  adversaire absent depuis 20 min  ")).toBe(
      "adversaire absent depuis 20 min",
    );
  });

  it("refuse un message trop court, une fois rogné", () => {
    expect(normalizeIssueReportMessage("???")).toBeNull();
    expect(normalizeIssueReportMessage(`  ${"a".repeat(ISSUE_REPORT_MIN_LENGTH - 1)}  `)).toBeNull();
  });

  it("accepte pile la longueur minimale", () => {
    const message = "a".repeat(ISSUE_REPORT_MIN_LENGTH);
    expect(normalizeIssueReportMessage(message)).toBe(message);
  });

  it("refuse un message trop long", () => {
    expect(normalizeIssueReportMessage("a".repeat(ISSUE_REPORT_MAX_LENGTH + 1))).toBeNull();
  });

  it("refuse ce qui n'est pas une chaîne", () => {
    expect(normalizeIssueReportMessage(null)).toBeNull();
    expect(normalizeIssueReportMessage(42)).toBeNull();
    expect(normalizeIssueReportMessage(undefined)).toBeNull();
  });
});

describe("buildIssueReportMessage", () => {
  const team = (name: string) => ({ name, participantType: "TEAM" as const });
  const solo = (name: string) => ({ name, participantType: "SOLO" as const });
  const context = {
    tournamentName: "Coupe BlueGenji",
    tournamentUrl: "https://bluegenji.fr/tournois/7",
    entrant: team("Les Renards"),
    match: { round: "Manche 2", team1: team("Les Renards"), team2: team("Team Nova"), id: 31 },
    message: "adversaire absent depuis 20 minutes",
  };

  it("situe le signalement, son équipe et sa manche", () => {
    const message = buildIssueReportMessage(context);
    expect(message).toContain("Tournoi : Coupe BlueGenji");
    expect(message).toContain("Match : Manche 2 — Les Renards vs Team Nova (#31)");
    expect(message).toContain("Auteur : un joueur de l'équipe Les Renards");
    expect(message).toContain("adversaire absent depuis 20 minutes");
  });

  it("ne nomme jamais un joueur, même en tournoi individuel", () => {
    const message = buildIssueReportMessage({
      ...context,
      entrant: solo("Kiro"),
      match: { round: "Manche 1", team1: solo("Kiro"), team2: solo("Nova"), id: 5 },
    });
    expect(message).not.toContain("Kiro");
    expect(message).not.toContain("Nova");
    expect(message).toContain("Auteur : un joueur");
    expect(message).toContain("Match : Manche 1 — un joueur vs un joueur (#5)");
  });

  it("écrit « TBD » pour une place encore vide", () => {
    const message = buildIssueReportMessage({
      ...context,
      match: { round: "Manche 3", team1: team("Les Renards"), team2: null, id: 9 },
    });
    expect(message).toContain("Les Renards vs TBD (#9)");
  });

  it("annonce une portée « tournoi entier » sans manche", () => {
    const message = buildIssueReportMessage({ ...context, match: null });
    expect(message).toContain("Portée : tournoi entier");
    expect(message).not.toContain("Match :");
  });

  it("omet le lien sans URL publique", () => {
    expect(buildIssueReportMessage({ ...context, tournamentUrl: null })).not.toContain("http");
  });
});

describe("rappel de check-in", () => {
  const [DAY, TEN_HOURS] = MATCH_REMINDER_OFFSETS;
  const CONTEXT = {
    tournamentName: "Coupe",
    tournamentUrl: null,
    teamName: "Renards",
    opponentName: "Nova",
    roundLabel: "Manche 1",
    startAt: START,
  };

  it("garde l'invitation de l'association dans une seule constante", () => {
    expect(CHECK_IN_INVITE_URL).toBe("https://discord.gg/Sgdh3p4VhC");
  });

  it("porte le lien et l'ouverture du salon dans le rappel 10 h, pas dans celui de 24 h", () => {
    const ten = buildMatchReminderMessage(TEN_HOURS, CONTEXT);
    expect(ten).toContain("dans moins de 10 heures");
    expect(ten).toContain("le salon de check-in ouvre 15 minutes avant le coup d'envoi");
    expect(ten).toContain(CHECK_IN_INVITE_URL);
    expect(buildMatchReminderMessage(DAY, CONTEXT)).not.toContain(CHECK_IN_INVITE_URL);
  });

  it("porte le lien dans une annonce qui a consommé le palier 10 h, et jamais dans un avis de retrait", () => {
    expect(buildMatchScheduleAnnouncement({ ...CONTEXT, checkIn: true })).toContain(CHECK_IN_INVITE_URL);
    expect(buildMatchScheduleAnnouncement(CONTEXT, [TEN_HOURS])).toContain("Prochain rappel : 10 heures avant");
    expect(buildMatchScheduleAnnouncement(CONTEXT, [TEN_HOURS])).not.toContain(CHECK_IN_INVITE_URL);
    expect(buildMatchScheduleClearedNotice({ ...CONTEXT, checkIn: true })).not.toContain(CHECK_IN_INVITE_URL);
  });

  it("dit le salon déjà ouvert quand le coup d'envoi est à moins de 15 minutes", () => {
    const open = buildMatchScheduleAnnouncement({ ...CONTEXT, checkIn: true, checkInOpen: true });
    expect(open).toContain("le salon de check-in est déjà ouvert sur Discord");
    expect(open).not.toContain("ouvre 15 minutes avant");
    expect(open).toContain(CHECK_IN_INVITE_URL);
    expect(buildMatchReminderMessage(TEN_HOURS, { ...CONTEXT, checkInOpen: true })).toContain("déjà ouvert");
    const start = new Date("2026-09-10T18:00:00Z");
    expect(isCheckInOpen(start, new Date("2026-09-10T17:45:00Z"))).toBe(true);
    expect(isCheckInOpen(start, new Date("2026-09-10T17:50:00Z"))).toBe(true);
    expect(isCheckInOpen(start, new Date("2026-09-10T17:44:59Z"))).toBe(false);
  });

  it("ne nomme personne en tournoi individuel", () => {
    const message = buildMatchReminderMessage(TEN_HOURS, { ...CONTEXT, solo: true });
    expect(message).toContain("**Ton match**");
    expect(message).not.toMatch(/Renards|Nova/);
  });
});

describe("matchDmOptOutLine — dernière ligne de tout message privé de match (LEGAL-FOLLOWUP-444)", () => {
  const settingsUrl = `https://bluegenji.fr${MATCH_DM_SETTINGS_PATH}`;
  const context: MatchReminderContext = {
    tournamentName: "Coupe BlueGenji",
    tournamentUrl: "https://bluegenji.fr/tournois/7",
    matchDmSettingsUrl: settingsUrl,
    teamName: "Les Renards",
    opponentName: "Team Nova",
    roundLabel: "Manche 2",
    startAt: START,
  };
  const builders: ReadonlyArray<[string, (ctx: MatchReminderContext) => string]> = [
    ["annonce d'horaire", (ctx) => buildMatchScheduleAnnouncement(ctx)],
    ["horaire reprogrammé", (ctx) => buildMatchScheduleAnnouncement(ctx, [], { rescheduled: true, previousStartAt: START })],
    ["horaire retiré", (ctx) => buildMatchScheduleClearedNotice(ctx)],
    ["Match retiré", (ctx) => buildMatchWithdrawnNotice(ctx)],
    ...MATCH_REMINDER_OFFSETS.map(
      (offset): [string, (ctx: MatchReminderContext) => string] => [`rappel ${offset.key}`, (ctx) => buildMatchReminderMessage(offset, ctx)],
    ),
  ];

  it("vise la section Notifications de « Mon profil »", () => {
    expect(MATCH_DM_SETTINGS_PATH).toBe("/profil#notifications");
    expect(matchDmOptOutLine(settingsUrl)).toBe(
      "Tu peux couper ces messages privés dans ton profil, section Notifications : <https://bluegenji.fr/profil#notifications>",
    );
  });

  it("sans adresse du site (APP_URL absente), le dit sans lien inventé", () => {
    expect(matchDmOptOutLine(null)).toBe("Tu peux couper ces messages privés dans « Mon profil », section Notifications, sur le site.");
    expect(matchDmOptOutLine()).toBe(matchDmOptOutLine(null));
    expect(matchDmOptOutLine(null)).not.toMatch(/https?:/);
  });

  it.each(builders)("termine le message « %s » par la ligne, après le lien du tournoi", (_label, build) => {
    const lines = build(context).split("\n");
    expect(lines.at(-1)).toBe(matchDmOptOutLine(settingsUrl));
    expect(lines.at(-2)).toBe("https://bluegenji.fr/tournois/7");
    const withoutUrl = build({ ...context, matchDmSettingsUrl: null, tournamentUrl: null }).split("\n");
    expect(withoutUrl.at(-1)).toBe(matchDmOptOutLine(null));
  });

  it.each(builders)("garde le message « %s » sous la limite de Discord, même au nom de tournoi le plus long", (_label, build) => {
    const longest = build({ ...context, tournamentName: "T".repeat(120), teamName: "E".repeat(64), opponentName: "N".repeat(64) });
    expect(longest.length).toBeLessThan(2000);
  });
});
