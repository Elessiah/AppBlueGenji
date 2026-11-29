import { test, expect, type Page } from "./helpers/test";

/**
 * Page publique des annonces GETI (`/geti-info`, `docs/features/GETI_INFO.md`
 * § Page) : onglets à adresse propre, carte du serveur officiel, fenêtre
 * « Publier », filtres gardés dans l'adresse, version anglaise.
 *
 * La page se lit sans session. La CI n'a pas de base : la liste y est
 * « momentanément indisponible », le reste de la page est rendu quand même —
 * les contrôles qui portent sur des annonces ne jouent que sur une base seedée.
 */
const GETI_INVITE = "https://discord.gg/geti-geeking-time-318519377752227840";

/**
 * Sous plusieurs workers, le serveur de développement rend chaque page de GETI
 * en 3 à 13 s (mesuré, `GET /geti-info/lfp … in 11943ms`) : un test qui enchaîne
 * plusieurs rendus (chargement, filtre au clavier, réinitialisation) prenait
 * 27-28 s quand il passait et dépassait les 30 s par défaut une passe sur deux,
 * alors qu'il réussit seul. Seuls ces tests-là reçoivent ce budget : un test qui
 * pend ailleurs échoue toujours à 30 s.
 */
const MULTI_RENDER_TIMEOUT = 60_000;

/** Sans base (CI), la liste est indisponible et ses filtres ne sont pas rendus : ces contrôles ne jouent pas. */
async function skipWithoutList(page: Page): Promise<void> {
  const unavailable = await page.getByTestId("geti-count").filter({ hasText: /non chargées|not loaded/ }).count();
  test.skip(unavailable > 0, "Liste indisponible : base absente."); // NOSONAR typescript:S1607 — skip conditionnel, sa raison est le second argument
}

test.describe("GETI Info — page publique", () => {
  test("six catégories, chacune à son adresse", async ({ page }) => {
    await page.goto("/geti-info");
    await expect(page.getByRole("heading", { level: 1, name: /GETI Info/ })).toBeVisible();

    const tabs = page.getByRole("navigation", { name: "Je cherche" });
    await expect(tabs.getByRole("link")).toHaveCount(6);
    // `/geti-info` tout court rend les scrims, première case du sélecteur.
    await expect(tabs.getByRole("link").first()).toHaveAttribute("href", "/geti-info/lfs");
    await expect(tabs.getByRole("link", { name: "Un scrim" })).toHaveAttribute("aria-current", "page");
    await expect(page.getByRole("heading", { level: 2, name: "Je cherche un scrim" })).toBeVisible();
    await expect(page.locator('link[rel="canonical"]')).toHaveAttribute("href", /\/geti-info\/lfs$/);
    await expect(tabs.getByRole("link", { name: "Un joueur" })).toHaveAttribute("href", "/geti-info/lfp");

    await tabs.getByRole("link", { name: "Un joueur" }).click();
    await expect(page).toHaveURL(/\/geti-info\/lfp$/);
    await expect(page.getByRole("heading", { level: 2, name: "Je cherche un joueur" })).toBeVisible();
    await expect(tabs.getByRole("link", { name: "Un joueur" })).toHaveAttribute("aria-current", "page");
    await expect(tabs.locator('[aria-current="page"]')).toHaveCount(1);
  });

  test("une catégorie inconnue répond 404", async ({ page }) => {
    const response = await page.goto("/geti-info/inconnue");
    expect(response?.status()).toBe(404);
  });

  test("la carte du serveur officiel de GETI mène à son invitation, sans cadre", async ({ page }) => {
    await page.goto("/geti-info/lft");
    const card = page.getByRole("region", { name: "Serveur Discord officiel de GETI" });
    await expect(card.getByRole("link", { name: /Rejoindre/ })).toHaveAttribute("href", GETI_INVITE);
    await expect(page.locator("iframe")).toHaveCount(0);
  });

  test("« Publier » ouvre une fenêtre vers le salon de la catégorie, refermée par Échap", async ({ page }) => {
    await page.goto("/geti-info/lfstaff");
    const trigger = page.getByRole("button", { name: "Publier une annonce" });
    await trigger.click();

    const dialog = page.getByRole("dialog", { name: "Publier une annonce" });
    await expect(dialog).toBeVisible();
    // Deux options, chacune dans son cadre, avec son propre bouton.
    const ours = dialog.getByRole("region", { name: "Publier sur notre serveur" });
    const geti = dialog.getByRole("region", { name: "Publier via GETI Bot" });
    await expect(ours.getByRole("link", { name: /Ouvrir le salon « Je cherche un staff »/ })).toHaveAttribute(
      "href",
      "https://discord.com/channels/676570513023172637/679323814106103819",
    );
    await expect(ours.getByRole("link", { name: /Rejoindre le Discord BlueGenji/ })).toBeVisible();
    await expect(geti.getByText("GETI — Geeking Time", { exact: true })).toBeVisible();
    await expect(geti.getByRole("link", { name: /Rejoindre.*GETI — Geeking Time/ })).toHaveAttribute("href", GETI_INVITE);
    await expect(dialog.getByRole("link")).toHaveCount(3);
    await expect(dialog.locator("iframe")).toHaveCount(0);

    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(trigger).toBeFocused();
  });

  test("« Créer une alerte » sans session mène à la connexion, refermée par Échap", async ({ page }) => {
    await page.goto("/geti-info/lfp?role=tank");
    const trigger = page.getByRole("button", { name: "Créer une alerte" });
    const dialog = page.getByRole("dialog", { name: "Alertes d'annonces" });
    // Un clic parti avant l'hydratation est perdu : on le rejoue jusqu'à l'ouverture.
    await expect(async () => {
      await trigger.click();
      await expect(dialog).toBeVisible({ timeout: 2_000 });
    }).toPass();
    const login = dialog.getByRole("link", { name: "Se connecter" });
    // Sous le bypass DEV_AUTH, un compte est connecté : la fenêtre montre le formulaire.
    test.skip((await login.count()) === 0, "Session active (bypass DEV_AUTH) : le parcours sans session ne joue pas."); // NOSONAR typescript:S1607 — skip conditionnel, sa raison est le second argument
    await expect(login).toHaveAttribute("href", "/connexion?redirect=%2Fgeti-info%2Flfp%3Frole%3Dtank");

    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(trigger).toBeFocused();
  });

  test("« Create an alert » en anglais", async ({ page }) => {
    await page.goto("/en/geti-info/lft");
    const dialog = page.getByRole("dialog", { name: "Post alerts" });
    // L'annonce de recrutement, en anglais, se referme par « Later » (le traitement commun ne connaît que « Plus tard »).
    const later = page.getByRole("button", { name: "Later", exact: true });
    await expect(async () => {
      if (await later.isVisible()) await later.click({ timeout: 1_000 });
      await page.getByRole("button", { name: "Create an alert" }).click({ timeout: 2_000 });
      await expect(dialog).toBeVisible({ timeout: 2_000 });
    }).toPass();
  });

  test("un filtre coché au clavier s'écrit dans l'adresse, et se réinitialise", async ({ page }) => {
    test.setTimeout(MULTI_RENDER_TIMEOUT);
    await page.goto("/geti-info/lfp");
    await skipWithoutList(page);
    const filters = page.getByRole("form", { name: "Filtres" });
    const tank = filters.getByRole("group", { name: "Rôle" }).getByRole("checkbox", { name: "Tank", exact: true });
    // Rejoué jusqu'à ce que la page réponde : une touche reçue avant l'hydratation ne fait rien.
    await expect(async () => {
      if (!(await tank.isChecked())) {
        await tank.focus();
        await page.keyboard.press("Space");
      }
      await expect(page).toHaveURL(/\/geti-info\/lfp\?role=tank$/, { timeout: 2_000 });
    }).toPass({ timeout: 20_000 });
    await expect(tank).toBeChecked();
    await expect(tank).toBeFocused();

    await filters.getByRole("button", { name: "Réinitialiser tous les filtres" }).click();
    await expect(page).toHaveURL(/\/geti-info\/lfp$/);
    await expect(tank).not.toBeChecked();
  });

  test("une adresse partagée rétablit les filtres ; chaque catégorie n'offre que les siens", async ({ page }) => {
    await page.goto("/geti-info/lfs?rmin=diamond-3&lvl=advanced&day=tue");
    await skipWithoutList(page);
    const filters = page.getByRole("form", { name: "Filtres" });
    await expect(filters.getByLabel("Rang minimum")).toHaveValue("diamond-3");
    await expect(filters.getByRole("checkbox", { name: "Avancé" })).toBeChecked();
    await expect(filters.getByRole("checkbox", { name: "Mardi" })).toBeChecked();
    // Un scrim se cherche par niveau, pas par rôle.
    await expect(filters.getByRole("group", { name: "Rôle" })).toHaveCount(0);
    await expect(page.getByTestId("geti-count")).toBeVisible();
  });

  test("un créneau de nuit reste tel quel dans l'adresse et les listes d'heures", async ({ page }) => {
    await page.goto("/geti-info/lfs?hfrom=22&hto=2");
    await skipWithoutList(page);
    const filters = page.getByRole("form", { name: "Filtres" });
    await expect(filters.getByLabel("Entre (heure)")).toHaveValue("22");
    await expect(filters.getByLabel("et (heure)")).toHaveValue("2");
    // La fin de journée s'écrit « 24h », pas un second « 0h ».
    await expect(filters.getByLabel("et (heure)").locator("option", { hasText: /^24h$/ })).toHaveCount(1);
    await expect(filters.getByLabel("et (heure)").locator("option", { hasText: /^0h$/ })).toHaveCount(0);
  });

  test("base seedée : le créneau de nuit garde l'annonce de 23h à 1h", async ({ page }) => {
    // Scrims passés compris : « ce soir » d'une base seedée la veille est déjà passé.
    await page.goto("/geti-info/lfs?hfrom=22&hto=2&past=1");
    const posts = page.getByTestId("geti-post");
    test.skip((await posts.count()) === 0, "Aucune annonce : base absente ou non seedée."); // NOSONAR typescript:S1607 — skip conditionnel, sa raison est le second argument
    await expect(posts.filter({ hasText: "Team Test Nocturne" })).toHaveCount(1);
    await expect(posts.filter({ hasText: "Team Test Aurore" })).toHaveCount(1);
    // 20h-22h touche la borne de 22h ; « jeudi 20h » (heure seule) n'y tombe pas.
    await expect(posts.filter({ hasText: "Team Test Boréale" })).toHaveCount(1);
    await expect(posts.filter({ hasText: "jeudi 20h" })).toHaveCount(0);
  });

  test("base seedée : texte hors extraits", async ({ page }) => {
    await page.goto("/geti-info/lfp");
    test.skip((await page.getByTestId("geti-post").count()) === 0, "Aucune annonce : base absente ou non seedée."); // NOSONAR typescript:S1607 — skip conditionnel, sa raison est le second argument
    await expect(page.locator("div[data-nosnippet] [data-testid=geti-post]").first()).toBeVisible();
  });

  // Un chargement de moins que lorsque ce test suivait le précédent : sous plusieurs
  // workers, chaque rendu du serveur de développement coûte jusqu'à ~13 s.
  test("base seedée : page au-delà de la dernière", async ({ page }) => {
    test.setTimeout(MULTI_RENDER_TIMEOUT);
    // Page 1000 : au-delà de la dernière quel que soit le volume seedé (30 annonces
    // par page), la page de repli se lit sur le lien que le serveur calcule.
    await page.goto("/geti-info/lfp?p=1000");
    // Le compteur des résultats porte le total même au-delà de la dernière page :
    // attendu rendu, il dit sans recharger la page 1 s'il y a des annonces (« Aucune
    // annonce » et « Annonces non chargées » n'ont pas de chiffre).
    const count = page.getByTestId("geti-count");
    await expect(count).toBeVisible();
    test.skip(!/\d/.test(await count.innerText()), "Aucune annonce : base absente ou non seedée."); // NOSONAR typescript:S1607 — skip conditionnel, sa raison est le second argument
    const beyond = page.getByTestId("geti-beyond");
    await expect(beyond).toContainText("Cette page n'existe plus");
    await expect(page.getByRole("navigation", { name: /pagination|pages/i })).toHaveCount(0);
    await expect(page.getByText(/Page 1000 sur/)).toHaveCount(0);
    const back = beyond.getByRole("link", { name: /^Aller à la page \d+$/ });
    const last = Number(/\d+/.exec(await back.innerText())?.[0]);
    expect(last).toBeGreaterThanOrEqual(1);
    expect(last).toBeLessThan(1000);
    await back.click();
    await expect(page).toHaveURL(last === 1 ? /\/geti-info\/lfp$/ : new RegExp(String.raw`/geti-info/lfp\?p=${last}$`));
    await expect(page.getByTestId("geti-post").first()).toBeVisible();
  });

  test("à 375 px, les filtres se replient derrière un bouton et rien ne déborde", async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 812 });
    await page.goto("/geti-info/lfp");
    await skipWithoutList(page);
    const toggle = page.getByRole("button", { name: /^Filtres/ });
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await expect(page.getByRole("form", { name: "Filtres" })).toBeHidden();

    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
    await expect(page.getByRole("form", { name: "Filtres" })).toBeVisible();
    const overflows = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
    expect(overflows).toBe(false);
  });

  test("version anglaise sous /en, liens gardés dans la langue", async ({ page }) => {
    await page.goto("/en/geti-info/lfsub");
    await expect(page.locator("html")).toHaveAttribute("lang", "en");
    await expect(page.getByRole("heading", { level: 2, name: "Looking for a sub" })).toBeVisible();
    const tabs = page.getByRole("navigation", { name: "Looking for" });
    await expect(tabs.getByRole("link", { name: "Casters" })).toHaveAttribute("href", "/en/geti-info/lfcast");
    await expect(page.getByRole("button", { name: "Publish a post" })).toBeVisible();
  });

  test("en anglais, les heures s'écrivent 21:00", async ({ page }) => {
    await page.goto("/en/geti-info/lfs?hto=24");
    await skipWithoutList(page);
    await expect(page.getByLabel("and (hour)")).toHaveValue("24");
    await expect(page.getByLabel("and (hour)").locator("option", { hasText: /^24:00$/ })).toHaveCount(1);
  });

  test("base seedée : annonces, pseudo copié en un clic, étiquettes mises en avant", async ({ page, context }) => {
    await page.goto("/geti-info/lfp?role=tank");
    const posts = page.getByTestId("geti-post");
    test.skip((await posts.count()) === 0, "Aucune annonce : base absente ou non seedée."); // NOSONAR typescript:S1607 — skip conditionnel, sa raison est le second argument

    await expect(page.getByTestId("geti-count")).toContainText(/annonce/);
    const first = posts.first();
    // L'étiquette qui répond au filtre est signalée autrement que par la couleur.
    await expect(first.locator('[data-match="true"]').first()).toContainText("Correspond à ta recherche");

    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    const tag = (await first.getByTestId("geti-tag").innerText()).replace(/^Pseudo Discord\s*:\s*/, "").trim();
    await first.getByRole("button", { name: /Copier le pseudo/ }).click();
    await expect(page.getByText(`Pseudo Discord copié : ${tag}`, { exact: true })).toBeVisible();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(tag);
  });

  test("base seedée : un scrim passé est masqué, puis montré avec sa pastille", async ({ page }) => {
    await page.goto("/geti-info/lfs");
    const posts = page.getByTestId("geti-post");
    test.skip((await posts.count()) === 0, "Aucune annonce : base absente ou non seedée."); // NOSONAR typescript:S1607 — skip conditionnel, sa raison est le second argument
    // « tonight » publié l'avant-veille : passé, donc masqué ; « demain » reste à venir.
    await expect(posts.filter({ hasText: "Team Test Veille" })).toHaveCount(0);
    await expect(posts.filter({ hasText: "Team Test Demain" })).toHaveCount(1);
    await expect(posts.getByTestId("geti-past")).toHaveCount(0);

    await page.getByTestId("geti-past-toggle").click();
    await expect(page).toHaveURL(/\/geti-info\/lfs\?past=1$/);
    const past = posts.filter({ hasText: "Team Test Veille" });
    await expect(past).toHaveCount(1);
    await expect(past.getByTestId("geti-past")).toHaveText("Passé");
    await expect(page.getByRole("form", { name: "Filtres" }).getByRole("checkbox", { name: "Afficher les scrims passés" })).toBeChecked();
  });

  test("base seedée : un horaire écrit en UTC s'affiche à l'heure de Paris", async ({ page }) => {
    await page.goto("/geti-info/lfs");
    const post = page.getByTestId("geti-post").filter({ hasText: "Team Test Meridian" });
    test.skip((await post.count()) === 0, "Aucune annonce : base absente ou non seedée."); // NOSONAR typescript:S1607 — skip conditionnel, sa raison est le second argument
    // 20 h – 22 h UTC : 21 h – 23 h à Paris en hiver, 22 h – 24 h en été ; l'heure écrite reste lisible.
    const chip = post.locator("li", { hasText: "Dans l'annonce" });
    await expect(chip).toHaveCount(1);
    await expect(chip).toContainText("heure de Paris");
    await expect(chip).toContainText("Dans l'annonce : 20h – 22h (UTC)");
  });

  test("base seedée : une annonce close n'apparaît que sur demande", async ({ page }) => {
    await page.goto("/geti-info/lfp?closed=1");
    const posts = page.getByTestId("geti-post");
    test.skip((await posts.count()) === 0, "Aucune annonce : base absente ou non seedée."); // NOSONAR typescript:S1607 — skip conditionnel, sa raison est le second argument
    const withClosed = await posts.count();

    await page.getByRole("form", { name: "Filtres" }).getByRole("checkbox", { name: "Montrer les annonces closes" }).uncheck();
    await expect(page).toHaveURL(/\/geti-info\/lfp$/);
    await expect.poll(() => posts.count()).toBeLessThan(withClosed);
  });

  test("aperçu d'un lien collé : titre, phrase et carte propres à la catégorie, page non indexée", async ({ page, request }) => {
    await page.goto("/en/geti-info/lfcast");
    const meta = (property: string) => page.locator(`meta[property="${property}"]`);
    await expect(meta("og:title")).toHaveAttribute("content", "GETI posts — Looking for a cast · BlueGenji Esport");
    await expect(meta("og:description")).toHaveAttribute("content", "Organisers looking for casters, and casters who are available.");
    await expect(meta("og:site_name")).toHaveAttribute("content", "BlueGenji Esport");
    await expect(meta("og:locale")).toHaveAttribute("content", "en_US");
    await expect(meta("og:url")).toHaveAttribute("content", /\/en\/geti-info\/lfcast$/);
    await expect(meta("og:image")).toHaveAttribute("content", /\/og\/en\/geti-lfcast\.png$/);
    await expect(page.locator('meta[name="twitter:card"]')).toHaveAttribute("content", "summary_large_image");
    await expect(page.locator('meta[name="robots"]')).toHaveAttribute("content", "noindex, follow");

    const image = await request.get("/og/fr/geti-lfs.png");
    expect(image.status()).toBe(200);
    expect(image.headers()["content-type"]).toBe("image/png");
    expect((await request.get("/og/fr/geti-inconnue.png")).status()).toBe(404);
  });

  test("« Créer une alerte » : la cloche est centrée sur le libellé, le bouton aligné sur « Publier »", async ({ page }) => {
    await page.goto("/geti-info/lfs");
    const alert = page.getByTestId("geti-alert-open");
    const middle = (box: { y: number; height: number } | null) => (box ? box.y + box.height / 2 : Number.NaN);
    const button = await alert.boundingBox();
    const icon = await alert.locator("svg").boundingBox();
    const publish = await page.getByRole("button", { name: "Publier une annonce" }).boundingBox();

    expect(Math.abs(middle(icon) - middle(button))).toBeLessThan(1);
    expect(Math.abs(middle(publish) - middle(button))).toBeLessThan(1);
    await expect(alert).toHaveCSS("display", "inline-flex");
    await expect(alert).toHaveCSS("column-gap", "8px");
  });
});
