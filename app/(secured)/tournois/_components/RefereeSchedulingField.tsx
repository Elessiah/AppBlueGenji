"use client";

import { useState } from "react";
import type { TournamentFormText } from "@/lib/shared/tournament-actions-text";
import { useFormText } from "../_lib/form-text";
import { SettingToggleCard } from "./SettingToggleCard";

/** Précision sous la description, selon l'écran. */
function scopeHint(
  text: TournamentFormText,
  { mode, editable, required, activates }: { mode: "create" | "edit"; editable: boolean; required: boolean; activates: boolean },
): string {
  if (!editable) return text.t("form.referee.finished");
  if (required) {
    const reason = text.t("form.referee.required");
    return activates ? `${reason} ${text.t("form.referee.requiredOnSave")}` : reason;
  }
  return text.t(mode === "create" ? "form.referee.create" : "form.referee.edit");
}

/**
 * Case « Matchs planifiés par l'arbitrage » du formulaire de tournoi.
 *
 * Contrairement aux autres réglages, elle **survit à la fenêtre d'édition** :
 * elle reste modifiable jusqu'à la clôture, tournoi en cours compris (la page
 * l'enregistre par sa route dédiée, pas par `PATCH .../edit`). D'où un
 * `editable` propre plutôt que la liste des champs de la fenêtre.
 *
 * `required` : une phase de poules l'impose — la case est montrée cochée et
 * verrouillée, et la ligne visible dit pourquoi (`GROUP_STAGE.md`).
 *
 * La carte porte la case, son titre (libellé natif) et le bouton « i » du
 * parcours d'un match (`docs/features/INFO_HINTS.md`) — un bouton ne se pose
 * pas dans un `<label>`. La ligne visible dit jusqu'à quand l'option se
 * modifie ; l'avertissement d'un tournoi en cours reste visible.
 */
export function RefereeSchedulingField({
  mode,
  checked,
  editable,
  required = false,
  activates = false,
  warnUndoesLaunches,
  launchPhase = true,
  onChange,
}: Readonly<{
  mode: "create" | "edit";
  checked: boolean;
  /** Faux sur un tournoi terminé : la case est montrée, verrouillée. */
  editable: boolean;
  /** Imposée par une phase de poules : cochée, sans pouvoir être décochée. */
  required?: boolean;
  /** Imposée mais encore éteinte en base : l'enregistrement l'allumera, la ligne visible le dit. */
  activates?: boolean;
  /** Cocher défera des lancements à l'enregistrement (tournoi en cours). */
  warnUndoesLaunches: boolean;
  /** Option « phase de lancement » : éteinte, aucun « Prêt » n'est effacé. Absente = allumée. */
  launchPhase?: boolean;
  onChange: (checked: boolean) => void;
}>) {
  const text = useFormText();
  const { t } = text;
  // Imposée **en cours de saisie** (« Poules » choisi plus haut) : la case change
  // seule et sort de l'ordre de tabulation, une région polie le dit. Muette à
  // l'ouverture d'un plan qui a déjà ses poules.
  const [wasRequired, setWasRequired] = useState(required);
  if (wasRequired && !required) setWasRequired(false);
  const announcement = required && !wasRequired ? `${t("form.referee.label")}. ${t("form.referee.required")}` : "";
  return (
    <>
      <SettingToggleCard
        id="referee-scheduling"
        checked={checked}
        editable={editable && !required}
        label={t("form.referee.label")}
        description={<p>{t("form.referee.description")}</p>}
        scopeHint={scopeHint(text, { mode, editable, required, activates })}
        extraDescribedBy={warnUndoesLaunches ? "referee-scheduling-warning" : undefined}
        onChange={onChange}
      />
      <output className="sr-only">{announcement}</output>
      {warnUndoesLaunches && (
        // `<output>` : région d'état native, lue quand elle apparaît au clic.
        <output
          id="referee-scheduling-warning"
          style={{
            display: "block",
            marginTop: 8,
            padding: "8px 10px",
            borderRadius: 8,
            border: "1px solid rgba(var(--amber-rgb), 0.4)",
            background: "rgba(var(--amber-rgb), 0.1)",
            fontSize: 12,
            color: "var(--ink-soft, #c3ccd8)",
          }}
        >
          {t(launchPhase ? "form.referee.warning" : "form.referee.warningDirect")}
        </output>
      )}
    </>
  );
}
