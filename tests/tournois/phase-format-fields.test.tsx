import { describe, expect, it } from "@jest/globals";
import { renderToStaticMarkup } from "react-dom/server";
import { createDefaultPhase } from "@/app/(secured)/tournois/creer/phase-form";
import { GroupFields, PhaseFormatFields } from "@/app/(secured)/tournois/creer/PhaseFormatFields";
import { fieldAria } from "@/lib/shared/field-errors";
import type { PhaseConfig } from "@/lib/shared/tournament-phases";

/** Réglages de poules et formats de match d'une phase (`docs/features/GROUP_STAGE.md`). */

const FT3 = { type: "FT" as const, value: 3, maxMaps: 4, drawsAllowed: true };

function props(phase: PhaseConfig, isLast = false, message: string | null = null) {
  return {
    phase,
    isLast,
    disabled: false,
    errorOf: () => message,
    invalidAttrs: () => fieldAria("champ", message !== null),
    onUpdate: () => undefined,
  };
}

const formats = (phase: Partial<PhaseConfig>, isLast = false) =>
  renderToStaticMarkup(<PhaseFormatFields {...props({ ...createDefaultPhase(1, "GROUPS"), ...phase }, isLast)} />);

describe("GroupFields", () => {
  it("borne le nombre de poules et les qualifiées par poule", () => {
    const html = renderToStaticMarkup(<GroupFields {...props(createDefaultPhase(1, "GROUPS"))} />);
    expect(html).toContain("Nombre de poules");
    expect(html).toContain("Qualifiées par poule");
    expect(html).toContain('min="2"');
    expect(html).toContain('max="16"');
  });
});

describe("PhaseFormatFields", () => {
  it("sans réglage, propose celui du tournoi et rien d'autre", () => {
    const html = formats({});
    expect(html).toContain("Celui du tournoi");
    expect(html).not.toContain("Matchs nuls autorisés en poule");
    expect(html).not.toContain("Format de la finale");
  });

  it("en poules avec un format : les nuls, et leur plafond de maps", () => {
    const html = formats({ matchFormat: FT3 });
    expect(html).toContain("Matchs nuls autorisés en poule");
    expect(html).toContain('id="phase-max-maps-1"');
    expect(formats({ matchFormat: { ...FT3, drawsAllowed: false, maxMaps: null } })).not.toContain("phase-max-maps-1");
  });

  it("les nuls n'existent pas hors des poules", () => {
    expect(formats({ format: "SINGLE", matchFormat: FT3 }, true)).not.toContain("Matchs nuls");
  });

  it.each([
    ["SINGLE", true, true],
    ["DOUBLE", true, true],
    ["SINGLE", false, false],
    ["SWISS", true, false],
  ] satisfies [PhaseConfig["format"], boolean, boolean][])("finale propre — %s, dernière : %s", (format, isLast, shown) => {
    expect(formats({ format }, isLast).includes("Format de la finale")).toBe(shown);
  });
});
