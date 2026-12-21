"use client";

import { CSSProperties } from "react";
import type { PhaseConfig, PhaseIssueField } from "@/lib/shared/tournament-phases";
import type { PhaseFormat } from "@/lib/shared/types";
import { MIN_PHASES } from "@/lib/shared/tournament-phases";
import { Pill } from "@/components/cyber";
import { fieldAria } from "@/lib/shared/field-errors";
import { FieldErrorText } from "@/components/ui/field-error-text";
import { phaseFieldId, switchPhase } from "./phase-form";
import { GroupFields, PhaseFormatFields } from "./PhaseFormatFields";
import { phaseFormatText, phaseSummaryText, useFormText } from "../_lib/form-text";
import { checkboxCardChrome } from "../_lib/form-styles";
import { NumberInput } from "@/components/ui/number-input";

const HINT: CSSProperties = {
  margin: "2px 0 0",
  fontSize: 12.5,
  color: "var(--ink-mute)",
  lineHeight: 1.5,
};

const FULL_WIDTH: CSSProperties = { gridColumn: "1 / -1" };
const GRID: CSSProperties = { gap: 16 };

/**
 * Le repli/dépli porte sur le seul intitulé de la phase : les flèches d'ordre et
 * la suppression sont des boutons **frères**, jamais des descendants (un
 * `<button>` dans un `<button>` est du HTML invalide — React le signale à
 * l'hydratation, et lecteurs d'écran comme navigation clavier n'y distinguent
 * plus les commandes). Le bouton n'a donc pas de style propre : il rend
 * l'intitulé, et la ligne garde sa mise en page dans le conteneur.
 */
const TOGGLE: CSSProperties = {
  flex: 1,
  minWidth: 0,
  display: "flex",
  alignItems: "center",
  gap: 12,
  padding: 0,
  margin: 0,
  backgroundColor: "transparent",
  border: "none",
  font: "inherit",
  color: "inherit",
  textAlign: "left",
  cursor: "pointer",
};

/** Chevron : un bouton dépouillé de tout style propre, pour ne rien peser. */
const CHEVRON: CSSProperties = {
  display: "flex",
  alignItems: "center",
  padding: 0,
  margin: 0,
  backgroundColor: "transparent",
  border: "none",
  fontFamily: "inherit",
  lineHeight: "inherit",
  fontSize: 12,
  color: "var(--ink-mute)",
  flexShrink: 0,
  cursor: "pointer",
  transition: "transform 0.2s ease",
};

interface PhaseCardProps {
  phase: PhaseConfig;
  isLast: boolean;
  isExpanded: boolean;
  totalPhases: number;
  maxTeams: number;
  /** Plan verrouillé : consultable, mais plus modifiable (édition restreinte). */
  disabled?: boolean;
  /**
   * Défaut du plan qui vise **cette** phase : le réglage en cause et la phrase
   * du refus, posés sur le champ (`aria-invalid`, `aria-describedby`).
   */
  issue?: { field: PhaseIssueField; message: string } | null;
  onToggleExpand: () => void;
  onMoveUp: () => void;
  onMoveDown: () => void;
  onRemove: () => void;
  onUpdate: (phase: PhaseConfig) => void;
}

/** Curseur et teinte d'une commande de la carte, selon qu'elle répond ou non. */
function commandAvailability(enabled: boolean): { cursor: "pointer" | "not-allowed"; color: string } {
  return enabled ? { cursor: "pointer", color: "var(--ink)" } : { cursor: "not-allowed", color: "var(--ink-mute)" };
}

export function PhaseCard({
  phase,
  isLast,
  isExpanded,
  totalPhases,
  maxTeams,
  disabled = false,
  issue = null,
  onToggleExpand,
  onMoveUp,
  onMoveDown,
  onRemove,
  onUpdate,
}: Readonly<PhaseCardProps>) {
  const text = useFormText();
  const { t } = text;
  const canMoveUp = !disabled && phase.position > 1;
  const canMoveDown = !disabled && phase.position < totalPhases;
  const canRemove = !disabled && totalPhases > MIN_PHASES;
  const bodyId = `phase-body-${phase.position}`;
  const toggleId = `phase-toggle-${phase.position}`;
  const fieldId = (field: PhaseIssueField) => phaseFieldId(phase.position, field);
  const helpId = (field: PhaseIssueField) => `${fieldId(field)}-help`;
  // Attributs d'un réglage, et la phrase du refus qui le vise : le lecteur
  // d'écran l'entend en arrivant sur le champ, l'aide existante ensuite.
  const invalidAttrs = (field: PhaseIssueField, ...helpIds: string[]) =>
    fieldAria(fieldId(field), issue?.field === field, ...helpIds);
  const errorText = (field: PhaseIssueField) => (
    <FieldErrorText fieldId={fieldId(field)} message={issue?.field === field ? issue.message : null} />
  );

  const phaseFields = {
    phase,
    isLast,
    disabled,
    errorOf: (field: PhaseIssueField) => (issue?.field === field ? issue.message : null),
    invalidAttrs,
    onUpdate,
  };

  return (
    <div
      style={{
        // La carte en défaut se repère repliée aussi : l'encart dit « Phase 2 —
        // … », le cadre dit laquelle, sans avoir à compter. Même teinte que
        // l'encart d'erreur du plan.
        border: `1px solid ${issue ? "rgba(255, 110, 130, 0.45)" : "var(--line-soft)"}`,
        borderRadius: 10,
        overflow: "hidden",
      }}
    >
      {/* Collapsed header — conteneur non interactif : les commandes sont frères */}
      <div
        style={{
          width: "100%",
          display: "flex",
          alignItems: "center",
          gap: 12,
          padding: "14px 16px",
          backgroundColor: isExpanded ? "rgba(90, 200, 255, 0.07)" : "transparent",
          transition: "background-color 0.2s ease",
        }}
      >
        {/* Repli/dépli : porte le badge de position et l'intitulé de la phase */}
        <button
          type="button"
          id={toggleId}
          onClick={onToggleExpand}
          aria-expanded={isExpanded}
          aria-controls={bodyId}
          style={TOGGLE}
        >
          {/* Position badge */}
          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              width: 32,
              height: 32,
              backgroundColor: "var(--line-soft)",
              borderRadius: 6,
              fontSize: 14,
              fontWeight: 600,
              color: "var(--ink)",
              flexShrink: 0,
            }}
          >
            {phase.position}
          </div>

          {/* Name or format label + summary */}
          <div style={{ flex: 1, minWidth: 0 }}>
            <div
              style={{
                fontSize: 14,
                fontWeight: 500,
                color: "var(--ink)",
                marginBottom: 2,
                whiteSpace: "nowrap",
                overflow: "hidden",
                textOverflow: "ellipsis",
              }}
            >
              {phase.name || phaseFormatText(text, phase.format)}
            </div>
            <div
              style={{
                fontSize: 12,
                color: "var(--ink-mute)",
                whiteSpace: "nowrap",
                overflow: "hidden",
                textOverflow: "ellipsis",
              }}
            >
              {phaseSummaryText(text, phase, isLast)}
            </div>
          </div>

          {/* Last-phase badge — une pastille est un `<span>`, elle tient dans le
              bouton et reste donc cliquable comme avant. Repère visuel
              seulement : `phaseSummary` dit déjà « — phase finale », inutile de
              l'entendre deux fois dans le nom du bouton. */}
          {isLast && (
            <Pill variant="blue" aria-hidden="true" style={{ flexShrink: 0 }}>
              {t("phases.finalBadge")}
            </Pill>
          )}
        </button>

        {/* Controls */}
        <div
          data-tap-zone
          style={{
            display: "flex",
            gap: 6,
            flexShrink: 0,
          }}
        >
          <button
            type="button"
            onClick={onMoveUp}
            disabled={!canMoveUp}
            aria-label={t("phases.moveUp", { position: phase.position })}
            style={{
              width: 32,
              height: 32,
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              backgroundColor: "transparent",
              border: `1px solid var(--line-strong-cy)`,
              borderRadius: 6,
              ...commandAvailability(canMoveUp),
              fontSize: 14,
              transition: "all 0.2s ease",
            }}
            onMouseEnter={(e) => {
              if (canMoveUp) {
                (e.currentTarget as HTMLButtonElement).style.backgroundColor =
                  "rgba(90, 200, 255, 0.1)";
              }
            }}
            onMouseLeave={(e) => {
              (e.currentTarget as HTMLButtonElement).style.backgroundColor =
                "transparent";
            }}
          >
            ↑
          </button>

          <button
            type="button"
            onClick={onMoveDown}
            disabled={!canMoveDown}
            aria-label={t("phases.moveDown", { position: phase.position })}
            style={{
              width: 32,
              height: 32,
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              backgroundColor: "transparent",
              border: `1px solid var(--line-strong-cy)`,
              borderRadius: 6,
              ...commandAvailability(canMoveDown),
              fontSize: 14,
              transition: "all 0.2s ease",
            }}
            onMouseEnter={(e) => {
              if (canMoveDown) {
                (e.currentTarget as HTMLButtonElement).style.backgroundColor =
                  "rgba(90, 200, 255, 0.1)";
              }
            }}
            onMouseLeave={(e) => {
              (e.currentTarget as HTMLButtonElement).style.backgroundColor =
                "transparent";
            }}
          >
            ↓
          </button>

          <button
            type="button"
            onClick={onRemove}
            disabled={!canRemove}
            aria-label={t("phases.remove", { position: phase.position })}
            style={{
              width: 32,
              height: 32,
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              backgroundColor: "transparent",
              border: `1px solid var(--line-strong-cy)`,
              borderRadius: 6,
              ...commandAvailability(canRemove),
              fontSize: 14,
              transition: "all 0.2s ease",
            }}
            onMouseEnter={(e) => {
              if (canRemove) {
                (e.currentTarget as HTMLButtonElement).style.backgroundColor =
                  "rgba(255, 110, 130, 0.1)";
              }
            }}
            onMouseLeave={(e) => {
              (e.currentTarget as HTMLButtonElement).style.backgroundColor =
                "transparent";
            }}
          >
            ✕
          </button>
        </div>

        {/* Chevron — l'affordance conventionnelle du repli : elle doit rester
            cliquable. Redondante avec le bouton d'intitulé, donc muette pour
            l'assistance (`aria-hidden`) et hors du parcours clavier
            (`tabIndex={-1}`) : le clavier passe par l'intitulé, qui porte déjà
            `aria-expanded`. Le `mousedown` est neutralisé parce que
            `tabIndex={-1}` ne retire que du parcours clavier : sans lui, un clic
            poserait le focus **dans** ce sous-arbre `aria-hidden`, là où un
            lecteur d'écran perd sa position. */}
        <button
          type="button"
          onClick={onToggleExpand}
          onMouseDown={(e) => e.preventDefault()}
          aria-hidden="true"
          tabIndex={-1}
          style={{
            ...CHEVRON,
            transform: isExpanded ? "rotate(180deg)" : "rotate(0deg)",
          }}
        >
          ▼
        </button>
      </div>

      {/* Expanded content — la région existe toujours, pour que `aria-controls`
          du bouton de repli désigne un élément réel même une fois replié. */}
      <fieldset
        className="native-group"
        id={bodyId}
        aria-labelledby={toggleId}
        hidden={!isExpanded}
        style={{
          borderTop: "1px solid var(--line-soft)",
          padding: "16px",
          backgroundColor: "rgba(90, 200, 255, 0.03)",
        }}
      >
        {isExpanded && (
          <div className="form-grid" style={GRID}>
            {/* Phase name */}
            <div className="field">
              <label htmlFor={`phase-name-${phase.position}`}>
                {t("phases.name")}
              </label>
              <input
                id={`phase-name-${phase.position}`}
                type="text"
                disabled={disabled}
                value={phase.name || ""}
                onChange={(e) =>
                  onUpdate({
                    ...phase,
                    name: e.target.value || null,
                  })
                }
                placeholder={t("phases.namePlaceholder", { position: phase.position })}
              />
            </div>

            {/* Format select */}
            <div className="field">
              <label htmlFor={fieldId("format")}>{t("phases.format")}</label>
              <select
                id={fieldId("format")}
                {...invalidAttrs("format")}
                disabled={disabled}
                value={phase.format}
                onChange={(e) =>
                  onUpdate(switchPhase(phase, e.target.value as PhaseFormat))
                }
              >
                {(["SINGLE", "DOUBLE", "SWISS", "SURVIVAL", "GROUPS"] as const).map((value) => (
                  // Des poules ne sacrent personne : jamais en dernière phase.
                  <option key={value} value={value} disabled={value === "GROUPS" && isLast && phase.format !== "GROUPS"}>
                    {phaseFormatText(text, value)}
                  </option>
                ))}
              </select>
              {errorText("format")}
            </div>

            {/* Qualifier mode and value (hidden on last phase) */}
            {phase.format === "GROUPS" && <GroupFields {...phaseFields} />}

            {!isLast && phase.format !== "GROUPS" && (
              <>
                <div className="field">
                  <label htmlFor={`phase-mode-${phase.position}`}>
                    {t("phases.mode")}
                  </label>
                  <select
                    id={`phase-mode-${phase.position}`}
                    disabled={disabled}
                    value={phase.qualifierMode}
                    onChange={(e) =>
                      onUpdate({
                        ...phase,
                        qualifierMode: e.target.value as "COUNT" | "PERCENT",
                      })
                    }
                  >
                    <option value="COUNT">{t("phases.modes.COUNT")}</option>
                    <option value="PERCENT">{t("phases.modes.PERCENT")}</option>
                  </select>
                </div>

                <div className="field">
                  <label htmlFor={fieldId("qualifierValue")}>
                    {t(`phases.qualifierValue.${phase.qualifierMode}`)}
                  </label>
                  <NumberInput
                    id={fieldId("qualifierValue")}
                    {...invalidAttrs("qualifierValue")}
                    min={1}
                    max={phase.qualifierMode === "COUNT" ? maxTeams : 99}
                    disabled={disabled}
                    value={phase.qualifierValue}
                    onValueChange={(next) =>
                      onUpdate({
                        ...phase,
                        qualifierValue: next,
                      })
                    }
                  />
                  {errorText("qualifierValue")}
                </div>
              </>
            )}

            <PhaseFormatFields {...phaseFields} />

            {/* Swiss rounds */}
            {phase.format === "SWISS" && (
              <div className="field">
                <label htmlFor={fieldId("swissTotalRounds")}>
                  {t("phases.swissRounds")}
                </label>
                <input
                  id={fieldId("swissTotalRounds")}
                  {...invalidAttrs("swissTotalRounds", helpId("swissTotalRounds"))}
                  type="number"
                  min={1}
                  max={20}
                  disabled={disabled}
                  // `??` et non `||` : un 0 saisi doit rester visible — c'est la
                  // valeur que le refus désigne, un champ vidé l'aurait tue.
                  value={phase.swissTotalRounds ?? ""}
                  onChange={(e) =>
                    onUpdate({
                      ...phase,
                      swissTotalRounds: e.target.value ? Number(e.target.value) : null,
                    })
                  }
                  placeholder={t("phases.auto")}
                />
                {errorText("swissTotalRounds")}
                <p id={helpId("swissTotalRounds")} style={HINT}>
                  {t("phases.autoHint")}
                </p>
              </div>
            )}

            {/* Survival cadence */}
            {phase.format === "SURVIVAL" && (
              <>
                <div className="field">
                  <label htmlFor={fieldId("survivalRoundsBeforeFirstCut")}>
                    {t("settings.survivalFirstCut")}
                  </label>
                  <NumberInput
                    id={fieldId("survivalRoundsBeforeFirstCut")}
                    {...invalidAttrs("survivalRoundsBeforeFirstCut", helpId("survivalRoundsBeforeFirstCut"))}
                    min={1}
                    max={50}
                    disabled={disabled}
                    // `??` et non `||` : un 0 saisi s'affichait « 3 », si bien que
                    // le champ désigné par le refus montrait une valeur valide.
                    value={phase.survivalRoundsBeforeFirstCut ?? 3}
                    onValueChange={(next) =>
                      onUpdate({
                        ...phase,
                        survivalRoundsBeforeFirstCut: next,
                      })
                    }
                  />
                  {errorText("survivalRoundsBeforeFirstCut")}
                  <p id={helpId("survivalRoundsBeforeFirstCut")} style={HINT}>
                    {t("settings.survivalFirstCutHint")}
                  </p>
                </div>

                <div className="field">
                  <label htmlFor={fieldId("survivalRoundsPerCut")}>
                    {t("settings.survivalRounds")}
                  </label>
                  <NumberInput
                    id={fieldId("survivalRoundsPerCut")}
                    {...invalidAttrs("survivalRoundsPerCut", helpId("survivalRoundsPerCut"))}
                    min={1}
                    max={50}
                    disabled={disabled}
                    value={phase.survivalRoundsPerCut ?? 3}
                    onValueChange={(next) =>
                      onUpdate({
                        ...phase,
                        survivalRoundsPerCut: next,
                      })
                    }
                  />
                  {errorText("survivalRoundsPerCut")}
                  <p id={helpId("survivalRoundsPerCut")} style={HINT}>
                    {t("settings.survivalRoundsHint")}
                  </p>
                </div>
              </>
            )}

            {/* Third place (single elimination, not last phase) */}
            {phase.format === "SINGLE" && !isLast && (
              <div className="field" style={FULL_WIDTH}>
                <label
                  htmlFor={`phase-third-${phase.position}`}
                  style={{ marginBottom: 6 }}
                >
                  {t("settings.options")}
                </label>
                <div // NOSONAR S1082 — raccourci souris ; le clavier passe par la case native qu'elle contient
                  className="checkbox-card"
                  // Même carte, même verrou que `FormatSettings` : le survol
                  // perd son halo dès que la case est `disabled`, sans qu'aucun
                  // attribut n'ait à le redire.
                  onClick={
                    disabled
                      ? undefined
                      : () =>
                          onUpdate({
                            ...phase,
                            hasThirdPlaceMatch: !phase.hasThirdPlaceMatch,
                          })
                  }
                  style={{
                    display: "flex",
                    alignItems: "flex-start",
                    gap: 12,
                    padding: "14px 16px",
                    // Même chrome que la carte jumelle du formulaire, par la
                    // même fonction : le verrou se lit sur le cadre, pas
                    // seulement sur le texte.
                    ...checkboxCardChrome(phase.hasThirdPlaceMatch, disabled),
                    borderRadius: 10,
                    cursor: commandAvailability(!disabled).cursor,
                    transition: "border-color 0.2s ease, background-color 0.2s ease",
                  }}
                >
                  <input
                    id={`phase-third-${phase.position}`}
                    type="checkbox"
                    disabled={disabled}
                    checked={phase.hasThirdPlaceMatch}
                    onChange={(e) =>
                      onUpdate({
                        ...phase,
                        hasThirdPlaceMatch: e.target.checked,
                      })
                    }
                    // Taille, teinte et curseur viennent de `globals.css` :
                    // les redire en ligne reprendrait la main sur la règle.
                    style={{ marginTop: 2 }}
                  />
                  <div style={{ flex: 1 }}>
                    <label
                      htmlFor={`phase-third-${phase.position}`}
                      style={{
                        display: "block",
                        margin: "0 0 4px",
                        userSelect: "none",
                        fontSize: 14,
                        fontWeight: 500,
                        // Ternir en **couleurs** et non en `opacity` : celle-ci
                        // se multiplierait avec la bordure de la case, seule à
                        // la dessiner. Même traitement que `FormatSettings`.
                        ...commandAvailability(!disabled),
                      }}
                    >
                      {t("settings.thirdPlace")}
                    </label>
                    <p style={{ ...HINT, margin: 0, ...(disabled ? { color: "var(--ink-dim)" } : {}) }}>
                      {t("settings.thirdPlaceHint")}
                    </p>
                  </div>
                </div>
              </div>
            )}
          </div>
        )}
      </fieldset>
    </div>
  );
}
