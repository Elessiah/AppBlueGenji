import { defineConfig, devices } from "@playwright/test";

/**
 * Configuration Playwright pour les tests E2E navigateur de BlueGenji Esport.
 *
 * Le serveur dev Next.js est démarré automatiquement sur un port dédié (3100 par
 * défaut, surchargeable via `E2E_PORT`) afin de NE PAS réutiliser un éventuel
 * `npm run dev` déjà lancé avec le `.env` du développeur. Cibler une instance
 * externe via `E2E_BASE_URL`. Voir `e2e/README.md` pour les prérequis.
 *
 * Déterminisme du bypass d'auth : `DEV_AUTH_USER_ID` est imposé explicitement au
 * serveur de test (et a priorité sur le `.env`, que Next.js n'écrase pas) :
 *  - non authentifié (défaut)        → `""`  → bypass désactivé, les routes
 *    `(secured)` rendent la carte « Connexion requise » (cf. `auth.spec.ts`).
 *    Vérifié sur un poste dont le `.env` pose un identifiant : la valeur vide
 *    survit au chargement de `@next/env`, `/api/profile` répond 401 ;
 *  - authentifié (`E2E_AUTH_USER`)   → cet id → bypass actif (cf. `tournaments.spec.ts`).
 */
const PORT = process.env.E2E_PORT || "3100";
const baseURL = process.env.E2E_BASE_URL || `http://localhost:${PORT}`;

export default defineConfig({
  testDir: "./e2e",
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,
  // Les parcours authentifiés partagent une unique identité bypass (DEV_AUTH) :
  // ils ne sont pas parallélisables. On sérialise dès que le bypass est actif.
  workers: process.env.CI || process.env.E2E_AUTH_USER ? 1 : undefined,
  reporter: process.env.CI ? [["list"], ["html", { open: "never" }]] : "list",

  // Une assertion d'URL qui suit une navigation du routeur client attend en
  // réalité une compilation : le serveur de développement compile chaque page à
  // sa première demande. Sous plusieurs workers — le défaut local, le CI n'en a
  // qu'un —, cette compilation dépassait les 5 s par défaut, et un test
  // échouait sur une page encore affichée (le refus du consentement RGPD, qui
  // mène à `/`). Le délai est donc posé ici, pour toute la suite, et non sur la
  // seule assertion où la panne s'est vue.
  expect: { timeout: 15_000 },
  // Sous plusieurs workers, le serveur de développement rend chaque page en 3 à
  // 13 s (mesuré, `GET /geti-info/lfp … in 11943ms`) : un test qui enchaîne trois
  // rendus — chargement, filtre, réinitialisation (`geti-info.spec.ts`) — prenait
  // 27-28 s quand il passait et dépassait les 30 s par défaut une passe sur deux,
  // alors qu'il réussit seul. Le budget d'un test couvre donc plusieurs attentes.
  timeout: 60_000,

  use: {
    baseURL,
    trace: "on-first-retry",
    screenshot: "only-on-failure",
  },

  projects: [
    {
      name: "chromium",
      use: { ...devices["Desktop Chrome"] },
    },
  ],

  // Démarre le serveur de test seulement si on ne cible pas une URL externe déjà servie.
  webServer: process.env.E2E_BASE_URL
    ? undefined
    : {
        command: `npm run dev -- --port ${PORT}`,
        url: `http://localhost:${PORT}`,
        // Toujours un serveur neuf : évite de réutiliser un dev server lancé
        // avec un bypass d'auth (DEV_AUTH_USER_ID) qui fausserait les assertions.
        reuseExistingServer: false,
        timeout: 120_000,
        env: {
          // Les redirections absolues du middleware suivent `APP_URL` : un `.env` qui vise `:3000` les
          // enverrait vers un port sans serveur (`ERR_CONNECTION_REFUSED`, `i18n.spec.ts`).
          APP_URL: baseURL,
          DEV_AUTH_USER_ID: process.env.E2E_AUTH_USER ?? "",
        },
      },
});
