"use client";

import { useContext, useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ScrollArea } from "@/components/cyber/ScrollArea";
import { useToast } from "@/components/ui/toast";
import { useBackdropDismiss } from "@/lib/shared/hooks/useBackdropDismiss";
import { useDialogBehavior } from "@/lib/shared/hooks/useDialogBehavior";
import { useClientPower } from "@/lib/shared/hooks/useClientPower";
import {
  MATCH_LAUNCH_REFRESH_EVENT,
  casterContactsPending,
  refereeContactsPending,
  type MatchLaunchInfo,
} from "@/lib/shared/match-launch";
import type { BracketMatch } from "@/lib/shared/types";
import { CasterCards, RefereeCard, SideCard } from "./LaunchContactCards";
import { SharedMatchContactsContext } from "./shared-match-contacts";
import { useLaunchText, type LaunchText } from "./launch-text";
import launchStyles from "./MatchLaunchCenter.module.css";
import styles from "./MatchContactsDialog.module.css";

/** Refus de `GET /api/matches/[id]/contacts`, dans la langue de la page. */
export function contactsErrorText(text: LaunchText, code: string | null | undefined): string {
  if (code === "MATCH_CONTACTS_UNAVAILABLE") return text.t("contacts.unavailable");
  return text.t("contacts.failed");
}

/** Lecture des contacts d'un match : en cours, lue, ou en échec (notifié). */
export type MatchContactsState = { kind: "loading" } | { kind: "ready"; launch: MatchLaunchInfo } | { kind: "failed" };

/**
 * Attente la plus longue avant l'unique relecture d'un refus
 * `MATCH_CONTACTS_UNAVAILABLE` : au-delà, l'écart d'horloge n'explique plus le
 * refus.
 */
export const CONTACTS_RETRY_MAX_WAIT_MS = 30_000;

/**
 * Marge sur l'en-tête `Date` : tronqué à la seconde, et posé après que le
 * serveur a décidé de la phase — un départ à la seconde même de l'en-tête peut
 * encore être à venir pour lui.
 */
const HEADER_SLACK_MS = 2_000;

/** Attente jusqu'au départ à l'heure du serveur, plus une seconde (au moins une seconde). */
function untilServerStart(start: number, server: number): number {
  return Math.max(start - server + 1_000, 1_000);
}

/**
 * Attente avant de relire un refus « indisponible », `null` sans relecture.
 * La carte décide du bouton à l'horloge du navigateur, le serveur à la sienne :
 * un caster dont l'horloge avance voit « Contacts » à l'heure du départ, avant
 * que le serveur ne tienne le match pour parti. Relu seulement quand l'heure du
 * serveur (en-tête `Date` du refus) précède le départ d'au plus
 * `CONTACTS_RETRY_MAX_WAIT_MS` ; un match sans heure, déjà lancé (`startAt`
 * `null`) ou dont le départ est passé au serveur depuis plus de
 * `HEADER_SLACK_MS` garde son refus.
 */
export function contactsRetryDelay(startAt: string | null, serverDate: string | null): number | null {
  if (startAt === null || serverDate === null) return null;
  const start = Date.parse(startAt);
  const server = Date.parse(serverDate);
  if (!Number.isFinite(start) || !Number.isFinite(server) || start <= server - HEADER_SLACK_MS) return null;
  const delay = untilServerStart(start, server);
  return delay <= CONTACTS_RETRY_MAX_WAIT_MS ? delay : null;
}

/** Relectures supplémentaires d'une relecture qui échoue (réseau, 5xx, 429). */
export const REREAD_RETRIES = 3;

/** Attente entre deux de ces relectures. */
export const REREAD_RETRY_MS = 10_000;

/**
 * Taire un échec de lecture ? Un refus définitif se dit toujours. Un échec
 * passager se tait quand des contacts sont déjà affichés ; sans rien de lu, il
 * se tait à la première lecture (la modale reste en chargement le temps d'une
 * nouvelle tentative), se dit **une** fois à l'échec de cette tentative, puis
 * se tait pour les suivantes. `failuresBefore` : échecs consécutifs avant celui-ci.
 */
export function failureIsSilent(transient: boolean, shown: boolean, failuresBefore: number): boolean {
  return transient && (shown || failuresBefore !== 1);
}

/** Relancer une relecture après `failures` échecs consécutifs ? */
export function shouldRetryReread(failures: number): boolean {
  return failures > 0 && failures <= REREAD_RETRIES;
}

/**
 * Relève de la modale pendant le lancement tant que l'arbitre désigné n'est pas
 * « Prêt » : son « Prêt » ne voyage plus dans l'instantané diffusé (décision 47),
 * il ne se lit que par cette lecture, réservée aux parties du match.
 */
export const REFEREE_READY_REREAD_MS = 10_000;

/**
 * Relever la modale pour suivre le « Prêt » de l'arbitre ? En lancement,
 * arbitre présenté et pas encore prêt — sauf pour l'arbitre lui-même, qui
 * connaît son propre « Prêt » (son geste relit la modale).
 */
export function refereeReadyRereadDue(launch: MatchLaunchInfo | null): boolean {
  return (
    launch !== null &&
    launch.phase === "LOBBY" &&
    launch.referee !== null &&
    !launch.referee.ready &&
    !launch.viewer.isReferee
  );
}

/**
 * Plafond de la relève, heure de lancement d'office connue ou non : une
 * demi-heure de relectures, pas une boucle sans fin.
 */
export const REFEREE_READY_REREAD_MAX = 180;

/**
 * Ce que fait un battement de la relève : `stop` à l'échéance du lancement
 * (`autoLaunchAt` : le match part ou une engagée absente perd par forfait,
 * l'instantané fera relire la modale) ou au plafond de relectures, le premier des deux ; `skip` tant
 * qu'une relecture ratée attend sa reprise (échecs, `Retry-After`) — la chaîne
 * de reprise s'en charge ; `read` sinon. `now` est l'heure **du serveur**
 * (horloge du poste corrigée de son écart, `serverClockSkew`) : `autoLaunchAt`
 * en vient.
 */
export function refereeReadyRereadStep(input: {
  now: number;
  autoLaunchAt: string | null;
  reads: number;
  backingOff: boolean;
}): "stop" | "skip" | "read" {
  const stopAt = input.autoLaunchAt === null ? Number.NaN : Date.parse(input.autoLaunchAt);
  if (input.reads >= REFEREE_READY_REREAD_MAX || (Number.isFinite(stopAt) && input.now >= stopAt)) return "stop";
  if (input.backingOff) return "skip";
  return "read";
}

/**
 * Écart (ms) entre l'heure du serveur (en-tête `Date` d'une lecture) et celle
 * du poste au moment de la recevoir ; 0 sans en-tête lisible. Ajouté à
 * `Date.now()`, il donne l'heure du serveur malgré une horloge locale fausse.
 */
export function serverClockSkew(serverDate: string | null, receivedAt: number): number {
  const server = serverDate === null ? Number.NaN : Date.parse(serverDate);
  return Number.isFinite(server) ? server - receivedAt : 0;
}

/** Plus longue attente que `setTimeout` accepte (≈ 24,8 jours). */
const MAX_TIMER_MS = 2_147_483_647;

/**
 * Attente avant de relire une modale ouverte dont les contacts du caster
 * (ou ceux de l'arbitre, pour un lecteur caster) attendent le départ, `null` sans relecture : jusqu'à l'heure de départ **du
 * serveur** (en-tête `Date` de la réponse), plus une seconde — l'en-tête est
 * tronqué à la seconde, et l'horloge du navigateur peut avancer. Sans caster,
 * sans heure ou départ déjà passé au serveur, rien n'est relu.
 */
export function casterRereadDelay(launch: MatchLaunchInfo, serverDate: string | null): number | null {
  const pending = casterContactsPending(launch) || refereeContactsPending(launch);
  if (!pending || launch.phase !== "SCHEDULED") return null;
  if (launch.startAt === null || serverDate === null) return null;
  const start = Date.parse(launch.startAt);
  const server = Date.parse(serverDate);
  if (!Number.isFinite(start) || !Number.isFinite(server)) return null;
  // `SCHEDULED` dit que le départ était à venir quand le serveur a lu : un
  // en-tête déjà à l'heure (tronqué, posé après) ne fait qu'avancer la relecture.
  return Math.min(untilServerStart(start, server), MAX_TIMER_MS);
}

/**
 * Ce que la modale montre et que la carte reçoit par le flux (écritures) :
 * horaire, lancement, caster, adversaires, hôte, « Prêt ».
 */
export type ContactsCard = Pick<
  BracketMatch,
  | "startAt"
  | "launchedAt"
  | "casters"
  | "team1Id"
  | "team2Id"
  | "hostTeamId"
  | "team1Ready"
  | "team2Ready"
  | "refereeAssigned"
  | "refereeKey"
  | "selfManaged"
>;

const CARD_FIELDS = [
  "startAt",
  "launchedAt",
  "casters",
  "team1Id",
  "team2Id",
  "hostTeamId",
  "team1Ready",
  "team2Ready",
  "refereeAssigned",
  // Empreinte de la désignation : un match confié à un autre arbitre relit la
  // modale (pseudo, BattleTag). Le « Prêt » de l'arbitre n'est plus dans
  // l'instantané (décision 47) : la relève `REFEREE_READY_REREAD_MS` le suit.
  "refereeKey",
  "selfManaged",
] as const satisfies readonly (keyof ContactsCard)[];

/** Empreinte de la carte : change à chaque écriture qui touche la modale. */
export function contactsCardKey(card: ContactsCard | null): string {
  return card === null ? "" : JSON.stringify(CARD_FIELDS.map((field) => card[field]));
}

/**
 * Relire la modale ouverte quand la carte change ? À chaque écriture qui touche
 * ce qu'elle montre — lancement forcé, match reprogrammé ou remis à planifier,
 * caster qui s'inscrit ou se retire, adversaire corrigé, hôte changé, « Prêt » —,
 * une lecture par écriture ; jamais à l'horloge du navigateur, que la relecture
 * à l'heure du serveur couvre. Rien tant que la première lecture n'a pas abouti,
 * ni pour un `launchedAt` posé sur un match que la lecture disait déjà lancé
 * (tournoi sans phase de lancement : l'écriture suit l'heure).
 */
export function rereadOnCardChange(
  previous: ContactsCard | null,
  next: ContactsCard | null,
  launch: MatchLaunchInfo | null,
): boolean {
  if (launch === null || previous === null || next === null) return false;
  return CARD_FIELDS.some((field) => {
    // Par valeur : la liste des casters est un nouveau tableau à chaque instantané.
    if (JSON.stringify(previous[field]) === JSON.stringify(next[field])) return false;
    return field !== "launchedAt" || launch.phase !== "LAUNCHED";
  });
}

/** Attente demandée par un refus de quota (`Retry-After`, en secondes), `null` sans. */
export function parseRetryAfter(header: string | null): number | null {
  if (header === null) return null;
  const seconds = Number(header);
  return Number.isFinite(seconds) && seconds > 0 ? seconds * 1_000 : null;
}

/**
 * Refus définitif d'une relecture (plus partie du match, déconnecté…) : les
 * contacts affichés sont retirés. Tout autre échec (réseau, 5xx, quota) est
 * passager : l'affichage reste et la relecture se retente.
 */
export function isFinalRefusal(code: string | null): boolean {
  return code === "MATCH_CONTACTS_UNAVAILABLE" || code === "UNAUTHORIZED" || code === "INVALID_MATCH_ID";
}

type ContactsRead =
  | { launch: MatchLaunchInfo; serverDate: string | null }
  | { error: string | null; retryAfterMs: number | null };

type ReadOptions = {
  /** Heure de départ d'un match **pas encore lancé** ; `null` sinon. */
  startAt: string | null;
  signal?: AbortSignal;
  wait?: (ms: number, signal?: AbortSignal) => Promise<void>;
};

function abortableWait(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        reject(signal.reason);
      },
      { once: true },
    );
  });
}

/**
 * Lit les contacts d'un match ; un refus « indisponible » à la frontière du
 * départ (`contactsRetryDelay`) est relu **une** fois, tout autre échec est
 * rendu tel quel. `signal` coupe l'attente et la lecture à la fermeture.
 */
export async function readMatchContacts(matchId: number, options: ReadOptions): Promise<ContactsRead> {
  const { startAt, signal, wait = abortableWait } = options;
  for (let attempt = 0; ; attempt += 1) {
    const response = await fetch(`/api/matches/${matchId}/contacts`, { cache: "no-store", signal });
    const payload = (await response.json().catch(() => ({}))) as { launch?: MatchLaunchInfo; error?: string };
    if (response.ok && payload.launch) return { launch: payload.launch, serverDate: response.headers.get("date") };
    const error = payload.error ?? null;
    const delay =
      attempt === 0 && error === "MATCH_CONTACTS_UNAVAILABLE"
        ? contactsRetryDelay(startAt, response.headers.get("date"))
        : null;
    if (delay === null) return { error, retryAfterMs: parseRetryAfter(response.headers.get("retry-after")) };
    await wait(delay, signal);
  }
}

/**
 * Lit les contacts d'un match (`GET /api/matches/[id]/contacts`) et les tient à
 * jour : relus à chaque écriture qui touche ce qu'ils montrent (`card`), à
 * l'heure de départ du serveur quand ceux du caster l'attendent, et retentés
 * sans bruit après un échec passager ; un refus se dit par une notification.
 * Partagée par la modale « Contacts » et la page du match (`enabled` : le
 * lecteur est une partie du match ou un arbitre — rien n'est lu sinon).
 */
export function useMatchContacts(
  matchId: number,
  card: ContactsCard | null,
  enabled = true,
): { state: MatchContactsState; launch: MatchLaunchInfo | null } {
  const text = useLaunchText();
  const { showError } = useToast();
  const [state, setState] = useState<MatchContactsState>({ kind: "loading" });
  const launch = state.kind === "ready" ? state.launch : null;
  const [readKey, setReadKey] = useState(0);
  const [serverDate, setServerDate] = useState<string | null>(null);
  const [rereadFailures, setRereadFailures] = useState(0);
  // Attente demandée par le dernier refus de quota (`Retry-After`), 0 sans.
  const [rereadWait, setRereadWait] = useState(0);
  // Lecture coupée (`enabled` à faux : caster retiré, plateau figé) : ce qui
  // était lu s'efface, nouvelles tentatives comprises. Réactivée, la page
  // attend la nouvelle lecture au lieu de remontrer un instant les anciens
  // contacts. Ajusté pendant le rendu (et non dans un effet) : aucun rendu
  // intermédiaire ne les montre.
  const [readEnabled, setReadEnabled] = useState(enabled);
  if (readEnabled !== enabled) {
    setReadEnabled(enabled);
    if (!enabled) {
      setState({ kind: "loading" });
      setServerDate(null);
      setRereadFailures(0);
      setRereadWait(0);
    }
  }
  const startAt = card?.startAt ?? null;
  const launchedAt = card?.launchedAt ?? null;
  // Empreinte de la carte vue par la dernière lecture réussie : un changement
  // survenu pendant la première lecture compte à son arrivée.
  const cardKey = contactsCardKey(card);
  const previousCard = useRef(card);
  // Nouvelle relecture (départ, carte changée) : ses échecs se
  // comptent de zéro, quels qu'aient été ceux d'une relecture précédente.
  const rereadNow = () => {
    setRereadFailures(0);
    setReadKey((key) => key + 1);
  };
  // Une relecture ratée attend sa reprise (échecs comptés, `Retry-After`) :
  // la relève de l'arbitre ne la double pas. Lu par le minuteur, sans le relancer.
  const backingOffRef = useRef(false);
  useEffect(() => {
    backingOffRef.current = rereadFailures > 0 || rereadWait > 0;
  }, [rereadFailures, rereadWait]);
  // Écart de l'horloge du poste sur celle du serveur, relevé à chaque lecture
  // réussie : la relève s'arrête à l'heure de lancement d'office du serveur.
  const clockSkewRef = useRef(0);
  useEffect(() => {
    if (!launch) {
      // Lecture coupée : l'empreinte suit la carte, sans quoi la lecture
      // rouverte comparerait la carte du moment à celle d'avant la coupure et
      // relirait aussitôt les contacts (seconde requête, quota entamé).
      if (!enabled) previousCard.current = card;
      return;
    }
    if (rereadOnCardChange(previousCard.current, card, launch)) rereadNow();
    previousCard.current = card;
    // L'empreinte suit les champs de la carte, pas l'identité de l'objet.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cardKey, launch, enabled]);

  // Relecture échouée : quelques nouvelles tentatives espacées, jamais avant
  // l'attente qu'un refus de quota demande.
  useEffect(() => {
    if (!enabled || !shouldRetryReread(rereadFailures)) return;
    const timer = setTimeout(() => setReadKey((key) => key + 1), Math.max(REREAD_RETRY_MS, rereadWait));
    return () => clearTimeout(timer);
  }, [enabled, rereadFailures, rereadWait]);

  // « Prêt » de l'arbitre : relevé pendant le lancement, onglet visible
  // seulement (`clocks`), jusqu'à ce qu'il soit prêt ou que la phase change.
  const { clocks } = useClientPower();
  // Jamais lecture coupée : la relève poserait deux états toutes les 10 s sans rien lire.
  const followReferee = enabled && clocks && refereeReadyRereadDue(launch);
  const followUntil = launch?.autoLaunchAt ?? null;
  // Relevés faits : compté hors de l'effet, que l'onglet masqué puis revu ou une
  // mise à jour du lancement relance — le plafond tient pour toute la modale.
  const followReadsRef = useRef(0);
  useEffect(() => {
    followReadsRef.current = 0;
  }, [matchId]);
  useEffect(() => {
    if (!followReferee) return;
    const timer = setInterval(() => {
      const step = refereeReadyRereadStep({
        now: Date.now() + clockSkewRef.current,
        autoLaunchAt: followUntil,
        reads: followReadsRef.current,
        backingOff: backingOffRef.current,
      });
      if (step === "stop") clearInterval(timer);
      if (step !== "read") return;
      followReadsRef.current += 1;
      rereadNow();
    }, REFEREE_READY_REREAD_MS);
    return () => clearInterval(timer);
  }, [followReferee, followUntil]);

  // Contacts du caster en attente : une relecture à l'heure de départ du serveur.
  useEffect(() => {
    if (!enabled || !launch) return;
    const delay = casterRereadDelay(launch, serverDate);
    if (delay === null) return;
    const timer = setTimeout(rereadNow, delay);
    return () => clearTimeout(timer);
  }, [enabled, launch, serverDate]);

  useEffect(() => {
    if (!enabled) return;
    let alive = true;
    const controller = new AbortController();
    // Un échec passager garde à l'écran ce qui est déjà lu (seuls les contacts
    // du caster y manquaient) ; sans rien de lu, la modale reste en chargement
    // le temps de la **première** nouvelle tentative (un raté isolé), puis
    // notifie l'échec — les tentatives suivantes continuent sans bruit.
    const shown = state.kind === "ready";
    const keepWaiting = (transient: boolean) => failureIsSilent(transient, shown, rereadFailures);
    void (async () => {
      try {
        const read = await readMatchContacts(matchId, {
          startAt: launchedAt === null ? startAt : null,
          signal: controller.signal,
        });
        if (!alive) return;
        if ("error" in read) {
          // Échec passager, à l'ouverture comme en relecture : retenté.
          const transient = !isFinalRefusal(read.error);
          if (transient) {
            setRereadWait(read.retryAfterMs ?? 0);
            setRereadFailures((count) => count + 1);
          }
          if (keepWaiting(transient)) return;
          setState({ kind: "failed" });
          showError(contactsErrorText(text, read.error));
          return;
        }
        clockSkewRef.current = serverClockSkew(read.serverDate, Date.now());
        setServerDate(read.serverDate);
        setRereadFailures(0);
        setRereadWait(0);
        setState({ kind: "ready", launch: read.launch });
      } catch {
        if (!alive) return;
        setRereadWait(0);
        setRereadFailures((count) => count + 1);
        if (keepWaiting(true)) return;
        setState({ kind: "failed" });
        showError(contactsErrorText(text, null));
      }
    })();
    return () => {
      alive = false;
      controller.abort();
    };
    // Une lecture par ouverture, et une au départ du match : la langue ou la
    // notification ne relancent rien.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [matchId, readKey, enabled]);
  return { state, launch };
}

/**
 * Modale « Contacts » d'une carte de match (`docs/features/MATCH_LAUNCH.md`
 * § Contacts hors lancement) : les fiches de la modale de lancement — équipes,
 * hôte, contacts, caster —, lues pour **ce** match par
 * `GET /api/matches/[id]/contacts`. Le serveur seul décide qui les reçoit (les
 * parties du match, comme au lancement) ; la carte n'offre le bouton qu'à
 * elles, et un refus se dit par une notification.
 *
 * Portée dans `document.body`, `useDialogBehavior` (piège de focus, Échap),
 * voile fermé par `useBackdropDismiss` ; le focus d'ouverture va à « Fermer ».
 */
export function MatchContactsDialog({
  matchId,
  matchLabel,
  onClose,
  card = null,
}: Readonly<{
  matchId: number;
  matchLabel: string;
  onClose: () => void;
  /**
   * Le match tel que la carte le reçoit : un match pas encore lancé est relu à
   * la frontière du départ ; une écriture qui touche la modale la fait relire.
   */
  card?: ContactsCard | null;
}>) {
  const text = useLaunchText();
  const { t } = text;
  const { showError, showSuccess } = useToast();
  const titleId = useId();
  const [mounted, setMounted] = useState(false);
  // Ouverte depuis la page du match qui lit déjà ces contacts : sa lecture
  // suffit, la modale n'en lance pas une seconde.
  const shared = useContext(SharedMatchContactsContext);
  const sharedRead = shared?.matchId === matchId ? shared : null;
  const own = useMatchContacts(matchId, card, sharedRead === null);
  const { state, launch } = sharedRead ?? own;
  // À la fermeture, la modale de lancement relit ses matchs : une ouverture
  // d'office retenue pendant que « Contacts » était ouverte part alors. Pas
  // pour un arbitre : la modale de lancement ne lui présente rien.
  const close = () => {
    onClose();
    if (launch?.viewer.role !== "REFEREE") window.dispatchEvent(new Event(MATCH_LAUNCH_REFRESH_EVENT));
  };
  useEffect(() => setMounted(true), []);
  const dialogRef = useDialogBehavior({ open: mounted, onClose: close });
  const backdrop = useBackdropDismiss(close);

  const copy = async (value: string, label: string) => {
    try {
      await navigator.clipboard.writeText(value);
      showSuccess(t("copied", { label }));
    } catch {
      showError(t("copyFailed"));
    }
  };

  if (!mounted) return null;

  return createPortal(
    <div /* NOSONAR S6819 — voile de modale, sans équivalent natif */ role="presentation" className={styles.backdrop} {...backdrop}>
      <div /* NOSONAR S6819 — modale portée dans body (useDialogBehavior) : `<dialog>` changerait couche, Échap et ::backdrop */
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-busy={state.kind === "loading"}
        tabIndex={-1}
        className={styles.dialog}
      >
        <h2 id={titleId} className={styles.title}>
          {t("contacts.title", { match: matchLabel })}
        </h2>
        <p className={styles.subtitle}>{t("contacts.lead")}</p>
        <ScrollArea orientation="y" className={styles.scroll} ariaLabel={t("contacts.scrollAria")}>
          <div className={styles.content}>
            {state.kind === "loading" && <p className={styles.note}>{t("contacts.loading")}</p>}
            {/* Le refus part en notification (jamais en ligne) ; le corps reste
                neutre — « aucun contact » laisserait croire que les adversaires
                n'en ont pas. */}
            {state.kind === "failed" && <p className={styles.note}>{t("contacts.notShown")}</p>}
            {launch && (
              <>
                <div className={launchStyles.sides}>
                  <SideCard
                    side={launch.team1}
                    isHost={launch.hostTeamId === launch.team1.teamId}
                    refereed={launch.refereeAssigned}
                    phase={launch.phase}
                    onCopy={copy}
                    linkNames
                  />
                  <div className={launchStyles.divider} aria-hidden="true">
                    {t("vs")}
                  </div>
                  <SideCard
                    side={launch.team2}
                    isHost={launch.hostTeamId === launch.team2.teamId}
                    refereed={launch.refereeAssigned}
                    phase={launch.phase}
                    onCopy={copy}
                    linkNames
                  />
                </div>
                <CasterCards
                  casters={launch.casters}
                  phase={launch.phase}
                  onCopy={copy}
                  noCasterText={t("contacts.noCaster")}
                  // Tout tournoi, lancement ou non : « au départ du match ».
                  laterText={t("contacts.casterLater")}
                  linkNames
                  announceArrival
                />
                <RefereeCard
                  referee={launch.referee}
                  selfManaged={launch.selfManaged}
                  phase={launch.phase}
                  onCopy={copy}
                  linkNames
                />
              </>
            )}
          </div>
        </ScrollArea>
        <div className={styles.actions}>
          <button type="button" className="btn ghost" onClick={close} data-autofocus>
            {t("close")}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
