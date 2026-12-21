import { describe, expect, it } from "@jest/globals";
import nextConfig from "@/next.config";
import { parseShareImageSegments } from "@/lib/shared/page-share-cards";
import { RULE_MODE_DEFINITIONS } from "@/lib/shared/rule-mode-definitions";

/**
 * Les en-têtes de sécurité, qui n'existaient pas.
 *
 * Rien ici ne peut être vérifié par un test de comportement — Jest ne sert pas
 * de requête HTTP à travers Next — mais la configuration, elle, se relit : ce
 * test tient la **liste** et son **périmètre**, les deux façons de perdre la
 * protection sans rien casser d'autre (un en-tête retiré, ou un `source` qui
 * cesse de couvrir toutes les routes).
 */
describe("en-têtes de sécurité", () => {
  it("pose les trois en-têtes sur toutes les réponses", async () => {
    const rules = await nextConfig.headers!();

    expect(rules).toHaveLength(1);
    expect(rules[0].source).toBe("/:path*");

    const byKey = new Map(rules[0].headers.map((header) => [header.key, header.value]));
    expect(byKey.get("X-Content-Type-Options")).toBe("nosniff");
    expect(byKey.get("Referrer-Policy")).toBe("strict-origin-when-cross-origin");
    expect(byKey.get("X-Frame-Options")).toBe("SAMEORIGIN");
  });

  it("n'annonce ni CSP ni HSTS", async () => {
    // Les deux sont absents de **cette** liste, et pour deux raisons opposées.
    // La CSP existe bel et bien (`middleware.ts`), mais elle porte un nonce qui
    // change à chaque réponse : elle ne peut pas vivre dans une liste statique.
    // HSTS, lui, n'existe nulle part côté application — le chiffrement se
    // termine au reverse proxy, c'est à lui de l'annoncer, et posé ici il
    // s'appliquerait aussi à un déploiement servi en clair.
    const rules = await nextConfig.headers!();
    const keys = rules[0].headers.map((header) => header.key);

    expect(keys).not.toContain("Content-Security-Policy");
    expect(keys).not.toContain("Content-Security-Policy-Report-Only");
    expect(keys).not.toContain("Strict-Transport-Security");
  });

  it("n'annonce pas le serveur qui rend la page", () => {
    // Next pose `X-Powered-By: Next.js` par défaut, et la production le servait
    // à chaque visiteur. Le drapeau est l'unique façon de le taire à la source ;
    // le retirer du reverse proxy ne suivrait pas un déploiement fait ailleurs.
    expect(nextConfig.poweredByHeader).toBe(false);
  });
});

describe("anciennes images d'un tournoi", () => {
  it("renvoient vers la route /og/<langue>/tournament-<id>.png, dans la langue du chemin", async () => {
    const rules = await nextConfig.redirects!();
    const bySource = new Map(rules.map((rule) => [rule.source, rule.destination]));

    expect(bySource.get("/tournois/:id([0-9]{1,10})/opengraph-image:hash(-[A-Za-z0-9]+)?")).toBe("/og/fr/tournament-:id.png");
    expect(bySource.get("/suivre/tournois/:id([0-9]{1,10})/opengraph-image:hash(-[A-Za-z0-9]+)?")).toBe("/og/fr/tournament-:id.png");
    expect(bySource.get("/en/tournois/:id([0-9]{1,10})/opengraph-image:hash(-[A-Za-z0-9]+)?")).toBe("/og/en/tournament-:id.png");
    expect(bySource.get("/en/suivre/tournois/:id([0-9]{1,10})/opengraph-image:hash(-[A-Za-z0-9]+)?")).toBe("/og/en/tournament-:id.png");
    const images = rules.filter((rule) => rule.source.includes("/opengraph-image"));
    expect(images).toHaveLength(4);
    expect(images.every((rule) => rule.permanent === false)).toBe(true);
  });
});

describe("anciennes pages de règles", () => {
  it.each<[string, string]>([
    ["/regles/bluegenji-survie", "/regles/tournoi-annuel"],
    ["/regles/survie", "/regles"],
    ["/en/regles/bluegenji-survie", "/en/regles/tournoi-annuel"],
    ["/en/regles/survie", "/en/regles"],
  ])("%s mène pour de bon à %s", async (source, destination) => {
    const rules = await nextConfig.redirects!();

    expect(rules.filter((rule) => rule.source === source)).toEqual([{ source, destination, permanent: true }]);
  });

  it("aucune page de règles en service n'est elle-même redirigée, chaque arrivée existe", async () => {
    const rules = (await nextConfig.redirects!()).filter((rule) => rule.source.includes("/regles"));
    const live = ["", "/en"].flatMap((prefix) => [
      `${prefix}/regles`,
      ...RULE_MODE_DEFINITIONS.map((mode) => `${prefix}/regles/${mode.slug}`),
    ]);

    expect(rules).toHaveLength(4);
    for (const rule of rules) {
      expect(live).not.toContain(rule.source);
      expect(live).toContain(rule.destination);
    }
  });
});

describe("anciennes images d'aperçu des règles", () => {
  it.each<[string, string]>([
    ["rules-bluegenji-survie", "rules-tournoi-annuel"],
    ["rules-survie", "rules"],
  ])("%s mène à la carte %s, qui existe, dans la même langue", async (oldKey, key) => {
    const rules = await nextConfig.redirects!();
    for (const locale of ["fr", "en"]) {
      const source = `/og/${locale}/${oldKey}.png`;
      expect(rules.filter((rule) => rule.source === source)).toEqual([
        { source, destination: `/og/${locale}/${key}.png`, permanent: false },
      ]);
      expect(parseShareImageSegments(locale, `${oldKey}.png`)).toBeNull();
      expect(parseShareImageSegments(locale, `${key}.png`)).toEqual({ locale, key });
    }
  });
});

describe("indicateur de développement de Next", () => {
  it("quitte le coin bas-gauche, où il masquait le bouton d'accessibilité", () => {
    expect(nextConfig.devIndicators).toEqual({ position: "top-right" });
  });
});

describe("optimiseur d'images (revue de sécurité PQ-2)", () => {
  it("nextConfig_images_onlyQuality75", () => {
    // Une seule qualité admise : un client ne fait plus réencoder chaque image
    // cent fois par largeur (lecture interne sans adresse, hors plafond).
    expect(nextConfig.images?.qualities).toEqual([75]);
  });

  it("nextConfig_images_uploadsAndPublicImagesWithoutQueryOnly", () => {
    // Revue de sécurité PQ-2, cycle 2 : la clé du cache est l'adresse entière ;
    // `?n=1`, `?n=2`… faisaient réencoder la même image sans fin.
    expect(nextConfig.images?.localPatterns).toEqual(
      expect.arrayContaining([
        { pathname: "/api/uploads/**", search: "" },
        { pathname: "/uploads/**", search: "" },
        { pathname: "/*.webp", search: "" },
        { pathname: "/*.png", search: "" },
      ]),
    );
  });

  it("nextConfig_images_noApiRouteExceptSponsorLogo", () => {
    // Aucune route publique ne tourne par la lecture interne de l'optimiseur,
    // sans adresse donc hors plafond ; seul le relais du logo d'un partenaire,
    // qui vérifie son `?v=`.
    const apiPatterns = (nextConfig.images?.localPatterns ?? []).filter(
      (pattern) => pattern.pathname?.startsWith("/api/") && pattern.pathname !== "/api/uploads/**",
    );

    expect(apiPatterns).toEqual([{ pathname: "/api/landing/sponsors/*/logo" }]);
  });
});
