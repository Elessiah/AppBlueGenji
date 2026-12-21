import { describe, expect, it } from "@jest/globals";
import {
  parseTournamentDates,
  validateDateOrder,
  validateTournamentInput,
} from "@/lib/server/tournaments/validation";
import type { TournamentFormat } from "@/lib/shared/types";

const base = {
  name: "Coupe test",
  game: "OW" as const,
  format: "SINGLE" as const,
  maxTeams: 16,
};

function value(input: Parameters<typeof validateTournamentInput>[0]) {
  const result = validateTournamentInput(input);
  if ("error" in result) throw new Error(`attendu valide, reçu ${result.error}`);
  return result.value;
}

describe("validateTournamentInput", () => {
  it("normalise les défauts d'un tournoi minimal", () => {
    const v = value(base);
    expect(v.name).toBe("Coupe test");
    expect(v.game).toBe("OW");
    expect(v.participantType).toBe("TEAM");
    expect(v.description).toBeNull();
    expect(v.matchFormat).toBeNull();
    expect(v.phases).toBeNull();
  });

  it("coupe les espaces autour du nom", () => {
    expect(value({ ...base, name: "  Coupe  " }).name).toBe("Coupe");
  });

  it("refuse un nom vide", () => {
    expect(validateTournamentInput({ ...base, name: "   " })).toEqual({ error: "MISSING_NAME" });
  });

  it("accepte un nom de 120 caractères, refuse 121 (NAME_TOO_LONG) en comptant les points de code", () => {
    expect("value" in validateTournamentInput({ ...base, name: "a".repeat(120) })).toBe(true);
    expect(validateTournamentInput({ ...base, name: "a".repeat(121) })).toEqual({ error: "NAME_TOO_LONG" });
    // 120 pictogrammes hors plan multilingue de base : 240 unités UTF-16, mais 120 caractères pour la base.
    expect("value" in validateTournamentInput({ ...base, name: "😀".repeat(120) })).toBe(true);
    expect(validateTournamentInput({ ...base, name: "😀".repeat(121) })).toEqual({ error: "NAME_TOO_LONG" });
  });

  it("enregistre le nom sans invisibles, et refuse un nom fait seulement d'invisibles", () => {
    const rlo = String.fromCodePoint(0x202e);
    const zwsp = String.fromCodePoint(0x200b);
    const result = validateTournamentInput({ ...base, name: `  Coupe${zwsp}  d'hiver${rlo} ` });
    expect("value" in result && result.value.name).toBe("Coupe d'hiver");
    expect(validateTournamentInput({ ...base, name: `${zwsp}${rlo}` })).toEqual({ error: "MISSING_NAME" });
    // Un nom qui n'est pas du texte (corps JSON forgé) est absent, sans lever.
    expect(validateTournamentInput({ ...base, name: 42 as unknown as string })).toEqual({ error: "MISSING_NAME" });
  });

  it("garde la typographie d'un titre : ni NFKC ni réduction des espaces", () => {
    const name = "Coupe Overwatch™ — Saison ½ ｘ 2026 €";
    const result = validateTournamentInput({ ...base, name });
    expect("value" in result && result.value.name).toBe(name);
  });

  it("refuse un format inconnu", () => {
    expect(validateTournamentInput({ ...base, format: "TRIPLE" as never })).toEqual({
      error: "INVALID_FORMAT",
    });
  });

  it("refuse un jeu inconnu, l'ancien code « OW2 » compris", () => {
    // Le code du jeu est une valeur d'ENUM (`bg_tournaments.game`), désormais
    // `OW`. Un client resté sur l'ancien onglet posterait « OW2 » : la
    // validation doit le refuser plutôt que laisser MySQL trancher.
    expect(validateTournamentInput({ ...base, game: "OW2" as never })).toEqual({
      error: "INVALID_GAME",
    });
    expect(validateTournamentInput({ ...base, game: "LOL" as never })).toEqual({
      error: "INVALID_GAME",
    });
    expect(value({ ...base, game: "MR" }).game).toBe("MR");
  });

  it("refuse un effectif hors bornes", () => {
    expect(validateTournamentInput({ ...base, maxTeams: 1 })).toEqual({
      error: "INVALID_MAX_TEAMS",
    });
    expect(validateTournamentInput({ ...base, maxTeams: 257 })).toEqual({
      error: "INVALID_MAX_TEAMS",
    });
  });

  it("laisse la phase d'endurance sans plafond par défaut", () => {
    expect(value({ ...base, format: "BG_SURVIE" }).enduranceMaxRounds).toBeNull();
  });

  it("accepte un plafond de manches d'endurance", () => {
    expect(value({ ...base, format: "BG_SURVIE", enduranceMaxRounds: 6 }).enduranceMaxRounds).toBe(6);
  });

  it("refuse un plafond de manches hors bornes", () => {
    for (const enduranceMaxRounds of [0, -1, 51, 2.5]) {
      expect(
        validateTournamentInput({ ...base, format: "BG_SURVIE", enduranceMaxRounds }),
      ).toEqual({ error: "INVALID_ENDURANCE_SETTINGS" });
    }
  });

  // Le réglage n'appartient qu'au mode : l'envoyer sur un autre format ne doit
  // pas s'écrire en base, sans quoi une bascule de format ressusciterait un
  // plafond que personne n'a redemandé.
  it("ignore un plafond de manches hors du mode BlueGenji Survie", () => {
    expect(value({ ...base, format: "SINGLE", enduranceMaxRounds: 6 }).enduranceMaxRounds).toBeNull();
  });

  it("refuse un demi-format de match", () => {
    expect(validateTournamentInput({ ...base, matchFormatType: "BO" })).toEqual({
      error: "INVALID_MATCH_FORMAT",
    });
  });

  it("accepte un BO5 complet", () => {
    expect(value({ ...base, matchFormatType: "BO", matchFormatValue: 5 }).matchFormat).toEqual({
      type: "BO",
      value: 5,
    });
  });

  it("refuse un barème suisse non monotone", () => {
    expect(
      validateTournamentInput({
        ...base,
        format: "SWISS",
        swissPointsWin: 1,
        swissPointsDraw: 3,
        swissPointsLoss: 0,
      }),
    ).toEqual({ error: "INVALID_SWISS_POINTS" });
  });

  it("refuse un barème suisse dont seul le point de victoire est fourni à zéro", () => {
    expect(
      validateTournamentInput({ ...base, format: "SWISS", swissPointsWin: 0 }),
    ).toEqual({ error: "INVALID_SWISS_POINTS" });
  });

  it("exige une cadence de coupe en survie", () => {
    expect(validateTournamentInput({ ...base, format: "SURVIVAL" })).toEqual({
      error: "INVALID_SURVIVAL_ROUNDS",
    });
  });

  it("retombe sur la cadence pour la première coupe", () => {
    const v = value({ ...base, format: "SURVIVAL", survivalRoundsPerCut: 2 });
    expect(v.survivalRoundsBeforeFirstCut).toBe(2);
  });

  it("ignore les réglages d'un format qui ne les porte pas", () => {
    const v = value({ ...base, format: "SINGLE", survivalRoundsPerCut: 3, swissTotalRounds: 5 });
    expect(v.survivalRoundsPerCut).toBeNull();
    expect(v.swissTotalRounds).toBeNull();
  });

  it("refuse un plan de phases vide en MULTI", () => {
    expect(validateTournamentInput({ ...base, format: "MULTI", phases: [] })).toEqual({
      error: "MISSING_PHASES",
    });
  });

  it("refuse une double élimination ailleurs qu'en phase finale", () => {
    const phases = [
      { format: "DOUBLE", qualifierMode: "COUNT", qualifierValue: 8 },
      { format: "SINGLE", qualifierMode: "COUNT", qualifierValue: 1 },
    ];
    expect(validateTournamentInput({ ...base, format: "MULTI", phases })).toEqual({
      error: "DOUBLE_MUST_BE_LAST_PHASE",
    });
  });
});

describe("validateDateOrder", () => {
  const d = (h: number) => new Date(Date.parse("2026-08-27T12:00:00.000Z") + h * 3600_000).toISOString();

  it("accepte un ordre croissant", () => {
    expect(
      validateDateOrder({
        startVisibilityAt: d(0),
        registrationOpenAt: d(1),
        registrationCloseAt: d(2),
        startAt: d(3),
      }),
    ).toBeNull();
  });

  it("accepte des dates égales", () => {
    expect(
      validateDateOrder({
        startVisibilityAt: d(0),
        registrationOpenAt: d(0),
        registrationCloseAt: d(0),
        startAt: d(0),
      }),
    ).toBeNull();
  });

  it("refuse un ordre inversé", () => {
    expect(
      validateDateOrder({
        startVisibilityAt: d(3),
        registrationOpenAt: d(1),
        registrationCloseAt: d(2),
        startAt: d(4),
      }),
    ).toBe("INVALID_DATE_ORDER");
  });

  it("refuse une date illisible", () => {
    expect(
      validateDateOrder({
        startVisibilityAt: "n'importe quoi",
        registrationOpenAt: d(1),
        registrationCloseAt: d(2),
        startAt: d(3),
      }),
    ).toBe("INVALID_DATES");
  });
});

describe("parseTournamentDates — analyse unique", () => {
  const d = (hours: number) => new Date(Date.UTC(2026, 0, 1, hours)).toISOString();

  it("rend les quatre dates analysées quand l'ordre tient", () => {
    // `createTournament` insérait ces quatre `Date` après les avoir
    // reconstruites de son côté : deux analyses des mêmes chaînes.
    const parsed = parseTournamentDates({
      startVisibilityAt: d(1),
      registrationOpenAt: d(2),
      registrationCloseAt: d(3),
      startAt: d(4),
    });

    expect(parsed.error).toBeUndefined();
    expect(parsed.value?.startVisibilityAt.toISOString()).toBe(d(1));
    expect(parsed.value?.registrationOpenAt.toISOString()).toBe(d(2));
    expect(parsed.value?.registrationCloseAt.toISOString()).toBe(d(3));
    expect(parsed.value?.startAt.toISOString()).toBe(d(4));
  });

  it("ne rend aucune date quand l'ordre est inversé", () => {
    const parsed = parseTournamentDates({
      startVisibilityAt: d(4),
      registrationOpenAt: d(2),
      registrationCloseAt: d(3),
      startAt: d(5),
    });

    expect(parsed.error).toBe("INVALID_DATE_ORDER");
    expect(parsed.value).toBeUndefined();
  });

  it("ne rend aucune date quand l'une est illisible", () => {
    const parsed = parseTournamentDates({
      startVisibilityAt: "n'importe quoi",
      registrationOpenAt: d(2),
      registrationCloseAt: d(3),
      startAt: d(4),
    });

    expect(parsed.error).toBe("INVALID_DATES");
    expect(parsed.value).toBeUndefined();
  });

  it("dit exactement la même chose que validateDateOrder", () => {
    // L'une délègue à l'autre : leur verdict ne peut pas diverger.
    const cases = [
      { startVisibilityAt: d(1), registrationOpenAt: d(2), registrationCloseAt: d(3), startAt: d(4) },
      { startVisibilityAt: d(4), registrationOpenAt: d(2), registrationCloseAt: d(3), startAt: d(5) },
      { startVisibilityAt: "zzz", registrationOpenAt: d(2), registrationCloseAt: d(3), startAt: d(4) },
    ];

    for (const dates of cases) {
      expect(validateDateOrder(dates)).toBe(parseTournamentDates(dates).error ?? null);
    }
  });
});

describe("validateTournamentInput — petite finale", () => {
  it("garde la petite finale en élimination simple", () => {
    expect(value({ ...base, format: "SINGLE", hasThirdPlaceMatch: true }).hasThirdPlaceMatch).toBe(
      true,
    );
  });

  it.each<[TournamentFormat]>([["DOUBLE"], ["SWISS"]])(
    "la neutralise en %s",
    (format) => {
      // Cette règle ne vivait que dans `createTournament` : une **édition**
      // basculant un tournoi de SINGLE à DOUBLE laissait la case cochée en base,
      // et `rankEliminationPhase` la relit aussi en double élimination.
      const input = { ...base, format, hasThirdPlaceMatch: true } as Parameters<
        typeof validateTournamentInput
      >[0];
      expect(value(input).hasThirdPlaceMatch).toBe(false);
    },
  );
});

describe("validateTournamentInput — plafond de maps, égalités, format des play-offs", () => {
  const survie = { ...base, format: "BG_SURVIE" as const, matchFormatType: "FT", matchFormatValue: 3 };

  it("accepte un plafond de maps dans l'intervalle du format, égalités ouvertes", () => {
    const v = value({ ...survie, matchFormatDraws: true, matchFormatMaxMaps: 4 });
    expect(v.matchFormat).toEqual({ type: "FT", value: 3, maxMaps: 4, drawsAllowed: true });
  });

  it("refuse un plafond abaissé là où les égalités étaient offertes et déclinées", () => {
    // Un FT3 plafonné à 4 maps refuse `3-2` (somme 5) comme `2-2` (pas de
    // vainqueur) : une série arrivée à 2-2 n'a plus aucun score enregistrable,
    // et son plateau reste bloqué pour de bon. En BG Survie, le client avait la
    // case sous la main : ne pas la cocher est une contradiction, pas un oubli.
    expect(
      validateTournamentInput({ ...survie, matchFormatMaxMaps: 4 }),
    ).toEqual({ error: "MATCH_FORMAT_MAX_MAPS_REQUIRES_DRAWS" });
  });

  it("neutralise le plafond hors du mode, avec les égalités qu'il accompagne", () => {
    // Ailleurs les égalités ne sont pas proposées : le plafond n'est donc pas un
    // choix contradictoire, c'est un réglage que le format ne relit pas. Le
    // refuser bloquerait une simple bascule de format sur un champ que le
    // formulaire vient de masquer — le piège que la neutralisation des égalités
    // écarte déjà juste au-dessus.
    const v = value({
      ...base,
      format: "SINGLE",
      matchFormatType: "FT",
      matchFormatValue: 3,
      matchFormatMaxMaps: 4,
      matchFormatDraws: true,
    });

    expect(v.matchFormat).toEqual({ type: "FT", value: 3 });
  });

  it("accepte le plafond naturel en BG Survie, égalités ouvertes", () => {
    expect(value({ ...survie, matchFormatDraws: true, matchFormatMaxMaps: 5 }).matchFormat).toEqual(
      { type: "FT", value: 3, maxMaps: 5, drawsAllowed: true },
    );
  });

  it("refuse un plafond hors de [objectif, objectif × 2 − 1]", () => {
    // Contrôlé là où le plafond est lu, donc sur le seul format qui le relit.
    for (const maxMaps of [2, 6]) {
      expect(
        validateTournamentInput({ ...survie, matchFormatDraws: true, matchFormatMaxMaps: maxMaps }),
      ).toEqual({ error: "INVALID_MATCH_FORMAT_MAX_MAPS" });
    }
  });

  it("laisse le plafond absent : ce n'est pas un réglage manquant", () => {
    expect(value({ ...base, matchFormatType: "FT", matchFormatValue: 3 }).matchFormat).toEqual({
      type: "FT",
      value: 3,
    });
  });

  it("ouvre les égalités en BlueGenji Survie", () => {
    expect(value({ ...survie, matchFormatDraws: true }).matchFormat).toEqual({
      type: "FT",
      value: 3,
      drawsAllowed: true,
    });
  });

  it("neutralise les égalités sur tout autre format : le plateau a besoin d'un vainqueur", () => {
    // Neutralisé et non refusé, comme `hasThirdPlaceMatch` hors SINGLE : une
    // édition qui bascule le format ne doit pas échouer sur un réglage que le
    // nouveau format ne relit même pas — `updateTournament` fusionne le patch
    // sur les valeurs courantes, un `PATCH { format }` seul le trimballerait.
    for (const format of ["SINGLE", "DOUBLE", "SWISS", "SURVIVAL"] as const) {
      const v = value({
        ...base,
        format,
        // La Survie exige sa cadence de coupes : le cas passait auparavant
        // parce que le refus des égalités sortait avant ce contrôle.
        ...(format === "SURVIVAL" ? { survivalRoundsPerCut: 2 } : {}),
        matchFormatType: "FT",
        matchFormatValue: 3,
        matchFormatDraws: true,
      });

      expect(v.matchFormat).toEqual({ type: "FT", value: 3 });
      expect(v.matchFormat?.drawsAllowed).toBeUndefined();
    }
  });

  it("refuse les égalités sans format de match : il n'y a rien à borner", () => {
    expect(
      validateTournamentInput({ ...base, format: "BG_SURVIE", matchFormatDraws: true }),
    ).toEqual({ error: "INVALID_MATCH_FORMAT" });
  });

  it("accepte un format de play-offs propre à BlueGenji Survie", () => {
    const v = value({
      ...survie,
      matchFormatDraws: true,
      endurancePlayoffFormatType: "FT",
      endurancePlayoffFormatValue: 3,
    });

    expect(v.endurancePlayoffFormat).toEqual({ type: "FT", value: 3 });
    // Les égalités ne s'y propagent jamais : c'est le point du réglage.
    expect(v.endurancePlayoffFormat?.drawsAllowed).toBeUndefined();
  });

  it("refuse un format de play-offs à moitié renseigné", () => {
    expect(validateTournamentInput({ ...survie, endurancePlayoffFormatType: "FT" })).toEqual({
      error: "INVALID_ENDURANCE_PLAYOFF_FORMAT",
    });
    expect(validateTournamentInput({ ...survie, endurancePlayoffFormatValue: 3 })).toEqual({
      error: "INVALID_ENDURANCE_PLAYOFF_FORMAT",
    });
  });

  it("neutralise un format de play-offs hors BlueGenji Survie", () => {
    // Même raison que les égalités : sans objet ailleurs, donc écarté en
    // silence plutôt que refusé.
    expect(
      value({
        ...base,
        format: "SINGLE",
        endurancePlayoffFormatType: "FT",
        endurancePlayoffFormatValue: 3,
      }).endurancePlayoffFormat,
    ).toBeNull();
  });

  it("refuse toujours une paire de play-offs incomplète, quel que soit le format", () => {
    // Elle décrit un format à moitié défini : c'est une erreur du client, pas
    // un réglage sans objet.
    expect(
      validateTournamentInput({ ...base, format: "SINGLE", endurancePlayoffFormatType: "FT" }),
    ).toEqual({ error: "INVALID_ENDURANCE_PLAYOFF_FORMAT" });
  });

  it("refuse un BO pair en play-offs, comme partout", () => {
    expect(
      validateTournamentInput({
        ...survie,
        endurancePlayoffFormatType: "BO",
        endurancePlayoffFormatValue: 4,
      }),
    ).toEqual({ error: "INVALID_ENDURANCE_PLAYOFF_FORMAT" });
  });

  it("laisse le format des play-offs à null quand rien n'est demandé", () => {
    expect(value(survie).endurancePlayoffFormat).toBeNull();
  });
});

/**
 * Conditions d'inscription.
 *
 * Elles se distinguent de tous les réglages voisins sur un point : **rien n'est
 * neutralisé hors d'un format**. Le barème suisse, l'endurance, la petite finale
 * décrivent le déroulé d'un tournoi et tombent quand le format change ; les
 * conditions décrivent qui a le droit d'entrer, question que les six formats
 * posent à l'identique. Voir `docs/features/REGISTRATION_FILTERS.md`.
 */
describe("validateTournamentInput — conditions d'inscription", () => {
  it("applique les défauts quand rien n'est envoyé", () => {
    expect(value(base).registrationFilters).toEqual({
      discordRequirement: "ANY_PLAYER",
      blizzardRequirement: "NONE",
      minPlayers: 5,
    });
  });

  it("garde ce qui est envoyé, quel que soit le format", () => {
    for (const format of ["SINGLE", "DOUBLE", "SWISS", "SURVIVAL", "BG_SURVIE"] as const) {
      const v = value({
        ...base,
        format,
        // Les formats à réglages obligatoires ont besoin des leurs pour passer.
        survivalRoundsPerCut: format === "SURVIVAL" ? 2 : undefined,
        registrationDiscordRequirement: "NONE",
        registrationBlizzardRequirement: "ALL_PLAYERS",
        registrationMinPlayers: 1,
      });
      expect(v.registrationFilters).toEqual({
        discordRequirement: "NONE",
        blizzardRequirement: "ALL_PLAYERS",
        minPlayers: 1,
      });
    }
  });

  it("refuse une exigence Discord inconnue", () => {
    expect(
      validateTournamentInput({ ...base, registrationDiscordRequirement: "MOST_PLAYERS" }),
    ).toEqual({ error: "INVALID_DISCORD_REQUIREMENT" });
  });

  it("refuse une exigence Blizzard inconnue", () => {
    expect(
      validateTournamentInput({ ...base, registrationBlizzardRequirement: "MOST_PLAYERS" }),
    ).toEqual({ error: "INVALID_BLIZZARD_REQUIREMENT" });
  });

  it("refuse un effectif minimal hors bornes", () => {
    for (const minPlayers of [0, -2, 21, 2.5]) {
      expect(validateTournamentInput({ ...base, registrationMinPlayers: minPlayers })).toEqual({
        error: "INVALID_MIN_PLAYERS",
      });
    }
  });

  it("garde l'effectif minimal sur un tournoi individuel", () => {
    // Le moteur ne le lira pas (`checkRegistrationFilters`), mais le neutraliser
    // ici le ferait perdre au premier aller-retour par `SOLO`.
    const v = value({ ...base, participantType: "SOLO", registrationMinPlayers: 7 });
    expect(v.registrationFilters.minPlayers).toBe(7);
  });
});

describe("validateTournamentInput — planification par l'arbitrage", () => {
  it("éteint l'option par défaut", () => {
    expect(value(base).refereeScheduling).toBe(false);
    expect(value({ ...base, refereeScheduling: null }).refereeScheduling).toBe(false);
  });

  it("l'allume sur un vrai booléen", () => {
    expect(value({ ...base, refereeScheduling: true }).refereeScheduling).toBe(true);
    expect(value({ ...base, refereeScheduling: false }).refereeScheduling).toBe(false);
  });

  it.each(["true", 1, "1", {}])("refuse une valeur qui n'est pas un booléen (%j)", (raw) => {
    expect(validateTournamentInput({ ...base, refereeScheduling: raw as never })).toEqual({
      error: "INVALID_REFEREE_SCHEDULING",
    });
  });
});

describe("validateTournamentInput — caractérisation des refus", () => {
  const phase = (over: Record<string, unknown>) => ({
    format: "SINGLE",
    qualifierMode: "COUNT",
    qualifierValue: 4,
    ...over,
  });
  const multi = (phases: unknown) => validateTournamentInput({ ...base, format: "MULTI", phases });

  it.each<[string, unknown, string | null]>([
    ["phases absentes", undefined, "MISSING_PHASES"],
    ["phase nulle", [null], "INVALID_PHASE_FORMAT"],
    ["format de phase inconnu", [phase({ format: "MULTI" })], "INVALID_PHASE_FORMAT"],
    ["pourcentage à 0", [phase({ qualifierMode: "PERCENT", qualifierValue: 0 }), phase({})], "INVALID_QUALIFIER_VALUE"],
    ["pourcentage au-delà de 100", [phase({ qualifierMode: "PERCENT", qualifierValue: 101 }), phase({})], "INVALID_QUALIFIER_VALUE"],
    ["pourcentage décimal", [phase({ qualifierMode: "PERCENT", qualifierValue: 50.5 }), phase({})], "INVALID_QUALIFIER_VALUE"],
    ["nombre nul", [phase({ qualifierValue: 0 }), phase({})], "INVALID_QUALIFIER_VALUE"],
    [
      "nombres non décroissants",
      [phase({ qualifierValue: 4 }), phase({ qualifierValue: 4 }), phase({ qualifierValue: 1 })],
      "INVALID_QUALIFIER_COUNT",
    ],
    ["dernière phase non comparée", [phase({ qualifierValue: 8 }), phase({ qualifierValue: 64 })], null],
    [
      "pourcentage hors comparaison",
      [
        phase({ qualifierMode: "PERCENT", qualifierValue: 50 }),
        phase({ qualifierMode: "PERCENT", qualifierValue: 80 }),
        phase({}),
      ],
      null,
    ],
    ["survie sans cadence", [phase({ format: "SURVIVAL" }), phase({})], "INVALID_SURVIVAL_ROUNDS"],
    [
      "survie à première coupe invalide",
      [phase({ format: "SURVIVAL", survivalRoundsPerCut: 2, survivalRoundsBeforeFirstCut: 0 }), phase({})],
      "INVALID_SURVIVAL_ROUNDS",
    ],
    [
      "survie à première coupe nulle",
      [phase({ format: "SURVIVAL", survivalRoundsPerCut: 2, survivalRoundsBeforeFirstCut: null }), phase({})],
      null,
    ],
    ["suisse sans rondes", [phase({ format: "SWISS" }), phase({})], "INVALID_SWISS_ROUNDS"],
    ["suisse avec rondes", [phase({ format: "SWISS", swissTotalRounds: 3 }), phase({})], null],
  ])("phases : %s", (_label, phases, expected) => {
    const result = multi(phases);
    if (expected === null) expect("value" in result).toBe(true);
    else expect(result).toEqual({ error: expected });
  });

  const groups = (over: Record<string, unknown> = {}) => ({ format: "GROUPS", groupCount: 2, groupQualifiers: 2, ...over });

  it.each<[string, unknown, string | null]>([
    ["réglages du Short Strike", [groups({ matchFormat: { type: "FT", value: 3, maxMaps: 4, drawsAllowed: true } }), phase({ matchFormat: { type: "FT", value: 2 }, finalFormat: { type: "FT", value: 3 } })], null],
    ["en dernière phase", [phase({}), groups()], "GROUPS_CANNOT_BE_LAST_PHASE"],
    ["une seule poule", [groups({ groupCount: 1 }), phase({})], "INVALID_PHASE_GROUP_COUNT"],
    ["dix-sept poules", [groups({ groupCount: 17 }), phase({})], "INVALID_PHASE_GROUP_COUNT"],
    ["aucune qualifiée", [groups({ groupQualifiers: 0 }), phase({})], "INVALID_PHASE_GROUP_QUALIFIERS"],
    ["best of pair", [groups({ matchFormat: { type: "BO", value: 4 } }), phase({})], "INVALID_PHASE_MATCH_FORMAT"],
    ["finale sans valeur", [groups(), phase({ finalFormat: { type: "FT" } })], "INVALID_PHASE_FINAL_FORMAT"],
    ["qualifiées non décroissantes", [phase({ qualifierValue: 4 }), groups(), phase({})], "INVALID_QUALIFIER_COUNT"],
  ])("poules : %s", (_label, phases, expected) => {
    const result = multi(phases);
    if (expected === null) expect("value" in result).toBe(true);
    else expect(result).toEqual({ error: expected });
  });

  it("l'erreur de format précède celle de double élimination", () => {
    expect(multi([phase({ format: "DOUBLE" }), phase({ format: "X" })])).toEqual({
      error: "INVALID_PHASE_FORMAT",
    });
  });

  it("transmet les phases brutes en MULTI", () => {
    const phases = [phase({}), phase({ qualifierValue: 1 })];
    expect(value({ ...base, format: "MULTI", phases }).phases).toBe(phases);
  });

  it("refuse un type de participant inconnu", () => {
    expect(validateTournamentInput({ ...base, participantType: "CLAN" as never })).toEqual({
      error: "INVALID_PARTICIPANT_TYPE",
    });
  });

  it("refuse un format de match invalide", () => {
    expect(validateTournamentInput({ ...base, matchFormatType: "BO", matchFormatValue: 4 })).toEqual({
      error: "INVALID_MATCH_FORMAT",
    });
  });

  it.each<[number | undefined, number | undefined, string | null]>([
    [0, undefined, "INVALID_SURVIVAL_ROUNDS"],
    [51, undefined, "INVALID_SURVIVAL_ROUNDS"],
    [2, 0, "INVALID_SURVIVAL_FIRST_CUT"],
    [2, 51, "INVALID_SURVIVAL_FIRST_CUT"],
    [2, 3, null],
  ])("survie : cadence %p, première coupe %p", (perCut, firstCut, expected) => {
    const result = validateTournamentInput({
      ...base,
      format: "SURVIVAL",
      survivalRoundsPerCut: perCut,
      survivalRoundsBeforeFirstCut: firstCut,
    });
    if (expected === null) {
      expect("value" in result && result.value.survivalRoundsBeforeFirstCut).toBe(3);
    } else {
      expect(result).toEqual({ error: expected });
    }
  });

  it.each<[string, number]>([
    ["endurancePoints", 0],
    ["endurancePoints", 100],
    ["enduranceWinDelta", 21],
    ["enduranceLossDelta", 0],
    ["endurancePlayoffSize", 1],
    ["endurancePlayoffSize", 33],
    ["enduranceMaxRounds", 51],
  ])("BG Survie : refuse %s = %p", (field, raw) => {
    expect(validateTournamentInput({ ...base, format: "BG_SURVIE", [field]: raw })).toEqual({
      error: "INVALID_ENDURANCE_SETTINGS",
    });
  });

  it("BG Survie : garde le barème fourni", () => {
    const v = value({
      ...base,
      format: "BG_SURVIE",
      endurancePoints: 7,
      enduranceWinDelta: 2,
      enduranceLossDelta: 3,
      endurancePlayoffSize: 4,
    });
    expect([v.endurancePoints, v.enduranceWinDelta, v.enduranceLossDelta, v.endurancePlayoffSize]).toEqual([
      7, 2, 3, 4,
    ]);
  });

  it.each<[Record<string, number>, string]>([
    [{ swissTotalRounds: 0 }, "INVALID_SWISS_ROUNDS"],
    [{ swissTotalRounds: 21 }, "INVALID_SWISS_ROUNDS"],
    [{ swissPointsDraw: -1 }, "INVALID_SWISS_POINTS"],
    [{ swissPointsWin: 100 }, "INVALID_SWISS_POINTS"],
    [{ swissPointsWin: 3, swissPointsDraw: 4 }, "INVALID_SWISS_POINTS"],
    [{ swissPointsLoss: 1, swissPointsDraw: 0 }, "INVALID_SWISS_POINTS"],
  ])("suisse : %j", (fields, expected) => {
    expect(validateTournamentInput({ ...base, format: "SWISS", ...fields })).toEqual({ error: expected });
  });

  it("suisse : garde les valeurs fournies et laisse null les omises", () => {
    const v = value({ ...base, format: "SWISS", swissTotalRounds: 5, swissPointsWin: 2 });
    expect([v.swissTotalRounds, v.swissPointsWin, v.swissPointsDraw, v.swissPointsLoss]).toEqual([
      5, 2, null, null,
    ]);
  });
});

describe("validateTournamentInput — sortie anticipée « hors course » (BG Survie)", () => {
  const bgs = { ...base, format: "BG_SURVIE" as const, enduranceMaxRounds: 5 };

  it("est éteinte par défaut", () => {
    expect(value(bgs).enduranceEarlyExit).toBe(false);
    expect(value({ ...bgs, enduranceEarlyExit: null }).enduranceEarlyExit).toBe(false);
  });

  it("s'allume sur un vrai booléen", () => {
    expect(value({ ...bgs, enduranceEarlyExit: true }).enduranceEarlyExit).toBe(true);
    expect(value({ ...bgs, enduranceEarlyExit: false }).enduranceEarlyExit).toBe(false);
  });

  it("reste éteinte hors BG Survie", () => {
    expect(value({ ...base, format: "SINGLE", enduranceEarlyExit: true }).enduranceEarlyExit).toBe(false);
  });

  // Comme le reste du barème : hors BG Survie, une valeur douteuse est ignorée
  // (éteinte), pas refusée — la case n'existe pas dans le formulaire.
  it("ignore une valeur douteuse hors BG Survie", () => {
    const body: Parameters<typeof validateTournamentInput>[0] = { ...base, format: "SINGLE" };
    Object.assign(body, { enduranceEarlyExit: "true" });
    const result = validateTournamentInput(body);
    expect("value" in result && result.value.enduranceEarlyExit).toBe(false);
  });

  it.each(["true", 1, "1", {}])("refuse une valeur qui n'est pas un booléen (%j)", (raw) => {
    const body: Parameters<typeof validateTournamentInput>[0] = { ...bgs };
    Object.assign(body, { enduranceEarlyExit: raw });
    expect(validateTournamentInput(body)).toEqual({ error: "INVALID_ENDURANCE_EARLY_EXIT" });
  });
});

describe("validateTournamentInput — phase de lancement des matchs", () => {
  it("éteinte quand elle est absente ou nulle (le défaut)", () => {
    for (const launchPhase of [undefined, null, false]) {
      const result = validateTournamentInput({ ...base, launchPhase });
      expect("value" in result && result.value.launchPhase).toBe(false);
    }
  });

  it("allumée sur un `true` strict, quel que soit le format", () => {
    const result = validateTournamentInput({ ...base, launchPhase: true });
    expect("value" in result && result.value.launchPhase).toBe(true);
  });

  it.each(["true", 1, "1", {}])("refuse une valeur qui n'est pas un booléen (%j)", (raw) => {
    const body: Parameters<typeof validateTournamentInput>[0] = { ...base };
    Object.assign(body, { launchPhase: raw });
    expect(validateTournamentInput(body)).toEqual({ error: "INVALID_LAUNCH_PHASE" });
  });
});

describe("validateTournamentInput — tirage au sort de l'ordre de départ", () => {
  it("éteint quand il est absent, nul ou faux (le défaut)", () => {
    for (const randomSeeding of [undefined, null, false]) {
      const result = validateTournamentInput({ ...base, randomSeeding });
      expect("value" in result && result.value.randomSeeding).toBe(false);
    }
  });

  it("allumé sur un `true` strict", () => {
    const result = validateTournamentInput({ ...base, randomSeeding: true });
    expect("value" in result && result.value.randomSeeding).toBe(true);
  });

  it.each(["true", 1, "1", {}])("refuse une valeur qui n'est pas un booléen (%j)", (raw) => {
    const body: Parameters<typeof validateTournamentInput>[0] = { ...base };
    Object.assign(body, { randomSeeding: raw });
    expect(validateTournamentInput(body)).toEqual({ error: "INVALID_RANDOM_SEEDING" });
  });
});

describe("validateTournamentInput — salons vocaux d'équipe", () => {
  it("validateTournamentInput_teamVoiceChannelsAbsent_defaultsOff", () => {
    const result = validateTournamentInput({ ...base });
    expect("value" in result && result.value.teamVoiceChannels).toBe(false);
  });

  it("validateTournamentInput_teamVoiceChannelsTrue_keepsOn", () => {
    const result = validateTournamentInput({ ...base, teamVoiceChannels: true });
    expect("value" in result && result.value.teamVoiceChannels).toBe(true);
  });

  it("validateTournamentInput_teamVoiceChannelsString_returnsInvalidCode", () => {
    const body: Parameters<typeof validateTournamentInput>[0] = { ...base };
    Object.assign(body, { teamVoiceChannels: "true" });
    expect(validateTournamentInput(body)).toEqual({ error: "INVALID_TEAM_VOICE_CHANNELS" });
  });
});

describe("validateTournamentInput — check-in des matchs", () => {
  it("validateTournamentInput_matchCheckInAbsent_defaultsOn", () => {
    const result = validateTournamentInput({ ...base });
    expect("value" in result && result.value.matchCheckIn).toBe(true);
  });

  it("validateTournamentInput_matchCheckInFalse_keepsOff", () => {
    const result = validateTournamentInput({ ...base, matchCheckIn: false });
    expect("value" in result && result.value.matchCheckIn).toBe(false);
  });

  it("validateTournamentInput_matchCheckInString_returnsInvalidCode", () => {
    const body: Parameters<typeof validateTournamentInput>[0] = { ...base };
    Object.assign(body, { matchCheckIn: "false" });
    expect(validateTournamentInput(body)).toEqual({ error: "INVALID_MATCH_CHECK_IN" });
  });
});

describe("validateTournamentInput — format Duel / Arcade", () => {
  it("validateTournamentInput_noMapPointTarget_formatOff", () => {
    expect(value(base).mapPointTarget).toBeNull();
  });

  it("validateTournamentInput_mapPointTargetFive_kept", () => {
    expect(value({ ...base, mapPointTarget: 5 }).mapPointTarget).toBe(5);
  });

  it("validateTournamentInput_mapPointTargetNinetyNine_kept", () => {
    expect(value({ ...base, mapPointTarget: 99 }).mapPointTarget).toBe(99);
  });

  it("validateTournamentInput_mapPointTargetZero_refused", () => {
    expect(validateTournamentInput({ ...base, mapPointTarget: 0 })).toEqual({ error: "INVALID_MAP_POINT_TARGET" });
  });

  it("validateTournamentInput_mapPointTargetHundred_refused", () => {
    expect(validateTournamentInput({ ...base, mapPointTarget: 100 })).toEqual({ error: "INVALID_MAP_POINT_TARGET" });
  });
});
