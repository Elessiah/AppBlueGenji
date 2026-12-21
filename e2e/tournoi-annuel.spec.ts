import { test, expect, type Page } from "./helpers/test";

/**
 * E2E du mode « Tournoi annuel » (parcours authentifié admin/arbitre).
 *
 * PRÉREQUIS (sinon les tests sont ignorés automatiquement) :
 *  - une base MySQL accessible avec les `DB_*` configurés ;
 *  - `DEV_AUTH_USER_ID` défini sur un user **admin/arbitre** existant ;
 *  - le même id exporté en `E2E_AUTH_USER` pour activer ce fichier.
 *
 * Voir `e2e/README.md` et `docs/features/BG_SURVIE_MODE.md`.
 */
const authConfigured = !!process.env.E2E_AUTH_USER;

async function isReferee(page: Page): Promise<boolean> {
  const me = await page.request.get("/api/auth/me");
  if (!me.ok()) return false;
  const user = (await me.json())?.user;
  if (!user) return false;
  // `can(user, "tournaments")` : admin OU rôle ARBITRE.
  return Boolean(user.isAdmin) || (Array.isArray(user.roles) && user.roles.includes("ARBITRE"));
}

test.describe("Tournoi annuel (authentifié)", () => {
  test.skip(  // NOSONAR typescript:S1607 — skip conditionnel, sa raison est le second argument
    !authConfigured,
    "Définir E2E_AUTH_USER (+ DEV_AUTH_USER_ID admin/arbitre et DB) pour activer ce parcours.",
  );

  test("le formulaire révèle les réglages d'endurance et masque la petite finale", async ({
    page,
  }) => {
    await page.goto("/tournois/creer");
    if (!(await isReferee(page))) {
      test.skip(true, "L'utilisateur bypass courant n'a pas la permission tournois.");  // NOSONAR typescript:S1607 — skip conditionnel, sa raison est le second argument
    }
    await expect(page).toHaveURL(/\/tournois\/creer/);

    const formatSelect = page.locator('select:has(option[value="BG_SURVIE"])');
    await expect(formatSelect).toBeVisible();

    // SINGLE (défaut) : petite finale proposée, pas de réglage d'endurance.
    await formatSelect.selectOption("SINGLE");
    await expect(page.locator("#third-place")).toBeVisible();
    await expect(page.locator("#endurance-points")).toHaveCount(0);

    // Tournoi annuel : capital visible (défaut 9), petite finale masquée.
    await formatSelect.selectOption("BG_SURVIE");
    const pointsInput = page.locator("#endurance-points");
    await expect(pointsInput).toBeVisible();
    await expect(pointsInput).toHaveValue("9");
    await expect(page.locator("#third-place")).toHaveCount(0);
  });

  test("crée un Tournoi annuel et affiche la vue dédiée", async ({ page }) => {
    await page.goto("/tournois/creer");
    if (!(await isReferee(page))) {
      test.skip(true, "L'utilisateur bypass courant n'a pas la permission tournois.");  // NOSONAR typescript:S1607 — skip conditionnel, sa raison est le second argument
    }

    const name = `E2E Tournoi annuel ${Date.now()}`;
    await page.getByPlaceholder("Mon tournoi").fill(name);

    const formatSelect = page.locator('select:has(option[value="BG_SURVIE"])');
    await formatSelect.selectOption("BG_SURVIE");
    await page.locator("#endurance-points").fill("7");

    await page.getByRole("button", { name: /Créer le tournoi/ }).click();

    // Redirection vers la page détail du tournoi créé.
    await expect(page).toHaveURL(/\/tournois\/\d+$/);
    await expect(page.getByRole("heading", { name })).toBeVisible();

    // La page détail rend bien le format « Tournoi annuel » et ses sections.
    await expect(page.getByText("Tournoi annuel", { exact: true }).first()).toBeVisible();
    await expect(page.getByRole("heading", { name: /^Inscriptions/ })).toBeVisible();
  });
});

test.describe("Formulaire de création — Tournoi annuel (public gating)", () => {
  test("la permission tournois est requise pour accéder au formulaire", async ({ page }) => {
    test.skip(  // NOSONAR typescript:S1607 — skip conditionnel, sa raison est le second argument
      !authConfigured,
      "Nécessite E2E_AUTH_USER pour vérifier le gating de permission.",
    );
    await page.goto("/tournois/creer");
    // Un non-arbitre est redirigé hors du formulaire ; un arbitre y reste.
    if (await isReferee(page)) {
      await expect(page).toHaveURL(/\/tournois\/creer/);
    } else {
      await expect(page).not.toHaveURL(/\/tournois\/creer/);
    }
  });
});
