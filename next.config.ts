import path from "node:path";
import type { NextConfig } from "next";

import { LOCALE_REWRITES } from "./lib/shared/locale-rewrites";

/**
 * Configuration par requête de `next-intl` (messages et formats, **sans son
 * routage** — `docs/features/I18N.md`), que la bibliothèque importe sous le nom
 * `next-intl/config`.
 *
 * Désignée par deux alias, et non par `createNextIntlPlugin` : le greffon ne
 * fait rien d'autre pour ce site, mais son module charge à l'import l'extracteur
 * de messages, donc le binaire natif de `@swc/core` — un binaire de plus à
 * réussir à charger à chaque `next build`, `next dev` et lecture de ce fichier
 * (tests compris), pour une fonction qu'on n'utilise pas.
 */
const I18N_REQUEST_CONFIG = "./lib/server/i18n-request.ts";

/**
 * En-têtes de sécurité posés sur **toutes** les réponses.
 *
 * Le site n'en envoyait aucun. Trois manquaient vraiment, et ce sont les trois
 * qui ne demandent aucune adaptation du code :
 *
 * - `X-Content-Type-Options: nosniff` — le site sert des fichiers téléversés
 *   (`/api/uploads/…`) et une image relayée depuis un CDN tiers
 *   (`/api/landing/sponsors/[id]/logo`, qui le pose déjà pour son compte).
 *   Tous sont réencodés ou filtrés par type, mais l'interdiction de deviner un
 *   type plus permissif que celui qu'on annonce ne doit pas dépendre de la
 *   route qui a pensé à l'écrire.
 * - `Referrer-Policy: strict-origin-when-cross-origin` — sans elle, l'URL
 *   complète part chez le tiers qu'on visite. Les fiches de tournoi, d'équipe
 *   et de joueur portent des identifiants dans leur chemin, et la page de
 *   connexion porte sa destination en paramètre.
 * - `X-Frame-Options: SAMEORIGIN` — le site n'a aucune fonction d'intégration,
 *   donc rien à perdre. `SameSite=lax` sur le cookie de session couvre déjà
 *   l'essentiel (il ne part pas dans un cadre d'un autre domaine, la page
 *   encadrée s'y affiche déconnectée) ; celui-ci ferme le cas résiduel et ne
 *   coûte rien.
 *
 * La `Content-Security-Policy` n'est **pas** ici, et pas par omission : elle
 * porte un nonce qui change à chaque réponse, alors que cette liste est
 * statique. Elle vit donc dans le middleware, seul endroit qui voie une
 * requête — voir `middleware.ts` et `lib/shared/csp.ts`.
 *
 * Toujours pas de `Strict-Transport-Security` : le chiffrement se termine au
 * reverse proxy, c'est à lui de l'annoncer — et posé ici, il s'appliquerait
 * aussi à un déploiement servi en clair.
 */
const SECURITY_HEADERS = [
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "X-Frame-Options", value: "SAMEORIGIN" },
];

/** Anciennes adresses d'image d'un tournoi → la route `/og/`, dans la langue du chemin. */
const OLD_TOURNAMENT_IMAGE_REDIRECTS = (["", "/suivre"] as const).flatMap((area) =>
  (["fr", "en"] as const).map((locale) => ({
    source: `${locale === "en" ? "/en" : ""}${area}/tournois/:id([0-9]{1,10})/opengraph-image:hash(-[A-Za-z0-9]+)?`,
    destination: `/og/${locale}/tournament-:id.png`,
    permanent: false,
  })),
);

/**
 * Pages de règles parties : le Tournoi annuel s'appelait « BlueGenji Survie »,
 * et la Survie par coupes n'existe plus — son adresse mène à la liste des modes.
 */
const OLD_RULES_REDIRECTS = (["", "/en"] as const).flatMap((prefix) => [
  { source: `${prefix}/regles/bluegenji-survie`, destination: `${prefix}/regles/tournoi-annuel`, permanent: true },
  { source: `${prefix}/regles/survie`, destination: `${prefix}/regles`, permanent: true },
]);

/** Leurs images d'aperçu : un message déjà partagé redemande encore l'ancienne adresse. */
const OLD_RULES_IMAGE_REDIRECTS = (["fr", "en"] as const).flatMap((locale) => [
  { source: `/og/${locale}/rules-bluegenji-survie.png`, destination: `/og/${locale}/rules-tournoi-annuel.png`, permanent: false },
  { source: `/og/${locale}/rules-survie.png`, destination: `/og/${locale}/rules.png`, permanent: false },
]);

const nextConfig: NextConfig = {
  /**
   * Ne pas annoncer le serveur qui rend la page.
   *
   * Next pose `X-Powered-By: Next.js` sur **toutes** ses réponses, et la
   * production le servait à chaque visiteur. Ce n'est pas une faille : c'est un
   * renseignement offert, qui dit quelle famille d'avis de sécurité consulter
   * avant même d'avoir sondé le site.
   *
   * Corrigé **ici** et non dans nginx, alors que le reverse proxy sait le
   * retirer (`proxy_hide_header`) : cette configuration-là n'est pas versionnée
   * dans ce dépôt, elle est partagée avec un autre site, et elle ne suivrait
   * pas un déploiement fait ailleurs. Les trois `proxy_hide_header` qui y
   * figurent servent d'ailleurs un tout autre but — ils écartent les doublons
   * des en-têtes que nginx repose lui-même, pas celui-ci, qu'aucun des deux
   * n'émettait.
   */
  poweredByHeader: false,

  /**
   * L'optimiseur d'images (`/_next/image`) n'accepte que la qualité que le
   * site demande (75, celle par défaut de `<Image>`, aucune page n'en pose
   * d'autre). Sans cette liste, Next 15 acceptait toute qualité de 1 à 100 :
   * un client faisait réencoder cent fois chaque image et chaque largeur, des
   * passages de `sharp` qu'aucun plafond ne bornait (la lecture interne d'un
   * fichier téléversé arrive sans adresse, hors `UPLOAD_READ_RULE`).
   *
   * `localPatterns` : les seules adresses locales qu'il relaie. Sans elle, Next
   * acceptait toute adresse du site, requête comprise — or la clé de son cache
   * est l'adresse entière : `?n=1`, `?n=2`… faisaient réencoder la même image à
   * chaque fois (un fichier de cache de plus chaque fois), et
   * `url=/api/landing/…` faisait tourner une route publique par une lecture
   * interne sans adresse, hors de tout plafond. Les fichiers téléversés et les
   * images de `public/` se demandent **sans requête** ; le relais du logo d'un
   * partenaire garde son `?v=`, que la route vérifie : seule la requête exacte
   * `?v=<version du logo actuel>` est servie — `v` absent, faux, ou tout autre
   * paramètre ajouté est un 404, jamais mis en cache.
   */
  images: {
    qualities: [75],
    localPatterns: [
      { pathname: "/api/uploads/**", search: "" },
      { pathname: "/uploads/**", search: "" },
      { pathname: "/*.webp", search: "" },
      { pathname: "/*.png", search: "" },
      { pathname: "/api/landing/sponsors/*/logo" },
    ],
  },

  /**
   * Le bouton « N » des outils de développement de Next occupait le coin
   * bas-gauche, **sous** le bouton d'accessibilité, et interceptait ses clics.
   * Sans effet en production, où l'indicateur n'existe pas.
   */
  devIndicators: { position: "top-right" },

  /**
   * Racine publique figée **à la compilation** pour le middleware.
   *
   * Sous `next start`, le middleware tourne dans le bac à sable edge, qui ne
   * reçoit pas `APP_URL` (ni aucune variable de `.env.production` qu'il
   * n'aurait pas déclarée) : ses renvois `/en` → `/` partaient sur l'origine
   * interne `localhost:3000` (constaté en production le 2026-10-06). Une clé à
   * part plutôt que `APP_URL` elle-même, pour ne pas figer celle-ci dans tout
   * le serveur. Absente quand `APP_URL` l'est (développement, E2E) : le
   * middleware retombe alors sur l'origine de la requête.
   */
  ...(process.env.APP_URL ? { env: { BG_PUBLIC_ORIGIN: process.env.APP_URL } } : {}),

  // `next-intl/config` → {@link I18N_REQUEST_CONFIG}, pour Turbopack (`next
  // dev`, chemin relatif exigé) comme pour webpack (`next build`, chemin absolu).
  turbopack: { resolveAlias: { "next-intl/config": I18N_REQUEST_CONFIG } },
  webpack(config: { context?: string; resolve?: { alias?: Record<string, string> } }) {
    config.resolve ??= {};
    config.resolve.alias = {
      ...config.resolve.alias,
      "next-intl/config": path.resolve(config.context ?? process.cwd(), I18N_REQUEST_CONFIG),
    };
    return config;
  },

  async headers() {
    return [{ source: "/:path*", headers: SECURITY_HEADERS }];
  },

  /**
   * Les anciennes images d'un tournoi (`/tournois/<id>/opengraph-image[-<empreinte>]`
   * et `/suivre/tournois/<id>/…`), supprimées avec les images versionnées de
   * `/og/<langue>/tournament-<id>.png` (`SHARE_EMBEDS.md`) : les liens déjà
   * collés dans Discord ou X ne retombent pas sur une 404, qui ferait perdre
   * l'image de l'encart au prochain rechargement. Temporaire (307) : la carte
   * vit, elle change avec le tournoi.
   */
  async redirects() {
    return [...OLD_TOURNAMENT_IMAGE_REDIRECTS, ...OLD_RULES_REDIRECTS, ...OLD_RULES_IMAGE_REDIRECTS];
  },

  /**
   * `/en/…` → `/…`, pour les seules requêtes que le middleware a marquées
   * anglaises (`lib/shared/locale-rewrites.ts`). En `beforeFiles` : passées
   * juste après le middleware, avant toute route — `/en/regles` n'existe pas
   * dans `app/`.
   */
  async rewrites() {
    return { beforeFiles: [...LOCALE_REWRITES], afterFiles: [], fallback: [] };
  },
};

export default nextConfig;
