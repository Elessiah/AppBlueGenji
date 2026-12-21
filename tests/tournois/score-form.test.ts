import { describe, expect, it } from "@jest/globals";
import {
  adminFormStateFor,
  decideScoreForm,
  sameScoreFormState,
  scoresFromMaps,
  parseScoreInput,
  scoreFormStateFor,
  storedResultSignature,
  type ScoreFormState,
} from "@/app/(secured)/tournois/[id]/_lib/score-form";
import type { BracketMatch } from "@/lib/shared/types";
import { scoreBlockerText } from "@/app/(secured)/tournois/[id]/_lib/dialogs-text";
import { FR_DIALOGS_TEXT } from "@/tests/helpers/lazy-tournament-texts";
import type { MatchFormat } from "@/lib/shared/match-format";
import { emptyMap } from "@/lib/shared/match-maps";
import { mapsFor } from "../helpers/match-maps";

const BO5: MatchFormat = { type: "BO", value: 5 };

function match(overrides: Partial<BracketMatch> = {}): BracketMatch {
  return {
    id: 7,
    roundNumber: 1,
    status: "READY",
    team1Id: 10,
    team2Id: 20,
    team1Score: null,
    team2Score: null,
    winnerTeamId: null,
    forfeitTeamId: null,
    ...overrides,
  } as unknown as BracketMatch;
}

function form(overrides: Partial<ScoreFormState> = {}): ScoreFormState {
  return { score1: "", score2: "", forfeitTeamId: undefined, ...overrides };
}

describe("scoreFormStateFor — valeurs d'ouverture du dialogue", () => {
  it("ouvre sur des champs vides quand aucun score n'a jamais été saisi", () => {
    // Le 0-0 d'autrefois était un score inventé : `hasScoreInput` le comptait
    // comme une saisie, et l'enregistrer verrouillait la manche précédente.
    expect(scoreFormStateFor(match())).toEqual({
      score1: "",
      score2: "",
      forfeitTeamId: undefined,
    });
  });

  it("ouvre sur le score du match, y compris un vrai zéro", () => {
    expect(scoreFormStateFor(match({ team1Score: 2, team2Score: 0 }))).toEqual({
      score1: "2",
      score2: "0",
      forfeitTeamId: undefined,
    });
  });

  it("reporte le forfait déjà déclaré", () => {
    expect(scoreFormStateFor(match({ forfeitTeamId: 20 })).forfeitTeamId).toBe(20);
  });

  it("revient à vide sans match (dialogue fermé)", () => {
    expect(scoreFormStateFor(null)).toEqual({
      score1: "",
      score2: "",
      forfeitTeamId: undefined,
    });
  });
});

describe("parseScoreInput", () => {
  it("lit un entier positif", () => {
    expect(parseScoreInput("3")).toBe(3);
    expect(parseScoreInput(" 0 ")).toBe(0);
  });

  it("refuse ce qui n'est pas un score", () => {
    // `input[type=number]` laisse passer bien plus que des chiffres.
    for (const raw of ["", "   ", "e", "3e2", "+3", "-1", "2.5", "1 2", "٣"]) {
      expect(parseScoreInput(raw)).toBeNull();
    }
  });
});

describe("storedResultSignature / sameScoreFormState", () => {
  it("change dès que le résultat enregistré bouge", () => {
    const before = storedResultSignature(match());
    expect(storedResultSignature(match({ team1Score: 2, team2Score: 1 }))).not.toBe(before);
    expect(storedResultSignature(match({ forfeitTeamId: 10 }))).not.toBe(before);
    expect(storedResultSignature(match({ winnerTeamId: 10 }))).not.toBe(before);
    expect(storedResultSignature(match({ status: "AWAITING_CONFIRMATION" }))).not.toBe(before);
  });

  it("distingue deux matchs de même score", () => {
    expect(storedResultSignature(match({ id: 1, team1Score: 2, team2Score: 1 }))).not.toBe(
      storedResultSignature(match({ id: 2, team1Score: 2, team2Score: 1 })),
    );
  });

  it("est vide sans match", () => {
    expect(storedResultSignature(null)).toBe("");
  });

  it("reconnaît un formulaire resté sur ses valeurs d'ouverture", () => {
    const opening = adminFormStateFor(match({ team1Score: 2, team2Score: 1 }), mapsFor(2, 1));
    expect(sameScoreFormState(form({ score1: "2", score2: "1" }), opening)).toBe(true);
    expect(sameScoreFormState(form({ score1: "3", score2: "1" }), opening)).toBe(false);
    expect(sameScoreFormState(form({ score1: "2", score2: "1", forfeitTeamId: 10 }), opening)).toBe(false);
  });
});

describe("adminFormStateFor / scoresFromMaps — le score se lit sur les maps", () => {
  it("dérive le score des maps renseignées, lignes vierges ignorées", () => {
    expect(scoresFromMaps([...mapsFor(2, 1, 1), emptyMap()])).toEqual({ score1: "2", score2: "1" });
    expect(scoresFromMaps([emptyMap()])).toEqual({ score1: "", score2: "" });
    expect(scoresFromMaps([])).toEqual({ score1: "", score2: "" });
  });

  it("suit les maps plutôt que le score stocké qu'elles ne portent pas", () => {
    // Avancement enregistré à 1-0 : les maps d'ouverture font le score, pas un chiffre stocké.
    expect(adminFormStateFor(match({ team1Score: 2, team2Score: 1 }), mapsFor(1, 0))).toMatchObject({
      score1: "1",
      score2: "0",
    });
    expect(adminFormStateFor(match({ team1Score: 2, team2Score: 1 }), [emptyMap()])).toMatchObject({
      score1: "",
      score2: "",
    });
  });

  it("garde un forfait enregistré tel quel", () => {
    const forfeit = match({ forfeitTeamId: 10, team1Score: 0, team2Score: 3 });
    expect(adminFormStateFor(forfeit, [emptyMap()])).toEqual(scoreFormStateFor(forfeit));
  });
});

describe("decideScoreForm — saisie incomplète", () => {
  it("bloque les deux actions tant qu'un champ est vide", () => {
    const decision = decideScoreForm(form({ score1: "2" }), { format: BO5, decided: false });

    expect(decision.scores).toBeNull();
    expect(decision.canSave).toBe(false);
    expect(decision.canResolve).toBe(false);
    expect(decision.saveBlocker).toBe("INCOMPLETE");
    expect(decision.resolveBlocker).toBe("INCOMPLETE");
  });

  it("bloque aussi une saisie illisible", () => {
    const decision = decideScoreForm(form({ score1: "e", score2: "1" }), {
      format: null,
      decided: false,
    });
    expect(decision.saveBlocker).toBe("INCOMPLETE");
  });
});

describe("decideScoreForm — format de match", () => {
  it("laisse enregistrer un score en cours de rencontre, sans le trancher", () => {
    // 1-0 en BO5 : légitime à noter, pas à déclarer vainqueur.
    const decision = decideScoreForm(form({ score1: "1", score2: "0" }), {
      format: BO5,
      decided: false,
    });

    expect(decision.canSave).toBe(true);
    expect(decision.canResolve).toBe(false);
    expect(decision.resolveBlocker).toBe("BELOW_FORMAT");
  });

  it("autorise les deux quand le vainqueur atteint l'objectif", () => {
    const decision = decideScoreForm(form({ score1: "3", score2: "2" }), {
      format: BO5,
      decided: false,
    });

    expect(decision).toMatchObject({
      scores: { team1: 3, team2: 2 },
      canSave: true,
      canResolve: true,
      saveBlocker: null,
      resolveBlocker: null,
    });
  });

  it("refuse tout au-dessus du plafond du format", () => {
    for (const state of [form({ score1: "4", score2: "0" }), form({ score1: "3", score2: "3" })]) {
      const decision = decideScoreForm(state, { format: BO5, decided: false });
      expect(decision.canSave).toBe(false);
      expect(decision.canResolve).toBe(false);
      expect(decision.saveBlocker).toBe("EXCEEDS_FORMAT");
    }
  });

  it("sans format, seule l'égalité empêche de trancher", () => {
    expect(
      decideScoreForm(form({ score1: "12", score2: "9" }), { format: null, decided: false }),
    ).toMatchObject({ canSave: true, canResolve: true });

    expect(
      decideScoreForm(form({ score1: "2", score2: "2" }), { format: null, decided: false }),
    ).toMatchObject({ canResolve: false, resolveBlocker: "DRAW" });
  });
});

describe("decideScoreForm — match déjà tranché", () => {
  it("interdit l'enregistrement mais laisse re-trancher", () => {
    // La route d'enregistrement n'écrit pas le vainqueur : sur un match acquis,
    // elle laisserait le score et la qualifiée se contredire.
    const decision = decideScoreForm(form({ score1: "3", score2: "1" }), {
      format: BO5,
      decided: true,
    });

    expect(decision.canSave).toBe(false);
    expect(decision.saveBlocker).toBe("ALREADY_DECIDED");
    expect(decision.canResolve).toBe(true);
  });

  it("s'applique aussi au forfait", () => {
    const decision = decideScoreForm(form({ forfeitTeamId: 10 }), {
      format: BO5,
      decided: true,
    });

    expect(decision.canSave).toBe(false);
    expect(decision.canResolve).toBe(true);
  });
});

describe("decideScoreForm — forfait", () => {
  it("remplace le score et ignore le format", () => {
    const decision = decideScoreForm(form({ score1: "9", score2: "9", forfeitTeamId: 20 }), {
      format: BO5,
      decided: false,
    });

    expect(decision.scores).toBeNull();
    expect(decision.canSave).toBe(true);
    expect(decision.canResolve).toBe(true);
  });
});

describe("scoreBlockerText (français)", () => {
  it("chiffre les violations avec le format du tournoi, en maps", () => {
    expect(scoreBlockerText(FR_DIALOGS_TEXT, "BELOW_FORMAT", BO5)).toContain("3 maps");
    expect(scoreBlockerText(FR_DIALOGS_TEXT, "EXCEEDS_FORMAT", BO5)).toContain("BO5");
    expect(scoreBlockerText(FR_DIALOGS_TEXT, "EXCEEDS_FORMAT", BO5)).not.toContain("manche");
  });

  it("nomme les autres refus en clair", () => {
    expect(scoreBlockerText(FR_DIALOGS_TEXT, "INCOMPLETE", null)).toBe("Saisis au moins une map jouée.");
    expect(scoreBlockerText(FR_DIALOGS_TEXT, "DRAW", null)).toContain("vainqueur");
    expect(scoreBlockerText(FR_DIALOGS_TEXT, "ALREADY_DECIDED", null)).toContain("Valider le résultat");
  });
});

describe("decideScoreForm — égalités autorisées", () => {
  /** Le format du règlement Tournoi annuel : premier à 3, égalité possible. */
  const QUALIF: MatchFormat = { type: "FT", value: 3, drawsAllowed: true };

  function state(score1: string, score2: string): ScoreFormState {
    return { score1, score2 };
  }

  it("laisse valider un score nul", () => {
    const decision = decideScoreForm(state("2", "2"), { format: QUALIF, decided: false });

    expect(decision.canResolve).toBe(true);
    expect(decision.resolveBlocker).toBeNull();
    expect(decision.scores).toEqual({ team1: 2, team2: 2 });
  });

  it("laisse valider un score sous l'objectif — une map nulle a arrêté la rencontre", () => {
    expect(decideScoreForm(state("2", "1"), { format: QUALIF, decided: false }).canResolve).toBe(
      true,
    );
    expect(decideScoreForm(state("0", "0"), { format: QUALIF, decided: false }).canResolve).toBe(
      true,
    );
  });

  it("garde le plafond : un score impossible reste refusé", () => {
    const decision = decideScoreForm(state("4", "0"), { format: QUALIF, decided: false });

    expect(decision.canResolve).toBe(false);
    expect(decision.resolveBlocker).toBe("EXCEEDS_FORMAT");
  });

  it("refuse toujours l'égalité là où le format exige un vainqueur", () => {
    // Et le refus dit « score incomplet » plutôt que « scores égaux » : le
    // message renvoie au bon geste, saisir le vrai score.
    const decision = decideScoreForm(state("2", "2"), { format: BO5, decided: false });

    expect(decision.canResolve).toBe(false);
    expect(decision.resolveBlocker).toBe("BELOW_FORMAT");
  });

  it("refuse l'égalité en saisie libre, seul cas sans objectif à opposer", () => {
    const decision = decideScoreForm(state("2", "2"), { format: null, decided: false });

    expect(decision.canResolve).toBe(false);
    expect(decision.resolveBlocker).toBe("DRAW");
    expect(scoreBlockerText(FR_DIALOGS_TEXT, "DRAW", null)).toContain("vainqueur");
  });

  it("n'ouvre pas l'enregistrement d'un match déjà tranché, égalités ou non", () => {
    const decision = decideScoreForm(state("2", "2"), { format: QUALIF, decided: true });

    expect(decision.canSave).toBe(false);
    expect(decision.saveBlocker).toBe("ALREADY_DECIDED");
    // Le corriger reste possible par « Valider le résultat ».
    expect(decision.canResolve).toBe(true);
  });
});

describe("decideScoreForm — aucun score avant le lancement", () => {
  const scores = (score1: string, score2: string): ScoreFormState => ({
    score1,
    score2,
    forfeitTeamId: undefined,
    doubleForfeit: false,
  });

  it("ferme l'enregistrement et la validation d'un score, même complet", () => {
    const decision = decideScoreForm(scores("3", "1"), {
      format: BO5,
      decided: false,
      scoreEntryClosed: true,
    });
    expect(decision.canSave).toBe(false);
    expect(decision.canResolve).toBe(false);
    expect(decision.saveBlocker).toBe("NOT_IN_LAUNCH");
    expect(decision.resolveBlocker).toBe("NOT_IN_LAUNCH");
    expect(decision.scores).toBeNull();
  });

  it("laisse prononcer un forfait, simple ou double", () => {
    const forfeit = decideScoreForm(
      { ...scores("", ""), forfeitTeamId: 10 },
      { format: BO5, decided: false, scoreEntryClosed: true },
    );
    expect(forfeit.canResolve).toBe(true);
    const both = decideScoreForm(
      { ...scores("", ""), doubleForfeit: true },
      { format: BO5, decided: false, scoreEntryClosed: true },
    );
    expect(both.canResolve).toBe(true);
  });

  it("explique le refus et nomme le forfait comme seul geste", () => {
    const message = scoreBlockerText(FR_DIALOGS_TEXT, "NOT_IN_LAUNCH", BO5);
    expect(message).toMatch(/lancement/);
    expect(message).toMatch(/forfait/);
  });

  it("ne change rien quand la saisie est ouverte", () => {
    const decision = decideScoreForm(scores("3", "1"), { format: BO5, decided: false, scoreEntryClosed: false });
    expect(decision.canResolve).toBe(true);
  });
});
