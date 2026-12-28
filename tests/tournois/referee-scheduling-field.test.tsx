import { describe, expect, it } from "@jest/globals";
import { renderToStaticMarkup } from "react-dom/server";
import { RefereeSchedulingField } from "@/app/(secured)/tournois/_components/RefereeSchedulingField";
import { ENABLE_PLANNING_WHILE_RUNNING_WARNING } from "@/lib/shared/match-planning";

type Props = Parameters<typeof RefereeSchedulingField>[0];

function render(over: Partial<Props> = {}): string {
  return renderToStaticMarkup(
    <RefereeSchedulingField
      mode="edit"
      checked={false}
      editable
      warnUndoesLaunches={false}
      onChange={() => {}}
      {...over}
    />,
  );
}

describe("RefereeSchedulingField", () => {
  it("rend une case modifiable, nommée par son titre", () => {
    const html = render();
    expect(html).toContain('id="referee-scheduling"');
    expect(html).toContain('aria-labelledby="referee-scheduling-label"');
    expect(html).not.toContain("disabled");
    expect(html).toContain("Matchs planifiés par l&#x27;arbitrage");
  });

  it("annonce qu'elle reste modifiable en cours de tournoi", () => {
    expect(render({ mode: "create" })).toContain("Modifiable ensuite, jusqu&#x27;à la clôture");
    expect(render({ mode: "edit" })).toContain("Modifiable jusqu&#x27;à la clôture du tournoi — même en cours.");
  });

  it("verrouille la case sur un tournoi terminé et le dit", () => {
    const html = render({ editable: false, checked: true });
    expect(html).toContain("disabled");
    expect(html).toContain("Le tournoi est terminé");
  });

  it("se verrouille cochée quand des poules l'imposent, et dit pourquoi", () => {
    const html = render({ mode: "create", required: true, checked: true });
    expect(html).toContain("disabled");
    expect(html).toContain('checked=""');
    expect(html).toContain("Obligatoire avec une phase de poules");
    // Un tournoi terminé garde sa propre explication.
    expect(render({ editable: false, required: true, checked: true })).toContain("Le tournoi est terminé");
  });

  it("dit qu'elle sera allumée à l'enregistrement quand elle est encore éteinte en base", () => {
    expect(render({ required: true, activates: true, checked: true })).toContain("Elle sera activée à l&#x27;enregistrement.");
    expect(render({ required: true, checked: true })).not.toContain("Elle sera activée");
    expect(render({ activates: true })).not.toContain("Elle sera activée");
  });

  it("garde une région d'état montée, muette à l'ouverture", () => {
    expect(render({ required: true, checked: true })).toContain('<output class="sr-only"></output>');
  });

  it("prévient avant d'enregistrer un allumage qui défait des lancements", () => {
    const html = render({ checked: true, warnUndoesLaunches: true });
    expect(html).toContain('<output id="referee-scheduling-warning"');
    expect(html).toContain('aria-describedby="referee-scheduling-more referee-scheduling-hint referee-scheduling-warning"');
    expect(html).toContain("leurs « Prêt » sont effacés");
    expect(ENABLE_PLANNING_WHILE_RUNNING_WARNING).toContain("Les matchs déjà lancés continuent.");
  });

  it("ne prévient de rien hors de ce cas", () => {
    const html = render({ checked: true });
    expect(html).not.toContain("referee-scheduling-warning");
    expect(html).toContain('aria-describedby="referee-scheduling-more referee-scheduling-hint"');
  });

  it("passe le parcours d'un match derrière le « i », hors du libellé de la case", () => {
    const html = render({ checked: true });
    expect(html).toContain('aria-controls="referee-scheduling-more"');
    expect(html).toMatch(/<div id="referee-scheduling-more" class="panel" hidden="">/);
    expect(html).toContain("aria-label=\"Plus d&#x27;infos : Matchs planifiés par l&#x27;arbitrage\"");
    // Un bouton ne se pose pas dans un `<label>` : la carte n'en est plus un.
    expect(html).not.toMatch(/<label[^>]*>(?:(?!<\/label>)[\s\S])*<button/);
    expect(html).toMatch(/<label id="referee-scheduling-label" for="referee-scheduling"/);
  });
});
