"use client";

import { launchPhaseNeedsScheduling } from "@/lib/shared/tournament-phases";
import { useEffect, useState, type ReactNode } from "react";
import { useParams } from "next/navigation";
import { LocaleLink, useLocaleRouter } from "@/components/i18n/locale-navigation";
import { richNodes } from "@/components/i18n/shell-text";
import type { TournamentErrorsText, TournamentFormText } from "@/lib/shared/tournament-actions-text";
import { useToast } from "@/components/ui/toast";
import { can, type PlatformRole } from "@/lib/shared/permissions";
import {
  editableFieldsForWindow,
  type EditLockReason,
  type EditWindow,
  type TournamentField,
} from "@/lib/shared/tournament-edit";
import {
  TournamentForm,
  toApiPayload,
  toFormValues,
  type TournamentApiValues,
  type TournamentFormValues,
} from "../../_components/TournamentForm";
import { editLockNoticeText, editSavedText, saveFieldsAfterPlanning, type PlanningSaveResult } from "../_lib/edit-entry";
import { canToggleLiveTournamentOption } from "@/lib/shared/tournament-state";
import type { TournamentState } from "@/lib/shared/types";
import { mapError, useErrorsText } from "../_lib/error-map";
import { useFormText } from "../../_lib/form-text";
import { CodedError } from "@/lib/shared/field-errors";
import { putToggle, saveSimpleToggle } from "../../_lib/toggle-save";
import { mergeRefusals, settledRefusals, settledValue } from "@/lib/shared/settled-value";

/**
 * Édition d'un tournoi.
 *
 * Le formulaire lui-même vit dans `_components/TournamentForm`, partagé avec
 * la création. Cette page ne garde que ce qui tient à la route : garde de
 * permission, chargement des valeurs et de la fenêtre d'édition, appel réseau.
 */

/**
 * Champs éditables qu'un refus peut nommer (`edit.fields.*`) : leur nom, dans
 * la langue de la page, suit la phrase du refus entre parenthèses.
 */
const LABELED_FIELDS = [
  "name",
  "description",
  "game",
  "format",
  "participantType",
  "maxTeams",
  "startVisibilityAt",
  "registrationOpenAt",
  "registrationCloseAt",
  "startAt",
  "hasThirdPlaceMatch",
  "swissTotalRounds",
  "swissPointsWin",
  "swissPointsDraw",
  "swissPointsLoss",
  "endurancePoints",
  "enduranceWinDelta",
  "enduranceLossDelta",
  "endurancePlayoffSize",
  "enduranceMaxRounds",
  "enduranceEarlyExit",
  "matchFormat",
  "endurancePlayoffFormat",
  "registrationDiscordRequirement",
  "registrationBlizzardRequirement",
  "registrationMinPlayers",
  "launchPhase",
  "randomSeeding",
  "mapPointTarget",
  "phases",
] as const satisfies readonly TournamentField[];

type EditLoadPayload = {
  window: EditWindow;
  values: TournamentApiValues;
  state: TournamentState;
  refereeScheduling: boolean;
  teamVoiceChannels: boolean;
  matchCheckIn: boolean;
};

/** Raison du verrou affichée en tête : aucune, publication, ou tournoi lancé. */
function lockReasonFor(window: EditWindow): EditLockReason {
  if (window === "FULL") return null;
  return window === "LOCKED" ? "STARTED" : "VISIBLE";
}

/** Refus d'une route d'édition, le champ en cause nommé entre parenthèses. */
function refusalText(
  text: TournamentFormText,
  errors: TournamentErrorsText,
  code: string,
  field: string | undefined,
): string {
  const message = mapError(code, errors);
  const labeled = LABELED_FIELDS.find((candidate) => candidate === field);
  if (!labeled) return message;
  return text.t("edit.fieldRefusal", { message, field: text.t(`edit.fields.${labeled}`) });
}

/** Corps de `PATCH /edit` : les seuls champs que la fenêtre laisse modifier. */
function editBody(
  values: TournamentFormValues,
  editableFields: ReadonlySet<TournamentField>,
): Record<string, unknown> {
  const payload = toApiPayload(values);
  const body: Record<string, unknown> = {};
  for (const field of editableFields) {
    if (field === "matchFormat") {
      // `toApiPayload` aplatit le format de match en quatre clés
      // (type, nombre de manches, plafond de maps, égalités) alors que
      // la route d'édition n'en connaît qu'une, `matchFormat` : on les
      // recompose ici plutôt que de recopier `payload.matchFormat`,
      // qui n'existe pas.
      body.matchFormat =
        payload.matchFormatType === null
          ? null
          : {
              type: payload.matchFormatType,
              value: payload.matchFormatValue,
              maxMaps: payload.matchFormatMaxMaps,
              drawsAllowed: payload.matchFormatDraws,
            };
      continue;
    }
    if (field === "endurancePlayoffFormat") {
      // Même recomposition, pour le format de l'arbre final du Tournoi
      // annuel. `null` = l'arbre reprend celui du tournoi.
      body.endurancePlayoffFormat =
        payload.endurancePlayoffFormatType === null
          ? null
          : {
              type: payload.endurancePlayoffFormatType,
              value: payload.endurancePlayoffFormatValue,
            };
      continue;
    }
    body[field] = payload[field];
  }
  return body;
}

/** Vrai quand les champs seraient refusés tant que la planification n'est pas allumée en base. */
function planningGoesFirst(
  values: Pick<TournamentFormValues, "format" | "phases" | "launchPhase" | "refereeScheduling">,
  storedRefereeScheduling: boolean,
): boolean {
  return (
    values.format === "MULTI" &&
    values.refereeScheduling &&
    launchPhaseNeedsScheduling(values.phases, {
      launchPhase: values.launchPhase,
      refereeScheduling: storedRefereeScheduling,
    })
  );
}

/**
 * Les trois bascules, envoyées **l'une après l'autre** (elles verrouillent
 * toutes la même ligne de tournoi : en parallèle, l'une perdrait le verrou) ;
 * `null` pour chacune quand la fenêtre est fermée.
 */
async function saveToggles(
  tournamentId: number,
  editable: boolean,
  values: Pick<TournamentFormValues, "refereeScheduling" | "teamVoiceChannels" | "matchCheckIn">,
  text: TournamentFormText,
  /** Planification déjà enregistrée, avant les champs : elle ne repart pas. */
  savedPlanning: PromiseSettledResult<PlanningSaveResult> | null,
): Promise<
  [
    PromiseSettledResult<PlanningSaveResult> | null,
    PromiseSettledResult<boolean> | null,
    PromiseSettledResult<boolean> | null,
  ]
> {
  if (!editable) return [null, null, null];
  const [planning] = savedPlanning
    ? [savedPlanning]
    : await Promise.allSettled([saveRefereeScheduling(tournamentId, values.refereeScheduling, text)]);
  const [voice] = await Promise.allSettled([saveSimpleToggle(tournamentId, "voice", values.teamVoiceChannels, text)]);
  const [checkIn] = await Promise.allSettled([saveSimpleToggle(tournamentId, "checkIn", values.matchCheckIn, text)]);
  return [planning, voice, checkIn];
}

/** Envoie les champs de la fenêtre d'édition ; un refus nomme le champ en cause. */
async function saveEditableFields(
  tournamentId: number,
  body: Record<string, unknown>,
  text: TournamentFormText,
  errors: TournamentErrorsText,
): Promise<void> {
  const response = await fetch(`/api/tournaments/${tournamentId}/edit`, {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  if (response.ok) return;
  const result = (await response.json().catch(() => ({}))) as { error?: string; field?: string };
  const code = result.error ?? "TOURNAMENT_UPDATE_FAILED";
  throw new CodedError(code, refusalText(text, errors, code, result.field));
}

async function saveRefereeScheduling(
  tournamentId: number,
  enabled: boolean,
  text: TournamentFormText,
): Promise<PlanningSaveResult> {
  const result = await putToggle(tournamentId, "planning", enabled, text);
  return { changed: result.changed === true, movedToPlanning: result.movedToPlanning ?? 0 };
}

export default function EditTournamentPage() {
  const params = useParams<{ id: string }>();
  const router = useLocaleRouter();
  const { showError, showSuccess } = useToast();
  const text = useFormText();
  const { t } = text;
  const errorsText = useErrorsText();
  const hl = (children: ReadonlyArray<ReactNode>) => <span className="text-gradient">{richNodes(children)}</span>;
  const tournamentId = Number(params.id);

  const [loaded, setLoaded] = useState<{
    window: EditWindow;
    values: TournamentFormValues;
    startVisibilityAt: string;
    state: TournamentState;
    refereeScheduling: boolean;
  } | null>(null);

  useEffect(() => {
    let cancelled = false;

    const load = async () => {
      // Une coupure réseau rejette ici et file vers « Erreur réseau » plus bas,
      // au lieu de se faire passer pour un refus de droits.
      const meResponse = await fetch("/api/auth/me", { cache: "no-store" });
      const me = meResponse.ok
        ? ((await meResponse.json().catch(() => null)) as { user?: { isAdmin?: boolean; roles?: PlatformRole[] } } | null)
        : null;
      if (cancelled) return;
      // 429 : plafond de lecture atteint, pas un refus de droits ; le contrôle
      // de la garde ci-dessous est de confort, `/edit` refuse côté serveur.
      if (meResponse.status !== 429 && !can(me?.user, "tournaments")) {
        showError(t("edit.forbidden"));
        router.replace("/tournois");
        return;
      }

      const response = await fetch(`/api/tournaments/${tournamentId}/edit`, { cache: "no-store" });
      const payload = (await response.json().catch(() => ({}))) as
        | EditLoadPayload
        | { error?: string; field?: string };
      if (cancelled) return;
      if (!response.ok) {
        const errorPayload = payload as { error?: string; field?: string };
        showError(refusalText(text, errorsText, errorPayload.error ?? "TOURNAMENT_NOT_FOUND", errorPayload.field));
        router.replace("/tournois");
        return;
      }

      // Les valeurs serveur arrivent en ISO ; le formulaire attend des dates
      // locales `datetime-local`.
      const successPayload = payload as EditLoadPayload;
      setLoaded({
        window: successPayload.window,
        values: {
          ...toFormValues(successPayload.values),
          refereeScheduling: successPayload.refereeScheduling,
          teamVoiceChannels: successPayload.teamVoiceChannels,
          matchCheckIn: successPayload.matchCheckIn,
        },
        startVisibilityAt: successPayload.values.startVisibilityAt,
        state: successPayload.state,
        refereeScheduling: successPayload.refereeScheduling,
      });
    };
    // Une coupure réseau pendant le chargement laissait la page sur
    // « Chargement du tournoi... » sans rien dire : même sortie que les
    // autres échecs de chargement, message réseau en plus.
    load().catch(() => {
      if (cancelled) return;
      showError(t("edit.network"));
      router.replace("/tournois");
    });

    return () => {
      cancelled = true;
    };
  }, [tournamentId, router, showError, t, text, errorsText]);

  if (!loaded) {
    return (
      <section className="fade-in container">
        <p style={{ color: "var(--ink-mute)" }}>{t("edit.loading")}</p>
      </section>
    );
  }

  // Plus rien ne se règle sur un tournoi terminé, planification comprise. Le
  // bouton « Modifier » n'y apparaît pas, mais l'URL reste atteignable à la
  // main : on explique plutôt que de rendre un formulaire entièrement grisé.
  const planningEditable = canToggleLiveTournamentOption(loaded.state);
  if (loaded.window === "LOCKED" && !planningEditable) {
    return (
      <section className="fade-in container">
        <LocaleLink href={`/tournois/${tournamentId}`} style={{ fontSize: 13, color: "var(--ink-mute)" }}>
          {t("edit.back")}
        </LocaleLink>
        <p style={{ color: "var(--amber)", marginTop: 16 }}>{t("edit.finished")}</p>
      </section>
    );
  }

  const editableFields: ReadonlySet<TournamentField> = editableFieldsForWindow(loaded.window);
  // Tournoi lancé : la fenêtre est fermée, seule la planification reste —
  // le formulaire est rendu entier mais grisé, sauf cette case.
  const notice = editLockNoticeText(text, lockReasonFor(loaded.window), loaded.startVisibilityAt);
  const explanationId = notice ? "tournament-lock-notice" : undefined;

  return (
    <section className="fade-in container">
      <div style={{ marginBottom: 28 }}>
        <LocaleLink href={`/tournois/${tournamentId}`} style={{ fontSize: 13, color: "var(--ink-mute)" }}>
          {t("edit.back")}
        </LocaleLink>
        <h1 className="display" style={{ fontSize: "clamp(30px, 6vw, 48px)", margin: "12px 0 8px" }}>
          {richNodes(text.rich("edit.title", {}, { hl }))}
        </h1>
        {notice && <p id={explanationId} style={{ color: "var(--amber)", margin: 0, fontSize: 14 }}>{notice}</p>}
      </div>

      <TournamentForm
        mode="edit"
        initialValues={loaded.values}
        editableFields={editableFields}
        submitLabel={t("edit.submit")}
        explanationId={explanationId}
        togglesEditable={planningEditable}
        tournamentState={loaded.state}
        onSubmit={async (values) => {
          const body = editBody(values, editableFields);

          // Fenêtre fermée (tournoi lancé) : aucun champ à envoyer, la route
          // d'édition refuserait — seule la planification part.
          const fieldsSent = Object.keys(body).length > 0;

          // Des poules avec phase de lancement exigent la planification par
          // l'arbitrage : allumée dans le même envoi, elle part **avant** les
          // champs, que la route refuserait sinon (`GROUP_STAGE.md`).
          const planningFirst = planningEditable && planningGoesFirst(values, loaded.refereeScheduling);
          const [savedPlanning] = fieldsSent && planningFirst
            ? await Promise.allSettled([saveRefereeScheduling(tournamentId, true, text)])
            : [null];
          await saveFieldsAfterPlanning(
            savedPlanning,
            async () => {
              if (fieldsSent) await saveEditableFields(tournamentId, body, text, errorsText);
            },
            (planning) => showSuccess(editSavedText(text, false, planning, true)),
          );

          // La planification a sa route : bascule tenue sous verrou du
          // tournoi, qui défait les lancements à défaire — et après l'édition,
          // qu'un refus n'emporte pas. Envoyée **à chaque** enregistrement, et
          // pas seulement quand la case diffère de la lecture d'ouverture :
          // celle-ci a pu être changée depuis la fiche entre-temps, et
          // l'enregistrement doit écrire ce que le formulaire montre. La route
          // est idempotente (rien n'est réécrit ni annoncé sans changement).
          // Salons vocaux d'équipe : même régime que la planification — route
          // dédiée, envoyée à chaque enregistrement, idempotente. Les deux
          // bascules partent l'une sans l'autre : un refus de la planification
          // n'empêche pas d'enregistrer les salons (et inversement) ; ce qui a
          // réussi est confirmé, chaque refus est dit ensuite. Check-in des
          // matchs : même régime, troisième bascule.
          const [planningResult, voiceResult, checkInResult] = await saveToggles(
            tournamentId,
            planningEditable,
            values,
            text,
            savedPlanning,
          );
          const planning = settledValue(planningResult, null);
          const voiceChanged = settledValue(voiceResult, false);
          const checkInChanged = settledValue(checkInResult, false);
          const refusals = settledRefusals(planningResult, voiceResult, checkInResult);
          const savedText = editSavedText(
            text,
            fieldsSent || voiceChanged || checkInChanged,
            planning,
            values.refereeScheduling,
          );

          // Un refus ne cache ni ce qui a été enregistré à côté, ni l'autre refus.
          if (refusals.length > 0) {
            if (savedText !== text.t("edit.savedNone")) showSuccess(savedText);
            throw mergeRefusals(refusals);
          }
          showSuccess(savedText);
          router.push(`/tournois/${tournamentId}`);
          router.refresh();
        }}
      />
    </section>
  );
}
