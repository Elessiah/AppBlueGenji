import { describe, expect, it } from "@jest/globals";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  COMMON_RULES,
  RULE_MODE_DEFINITIONS,
  RULE_MODE_LABELS_FR,
  TOURNAMENT_RULE_MODES,
  availableRuleModes,
  localizedRuleModes,
  ruleModeBySlug,
  ruleModeForFormat,
  rulesHrefForFormat,
  ruleTextValues,
  upcomingRuleModes,
} from "@/lib/shared/tournament-rules";
import { SCORE_REPORT_TIMEOUT_MINUTES } from "@/lib/shared/constants";
import { LAUNCH_AUTO_DELAY_MINUTES } from "@/lib/shared/match-launch";
import { RANKING_BASE_POINTS } from "@/lib/shared/ranking";
import { FORMAT_LABELS } from "@/lib/shared/tournament-labels";
import type { TournamentFormat } from "@/lib/shared/types";
import { formatMessage } from "@/lib/shared/message-format";
import frRules from "@/messages/fr/rules.json";
import enRules from "@/messages/en/rules.json";

/** Un texte du registre tel que le lit le visiteur français (arguments remplis, balises retirées). */
const plain = (text: string) => formatMessage("fr", text, ruleTextValues("fr", frRules));

const ROOT = join(__dirname, "..", "..", "..");
const ALL_FORMATS: TournamentFormat[] = ["SINGLE", "DOUBLE", "SWISS", "SURVIVAL", "MULTI", "BG_SURVIE"];

describe("tournament-rules — intégrité du registre", () => {
  it("couvre tous les formats de tournoi et les poules (format de phase), sans doublon", () => {
    const formats = TOURNAMENT_RULE_MODES.map((m) => m.format).sort();
    expect(formats).toEqual([...ALL_FORMATS, "GROUPS"].sort());
  });

  it("expose des slugs uniques et utilisables en URL", () => {
    const slugs = TOURNAMENT_RULE_MODES.map((m) => m.slug);
    expect(new Set(slugs).size).toBe(slugs.length);
    for (const slug of slugs) {
      expect(slug).toMatch(/^[a-z0-9-]+$/);
    }
  });

  it("fournit un contenu non vide pour chaque mode", () => {
    for (const mode of TOURNAMENT_RULE_MODES) {
      expect(mode.label.length).toBeGreaterThan(0);
      expect(mode.tagline.length).toBeGreaterThan(0);
      expect(mode.facts.length).toBeGreaterThanOrEqual(2);
      expect(mode.principles.length).toBeGreaterThanOrEqual(2);
      expect(mode.sections.length).toBeGreaterThanOrEqual(2);
      expect(mode.diagramCaption.length).toBeGreaterThan(0);
      for (const section of mode.sections) {
        expect(section.title.length).toBeGreaterThan(0);
        expect(section.body.length + (section.bullets?.length ?? 0)).toBeGreaterThan(0);
      }
    }
  });

  it("répartit les modes entre disponibles et à venir", () => {
    expect(availableRuleModes().length).toBeGreaterThan(0);
    expect(availableRuleModes().length + upcomingRuleModes().length).toBe(
      TOURNAMENT_RULE_MODES.length,
    );
    // Les modes proposés à la création d'un tournoi doivent être documentés
    // comme disponibles (cf. app/(secured)/tournois/creer/page.tsx). Les quatre
    // formats sont ouverts depuis l'activation de la ronde suisse.
    const creatable: TournamentFormat[] = ["SINGLE", "DOUBLE", "SWISS", "SURVIVAL"];
    for (const format of creatable) {
      expect(ruleModeForFormat(format)?.status).toBe("AVAILABLE");
    }
  });

  it("n'annonce plus aucun mode comme « bientôt disponible »", () => {
    // Garde-fou : un mode documenté mais fermé à la création doit rester en
    // `SOON` tant que `app/api/tournaments/route.ts` refuse son format.
    expect(upcomingRuleModes()).toEqual([]);
  });
});

describe("tournament-rules — résolution", () => {
  it("résout un mode par slug", () => {
    expect(ruleModeBySlug("survie")?.format).toBe("SURVIVAL");
    expect(ruleModeBySlug("inconnu")).toBeNull();
  });

  it("résout un mode par format de tournoi", () => {
    for (const format of ALL_FORMATS) {
      expect(ruleModeForFormat(format)?.format).toBe(format);
    }
  });

  it("construit le lien d'aide de chaque format", () => {
    expect(rulesHrefForFormat("SURVIVAL")).toBe("/regles/survie");
    expect(rulesHrefForFormat("SINGLE")).toBe("/regles/elimination-simple");
    for (const format of ALL_FORMATS) {
      expect(rulesHrefForFormat(format)).toMatch(/^\/regles\/[a-z0-9-]+$/);
    }
  });
});

describe("tournament-rules — Survie par coupes et BlueGenji Survie", () => {
  it("nomme la Survie par coupes comme le reste du site, sans ambiguïté avec BlueGenji Survie", () => {
    const survival = ruleModeForFormat("SURVIVAL");
    expect(survival?.label).toBe(FORMAT_LABELS.SURVIVAL);
    expect(survival?.label).toBe("Survie par coupes");
    expect(ruleModeForFormat("BG_SURVIE")?.label).toBe(FORMAT_LABELS.BG_SURVIE);
    // Chacune renvoie explicitement à l'autre pour marquer la différence.
    expect(survival?.principles.join(" ")).toContain("BlueGenji Survie");
    expect(ruleModeForFormat("BG_SURVIE")?.principles.join(" ")).toContain("Survie par coupes");
  });

  it("documente les pénalités d'endurance de BlueGenji Survie", () => {
    const titles = ruleModeForFormat("BG_SURVIE")?.sections.map((s) => s.title);
    expect(titles).toContain("Pénalités d'endurance");
  });

  it("présente la sortie anticipée « hors course » comme une option décochée par défaut (FR et EN)", () => {
    const endOfQualifier = (rules: typeof frRules) =>
      localizedRuleModes(rules)
        .find((mode) => mode.format === "BG_SURVIE")
        ?.sections.flatMap((s) => s.bullets ?? [])
        .join(" ") ?? "";
    const fr = endOfQualifier(frRules);
    expect(fr).toContain("sortie anticipée « hors course »");
    expect(fr).toContain("option décochée par défaut");
    // Décochée, personne n'est écarté d'avance — mais le capital à zéro et le
    // trait final font toujours sortir : « toutes jouent jusqu'au bout » serait faux.
    expect(fr).toContain("personne n'est écarté d'avance : seuls un capital à zéro et le trait de la dernière manche font sortir");
    expect(fr).toContain("Option activée, le calcul est prudent");
    expect(fr).not.toContain("toutes jouent jusqu'à la dernière manche");
    const en = endOfQualifier(enRules);
    expect(en).toContain("early “out of contention” exit");
    expect(en).toContain("off by default");
    expect(en).toContain("no team is dropped in advance: only a pool at zero or the last-round cut takes a team out");
    expect(en).toContain("With the option on, the math is cautious");
    expect(en).not.toContain("every team plays until the last round");
  });
});

describe("tournament-rules — règles communes", () => {
  it("décrit le report des scores et le forfait", () => {
    const titles = COMMON_RULES.map((r) => r.title);
    expect(titles).toContain("Report des scores");
    expect(titles).toContain("Forfait");
  });

  it("décrit aussi le lancement, le format des matchs et le double forfait", () => {
    const titles = COMMON_RULES.map((r) => r.title);
    expect(titles).toEqual(
      expect.arrayContaining(["Lancement d'un match", "Format des matchs", "Double forfait"]),
    );
  });

  it("annonce le délai de lancement d'office réellement appliqué", () => {
    const launch = COMMON_RULES.find((r) => r.title === "Lancement d'un match");
    expect(plain(launch?.bullets?.join(" ") ?? "")).toContain(`${LAUNCH_AUTO_DELAY_MINUTES} minutes`);
  });

  it("n'annonce plus qu'un forfait fait toujours quitter le tournoi (faux en BlueGenji Survie)", () => {
    const forfeit = COMMON_RULES.find((r) => r.title === "Forfait");
    const text = [...(forfeit?.body ?? []), ...(forfeit?.bullets ?? [])].join(" ");
    expect(text).not.toContain("L'équipe quitte le tournoi");
    expect(text).toContain("BlueGenji Survie");
  });

  it("annonce le délai de confirmation réellement appliqué par le moteur", () => {
    const reporting = COMMON_RULES.find((r) => r.title === "Report des scores");
    expect(plain(reporting?.bullets?.join(" ") ?? "")).toContain(`${SCORE_REPORT_TIMEOUT_MINUTES} minutes`);
  });
});

describe("tournament-rules — câblage des pages", () => {
  const read = (path: string) => readFileSync(join(ROOT, path), "utf8");

  it("garde les règles hors du menu burger : on y entre par le tournoi", () => {
    const nav = read("components/cyber/landing/PublicNavMenu.tsx");
    expect(nav).not.toContain('href: "/regles"');
  });

  it("pré-génère une page par mode et renvoie 404 sur un slug inconnu", () => {
    const page = read("app/regles/[slug]/page.tsx");
    expect(page).toContain("generateStaticParams");
    expect(page).toContain("notFound()");
  });

  it("affiche le bouton d'aide flottant sur les pages de tournoi", () => {
    const detailPage = read("app/(secured)/tournois/[id]/_components/TournamentSheet.tsx");
    // Le bouton cible le mode **affiché à l'écran** : sur un tournoi multi-phases,
    // sélectionner une autre phase change la page de règles visée.
    expect(detailPage).toContain("<RulesHelpFab format={visibleFormat}");
    // Et porte le tournoi, pour que les règles affichent ses réglages.
    expect(detailPage).toContain("tournamentId={detail.card.id}");
    expect(detailPage).toContain("visibleRulesFormat(detail.card, selectedPhase)");
    expect(read("app/(secured)/tournois/TournamentsList.tsx")).toContain("<RulesHelpFab />");
    expect(read("components/rules/RulesHelpFab.tsx")).toContain("cta-float-help");
  });

  it("style le bouton flottant dans la feuille globale", () => {
    expect(read("app/globals.css")).toContain(".cta-float-help");
  });
});

/**
 * Les pages `/regles` annonçaient encore « victoire = 3 points, défaite =
 * 1 point » — l'ancien barème de la carte d'annuaire, retiré du code par la
 * PR #88 sans que le texte suive. La phrase est désormais unique
 * (`rules.seedingRule`) et tire ses points des constantes.
 */
describe("tournament-rules — règle de seeding", () => {
  const seeding = String(ruleTextValues("fr", frRules).seedingRule);

  it("explique le seeding avec la règle réellement appliquée", () => {
    expect(seeding).toContain(`${RANKING_BASE_POINTS} points`);
    expect(seeding).toContain("Seed 1");
    expect(seeding).not.toContain("3 points");
    expect(seeding).not.toMatch(/défaite = \d/);
  });

  it("est citée telle quelle par les trois modes qui seedent au classement", () => {
    for (const format of ["BG_SURVIE", "SURVIVAL", "SWISS"] satisfies TournamentFormat[]) {
      const bodies = ruleModeForFormat(format)?.sections.flatMap((section) => section.body) ?? [];
      expect(bodies).toContain("{seedingRule}");
      expect(bodies.map(plain)).toContain(seeding);
    }
  });
});

/**
 * Le bouton d'aide des pages de tournoi est un composant client : il ne doit
 * pas embarquer `messages/fr/rules.json` (≈ 38 Ko) pour un seul libellé.
 */
describe("bouton d'aide — structure sans texte", () => {
  it("n'importe que le module de structure, pas le registre de textes", () => {
    const fab = readFileSync(join(process.cwd(), "components/rules/RulesHelpFab.tsx"), "utf8");
    expect(fab).toContain("@/lib/shared/rule-mode-definitions");
    expect(fab).not.toContain("@/lib/shared/tournament-rules");
    const definitions = readFileSync(join(process.cwd(), "lib/shared/rule-mode-definitions.ts"), "utf8");
    expect(definitions).not.toMatch(/from\s+["'][^"']*\.json["']/);
  });

  it("garde les noms français du bouton identiques aux messages", () => {
    for (const definition of RULE_MODE_DEFINITIONS) {
      expect(RULE_MODE_LABELS_FR[definition.format]).toBe(frRules.modes[definition.format].label);
    }
  });

});
