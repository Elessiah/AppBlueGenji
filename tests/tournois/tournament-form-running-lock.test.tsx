import { describe, expect, it } from "@jest/globals";
import { renderToStaticMarkup } from "react-dom/server";
import {
  defaultTournamentFormValues,
  TournamentForm,
} from "@/app/(secured)/tournois/_components/TournamentForm";
import { ToastProvider } from "@/components/ui/toast";
import { editableFieldsForWindow } from "@/lib/shared/tournament-edit";
import { createDefaultPhase } from "@/app/(secured)/tournois/creer/phase-form";
import type { TournamentFormat } from "@/lib/shared/types";

/**
 * Tournoi lancé : la fenêtre d'édition est fermée, seule la planification par
 * l'arbitrage reste réglable. Tout autre contrôle de saisie doit être rendu
 * désactivé, quel que soit le format (le serveur refuse de toute façon en 409).
 */
function renderLocked(format: TournamentFormat): string {
  return renderToStaticMarkup(
    <ToastProvider>
      <TournamentForm
        mode="edit"
        initialValues={{ ...defaultTournamentFormValues(), name: "Coupe", format }}
        editableFields={editableFieldsForWindow("LOCKED")}
        submitLabel="Enregistrer les modifications"
        togglesEditable
        tournamentState="RUNNING"
        onSubmit={async () => {}}
      />
    </ToastProvider>,
  );
}

/** Case de planification d'un formulaire de création au plan donné. */
function schedulingBox(format: TournamentFormat, first: "GROUPS" | "SWISS", togglesEditable = true): string {
  const html = renderToStaticMarkup(
    <ToastProvider>
      <TournamentForm
        mode="create"
        initialValues={{
          ...defaultTournamentFormValues(),
          format,
          phases: [createDefaultPhase(1, first), createDefaultPhase(2, "SINGLE")],
          refereeScheduling: false,
        }}
        editableFields={editableFieldsForWindow("FULL")}
        togglesEditable={togglesEditable}
        submitLabel="Créer"
        onSubmit={async () => {}}
      />
    </ToastProvider>,
  );
  return /<input[^>]*id="referee-scheduling"[^>]*>/.exec(html)?.[0] ?? "";
}

describe("TournamentForm — planification imposée par les poules", () => {
  it("coche et verrouille la case", () => {
    const box = schedulingBox("MULTI", "GROUPS");
    expect(box).toContain('checked=""');
    expect(box).toContain('disabled=""');
  });

  it.each<[string, TournamentFormat, "GROUPS" | "SWISS"]>([
    ["multi-phases sans poules", "MULTI", "SWISS"],
    ["poules gardées en mémoire sous un autre format", "SINGLE", "GROUPS"],
  ])("laisse le choix — %s", (_label, format, first) => {
    const box = schedulingBox(format, first);
    expect(box).toContain('id="referee-scheduling"');
    expect(box).not.toContain('checked=""');
    expect(box).not.toContain('disabled=""');
  });

  it("montre la valeur enregistrée d'un tournoi terminé", () => {
    expect(schedulingBox("MULTI", "GROUPS", false)).not.toContain('checked=""');
  });
});

/** Contrôles de saisie (`input`, `select`, `textarea`) non désactivés. */
function enabledFields(html: string): string[] {
  const tags = html.match(/<(input|select|textarea)\b[^>]*>/g) ?? [];
  return tags.filter((tag) => !/\sdisabled(=""|\s|>|\/)/.test(tag));
}

describe("TournamentForm — tournoi lancé", () => {
  it("n'a aucun champ modifiable dans la fenêtre fermée", () => {
    expect(editableFieldsForWindow("LOCKED").size).toBe(0);
  });

  it.each<[TournamentFormat]>([["SINGLE"], ["DOUBLE"], ["SWISS"], ["BG_SURVIE"], ["MULTI"]])(
    "ne laisse que les cases de planification, de salons vocaux et de check-in modifiables (%s)",
    (format) => {
      const enabled = enabledFields(renderLocked(format));
      expect(enabled).toHaveLength(3);
      expect(enabled[0]).toContain('id="referee-scheduling"');
      expect(enabled[1]).toContain('id="team-voice-channels"');
      expect(enabled[2]).toContain('id="match-check-in"');
    },
  );

  it("verrouille aussi la case sur un tournoi terminé", () => {
    const html = renderToStaticMarkup(
      <ToastProvider>
        <TournamentForm
          mode="edit"
          initialValues={{ ...defaultTournamentFormValues(), name: "Coupe" }}
          editableFields={editableFieldsForWindow("LOCKED")}
          submitLabel="Enregistrer"
          togglesEditable={false}
          tournamentState="FINISHED"
          onSubmit={async () => {}}
        />
      </ToastProvider>,
    );
    expect(enabledFields(html)).toHaveLength(0);
  });
});
