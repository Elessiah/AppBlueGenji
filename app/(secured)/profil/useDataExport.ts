"use client";

import { useCallback, useRef, useState } from "react";
import { FR_PROFILE, lookupCode, type ProfileText } from "./_lib/profile-text";

/** Route de l'export (droit d'accès RGPD). */
export const DATA_EXPORT_URL = "/api/profile/export";

/** Nom du fichier quand l'en-tête n'en propose pas un sûr. */
export const DATA_EXPORT_DEFAULT_FILENAME = "bluegenji-donnees.json";

/**
 * Le nom proposé par `Content-Disposition`, s'il est sûr (lettres, chiffres,
 * tirets, points) ; sinon le nom par défaut — l'en-tête vient du site, mais
 * un nom de fichier n'a rien à porter d'autre.
 */
export function dataExportFilename(contentDisposition: string | null): string {
  const match = /filename="([A-Za-z0-9._-]{1,80})"/.exec(contentDisposition ?? "");
  return match ? match[1] : DATA_EXPORT_DEFAULT_FILENAME;
}

/**
 * Le refus de l'export en phrase : le plafond horaire (`DATA_EXPORT_RULE`,
 * 429) a la sienne, une session partie se dit comme ailleurs sur la page,
 * tout le reste retombe sur l'échec générique — jamais le code brut.
 */
export function dataExportErrorMessage(code: string | null | undefined, text: ProfileText = FR_PROFILE): string {
  if (code === "TOO_MANY_REQUESTS") return text.t("account.exportTooMany");
  return lookupCode(text, "errors.shared", code) ?? text.t("account.exportFailed");
}

async function refusalCode(res: Response): Promise<string | null> {
  try {
    const body = (await res.json()) as { error?: unknown };
    return typeof body.error === "string" ? body.error : null;
  } catch {
    return null;
  }
}

/**
 * Télécharge l'export par `fetch` plutôt que par un lien `download` : un lien
 * enregistrait **le refus** (le JSON `{ "error": … }` d'un 429 ou d'une
 * session expirée) comme s'il s'agissait des données, sans rien dire. Ici un
 * refus devient une notification (`onError`), et seul un 200 produit un
 * fichier.
 */
export function useDataExport(
  onError: (message: string) => void,
  text: ProfileText,
  onSuccess?: (message: string) => void,
) {
  const [exporting, setExporting] = useState(false);
  const busy = useRef(false);

  const start = useCallback(async () => {
    if (busy.current) return;
    busy.current = true;
    setExporting(true);
    try {
      const res = await fetch(DATA_EXPORT_URL, { cache: "no-store", credentials: "same-origin" });
      if (!res.ok) {
        onError(dataExportErrorMessage(await refusalCode(res), text));
        return;
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = dataExportFilename(res.headers.get("content-disposition"));
      document.body.append(link);
      link.click();
      link.remove();
      // Le clic a déjà pris le fichier : l'adresse peut se rendre au tour suivant.
      setTimeout(() => URL.revokeObjectURL(url), 0);
      // Le téléchargement se fait dans le navigateur, hors de la page : la
      // notification est ce que lit un lecteur d'écran.
      onSuccess?.(text.t("account.exportDone"));
    } catch {
      onError(text.t("account.exportFailed"));
    } finally {
      busy.current = false;
      setExporting(false);
    }
  }, [onError, onSuccess, text]);

  return { exporting, start };
}
