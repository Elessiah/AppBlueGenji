"use client";

import { GROUP_COUNT_BOUNDS, GROUP_QUALIFIERS_BOUNDS } from "@/lib/shared/group-stage";
import { FieldErrorText } from "@/components/ui/field-error-text";
import { InfoHint, InfoHintRow } from "@/components/ui/info-hint";
import { NumberInput } from "@/components/ui/number-input";
import type { fieldAria } from "@/lib/shared/field-errors";
import {
  
  MATCH_FORMAT_BOUNDS,
  matchAllowsDraw,
  matchMaxMaps,
  matchWinsRequired,
  naturalMaxMaps,
  type MatchFormat,
  type MatchFormatType,
} from "@/lib/shared/match-format";
import type { PhaseConfig, PhaseIssueField } from "@/lib/shared/tournament-phases";
import { FULL_WIDTH, HINT } from "../_lib/form-styles";
import { useFormText } from "../_lib/form-text";
import { patchPhaseFormat, phaseFieldId, switchPhaseFormat } from "./phase-form";

/** Ce que la carte de phase prête à ses champs : verrou, refus, écriture. */
type PhaseFieldsProps = Readonly<{
  phase: PhaseConfig;
  isLast: boolean;
  disabled: boolean;
  /** Refus posé sur un réglage de cette phase. */
  errorOf: (field: PhaseIssueField) => string | null;
  invalidAttrs: (field: PhaseIssueField, ...helpIds: string[]) => ReturnType<typeof fieldAria>;
  onUpdate: (phase: PhaseConfig) => void;
}>;

const GROUP_FIELD_BOUNDS = { groupCount: GROUP_COUNT_BOUNDS, groupQualifiers: GROUP_QUALIFIERS_BOUNDS } as const;

/** « Celui du tournoi » / « Celui de la phase » : rien n'est stocké, le réglage du dessus s'applique. */
const INHERIT = "INHERIT";

/** Type et valeur d'un format facultatif — celui de la phase, ou celui de la finale. */
function OptionalFormat({
  phase,
  field,
  disabled,
  errorOf,
  invalidAttrs,
  onChange,
}: Omit<PhaseFieldsProps, "isLast" | "onUpdate"> &
  Readonly<{ field: "matchFormat" | "finalFormat"; onChange: (format: MatchFormat | null) => void }>) {
  const { t } = useFormText();
  const format = phase[field] ?? null;
  const typeId = `${phaseFieldId(phase.position, field)}-type`;
  const valueId = phaseFieldId(phase.position, field);
  const hintId = `${valueId}-hint`;
  return (
    <>
      <div className="field">
        <InfoHintRow>
          <label htmlFor={typeId}>{t(`phases.${field}`)}</label>
          <InfoHint id={hintId} subject={t(`phases.${field}`)}>
            <p>{t(`phases.${field}Hint`)}</p>
          </InfoHint>
        </InfoHintRow>
        <select
          id={typeId}
          disabled={disabled}
          aria-describedby={hintId}
          value={format?.type ?? INHERIT}
          onChange={(e) =>
            onChange(e.target.value === INHERIT ? null : switchPhaseFormat(format, e.target.value as MatchFormatType))
          }
        >
          <option value={INHERIT}>{t(`phases.${field}Inherit`)}</option>
          <option value="BO">{t("form.matchFormats.BO")}</option>
          <option value="FT">{t("form.matchFormats.FT")}</option>
        </select>
      </div>
      {format && (
        <div className="field">
          <label htmlFor={valueId}>{t(`phases.${field}Value.${format.type}`)}</label>
          <NumberInput
            id={valueId}
            {...invalidAttrs(field)}
            min={MATCH_FORMAT_BOUNDS[format.type].min}
            max={MATCH_FORMAT_BOUNDS[format.type].max}
            step={format.type === "BO" ? 2 : 1}
            disabled={disabled}
            value={format.value}
            onValueChange={(value) => onChange(patchPhaseFormat(format, { value }))}
          />
          <FieldErrorText fieldId={valueId} message={errorOf(field)} />
        </div>
      )}
    </>
  );
}

/** Nuls d'une phase de poules, et leur plafond de maps — jamais ailleurs. */
function GroupDraws({
  phase,
  format,
  disabled,
  onChange,
}: Readonly<{
  phase: PhaseConfig;
  format: MatchFormat;
  disabled: boolean;
  onChange: (format: MatchFormat) => void;
}>) {
  const { t } = useFormText();
  const drawsId = `phase-draws-${phase.position}`;
  const maxId = `phase-max-maps-${phase.position}`;
  const natural = naturalMaxMaps(format);
  return (
    <>
      <div className="field" style={FULL_WIDTH}>
        <InfoHintRow>
          <label htmlFor={drawsId} style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <input
              id={drawsId}
              type="checkbox"
              disabled={disabled}
              checked={matchAllowsDraw(format)}
              aria-describedby={`${drawsId}-hint`}
              onChange={(e) => onChange(patchPhaseFormat(format, { drawsAllowed: e.target.checked }))}
            />
            <span>{t("phases.draws")}</span>
          </label>
          <InfoHint id={`${drawsId}-hint`} subject={t("phases.draws")}>
            <p>{t("phases.drawsHint")}</p>
          </InfoHint>
        </InfoHintRow>
      </div>
      {matchAllowsDraw(format) && natural > matchWinsRequired(format) && (
        <div className="field">
          <label htmlFor={maxId}>{t("form.maxMaps")}</label>
          <NumberInput
            id={maxId}
            aria-describedby={`${maxId}-hint`}
            min={matchWinsRequired(format)}
            max={natural}
            disabled={disabled}
            value={matchMaxMaps(format)}
            // Le plafond naturel n'est pas un réglage : il ne se stocke pas.
            onValueChange={(value) => onChange(patchPhaseFormat(format, { maxMaps: value >= natural ? null : value }))}
          />
          <p id={`${maxId}-hint`} style={HINT}>
            {t("phases.maxMapsHint", { max: natural })}
          </p>
        </div>
      )}
    </>
  );
}

/**
 * Format de match propre à une phase, et format de la seule finale sur une
 * dernière phase à élimination (`docs/features/GROUP_STAGE.md` § Formats de
 * match). Sans réglage, rien n'est stocké et le format du tournoi s'applique.
 */
export function PhaseFormatFields(props: PhaseFieldsProps) {
  const { phase, isLast, disabled, onUpdate } = props;
  const hasFinal = isLast && (phase.format === "SINGLE" || phase.format === "DOUBLE");
  const setMatchFormat = (matchFormat: MatchFormat | null) => onUpdate({ ...phase, matchFormat });
  return (
    <>
      <OptionalFormat {...props} field="matchFormat" onChange={setMatchFormat} />
      {phase.format === "GROUPS" && phase.matchFormat && (
        <GroupDraws phase={phase} format={phase.matchFormat} disabled={disabled} onChange={setMatchFormat} />
      )}
      {hasFinal && (
        <OptionalFormat
          {...props}
          field="finalFormat"
          onChange={(finalFormat) => onUpdate({ ...phase, finalFormat })}
        />
      )}
    </>
  );
}

/** Nombre de poules et qualifiées par poule : la cible totale est leur produit. */
export function GroupFields({ phase, disabled, errorOf, invalidAttrs, onUpdate }: PhaseFieldsProps) {
  const { t } = useFormText();
  return (
    <>
      {(["groupCount", "groupQualifiers"] as const).map((field) => {
        const id = phaseFieldId(phase.position, field);
        return (
          <div className="field" key={field}>
            <label htmlFor={id}>{t(`phases.${field}`)}</label>
            <NumberInput
              id={id}
              {...invalidAttrs(field)}
              min={GROUP_FIELD_BOUNDS[field].min}
              max={GROUP_FIELD_BOUNDS[field].max}
              disabled={disabled}
              value={phase[field] ?? GROUP_FIELD_BOUNDS[field].min}
              onValueChange={(next) => onUpdate({ ...phase, [field]: next })}
            />
            <FieldErrorText fieldId={id} message={errorOf(field)} />
          </div>
        );
      })}
    </>
  );
}
