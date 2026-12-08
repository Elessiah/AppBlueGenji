/**
 * L'aller-retour OAuth, écrit **une fois** pour les trois fournisseurs.
 *
 * Google, Discord et Blizzard ne diffèrent que par trois choses : l'URL
 * d'autorisation, l'échange du code contre un profil, et ce que ce profil
 * contient. Tout le reste — le jeton anti-CSRF, le cookie d'état, le filtrage de
 * la destination, le refus lisible quand la configuration manque, la différence
 * entre *se connecter* et *rattacher* — est identique, et identique est
 * précisément ce qu'il faut : trois copies auraient divergé sur le seul point où
 * la divergence ne se voit pas, la sécurité.
 *
 * Les routes (`app/api/auth/<slug>/start` et `/callback`) ne font donc qu'appeler
 * les deux fonctions ci-dessous avec leur fournisseur. Elles tiennent en dix
 * lignes, et ajouter une quatrième porte demain ne demande qu'un client et une
 * entrée dans {@link OAUTH_CLIENTS}.
 *
 * **Deux intentions, une seule mécanique.** `LOGIN` ouvre une session, `LINK`
 * rattache l'identité au compte déjà connecté. L'intention est **scellée à
 * l'aller** dans le cookie d'état, jamais relue dans l'URL du rappel : lue là,
 * elle serait choisie par l'appelant, et un `intent` retourné en `LOGIN`
 * transformerait un rattachement en changement de session — le joueur croyait
 * ajouter un moyen de connexion, il vient d'ouvrir celle de quelqu'un d'autre.
 */
import crypto from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import { createSession, currentTokenHash, getCurrentUser } from "@/lib/server/auth";
import { AccountDeletedError, AccountPendingDeletionError } from "@/lib/server/users/account-reactivation";
import { REACTIVATION_PATH } from "@/lib/shared/account-deletion";
import { AccountSuspendedError } from "@/lib/server/account-suspensions";
import {
  SUSPENSION_NOTICE_COOKIE,
  SUSPENSION_NOTICE_COOKIE_MAX_AGE_SECONDS,
  encodeSuspensionNotice,
} from "@/lib/shared/account-suspension";
import {
  buildBlizzardAuthorizationUrl,
  fetchBlizzardUser,
} from "@/lib/server/blizzard-oauth";
import {
  buildDiscordAuthorizationUrl,
  discordAvatarUrl,
  fetchDiscordUser,
} from "@/lib/server/discord-oauth";
import {
  buildGoogleAuthorizationUrl,
  fetchGoogleUser,
  getAppBaseUrl,
} from "@/lib/server/google-oauth";
import { consumeOAuthState, saveOAuthState, type OAuthStatePayload } from "@/lib/server/oauth-state";
import {
  createOrGetOAuthUser,
  linkOAuthIdentity,
  type OAuthIdentity,
  type OAuthLinkOutcome,
} from "@/lib/server/account-identities";
import {
  OAUTH_LOCALE_PARAM,
  OAUTH_TERMS_NOW_PARAM,
  OAUTH_TERMS_PARAM,
  OAUTH_PROVIDER_SLUGS,
  type OAuthIntent,
  type OAuthProvider,
} from "@/lib/shared/oauth-providers";
import { isLinkRefusal } from "@/lib/shared/account-connections";

/** Refus de débit d'un rattachement, rendu sur `/profil` (`connection_error`). */
const TOO_MANY_REQUESTS = "TOO_MANY_REQUESTS";
import {
  DEFAULT_REDIRECT,
  loginDestination,
  sealedReturnLocale,
  sealedReturnPath,
} from "@/lib/shared/safe-redirect";
import { DEFAULT_LOCALE, isLocale, localeHref, type Locale } from "@/lib/shared/locales";
import { TERMS_REQUIRED, TERMS_VERSION } from "@/lib/shared/terms-of-use";
import { recordLoginLocale } from "@/lib/server/users/account-locale";
import { startedOnSitePage } from "@/lib/server/request-origin";
import { forgetCertificationPromptsAround } from "@/lib/server/tournaments/certification-prompt";
import { OAUTH_LINK_START_RULE, enforceRateLimit, reserveOAuthCallback } from "@/lib/server/api-guard";
import {
  isOAuthCodeRejected,
  isOAuthProviderPaused,
  OAuthProviderThrottledError,
  pauseOAuthProvider,
} from "@/lib/server/oauth-errors";
import { LOGIN_CODE_PEPPER_NOT_CONFIGURED } from "@/lib/server/secrets";

/** Où retombe un rattachement, réussi ou non. */
const PROFILE_PATH = "/profil";

/**
 * Un client OAuth. `pkce` dit si le fournisseur accepte PKCE (RFC 7636,
 * méthode `S256`) : Google et Discord oui ; Battle.net ne le documente pas
 * (aucune mention dans sa documentation OAuth, demande ouverte sur son forum
 * des développeurs en 2024) — il reste protégé par l'état et le secret du
 * client, seuls.
 */
type OAuthClient = {
  pkce: boolean;
  authorizationUrl(state: string, codeChallenge: string | null): string;
  fetchIdentity(code: string, codeVerifier: string | null): Promise<OAuthIdentity>;
};

const OAUTH_CLIENTS: Record<OAuthProvider, OAuthClient> = {
  GOOGLE: {
    pkce: true,
    authorizationUrl: buildGoogleAuthorizationUrl,
    async fetchIdentity(code, codeVerifier) {
      const profile = await fetchGoogleUser(code, codeVerifier);
      return {
        provider: "GOOGLE",
        subject: profile.sub,
        // Google ne donne aucun tag que le site ait à ranger, et son nom
        // d'affichage — un nom réel, le plus souvent — n'est pas repris :
        // le compte naît sous un pseudo neutre (`createOrGetGoogleUser`).
        handle: null,
        avatarUrl: profile.picture ?? null,
      };
    },
  },
  DISCORD: {
    pkce: true,
    authorizationUrl: buildDiscordAuthorizationUrl,
    async fetchIdentity(code, codeVerifier) {
      const user = await fetchDiscordUser(code, codeVerifier);
      return {
        provider: "DISCORD",
        subject: user.id,
        // **Le pseudo, pas le nom d'affichage.** `username` est le tag stable
        // par lequel on retrouve quelqu'un sur Discord ; `global_name` est un
        // libellé décoratif, que deux comptes peuvent partager. C'est le
        // premier que le site enregistre, et que le joueur peut ensuite
        // certifier pour l'ouvrir à l'arbitrage.
        handle: user.username,
        avatarUrl: discordAvatarUrl(user),
      };
    },
  },
  BLIZZARD: {
    pkce: false,
    authorizationUrl: (state) => buildBlizzardAuthorizationUrl(state),
    async fetchIdentity(code) {
      const user = await fetchBlizzardUser(code);
      return {
        provider: "BLIZZARD",
        subject: user.sub,
        handle: user.battletag ?? null,
        // Battle.net ne sert aucune photo de profil par l'`userinfo`.
        avatarUrl: null,
      };
    },
  },
};

/**
 * Vérificateur PKCE : 32 octets aléatoires en base64url (43 caractères, 256
 * bits), dans la plage 43–128 de la RFC 7636.
 */
export function createPkceVerifier(): string {
  return crypto.randomBytes(32).toString("base64url");
}

/** Défi PKCE `S256` : SHA-256 du vérificateur, en base64url sans remplissage. */
export function pkceChallenge(verifier: string): string {
  return crypto.createHash("sha256").update(verifier, "ascii").digest("base64url");
}

/** Vérificateur et défi PKCE d'un départ, ou deux `null` pour un fournisseur sans PKCE. */
function pkcePair(enabled: boolean): { codeVerifier: string | null; codeChallenge: string | null } {
  if (!enabled) return { codeVerifier: null, codeChallenge: null };
  const codeVerifier = createPkceVerifier();
  return { codeVerifier, codeChallenge: pkceChallenge(codeVerifier) };
}

/**
 * Compare l'état du rappel à celui du cookie **en temps constant**
 * (`timingSafeEqual`, longueurs vérifiées d'abord : leur égalité ne dit rien,
 * l'état fait toujours 48 caractères).
 */
export function oauthStateMatches(given: string, expected: string): boolean {
  const a = Buffer.from(given, "utf8");
  const b = Buffer.from(expected, "utf8");
  if (a.length !== b.length || a.length === 0) return false;
  return crypto.timingSafeEqual(a, b);
}

/**
 * La configuration de ce fournisseur manque-t-elle ?
 *
 * Les clients lèvent `Missing <VAR>` quand une variable d'environnement n'est
 * pas réglée. On distingue ce cas d'une panne réseau parce que le joueur n'a
 * rien à réessayer : le bouton ne marchera pas tant que personne n'aura rempli
 * le `.env`, et lui dire « réessaie » serait lui mentir.
 */
function isMissingConfiguration(error: unknown): boolean {
  return (error as Error)?.message?.startsWith("Missing ") === true;
}

/**
 * Retour sur la page de connexion, **dans la langue du départ** : `/en/connexion`
 * pour qui est parti de la page anglaise (lot 6). Sans cookie d'état lisible
 * (expiré, navigateur qui l'isole), la langue n'est plus connue : le français.
 */
function loginFailure(base: string, provider: OAuthProvider, kind: string, locale: Locale): NextResponse {
  const url = new URL(localeHref("/connexion", locale), base);
  url.searchParams.set("error", kind);
  url.searchParams.set("provider", OAUTH_PROVIDER_SLUGS[provider]);
  return NextResponse.redirect(url);
}

/**
 * Retour d'un rattachement refusé sur `/profil`, dans la langue du départ
 * (`/en/profil` depuis le lot 9-2 — même langue scellée que la connexion).
 */
function linkFailure(base: string, provider: OAuthProvider, code: string, locale: Locale): NextResponse {
  const url = new URL(localeHref(PROFILE_PATH, locale), base);
  url.searchParams.set("connection_error", code);
  url.searchParams.set("provider", OAUTH_PROVIDER_SLUGS[provider]);
  return NextResponse.redirect(url);
}

/**
 * Conditions cochées au départ, valables pour un départ prouvé sur une page du
 * site seulement. La version **en vigueur**, pas un simple « oui » : un onglet
 * de `/connexion` chargé avant une nouvelle version porte l'ancienne, qu'il a
 * seule montrée — elle ne vaut pas acceptation de celle-ci. `termsAcceptedNow` :
 * acceptée **dans la page**, pas relue du navigateur — seule celle-ci met à jour
 * l'acceptation d'un compte existant (`settleTermsAfterLogin`).
 */
function startTerms(req: NextRequest, localeFromPage: boolean): { termsAccepted: boolean; termsAcceptedNow: boolean } {
  const termsAccepted = localeFromPage && req.nextUrl.searchParams.get(OAUTH_TERMS_PARAM) === String(TERMS_VERSION);
  const termsAcceptedNow = termsAccepted && req.nextUrl.searchParams.get(OAUTH_TERMS_NOW_PARAM) === "1";
  return { termsAccepted, termsAcceptedNow };
}

/**
 * Refus d'un départ, avant tout état posé : rattachement sans session ou
 * au-delà de son plafond, fournisseur en pause (il étrangle le site,
 * `oauth-errors.ts`) — inutile de promener le visiteur sur son écran de
 * consentement pour lui annoncer au retour que la connexion est indisponible.
 */
async function refuseStart(
  base: string,
  provider: OAuthProvider,
  intent: OAuthIntent,
  locale: Locale,
): Promise<NextResponse | null> {
  if (intent === "LINK") {
    const user = await getCurrentUser();
    if (!user) return loginFailure(base, provider, "session", locale);
    if (enforceRateLimit(OAUTH_LINK_START_RULE, `${user.id}:${(await currentTokenHash()) || "no-session"}`)) {
      return linkFailure(base, provider, TOO_MANY_REQUESTS, locale);
    }
  }
  if (isOAuthProviderPaused(provider)) {
    return callbackFailure(intent === "LINK", base, provider, locale, ["OAUTH_FAILED", "unavailable"]);
  }
  return null;
}

/**
 * Départ : pose l'état et envoie le navigateur chez le fournisseur.
 *
 * `intent=link` **exige une session ici**, et non au retour. Les deux contrôles
 * existent (voir {@link completeOAuth}), mais celui-ci a une valeur propre : il
 * évite de promener quelqu'un chez Discord pour lui annoncer au retour qu'il
 * n'était pas connecté.
 */
export async function startOAuth(req: NextRequest, provider: OAuthProvider): Promise<NextResponse> {
  const base = getAppBaseUrl(req.url);
  const requestedLocale = req.nextUrl.searchParams.get(OAUTH_LOCALE_PARAM);
  const locale: Locale = isLocale(requestedLocale) ? requestedLocale : DEFAULT_LOCALE;
  // Filtrée dès l'aller : rien d'étranger au site n'entre dans le cookie d'état.
  // Scellée **dans la langue du départ** (`/en/…`, lot 6) : le cookie ne porte
  // pas de champ de plus, la langue se relit dans la destination au retour.
  const redirectTo = sealedReturnPath(req.nextUrl.searchParams.get("redirect"), locale);
  const intent: OAuthIntent = req.nextUrl.searchParams.get("intent") === "link" ? "LINK" : "LOGIN";
  // Ce que la route de départ — un `GET` sans contrôle de provenance, qu'un
  // autre site peut faire ouvrir — scelle de la page de départ (langue du
  // compte, lot 9-3 ; conditions cochées) ne vaut que pour un départ **prouvé**
  // cliqué sur une page du site (`startedOnSitePage`) : un lien posé ailleurs
  // ne choisit ni l'un ni l'autre. Sans preuve, la langue reste telle qu'elle
  // est, et une inscription se voit redemander les conditions (« terms »).
  const localeFromPage = startedOnSitePage(req);
  const { termsAccepted, termsAcceptedNow } = startTerms(req, localeFromPage);

  // Départ d'une connexion : aucun plafond (seul le retour en a un,
  // `OAUTH_CALLBACK_RULE`) — il ne lit pas la base et ne fait aucun appel
  // sortant, un cookie et une redirection comme une page, et un seau par
  // réseau laissait un client d'une adresse partagée fermer la connexion à tous
  // les autres. Un rattachement est plafonné par session, une fois la session
  // lue (`OAUTH_LINK_START_RULE`, qu'aucune autre session ne peut épuiser) : le
  // plafond borne les rattachements lancés, pas cette lecture.
  const refused = await refuseStart(base, provider, intent, locale);
  if (refused) return refused;

  const state = crypto.randomBytes(24).toString("hex");
  // PKCE (RFC 7636) : le vérificateur reste dans le cookie d'état, seule son
  // empreinte part chez le fournisseur. Un code d'autorisation intercepté
  // (journal, `Referer`, extension) ne s'échange pas sans lui.
  const client = OAUTH_CLIENTS[provider];
  const { codeVerifier, codeChallenge } = pkcePair(client.pkce);

  try {
    const authorizationUrl = client.authorizationUrl(state, codeChallenge);
    await saveOAuthState({
      provider,
      state,
      redirectTo,
      intent,
      termsAccepted,
      termsAcceptedNow,
      localeFromPage,
      codeVerifier,
    });
    return NextResponse.redirect(authorizationUrl);
  } catch (error) {
    const missing = isMissingConfiguration(error);
    // **Un rattachement échoue sur `/profil`, pas sur `/connexion`.** Celui qui
    // clique « Rattacher » est connecté et vient de la page de son compte :
    // l'envoyer sur la page de connexion lui ferait croire que sa session a
    // sauté, et lui ferait perdre l'écran où il était. Seul le défaut de session
    // ci-dessus mène ailleurs, et pour cause.
    if (intent === "LINK") {
      return linkFailure(base, provider, missing ? "NOT_CONFIGURED" : "OAUTH_FAILED", locale);
    }
    return loginFailure(base, provider, missing ? "not_configured" : "unavailable", locale);
  }
}

/**
 * Retour : vérifie l'état, lit l'identité, puis ouvre une session ou rattache.
 *
 * Trois contrôles avant toute écriture, dans cet ordre :
 *
 * 1. le rappel porte bien un `code` et un `state` ;
 * 2. le cookie d'état existe, son `state` correspond (en temps constant,
 *    {@link oauthStateMatches}), et il a été émis **pour ce
 *    fournisseur-ci** — sans quoi un état obtenu sur la porte Google serait
 *    recevable sur celle de Blizzard ;
 * 3. la destination est refiltrée : le cookie n'est pas signé, il ne fait pas
 *    foi (`lib/shared/safe-redirect.ts`).
 */
export async function completeOAuth(req: NextRequest, provider: OAuthProvider): Promise<NextResponse> {
  const base = getAppBaseUrl(req.url);
  const code = req.nextUrl.searchParams.get("code");
  const state = req.nextUrl.searchParams.get("state");

  // Le cookie est consommé **quoi qu'il arrive** : un état qui ne sert pas est
  // un état qui a échoué, et le laisser en place le rendrait rejouable dix
  // minutes durant.
  const saved = await consumeOAuthState();

  // Un rattachement lancé depuis `/profil` revient sur `/profil`, même quand il
  // échoue avant la lecture de l'identité — annulé chez le fournisseur (rappel
  // sans `code`), ou revenu avec un état qui ne correspond pas. L'intention est
  // lue **dans le cookie**, jamais dans l'URL, et seulement s'il a été émis pour
  // cette porte-ci : sinon rien ne dit qu'il s'agissait d'un rattachement, et la
  // page de connexion reste la seule destination honnête.
  const linking = saved?.intent === "LINK" && saved.provider === provider;
  // Langue du départ, relue dans la destination scellée (jamais dans l'URL du
  // rappel, fixée chez le fournisseur) ; sans cookie, le français.
  const locale = sealedReturnLocale(saved?.redirectTo);
  if (!code || !state) {
    return callbackFailure(linking, base, provider, locale, ["LINK_CANCELLED", "params"]);
  }
  if (!saved || !oauthStateMatches(state, saved.state) || saved.provider !== provider) {
    return callbackFailure(linking, base, provider, locale, ["LINK_STATE_MISMATCH", "state"]);
  }
  // Plafond réservé juste avant l'échange du code chez le fournisseur, seule
  // requête sortante de la route (`reserveOAuthCallback`) : le réseau
  // (`OAUTH_CALLBACK_RULE`, IPv4 ou `/64`), et en IPv6 son `/56` et son `/48`
  // sous un plafond large, puis les **échecs** du `/64`, du `/56` et du `/48`,
  // rendus quand le fournisseur accepte le code — un `/56` partagé par des
  // voisins (un `/64` par téléphone) ne se partage que ses échecs, et un seul
  // `/64` n'en remplit qu'un dixième. **Après** l'état : un retour sans cookie d'état, ou dont l'état
  // ne correspond pas, ne coûte rien (lien périmé, onglet rouvert). Le cookie
  // d'état n'est pas signé : un client qui fabrique le sien passe ce contrôle
  // et compte, comme un vrai retour — le plafond borne alors ses appels au
  // fournisseur. Le cookie est déjà consommé : un retour refusé ne se rejoue pas.
  // Fournisseur qui étrangle le site (429 récent) : on ne l'appelle plus le
  // temps de son `Retry-After`, sans rien compter (`oauth-errors.ts`).
  if (isOAuthProviderPaused(provider)) {
    return callbackFailure(linking, base, provider, locale, ["OAUTH_FAILED", "unavailable"]);
  }
  const reservation = reserveOAuthCallback(req);
  if (reservation.refused) {
    return callbackFailure(linking, base, provider, locale, [TOO_MANY_REQUESTS, "rate_limited"]);
  }

  let identity: OAuthIdentity;
  try {
    identity = await OAUTH_CLIENTS[provider].fetchIdentity(code, saved.codeVerifier);
  } catch (error) {
    settleExchangeFailure(provider, reservation.succeeded, error);
    return identityFailure(base, provider, saved.intent, error, locale);
  }
  reservation.succeeded();

  if (saved.intent === "LINK") return completeLink(base, provider, identity, locale);
  return completeLogin(base, provider, identity, saved, locale);
}

/** Refus d'un retour : sur `/profil` pour un rattachement (`[codeRattachement, motifConnexion]`), sinon sur `/connexion`. */
function callbackFailure(
  linking: boolean,
  base: string,
  provider: OAuthProvider,
  locale: Locale,
  [linkCode, loginKind]: [string, string],
): NextResponse {
  return linking ? linkFailure(base, provider, linkCode, locale) : loginFailure(base, provider, loginKind, locale);
}

/**
 * Échange du code en échec. Seul un code **refusé** par le fournisseur
 * (`invalid_grant`) compte comme un échec : configuration absente ou refusée,
 * panne (5xx), étranglement (429) ou erreur réseau ne disent rien d'un code
 * forgé, et les compter fermait la connexion à toute une salle le temps d'une
 * panne. Un 429 met en plus le fournisseur en pause (`oauth-errors.ts`).
 */
function settleExchangeFailure(provider: OAuthProvider, refund: () => void, error: unknown): void {
  if (!isOAuthCodeRejected(error)) refund();
  if (error instanceof OAuthProviderThrottledError) pauseOAuthProvider(provider, error.retryAfterMs);
}

/** Lecture de l'identité refusée par le fournisseur (ou configuration absente). */
function identityFailure(
  base: string,
  provider: OAuthProvider,
  intent: OAuthIntent,
  error: unknown,
  locale: Locale,
): NextResponse {
  const missing = isMissingConfiguration(error);
  if (intent === "LINK") {
    return linkFailure(base, provider, missing ? "NOT_CONFIGURED" : "OAUTH_FAILED", locale);
  }
  // Le fournisseur étrangle le site : même message que pendant la pause qui
  // suit, pas « oauth » (qui accuse le navigateur).
  if (error instanceof OAuthProviderThrottledError) return loginFailure(base, provider, "unavailable", locale);
  return loginFailure(base, provider, missing ? "not_configured" : "oauth", locale);
}

/** Retour d'un rattachement : session relue, identité posée, retour sur `/profil`. */
async function completeLink(
  base: string,
  provider: OAuthProvider,
  identity: OAuthIdentity,
  locale: Locale,
): Promise<NextResponse> {
  // Relue ici et pas seulement au départ : dix minutes séparent les deux, et
  // la session a pu expirer ou changer entre-temps. Rattacher sur la foi du
  // seul cookie d'état poserait une porte d'entrée sur un compte que plus rien
  // ne prouve être celui de l'appelant.
  const user = await getCurrentUser();
  if (!user) return loginFailure(base, provider, "session", locale);

  let outcome: OAuthLinkOutcome;
  try {
    outcome = await linkOAuthIdentity(user.id, identity);
  } catch (error) {
    // **Seuls les refus nommés voyagent.** `linkOAuthIdentity` ne lève pas que
    // ses trois refus : tout ce que `mysql2` fait remonter le traverse, et ce
    // message-ci finit dans une URL — donc dans l'historique du navigateur, le
    // `Referer` de la requête suivante et les journaux de chaque relais. Le
    // joueur, lui, ne verrait rien : le registre français retombe sur sa
    // phrase générique, ce qui rend la fuite parfaitement discrète.
    const message = (error as Error).message;
    return linkFailure(base, provider, isLinkRefusal(message) ? message : "LINK_FAILED", locale);
  }
  // Rattachement (Battle.net : BattleTag vérifié ; Discord) : l'invitation à
  // certifier retenue pour ce compte — et pour ses coéquipiers — ne vaut plus
  // (`CERTIFICATION_PROMPT.md`). Sans l'attendre : le compte est oublié
  // sur-le-champ, ses coéquipiers après la relecture de son équipe.
  void forgetCertificationPromptsAround(user.id);

  const url = new URL(localeHref(PROFILE_PATH, locale), base);
  url.searchParams.set("connected", OAUTH_PROVIDER_SLUGS[provider]);
  // Une identité **déjà** rattachée vient d'être relue, pas ajoutée : le
  // profil le dit autrement (« rattaché » serait faux, il l'était déjà).
  if (outcome === "REFRESHED") url.searchParams.set("refreshed", "1");
  return NextResponse.redirect(url);
}

/** Retour d'une connexion : compte retrouvé ou créé, session ouverte. */
async function completeLogin(
  base: string,
  provider: OAuthProvider,
  identity: OAuthIdentity,
  saved: OAuthStatePayload,
  locale: Locale,
): Promise<NextResponse> {
  try {
    // L'acceptation voyage dans le cookie d'état, scellée à l'aller comme
    // l'intention : lue dans l'URL du rappel, elle serait choisie par
    // l'appelant.
    const userId = await createOrGetOAuthUser(identity, {
      termsAccepted: saved.termsAccepted,
      acceptedNow: saved.termsAcceptedNow,
    });
    await createSession(userId, `LOGIN_${provider}`);
    // La langue du compte suit celle de la page d'où l'on s'est connecté
    // (lot 9-3, `lib/server/users/account-locale.ts`) ; jamais bloquant. Un
    // départ qui ne vient pas, preuve à l'appui, d'une page du site ne la
    // change pas (`localeFromPage`) : il n'a pas choisi de langue.
    if (saved.localeFromPage) await recordLoginLocale(userId, locale);
  } catch (error) {
    // Un compte neuf sans les conditions acceptées : la page de connexion le
    // dit, plutôt qu'un « échec de connexion » qui ferait réessayer pour rien.
    if ((error as Error).message === TERMS_REQUIRED) return loginFailure(base, provider, "terms", locale);
    // Compte suspendu : l'exposé de la décision voyage dans un cookie
    // `httpOnly` de courte durée, jamais dans l'URL — il porte un motif, que
    // l'historique du navigateur et les journaux des relais n'ont pas à garder.
    // Chemin `/` et non `/connexion` : la page de connexion vit aussi sous
    // `/en/connexion`, qu'un cookie borné à `/connexion` n'atteindrait pas.
    // Seul le middleware le lit, et seulement sur la page de connexion, qu'il
    // compare sans préfixe de langue (`middleware.ts`).
    // Suppression demandée il y a moins de trente jours : l'écran de
    // réactivation, jamais une session ouverte en silence (le ticket est déjà
    // en cookie, `createSession`).
    if (error instanceof AccountPendingDeletionError) {
      return NextResponse.redirect(new URL(localeHref(REACTIVATION_PATH, locale), base));
    }
    // Délai de réactivation écoulé : ni session ni réactivation, une phrase.
    if (error instanceof AccountDeletedError) {
      return loginFailure(base, provider, "deleted", locale);
    }
    if (error instanceof AccountSuspendedError) {
      const response = loginFailure(base, provider, "suspended", locale);
      response.cookies.set(SUSPENSION_NOTICE_COOKIE, encodeSuspensionNotice(error.notice), {
        httpOnly: true,
        sameSite: "lax",
        secure: process.env.NODE_ENV === "production",
        path: "/",
        maxAge: SUSPENSION_NOTICE_COOKIE_MAX_AGE_SECONDS,
      });
      return response;
    }
    // Poivre absent en production : le ticket de réactivation ne peut pas être
    // scellé, et l'écran de réactivation ne s'ouvre pas. Dit tel quel (le
    // bouton ne marchera pas tant que la configuration manque) et nommé dans
    // le journal, plutôt qu'un « échec de connexion » qui ferait réessayer.
    if ((error as Error).message === LOGIN_CODE_PEPPER_NOT_CONFIGURED) {
      console.error("[auth] LOGIN_CODE_PEPPER absent ou trop court : réactivation de compte impossible — docs/ENVIRONMENT.md");
      return loginFailure(base, provider, "reactivation_unavailable", locale);
    }
    return loginFailure(base, provider, "oauth", locale);
  }

  // Refiltrée (le cookie ne fait pas foi), puis rendue dans la langue du départ.
  return NextResponse.redirect(new URL(loginDestination(saved.redirectTo || DEFAULT_REDIRECT, locale), base));
}
