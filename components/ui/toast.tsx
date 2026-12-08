"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  countdownRemaining,
  isCountdownHeld,
  pauseCountdown,
  resumeCountdown,
  startCountdown,
  type Countdown,
  type CountdownOverride,
} from "@/lib/shared/pausable-countdown";
import { useShellText } from "@/components/i18n/shell-text";
import styles from "./toast.module.css";

/** `info` : notice neutre (ni réussite ni échec), bleue, annoncée poliment. */
type ToastType = "error" | "success" | "info";

/**
 * `lang` : langue du message quand elle diffère de la page (un texte resté en
 * français sur une page anglaise — WCAG 3.1.2). Absent, rien n'est ajouté.
 */
export interface ToastOptions {
  lang?: string;
  /**
   * N'ajoute rien si la même notification (même texte, même type) est déjà
   * affichée : un geste répété en rafale (sélection pleine d'un graphique) ne
   * doit pas empiler le même message, ni le faire relire par un lecteur d'écran.
   */
  once?: boolean;
  /**
   * Durée d'affichage (par défaut `TOAST_DURATION_MS`) : un message long,
   * qu'un rechargement de page suit, doit rester le temps d'être lu.
   */
  durationMs?: number;
}

interface Toast {
  id: number;
  message: string;
  type: ToastType;
  lang?: string;
  durationMs?: number;
}

interface ToastContextValue {
  showError: (message: string, options?: ToastOptions) => void;
  showSuccess: (message: string, options?: ToastOptions) => void;
  showInfo: (message: string, options?: ToastOptions) => void;
}

/**
 * Pile après l'ajout d'une notification ; avec `once`, la pile reste telle
 * quelle si le même texte, du même type et dans la même langue, y est déjà.
 */
export function withToast<T extends { message: string; type: ToastType; lang?: string }>(
  prev: T[],
  toast: T,
  once: boolean,
): T[] {
  // La langue en fait partie : le même texte dans une autre langue n'est pas le même message.
  if (once && prev.some((shown) => shown.message === toast.message && shown.type === toast.type && shown.lang === toast.lang)) {
    return prev;
  }
  return [...prev, toast];
}

/** Durée d'affichage d'une notification, décompte suspendu exclu. */
export const TOAST_DURATION_MS = 5000;

/**
 * Durée d'une notification **longue** (plusieurs phrases, une marche à suivre) :
 * cinq secondes ne suffisent pas à la lire, WCAG 2.2.1.
 */
export const LONG_TOAST_DURATION_MS = 15_000;

const ToastContext = createContext<ToastContextValue | null>(null);

/**
 * Notifications du site, en bas à gauche.
 *
 * Deux publics, deux chemins. À l'œil, la pile visible : chaque notification
 * porte un bouton **pause** et un bouton **fermer**, et son décompte se
 * suspend aussi au survol et au focus (WCAG 2.2.1) — un message qui part avant
 * d'être lu n'a rien dit. À l'oreille, deux zones d'annonce **permanentes** et
 * invisibles (`role="status"` pour les réussites et les notices neutres,
 * `role="alert"` pour les erreurs) : un lecteur d'écran n'annonce de façon fiable que ce qui change
 * *dans* une zone déjà présente, jamais une zone qui vient d'apparaître — d'où
 * des zones montées une fois, que chaque notification remplit d'une ligne.
 */
export function ToastProvider({ children }: Readonly<{ children: ReactNode }>) {
  const { t } = useShellText();
  const [toasts, setToasts] = useState<Toast[]>([]);
  const nextId = useRef(0);

  const add = useCallback((message: string, type: ToastType, options?: ToastOptions) => {
    const id = ++nextId.current;
    setToasts((prev) => withToast(prev, { id, message, type, lang: options?.lang, durationMs: options?.durationMs }, options?.once === true));
  }, []);

  const dismiss = useCallback((id: number) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const showError = useCallback((message: string, options?: ToastOptions) => add(message, "error", options), [add]);
  const showSuccess = useCallback((message: string, options?: ToastOptions) => add(message, "success", options), [add]);
  const showInfo = useCallback((message: string, options?: ToastOptions) => add(message, "info", options), [add]);
  // Valeur stable : un objet neuf à chaque rendu du fournisseur — donc à chaque
  // notification ajoutée *et* retirée — re-rendait tous les consommateurs de
  // `useToast`, fiche d'un tournoi et tout son plateau compris.
  const value = useMemo(() => ({ showError, showSuccess, showInfo }), [showError, showSuccess, showInfo]);

  return (
    <ToastContext.Provider value={value}>
      {children}
      <div /* NOSONAR S6819 — région live d'état, pas le résultat d'un formulaire */ className="sr-only" role="status" aria-live="polite">
        {toasts
          .filter((toast) => toast.type !== "error")
          .map((toast) => (
            <p key={toast.id} lang={toast.lang}>
              {toast.message}
            </p>
          ))}
      </div>
      <div className="sr-only" role="alert" aria-live="assertive">
        {toasts
          .filter((toast) => toast.type === "error")
          .map((toast) => (
            <p key={toast.id} lang={toast.lang}>
              {toast.message}
            </p>
          ))}
      </div>
      {toasts.length > 0 && (
        <section className={styles.stack} aria-label={t("toast.regionLabel")}>
          {toasts.map((toast) => (
            <ToastItem key={toast.id} toast={toast} onDismiss={dismiss} />
          ))}
        </section>
      )}
    </ToastContext.Provider>
  );
}

/**
 * Le focus vient-il du clavier ? `:focus-visible` le dit, mais un navigateur
 * qui ne connaît pas la pseudo-classe (Safari avant 15.4) fait **lever**
 * `matches` là où une feuille de style ignorerait simplement la règle. On
 * répond alors non : le décompte se suspend encore au survol et au bouton.
 */
function isKeyboardFocus(element: Element): boolean {
  try {
    return element.matches(":focus-visible");
  } catch {
    return false;
  }
}

/** Préfixe lu au lecteur d'écran devant le message, par sorte de notification. */
const TOAST_PREFIX_KEY = {
  error: "toast.errorPrefix",
  success: "toast.successPrefix",
  info: "toast.infoPrefix",
} as const satisfies Record<ToastType, string>;

/**
 * Une notification. Le décompte se suspend au survol et au focus clavier, et
 * le bouton pause pose un choix explicite qui prime sur les deux
 * (`isCountdownHeld`) : « Pause » le tient arrêté jusqu'au clic suivant,
 * « Reprendre » le relance même sous le pointeur qui vient de cliquer. Ce
 * « Reprendre » s'efface au prochain survol ou focus, qui suspendent de
 * nouveau. Le focus ne compte que s'il est visible (clavier) : un clic de
 * souris laisse le focus sur le bouton cliqué, et le décompte ne reprendrait
 * jamais. La barre de progression lit le même état par `data-paused`.
 */
export function ToastItem({ toast, onDismiss }: Readonly<{ toast: Toast; onDismiss: (id: number) => void }>) {
  const { t } = useShellText();
  const duration = toast.durationMs ?? TOAST_DURATION_MS;
  const [override, setOverride] = useState<CountdownOverride>(null);
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const countdown = useRef<Countdown | null>(null);
  const paused = isCountdownHeld(override, hovered, focused);
  const manualPause = override === "PAUSED";
  // Un nouveau survol ou focus rend la main à la règle ordinaire.
  const releaseResume = () => setOverride((value) => (value === "RUNNING" ? null : value));
  const rootRef = useRef<HTMLDivElement>(null);
  // L'élément qui avait le focus avant qu'il n'entre dans la notification.
  const returnFocus = useRef<HTMLElement | null>(null);

  // Une notification qui part avec le focus le rend à l'endroit d'où il
  // venait : démonté, le bouton cliqué laisserait le clavier sur `<body>`,
  // et la tabulation suivante repartirait du haut de la page.
  const dismissSelf = useCallback(() => {
    const active = document.activeElement;
    const hadFocus = active !== null && rootRef.current?.contains(active) === true;
    const target = returnFocus.current;
    onDismiss(toast.id);
    if (hadFocus && target?.isConnected) target.focus();
  }, [onDismiss, toast.id]);

  useEffect(() => {
    const now = Date.now();
    countdown.current ??= startCountdown(duration, now);
    if (paused) {
      countdown.current = pauseCountdown(countdown.current, now);
      return;
    }
    countdown.current = resumeCountdown(countdown.current, now);
    const timer = window.setTimeout(dismissSelf, countdownRemaining(countdown.current, now));
    return () => window.clearTimeout(timer);
  }, [paused, dismissSelf, duration]);

  const prefix = t(TOAST_PREFIX_KEY[toast.type]);

  return (
    <div
      ref={rootRef}
      className={styles.toast}
      data-type={toast.type}
      data-paused={paused ? "true" : undefined}
      // Le survol ne vaut que pour une souris : sur écran tactile, un tap émule
      // l'entrée du pointeur sans jamais sa sortie, et la notification ne
      // partirait plus.
      onPointerEnter={(event) => {
        if (event.pointerType !== "mouse") return;
        releaseResume();
        setHovered(true);
      }}
      onPointerLeave={(event) => {
        if (event.pointerType === "mouse") setHovered(false);
      }}
      onFocus={(event) => {
        const from = event.relatedTarget;
        if (from instanceof HTMLElement && !event.currentTarget.contains(from)) returnFocus.current = from;
        if (!isKeyboardFocus(event.target)) return;
        releaseResume();
        setFocused(true);
      }}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setFocused(false);
      }}
    >
      <p className={styles.message}>
        <span className="sr-only">{`${prefix} `}</span>
        {toast.lang ? <span lang={toast.lang}>{toast.message}</span> : toast.message}
      </p>
      <div className={styles.actions}>
        <button
          type="button"
          className={styles.action}
          aria-label={manualPause ? t("toast.resume") : t("toast.pause")}
          title={manualPause ? t("toast.resumeTitle") : t("toast.pauseTitle")}
          onClick={() => setOverride(manualPause ? "RUNNING" : "PAUSED")}
        >
          <span aria-hidden="true">{manualPause ? "▶" : "❚❚"}</span>
        </button>
        <button
          type="button"
          className={styles.action}
          aria-label={t("toast.close")}
          title={t("toast.closeTitle")}
          onClick={dismissSelf}
        >
          <span aria-hidden="true">×</span>
        </button>
      </div>
      <span
        className={styles.progress}
        aria-hidden="true"
        style={{ animationDuration: `${duration}ms` }}
      />
    </div>
  );
}

export function useToast() {
  const ctx = useContext(ToastContext);
  if (!ctx) throw new Error("useToast doit être utilisé dans ToastProvider");
  return ctx;
}

/**
 * `useToast` pour un composant aussi rendu hors du `ToastProvider` racine
 * (pieds de page rendus seuls en test, pages d'erreur) : `null` plutôt qu'une
 * exception.
 */
export function useOptionalToast() {
  return useContext(ToastContext);
}

/**
 * Fournit les notifications à un sous-arbre rendu **hors** de la mise en page
 * racine, et laisse celles de la page quand elles existent. Next rend parfois
 * la page d'introuvable sans la mise en page (réponse à une requête d'action
 * inconnue : `Next-Action` forgé par un scanner) : un composant du pied de page
 * appelait alors `useToast()` sans fournisseur et levait l'erreur au journal.
 * `useToast` reste strict — un oubli réel de fournisseur doit toujours se voir.
 */
export function EnsureToastProvider({ children }: Readonly<{ children: ReactNode }>) {
  const existing = useOptionalToast();
  return existing ? <>{children}</> : <ToastProvider>{children}</ToastProvider>;
}
