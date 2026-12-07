"use client";

import { signalSessionChanged } from "@/lib/shared/session-change-signal";
import { FormEvent, useCallback, useEffect, useRef, useState } from "react";
import { LocaleLink, useLocaleHref, useLocaleRouter } from "@/components/i18n/locale-navigation";
import { useLoginText } from "@/components/i18n/login-text";
import { richNodes } from "@/components/i18n/shell-text";
import { useToast } from "@/components/ui/toast";
import { CyberButton } from "@/components/cyber/CyberButton";
import { CyberCard } from "@/components/cyber/CyberCard";
import { RgpdConsentModal } from "@/components/cyber/RgpdConsentModal";
import { DEFAULT_REDIRECT, loginDestination } from "@/lib/shared/safe-redirect";
import { codeExpiryTime, suspendedLoginText } from "@/lib/shared/login-text";
import { loginErrorMessage, oauthErrorMessage, refusalNeedsServerInvite } from "../_lib/login-errors";
import {
  detectLoginEnvironment,
  loginEnvironmentNotice,
  readLoginEnvironmentSignals,
  type LoginEnvironment,
} from "@/lib/shared/login-environment";
import { OAuthButtons } from "./OAuthButtons";
import { SuspensionNoticeDialog } from "./SuspensionNoticeDialog";
import { ACCOUNT_SUSPENDED, parseSuspensionNotice, type SuspensionNotice } from "@/lib/shared/account-suspension";
import { DISCORD_INVITE_URL } from "@/lib/shared/discord";
import { TERMS_VERSION } from "@/lib/shared/terms-of-use";
import { ACCOUNT_PENDING_DELETION_CODE, REACTIVATION_PATH } from "@/lib/shared/account-deletion";
import { isCertifiableDiscordHandle } from "@/lib/shared/discord-identity";
import { CodedError, LOGIN_FIELD_ERRORS, errorCode } from "@/lib/shared/field-errors";
import { DISCORD_CODE_INPUT_MAX_LENGTH } from "@/lib/shared/discord-code";
import { useFieldErrors } from "@/lib/shared/hooks/useFieldErrors";
import { FieldErrorText } from "@/components/ui/field-error-text";
import { LOGIN_HELP_TEXT_STYLE } from "../_lib/login-styles";
import { AudienceList, InfoHint, InfoHintRow } from "@/components/ui/info-hint";
import { discordAudienceLines } from "@/lib/shared/identity-audience";

/** Le paragraphe d'invitation au serveur, cité par le champ après un refus qui se lève en le rejoignant. */
const LOGIN_INVITE_ID = "login-discord-invite-after-refusal";

/**
 * Information d'entrée **lue** dans ce navigateur, à sa version. Ce n'est plus un
 * consentement (le compte repose sur l'exécution du service) : la clé garde son
 * nom historique.
 */
const CONSENT_STORAGE_KEY = "bg_rgpd_consent";
/** « 3 » : la case porte la déclaration d'âge (`TERMS_AGE_DECLARATION`), qu'un navigateur à « 2 » n'a jamais vue. */
const NOTICE_VERSION = "3";
/**
 * Accord à l'invite Google One Tap, retirée depuis : la valeur restée dans un
 * navigateur est effacée au passage, rien ne la relit plus (le cookie `g_state`
 * de Google, lui, est effacé par `middleware.ts`, sur toutes les pages).
 */
const LEGACY_ONE_TAP_STORAGE_KEY = "bg_one_tap_consent";
/**
 * Version des conditions d'utilisation acceptée dans ce navigateur, gardée à
 * côté du consentement RGPD : une nouvelle version fait réapparaître la
 * modale, là où une simple case « déjà vu » l'aurait tue pour toujours.
 */
const TERMS_STORAGE_KEY = "bg_terms_consent";
/**
 * Durée pendant laquelle une acceptation donnée dans la page vaut « acceptée
 * maintenant » : celle d'un aller-retour OAuth (cookie d'état `oauthCookieName`). Au-delà, l'onglet
 * resté ouvert peut servir à une autre personne (ordinateur partagé) : son
 * acceptation ne met plus à jour un compte existant.
 */
const ACCEPTED_NOW_TTL_MS = 10 * 60 * 1000;

/** La version gardée par le navigateur est-elle une version antérieure des conditions ? */
function isEarlierTermsVersion(stored: string | null): boolean {
  if (stored === null || !/^\d+$/.test(stored)) return false;
  const version = Number(stored);
  return version > 0 && version < TERMS_VERSION;
}

/**
 * Contrôles de la connexion par code. Le compte Discord garde le même `id` sur
 * les deux étapes : c'est le champ saisi à la première, montré figé à la
 * seconde, et le refus qui le désigne (tag introuvable) tombe toujours à la
 * première.
 */
const LOGIN_FIELD_IDS = { handle: "login-discord-handle", code: "login-discord-code" } as const;

/**
 * Délai après lequel une navigation d'après connexion restée sans issue est
 * relancée en chargement complet. Le formulaire, lui, reste fermé : le code
 * est déjà consommé et la session posée, le renvoyer ne ferait qu'un refus.
 */
const NAVIGATION_RELEASE_MS = 10_000;

/**
 * Formulaire de connexion.
 *
 * `suspensionNotice` : l'exposé d'une suspension, relu par la page dans le
 * cookie que pose un retour OAuth refusé (`lib/server/oauth-flow.ts`).
 */
export function LoginForm({ suspensionNotice = null }: Readonly<{ suspensionNotice?: SuspensionNotice | null }> = {}) {
  // Navigation dans la langue de la page : une destination restée française
  // (route pas encore traduite) se rejoint par un chargement complet.
  const router = useLocaleRouter();
  const localeHref = useLocaleHref();
  const text = useLoginText();
  const { t } = text;
  const { showError, showInfo } = useToast();
  const fieldErrors = useFieldErrors(LOGIN_FIELD_ERRORS, LOGIN_FIELD_IDS);
  // Destination d'après connexion. Toujours **filtrée** : la valeur vient de
  // l'URL, et une redirection ouverte est l'appât classique du hameçonnage
  // (`lib/shared/safe-redirect.ts`). Rendue dans la langue de la page : partie
  // de `/en/connexion`, elle ramène sur `/en/…` (lot 6).
  const [redirect, setRedirect] = useState(DEFAULT_REDIRECT);
  // Lu au montage : le rendu serveur ne connaît ni l'agent ni le mode d'affichage.
  const [environment, setEnvironment] = useState<LoginEnvironment>("BROWSER");

  const [handle, setHandle] = useState("");
  // Jeton du défi émis : la demande de code ne rend plus l'identifiant
  // Discord résolu, ni si un compte existe déjà (c'était un oracle anonyme).
  const [challenge, setChallenge] = useState<string | null>(null);
  const [pseudo, setPseudo] = useState("");
  const [code, setCode] = useState("");
  const [requested, setRequested] = useState(false);
  const [loading, setLoading] = useState(false);
  // Garde d'envoi synchrone : deux soumissions avant le rendu suivant (Entrée
  // doublée) liraient encore `loading` à faux. Les boutons restent focalisables
  // pendant l'envoi (`aria-disabled` + `aria-busy`, pas `disabled` natif).
  const inFlight = useRef(false);
  // Navigation qui n'aboutit pas (serveur lent, échec du chargement) : elle
  // est relancée en chargement complet au bout de ce délai, formulaire fermé.
  const releaseTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => {
    if (releaseTimer.current) clearTimeout(releaseTimer.current);
  }, []);
  /** Un refus du code qui se lève en rejoignant le serveur : le lien d'invitation s'affiche sous le champ. */
  const [inviteAfterRefusal, setInviteAfterRefusal] = useState(false);
  // Exposé d'une suspension à afficher : retour OAuth (cookie relu par la
  // page) ou refus du code Discord (corps de la réponse).
  const [suspension, setSuspension] = useState<SuspensionNotice | null>(null);
  // Information RGPD et conditions d'utilisation, avant toute création de
  // compte. Tant qu'elles ne sont pas lues et acceptées, la carte de connexion
  // est masquée derrière la popup et aucune requête d'authentification n'est
  // déclenchée.
  const [consentGiven, setConsentGiven] = useState(true);
  // `consentGiven` part à `true` pour ne pas faire clignoter la modale au
  // premier rendu : il ne dit donc rien tant que le stockage n'a pas été lu.
  const [consentRead, setConsentRead] = useState(false);
  // Une version antérieure des conditions acceptée dans ce navigateur : la
  // modale revient parce qu'elles ont changé, et le dit.
  const [termsUpdated, setTermsUpdated] = useState(false);
  // Acceptation donnée **dans cette page** (clic sur la modale), par opposition
  // à celle relue du navigateur, qui peut être celle d'une autre personne
  // (ordinateur partagé) : seule la première met à jour un compte existant.
  // L'instant de l'acceptation fait foi, relu à l'horloge **au moment de
  // partir** (`isAcceptedNow`) — jamais un minuteur, qui s'arrête quand la page
  // est suspendue (ordinateur en veille, onglet gelé, retour arrière).
  const acceptedAt = useRef<number | null>(null);
  const isAcceptedNow = useCallback(
    () => acceptedAt.current !== null && Date.now() - acceptedAt.current < ACCEPTED_NOW_TTL_MS,
    [],
  );

  useEffect(() => {
    if (typeof window === "undefined") return;
    let stored: string | null = null;
    let terms: string | null = null;
    try {
      stored = window.localStorage.getItem(CONSENT_STORAGE_KEY);
      terms = window.localStorage.getItem(TERMS_STORAGE_KEY);
      window.localStorage.removeItem(LEGACY_ONE_TAP_STORAGE_KEY);
    } catch {
      // localStorage indisponible (mode privé) : la modale redemande.
    }
    setConsentGiven(stored === NOTICE_VERSION && terms === String(TERMS_VERSION));
    setTermsUpdated(isEarlierTermsVersion(terms));
    setConsentRead(true);
  }, []);

  const acceptConsent = () => {
    try {
      window.localStorage.setItem(CONSENT_STORAGE_KEY, NOTICE_VERSION);
      window.localStorage.setItem(TERMS_STORAGE_KEY, String(TERMS_VERSION));
    } catch {
      // localStorage indisponible (mode privé) : on continue en mémoire.
    }
    setConsentGiven(true);
    acceptedAt.current = Date.now();
  };

  // Les conditions ne voyagent qu'une fois le stockage **lu** et le
  // consentement **donné** : `consentGiven` part à `true` pour ne pas faire
  // clignoter la modale, il ne vaut donc acceptation qu'après la lecture.
  const termsAccepted = consentRead && consentGiven;
  // Les adresses **affichées** ne portent jamais « acceptées dans la page » :
  // un lien ouvert autrement que d'un clic simple (clic du milieu, nouvel
  // onglet, glisser) ne passe pas par `termsAtClick`, et l'adresse rendue peut
  // dater d'avant une mise en veille. Seul le clic simple, relu à l'horloge,
  // l'ajoute (`OAuthButtons`).
  const terms = termsAccepted ? { version: TERMS_VERSION, acceptedNow: false } : null;
  const termsAtClick = useCallback(
    () => (termsAccepted ? { version: TERMS_VERSION, acceptedNow: isAcceptedNow() } : null),
    [termsAccepted, isAcceptedNow],
  );

  const refuseConsent = () => {
    // Retour en arrière total : aucune donnée n'a été enregistrée.
    router.push("/");
  };

  // L'adresse ne se lit qu'**une fois** par montage : `suspensionNotice` passe
  // à `null` au `router.refresh()` qui suit une connexion réussie (le
  // middleware ne le remet qu'à une requête de document), et relancer l'effet
  // réafficherait le refus de `?error=` au moment même où l'on part.
  const urlRead = useRef(false);
  useEffect(() => {
    if (typeof window === "undefined" || urlRead.current) return;
    urlRead.current = true;
    const params = new URLSearchParams(window.location.search);
    setRedirect(loginDestination(params.get("redirect"), text.locale));
    // Le refus vient du module partagé, qui compose la phrase depuis le motif
    // (`?error=`) et le fournisseur (`?provider=`). Les cinq codes écrits ici en
    // dur ne parlaient que de Google : la troisième porte en aurait fait quinze.
    // Sur l'icône d'écran d'accueil d'iOS ou dans le navigateur intégré d'une
    // application, l'aller-retour perd ses cookies : le refus le dit, et
    // nomme les sorties (autre navigateur, code Discord).
    const signals = readLoginEnvironmentSignals();
    const environment = signals ? detectLoginEnvironment(signals) : "BROWSER";
    setEnvironment(environment);
    // Compte suspendu : l'exposé complet s'il a voyagé jusqu'ici, sinon (cookie
    // expiré, page rechargée plus tard) la phrase générique.
    if (params.get("error") === "suspended" && suspensionNotice) {
      setSuspension(suspensionNotice);
      return;
    }
    const message = oauthErrorMessage(params.get("error"), params.get("provider"), environment, text);
    if (message) showError(message);
  }, [showError, suspensionNotice, text]);

  /**
   * Rouvre le formulaire. Après une navigation lancée (`leavingTo`), la garde
   * reste posée : le code est consommé. Si la page n'est toujours pas partie
   * au bout de `NAVIGATION_RELEASE_MS`, la destination est rechargée en entier
   * — un seul minuteur à la fois.
   */
  const releaseGuard = (leavingTo: string | null) => {
    if (leavingTo === null) {
      inFlight.current = false;
      setLoading(false);
      return;
    }
    const target = localeHref(leavingTo);
    if (releaseTimer.current) clearTimeout(releaseTimer.current);
    releaseTimer.current = setTimeout(() => globalThis.location.assign(target), NAVIGATION_RELEASE_MS);
  };

  const requestCode = async (event: FormEvent) => {
    event.preventDefault();
    if (inFlight.current) return;
    inFlight.current = true;
    fieldErrors.clear();
    setInviteAfterRefusal(false);
    setLoading(true);
    try {
      const response = await fetch("/api/auth/discord/request", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ handle }),
      });
      const payload = (await response.json()) as {
        error?: string;
        expiresAt?: string;
        challenge?: string;
      };
      if (!response.ok) {
        const code = payload.error || "FAILED";
        throw new CodedError(code, loginErrorMessage(code, text));
      }
      setChallenge(typeof payload.challenge === "string" ? payload.challenge : null);
      setRequested(true);
      // Neutre, pas un succès : la réponse est la même pour tout tag (D117),
      // rien ne dit qu'un code est réellement parti.
      showInfo(t("page.codeSent", { time: codeExpiryTime(text.locale, payload.expiresAt) }));
    } catch (e) {
      fieldErrors.report(errorCode(e), (e as Error).message);
      setInviteAfterRefusal(refusalNeedsServerInvite(errorCode(e)));
      showError((e as Error).message);
    } finally {
      inFlight.current = false;
      setLoading(false);
    }
  };

  const verifyCode = async (event: FormEvent) => {
    event.preventDefault();
    if (inFlight.current) return;
    inFlight.current = true;
    fieldErrors.clear();
    setLoading(true);
    // Connexion réussie ou renvoi vers la réactivation : le formulaire reste
    // fermé pendant la navigation, le code — déjà consommé — ne se renvoie pas.
    let leavingTo: string | null = null;
    try {
      const response = await fetch("/api/auth/discord/verify", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          challenge,
          code,
          pseudo: pseudo.trim() ? pseudo : undefined,
          termsAccepted,
          // La version montrée voyage avec l'acceptation : un onglet resté
          // ouvert sur une version antérieure n'accepte pas la nouvelle.
          termsVersion: TERMS_VERSION,
          termsAcceptedNow: isAcceptedNow(),
          // La langue de la page devient celle du compte (lot 9-3).
          locale: text.locale,
        }),
      });
      const payload = (await response.json()) as { error?: string; suspension?: unknown };
      if (!response.ok) {
        const code = payload.error || "FAILED";
        // Suppression demandée il y a moins de trente jours : l'écran de
        // réactivation (ticket posé en cookie par le serveur), jamais en silence.
        if (code === ACCOUNT_PENDING_DELETION_CODE) {
          leavingTo = REACTIVATION_PATH;
          router.push(REACTIVATION_PATH);
          return;
        }
        const notice = code === ACCOUNT_SUSPENDED ? parseSuspensionNotice(payload.suspension) : null;
        if (notice) {
          setSuspension(notice);
          return;
        }
        throw new CodedError(code, code === ACCOUNT_SUSPENDED ? suspendedLoginText(text, null) : loginErrorMessage(code, text));
      }
      // Rien de retenu pour un compte précédent ne doit s'adresser à celui-ci.
      signalSessionChanged();
      leavingTo = redirect;
      router.push(redirect);
      router.refresh();
    } catch (e) {
      fieldErrors.report(errorCode(e), (e as Error).message);
      showError((e as Error).message);
    } finally {
      // Connexion réussie ou réactivation : la garde reste posée pendant la navigation.
      releaseGuard(leavingTo);
    }
  };

  let busyLabel = "";
  if (loading) busyLabel = requested ? t("page.verifying") : t("page.sending");

  return (
    <main style={{ minHeight: "100vh", display: "grid", placeItems: "center", position: "relative" }}>
      <div className="fabric" />
      <CyberCard
        ticks
        style={{
          padding: "clamp(24px, 6vw, 48px)",
          width: "min(480px, calc(100vw - 32px))",
          borderColor: "rgba(var(--blue-500-rgb), 0.3)",
          boxShadow: "0 30px 80px -40px rgba(var(--violet-400-rgb), 0.6), 0 0 40px -24px var(--blue-glow)",
        }}
      >
        <output className="sr-only" aria-live="polite">
          {busyLabel}
        </output>
        {/*
          La page n'a pas d'en-tête : ce lien est la seule sortie vers le site.
          Il était en bas de carte, en mono 11 px — sous le pli sur mobile, et
          une cible minuscule. En tête, en texte courant, 44 px de haut.
        */}
        <LocaleLink
          href="/"
          style={{
            display: "inline-flex",
            alignItems: "center",
            minHeight: 44,
            fontSize: 14,
            color: "var(--ink-mute)",
          }}
        >
          {t("page.backHome")}
        </LocaleLink>
        <div style={{ textAlign: "center", marginBottom: 32 }}>
          <h1 className="display" style={{ fontSize: 36, marginTop: 20, marginBottom: 8 }}>
            <span className="text-gradient">{t("page.title")}</span>
          </h1>
          <p className="mono" style={{ color: "var(--blue-300)", letterSpacing: "0.18em", fontSize: 11, margin: 0 }}>
            {t("page.eyebrow")}
          </p>
        </div>

        {!requested ? (
          <>
            <OAuthButtons
              redirect={redirect}
              terms={terms}
              termsAtClick={termsAtClick}
              environmentNotice={loginEnvironmentNotice(environment, text)}
            />

            {/*
              Le séparateur **nomme** ce qui suit. « OU » seul laissait croire à
              une variante du bouton Discord juste au-dessus, alors que c'est un
              autre chemin, qui suppose un serveur commun : un bot ne peut écrire en
              message privé qu'à quelqu'un avec qui il partage un serveur — c'est
              Discord qui refuse l'envoi sinon, que la saisie soit un tag ou un ID.
            */}
            <div style={{ display: "flex", alignItems: "center", gap: 12, margin: "24px 0 16px", color: "var(--ink-dim)" }}>
              <div style={{ flex: 1, height: 1, background: "var(--line-soft)" }} />
              <span className="mono" style={{ fontSize: 11, letterSpacing: "0.14em", whiteSpace: "nowrap" }}>
                {t("page.codeSeparator")}
              </span>
              <div style={{ flex: 1, height: 1, background: "var(--line-soft)" }} />
            </div>

            <form onSubmit={requestCode} style={{ display: "flex", flexDirection: "column", gap: 12 }}>
              <div className="field">
                <InfoHintRow>
                  <label htmlFor={LOGIN_FIELD_IDS.handle}>{t("page.handleLabel")}</label>
                  {/* Le prérequis du code (un serveur commun avec le bot) derrière le « i » ;
                      le champ le garde pour description. */}
                  <InfoHint id="login-discord-handle-help" subject={t("page.handleLabel")}>
                    <p>
                      {richNodes(
                        text.rich("page.handleHelp", {}, {
                          join: (children) => (
                            <a href={DISCORD_INVITE_URL} target="_blank" rel="noopener noreferrer">
                              {richNodes(children)}
                            </a>
                          ),
                        }),
                      )}
                    </p>
                  </InfoHint>
                </InfoHintRow>
                <input
                  id={LOGIN_FIELD_IDS.handle}
                  type="text"
                  name="handle"
                  value={handle}
                  onChange={(e) => {
                    setHandle(e.target.value);
                    setInviteAfterRefusal(false);
                    fieldErrors.clear("handle");
                  }}
                  placeholder={t("page.handlePlaceholder")}
                  required
                  {...fieldErrors.aria("handle", "login-discord-handle-help", inviteAfterRefusal && LOGIN_INVITE_ID)}
                />
                <FieldErrorText fieldId={LOGIN_FIELD_IDS.handle} message={fieldErrors.message("handle")} />
                {/* Le seul lien d'invitation était derrière le « i » : après un
                    refus qui se lève en rejoignant le serveur, il se lit à découvert.
                    La région `status` est toujours montée (une région live créée
                    avec son contenu n'est pas annoncée) et le champ la cite. */}
                <div /* NOSONAR S6819 — région live montée d'avance autour d'un paragraphe à lien ; `<output>` est une valeur de formulaire */ role="status">
                  {inviteAfterRefusal && (
                    <p id={LOGIN_INVITE_ID} style={{ ...LOGIN_HELP_TEXT_STYLE, margin: "6px 0 0" }}>
                      {richNodes(
                        text.rich("page.inviteAfterRefusal", {}, {
                          join: (children) => (
                            <a href={DISCORD_INVITE_URL} target="_blank" rel="noopener noreferrer">
                              {richNodes(children)}
                            </a>
                          ),
                        }),
                      )}
                    </p>
                  )}
                </div>
              </div>
              <CyberButton
                variant="ghost"
                type="submit"
                // Pendant l'envoi, focalisable et annoncé « occupé » : un refus
                // (notification) se retente au clavier sans chercher le bouton.
                aria-disabled={loading || undefined}
                aria-busy={loading || undefined}
                style={{ width: "100%" }}
              >
                {loading ? t("page.sending") : t("page.requestCode")}
              </CyberButton>
            </form>
          </>
        ) : (
          <>
            <OAuthButtons
              redirect={redirect}
              terms={terms}
              termsAtClick={termsAtClick}
              environmentNotice={loginEnvironmentNotice(environment, text)}
            />

            <div style={{ display: "flex", alignItems: "center", gap: 12, margin: "24px 0 16px", color: "var(--ink-dim)" }}>
              <div style={{ flex: 1, height: 1, background: "var(--line-soft)" }} />
              <span className="mono" style={{ fontSize: 11, letterSpacing: "0.14em", whiteSpace: "nowrap" }}>
                {t("page.codeSeparator")}
              </span>
              <div style={{ flex: 1, height: 1, background: "var(--line-soft)" }} />
            </div>

            <form onSubmit={verifyCode} style={{ display: "flex", flexDirection: "column", gap: 12 }}>
              <div className="field">
                <label htmlFor={LOGIN_FIELD_IDS.handle}>{t("page.accountLabel")}</label>
                <input
                  id={LOGIN_FIELD_IDS.handle}
                  type="text"
                  name="handle"
                  value={handle}
                  disabled
                />
                {/*
                  Ce que ce code fait du tag : il l'**enregistre**, sans le
                  certifier. Se connecter n'est pas consentir à l'exposition
                  (`lib/shared/discord-identity.ts`) ; la certification reste un
                  clic distinct sur `/profil`, et la phrase dit qui lirait le tag
                  une fois ce clic fait.

                  Elle ne s'affiche **que si la saisie est un tag** : un
                  identifiant numérique (qui évite la recherche du tag par le
                  bot) n'enregistre aucun pseudo. Le prédicat est celui du
                  serveur, pas une seconde lecture du même motif.
                */}
                {isCertifiableDiscordHandle(handle) && (
                  <div style={{ marginTop: 4 }}>
                    <InfoHintRow inline>
                      <span style={LOGIN_HELP_TEXT_STYLE}>
                        {richNodes(
                          text.rich("page.tagNotice", {}, {
                            strong: (children) => <strong>{richNodes(children)}</strong>,
                          }),
                        )}
                      </span>
                      <InfoHint id="login-discord-tag-more" subject={t("page.accountLabel")}>
                        <p>{t("oauth.discordDetails")}</p>
                        <AudienceList lines={discordAudienceLines(t)} />
                      </InfoHint>
                    </InfoHintRow>
                  </div>
                )}
              </div>
              <div className="field">
                <InfoHintRow>
                  <label htmlFor={LOGIN_FIELD_IDS.code}>{t("page.codeLabel")}</label>
                  {/* La réponse est la même que le tag soit trouvé ou non (D117) :
                      le « i » dit quoi faire quand rien n'arrive. */}
                  <InfoHint id="login-discord-code-help" subject={t("page.codeLabel")}>
                    <p>
                      {richNodes(
                        text.rich("page.codeHelp", {}, {
                          join: (children) => (
                            <a href={DISCORD_INVITE_URL} target="_blank" rel="noopener noreferrer">
                              {richNodes(children)}
                            </a>
                          ),
                        }),
                      )}
                    </p>
                  </InfoHint>
                </InfoHintRow>
                <input
                  id={LOGIN_FIELD_IDS.code}
                  type="text"
                  name="code"
                  // Huit caractères base32 (`lib/shared/discord-code.ts`) : casse,
                  // espaces et tirets tolérés, ramenés à la forme canonique au serveur.
                  autoComplete="one-time-code"
                  autoCapitalize="characters"
                  autoCorrect="off"
                  spellCheck={false}
                  maxLength={DISCORD_CODE_INPUT_MAX_LENGTH}
                  placeholder={t("page.codePlaceholder")}
                  value={code}
                  onChange={(e) => {
                    setCode(e.target.value);
                    fieldErrors.clear("code");
                  }}
                  {...fieldErrors.aria("code", "login-discord-code-help")}
                  className="num"
                  style={{ fontSize: 20, letterSpacing: "0.2em", textAlign: "center", textTransform: "uppercase" }}
                  required
                />
                <FieldErrorText fieldId={LOGIN_FIELD_IDS.code} message={fieldErrors.message("code")} />
              </div>
              {/*
                Proposé à tous : le serveur ne dit plus si le compte existe
                (la réponse de la demande de code en faisait un oracle), et ne
                lit ce pseudo qu'à la création — un compte existant garde le sien.
              */}
              <div className="field">
                <label htmlFor="login-site-pseudo">
                  {t("page.pseudoLabel")} <span style={{ color: "var(--ink-mute)", fontWeight: 400 }}>{t("page.pseudoOptional")}</span>
                </label>
                <input
                  id="login-site-pseudo"
                  type="text"
                  name="pseudo"
                  value={pseudo}
                  onChange={(e) => setPseudo(e.target.value)}
                  placeholder={t("page.pseudoPlaceholder")}
                  aria-describedby="login-site-pseudo-help"
                />
                <span id="login-site-pseudo-help" style={{ ...LOGIN_HELP_TEXT_STYLE, marginTop: 4 }}>
                  {t("page.pseudoHelp")}
                </span>
              </div>
              <CyberButton
                variant="ghost"
                type="submit"
                // Pendant l'envoi, focalisable et annoncé « occupé » : un refus
                // (notification) se retente au clavier sans chercher le bouton.
                aria-disabled={loading || undefined}
                aria-busy={loading || undefined}
                style={{ width: "100%" }}
              >
                {loading ? t("page.verifying") : t("page.submit")}
              </CyberButton>
            </form>

            <div style={{ marginTop: 16, textAlign: "center" }}>
              <button
                type="button"
                aria-disabled={loading || undefined}
                onClick={() => {
                  // Pendant l'envoi du code, revenir à l'adresse laisserait la
                  // réponse s'adresser à un champ qui n'est plus affiché.
                  if (inFlight.current) return;
                  fieldErrors.clear();
                  setRequested(false);
                  setCode("");
                  setChallenge(null);
                }}
                className="mono"
                style={{
                  fontSize: 11,
                  color: "var(--ink-mute)",
                  letterSpacing: "0.14em",
                  background: "none",
                  border: "none",
                  cursor: "pointer",
                }}
              >
                {t("page.changeAccount")}
              </button>
            </div>
          </>
        )}
      </CyberCard>
      {/*
        Rendue **après** la carte, dont elle recouvre pourtant l'écran : l'ordre
        du document est celui de la lecture, et son titre (« Avant de
        continuer », un `h2`) passait avant le `h1` de la page (RGAA 9.1). La
        position fixe la met au-dessus quel que soit son rang ; le focus y est
        porté par `useDialogBehavior`, pas par l'ordre.
      */}
      {!consentGiven && (
        <RgpdConsentModal
          onAccept={acceptConsent}
          onRefuse={refuseConsent}
          termsUpdated={termsUpdated}
        />
      )}
      {suspension && <SuspensionNoticeDialog notice={suspension} onClose={() => setSuspension(null)} />}
    </main>
  );
}
