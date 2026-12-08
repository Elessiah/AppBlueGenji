/**
 * Pages de création et d'édition d'un tournoi face au plafond de lecture de
 * `/api/auth/me` (audit PQ m10, `ACCOUNT_READ_RULE`) : un 429 n'est **pas** un
 * refus de droits — la garde de confort ne renvoie pas un organisateur vers la
 * liste — alors qu'un vrai refus (compte sans droit) la déclenche toujours.
 *
 * Rendu serveur sans DOM : l'effet de la page est capté (`useEffect` simulé),
 * puis joué à la main avec `fetch`, le routeur et le toast simulés.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, jest } from "@jest/globals";

const effects: Array<() => void | (() => void)> = [];
jest.mock("react", () => {
  const actual = jest.requireActual<typeof import("react")>("react");
  return {
    ...actual,
    useEffect: (effect: () => void | (() => void)) => {
      effects.push(effect);
    },
  };
});
jest.mock("react-dom", () => {
  const actual = jest.requireActual<typeof import("react-dom")>("react-dom");
  return { ...actual, createPortal: (node: unknown) => node };
});
const replace = jest.fn<(path: string) => void>();
jest.mock("@/components/i18n/locale-navigation", () => {
  const actual = jest.requireActual<typeof import("@/components/i18n/locale-navigation")>("@/components/i18n/locale-navigation");
  return { ...actual, useLocaleRouter: () => ({ replace, push: () => undefined, refresh: () => undefined, back: () => undefined }) };
});
const showError = jest.fn<(message: string) => void>();
jest.mock("@/components/ui/toast", () => {
  const actual = jest.requireActual<typeof import("@/components/ui/toast")>("@/components/ui/toast");
  return { ...actual, useToast: () => ({ ...actual.useToast(), showError, showSuccess: () => undefined }) };
});
jest.mock("next/navigation", () => ({
  usePathname: () => "/tournois/12/modifier",
  useSearchParams: () => new URLSearchParams(""),
  useParams: () => ({ id: "12" }),
  useRouter: () => ({ push: () => undefined, replace: () => undefined, refresh: () => undefined, prefetch: () => undefined }),
}));

import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import CreateTournamentPage from "@/app/(secured)/tournois/creer/page";
import EditTournamentPage from "@/app/(secured)/tournois/[id]/modifier/page";
import { ToastProvider } from "@/components/ui/toast";
import { messagesFor } from "@/lib/server/i18n-messages";

const fetchMock = jest.fn<typeof fetch>();
const globalWithDocument = globalThis as { document?: unknown; fetch: typeof fetch };
const savedDocument = globalWithDocument.document;
const savedFetch = globalWithDocument.fetch;

beforeAll(() => {
  globalWithDocument.document = { body: {} };
  globalWithDocument.fetch = fetchMock;
});
afterAll(() => {
  globalWithDocument.document = savedDocument;
  globalWithDocument.fetch = savedFetch;
});
beforeEach(() => {
  effects.length = 0;
  jest.clearAllMocks();
});

const FORBIDDEN_FR = {
  create: (messagesFor("fr").tournamentForm as { create: { forbidden: string } }).create.forbidden,
  edit: (messagesFor("fr").tournamentForm as { edit: { forbidden: string } }).edit.forbidden,
};

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

/** Rend la page, puis joue le premier effet enregistré — celui de la page. */
async function mountAndRunPageEffect(page: ReactElement): Promise<void> {
  renderToStaticMarkup(<ToastProvider>{page}</ToastProvider>);
  expect(effects.length).toBeGreaterThan(0);
  effects[0]();
  // Laisse la chaîne de promesses (fetch → json → garde) se vider.
  for (let tick = 0; tick < 10; tick += 1) await Promise.resolve();
}

describe("création d'un tournoi : /api/auth/me", () => {
  it("meThrottled429_keepsTheFormOpen", async () => {
    fetchMock.mockResolvedValue(json(429, { error: "TOO_MANY_REQUESTS" }));
    await mountAndRunPageEffect(<CreateTournamentPage />);

    expect(fetchMock).toHaveBeenCalledWith("/api/auth/me", { cache: "no-store" });
    expect(showError).not.toHaveBeenCalled();
    expect(replace).not.toHaveBeenCalled();
  });

  it("meWithoutRight_redirectsToTheList", async () => {
    fetchMock.mockResolvedValue(json(200, { user: { isAdmin: false, roles: [] } }));
    await mountAndRunPageEffect(<CreateTournamentPage />);

    expect(showError).toHaveBeenCalledWith(FORBIDDEN_FR.create);
    expect(replace).toHaveBeenCalledWith("/tournois");
  });

  it("meWithRight_staysOnTheForm", async () => {
    fetchMock.mockResolvedValue(json(200, { user: { isAdmin: false, roles: ["ARBITRE"] } }));
    await mountAndRunPageEffect(<CreateTournamentPage />);

    expect(showError).not.toHaveBeenCalled();
    expect(replace).not.toHaveBeenCalled();
  });
});

describe("édition d'un tournoi : /api/auth/me", () => {
  it("meThrottled429_stillLoadsTheTournament", async () => {
    fetchMock.mockImplementation(async (input) =>
      String(input) === "/api/auth/me"
        ? json(429, { error: "TOO_MANY_REQUESTS" })
        : json(500, { error: "TOURNAMENT_NOT_FOUND" }),
    );
    await mountAndRunPageEffect(<EditTournamentPage />);

    // La garde de confort est passée : la lecture d'édition (contrôlée côté serveur) a eu lieu.
    expect(fetchMock).toHaveBeenCalledWith("/api/tournaments/12/edit", { cache: "no-store" });
    expect(showError).not.toHaveBeenCalledWith(FORBIDDEN_FR.edit);
  });

  it("meWithoutRight_redirectsBeforeReadingTheTournament", async () => {
    fetchMock.mockResolvedValue(json(200, { user: { isAdmin: false, roles: [] } }));
    await mountAndRunPageEffect(<EditTournamentPage />);

    expect(showError).toHaveBeenCalledWith(FORBIDDEN_FR.edit);
    expect(replace).toHaveBeenCalledWith("/tournois");
    expect(fetchMock).not.toHaveBeenCalledWith("/api/tournaments/12/edit", expect.anything());
  });
});
