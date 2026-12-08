import { beforeEach, describe, expect, it, jest } from "@jest/globals";

jest.mock("@/lib/server/auth");
jest.mock("@/lib/server/users/account-reactivation", () => ({
  reactivationCookieName: () => "bg_reactivation",
  reactivateAccount: jest.fn(),
  discardReactivationTicket: jest.fn(),
  reactivationThrottleKey: (token: string | undefined) => (token && /^[0-9a-f]{64}$/.test(token) ? `ticket:${token}` : null),
}));
jest.mock("next/headers", () => ({ cookies: jest.fn() }));

import { cookies } from "next/headers";
import { DELETE, POST } from "@/app/api/auth/reactivate/route";
import { createSession } from "@/lib/server/auth";
import { AccountSuspendedError } from "@/lib/server/account-suspensions";
import { discardReactivationTicket, reactivateAccount } from "@/lib/server/users/account-reactivation";
import { fakeCookieStore } from "../../../helpers/cookie-store";
import { resetRateLimit } from "@/lib/server/rate-limit";
import { ACCOUNT_REACTIVATE_MISS_RULE, ACCOUNT_REACTIVATE_RULE } from "@/lib/server/api-guard";

/*
 * `POST /api/auth/reactivate` : le clic explicite qui relève une suppression
 * demandée (E4). Le ticket vient du cookie, sert une fois, et la session
 * s'ouvre par la porte commune.
 */

const get = jest.fn<(name: string) => { value: string } | undefined>();
const set = jest.fn<(name: string, value: string, options?: Record<string, unknown>) => void>();

const reactivate = (headers: Record<string, string> = { "sec-fetch-site": "same-origin", "content-type": "application/json" }) =>
  POST(new Request("http://localhost:3000/api/auth/reactivate", { method: "POST", headers, body: "{}" }));

const decline = (headers: Record<string, string> = { "sec-fetch-site": "same-origin", "content-type": "application/json" }) =>
  DELETE(new Request("http://localhost:3000/api/auth/reactivate", { method: "DELETE", headers, body: "{}" }));

const REACTIVATED = { userId: 7, event: "LOGIN_DISCORD" as const, pseudoChanged: false };
const CLEARED = ["bg_reactivation", "", expect.objectContaining({ maxAge: 0, path: "/" })] as const;

beforeEach(() => {
  jest.clearAllMocks();
  resetRateLimit();
  get.mockReturnValue({ value: "a".repeat(64) });
  jest.mocked(cookies).mockResolvedValue(fakeCookieStore({ get, set }));
  jest.mocked(createSession).mockResolvedValue(undefined);
  jest.mocked(discardReactivationTicket).mockResolvedValue(true);
});

describe("POST /api/auth/reactivate", () => {
  it("POST_crossSite_403", async () => {
    const res = await reactivate({ "sec-fetch-site": "cross-site", "content-type": "application/json" });

    expect(res.status).toBe(403);
    expect(reactivateAccount).not.toHaveBeenCalled();
  });

  it("POST_expiredOrMissingTicket_410", async () => {
    get.mockReturnValue(undefined);
    jest.mocked(reactivateAccount).mockResolvedValue(null);

    const res = await reactivate();

    expect(res.status).toBe(410);
    expect(await res.json()).toMatchObject({ error: "REACTIVATION_EXPIRED" });
    expect(createSession).not.toHaveBeenCalled();
  });

  it("POST_expiredTicket_clearsCookie", async () => {
    jest.mocked(reactivateAccount).mockResolvedValue(null);

    await reactivate();

    expect(set).toHaveBeenCalledWith(...CLEARED);
  });

  it("POST_valid_opensSessionAndDeletesCookie", async () => {
    jest.mocked(reactivateAccount).mockResolvedValue(REACTIVATED);

    const res = await reactivate();

    expect(res.status).toBe(200);
    expect(reactivateAccount).toHaveBeenCalledWith("a".repeat(64));
    expect(createSession).toHaveBeenCalledWith(7, "LOGIN_DISCORD");
    expect(set).toHaveBeenCalledWith("bg_reactivation", "", expect.objectContaining({ maxAge: 0, path: "/" }));
  });

  it("POST_production_clearsCookieSecure", async () => {
    jest.replaceProperty(process, "env", { ...process.env, NODE_ENV: "production" });
    jest.mocked(reactivateAccount).mockResolvedValue(REACTIVATED);

    await reactivate();

    // Un `__Host-` ne s'efface qu'avec `Secure`, comme il a été posé.
    expect(set).toHaveBeenCalledWith("bg_reactivation", "", expect.objectContaining({ secure: true, maxAge: 0 }));
    jest.restoreAllMocks();
  });

  // Décision du 2026-11-04 : un compte suspendu se réactive aussi, et revient
  // suspendu — la réponse dit la suspension et la réactivation faite.
  it("POST_suspendedAccount_reactivatedThen403WithReactivatedFlag", async () => {
    jest.mocked(reactivateAccount).mockResolvedValue({ ...REACTIVATED, event: "LOGIN_GOOGLE" });
    const notice = { reference: "S-1", reason: "Propos haineux en match", ground: "BEHAVIOR" as const, endsAt: null };
    jest.mocked(createSession).mockRejectedValue(new AccountSuspendedError(notice));

    const res = await reactivate();

    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({
      error: "ACCOUNT_SUSPENDED",
      suspension: notice,
      reactivated: true,
      pseudoChanged: false,
    });
    expect(reactivateAccount).toHaveBeenCalledTimes(1);
    expect(createSession).toHaveBeenCalledWith(7, "LOGIN_GOOGLE");
  });

  // Le compte est réactivé et le ticket servi : un 500 « échec » enverrait le
  // joueur réessayer un ticket que le serveur dirait expiré.
  it("POST_sessionFailsAfterReactivation_503ReactivatedLoginRequired", async () => {
    const log = jest.spyOn(console, "error").mockImplementation(() => undefined);
    jest.mocked(reactivateAccount).mockResolvedValue({ ...REACTIVATED, pseudoChanged: true });
    jest.mocked(createSession).mockRejectedValue(new Error("DB_DOWN: secret details"));

    const res = await reactivate();

    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: "REACTIVATED_LOGIN_REQUIRED", reactivated: true, pseudoChanged: true });
    expect(set).toHaveBeenCalledWith(...CLEARED);
    log.mockRestore();
  });

  it("POST_valid_saysWhetherThePseudoChanged", async () => {
    jest.mocked(reactivateAccount).mockResolvedValue({ ...REACTIVATED, pseudoChanged: true });

    const res = await reactivate();

    expect(await res.json()).toMatchObject({ reactivated: true, pseudoChanged: true });
  });

  // La transaction est annulée, le ticket revient : le même écran réessaie.
  it("POST_reactivationThrows_500AndCookieKept", async () => {
    const log = jest.spyOn(console, "error").mockImplementation(() => undefined);
    jest.mocked(reactivateAccount).mockRejectedValue(new Error("DB_DOWN"));

    const res = await reactivate();

    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: "REACTIVATION_FAILED" });
    expect(set).not.toHaveBeenCalled();
    log.mockRestore();
  });

  it("POST_unexpectedError_500WithCodeOnly", async () => {
    const log = jest.spyOn(console, "error").mockImplementation(() => undefined);
    jest.mocked(reactivateAccount).mockRejectedValue(new Error("Connection lost: secret details"));

    const res = await reactivate();

    expect(res.status).toBe(500);
    expect(JSON.stringify(await res.json())).not.toContain("secret");
    log.mockRestore();
  });
});

describe("DELETE /api/auth/reactivate", () => {
  it("DELETE_crossSite_403AndTicketKept", async () => {
    const res = await decline({ "sec-fetch-site": "cross-site", "content-type": "application/json" });

    expect(res.status).toBe(403);
    expect(discardReactivationTicket).not.toHaveBeenCalled();
    expect(set).not.toHaveBeenCalled();
  });

  it("DELETE_ticket_discardsItAndClearsCookie", async () => {
    const res = await decline();

    expect(res.status).toBe(200);
    expect(discardReactivationTicket).toHaveBeenCalledWith("a".repeat(64));
    expect(set).toHaveBeenCalledWith(...CLEARED);
    // La demande de suppression n'est pas touchée.
    expect(reactivateAccount).not.toHaveBeenCalled();
  });

  it("DELETE_noCookie_200", async () => {
    get.mockReturnValue(undefined);

    const res = await decline();

    expect(res.status).toBe(200);
    expect(discardReactivationTicket).toHaveBeenCalledWith(undefined);
  });

  it("DELETE_databaseDown_stillClearsCookieAnd200", async () => {
    const log = jest.spyOn(console, "error").mockImplementation(() => undefined);
    jest.mocked(discardReactivationTicket).mockRejectedValue(new Error("DB_DOWN"));

    const res = await decline();

    expect(res.status).toBe(200);
    expect(set).toHaveBeenCalledWith(...CLEARED);
    log.mockRestore();
  });
});

describe("plafond par ticket (revue de sécurité PQ-2)", () => {
  // Par ticket, plus par réseau : un voisin d'adresse partagée ne ferme plus
  // l'écran de réactivation à la victime.
  const OTHER_TICKET = { value: "b".repeat(64) };

  it("POST_sameTicketOverLimit_429BeforeDatabase", async () => {
    jest.mocked(reactivateAccount).mockResolvedValue(null);
    for (let i = 0; i < ACCOUNT_REACTIVATE_RULE.limit; i += 1) await reactivate();
    jest.mocked(reactivateAccount).mockClear();

    const res = await reactivate();

    expect(res.status).toBe(429);
    expect(reactivateAccount).not.toHaveBeenCalled();
  });

  it("POST_otherTicketSameNetwork_notThrottled", async () => {
    jest.mocked(reactivateAccount).mockResolvedValue(null);
    for (let i = 0; i < ACCOUNT_REACTIVATE_RULE.limit; i += 1) await reactivate();
    get.mockReturnValue(OTHER_TICKET);
    jest.mocked(reactivateAccount).mockResolvedValue(REACTIVATED);

    const res = await reactivate();

    expect(res.status).toBe(200);
  });

  it("POST_noCookie_neverThrottled", async () => {
    get.mockReturnValue(undefined);
    jest.mocked(reactivateAccount).mockResolvedValue(null);
    for (let i = 0; i < ACCOUNT_REACTIVATE_RULE.limit; i += 1) await reactivate();

    const res = await reactivate();

    expect(res.status).toBe(410);
  });

  it("DELETE_sameTicketOverLimit_429AndCookieKept", async () => {
    for (let i = 0; i < ACCOUNT_REACTIVATE_RULE.limit; i += 1) await decline();
    set.mockClear();

    const res = await decline();

    expect(res.status).toBe(429);
    expect(set).not.toHaveBeenCalled();
  });
});

describe("plafond des tickets introuvables (revue de sécurité PQ-2, cycle 2)", () => {
  // Un cookie bien formé inventé à chaque essai ouvrait un seau de ticket neuf
  // et une lecture en base : le réseau compte ses tickets introuvables.
  const FROM_NETWORK = { "sec-fetch-site": "same-origin", "content-type": "application/json", "x-forwarded-for": "203.0.113.9" };
  let counter = 0;
  const inventTicket = () => {
    counter += 1;
    get.mockReturnValue({ value: counter.toString(16).padStart(64, "0") });
  };

  it("POST_inventedTicketsOverMissLimit_429BeforeDatabase", async () => {
    jest.mocked(reactivateAccount).mockResolvedValue(null);
    for (let i = 0; i < ACCOUNT_REACTIVATE_MISS_RULE.limit; i += 1) {
      inventTicket();
      await reactivate(FROM_NETWORK);
    }
    jest.mocked(reactivateAccount).mockClear();
    inventTicket();

    const res = await reactivate(FROM_NETWORK);

    expect(res.status).toBe(429);
    expect(reactivateAccount).not.toHaveBeenCalled();
  });

  it("POST_validTickets_neverFillMissBucket", async () => {
    jest.mocked(reactivateAccount).mockResolvedValue(REACTIVATED);
    for (let i = 0; i < ACCOUNT_REACTIVATE_MISS_RULE.limit; i += 1) {
      inventTicket();
      await reactivate(FROM_NETWORK);
    }
    inventTicket();

    const res = await reactivate(FROM_NETWORK);

    expect(res.status).toBe(200);
  });

  it("POST_databaseError_doesNotCountAsMiss", async () => {
    const log = jest.spyOn(console, "error").mockImplementation(() => undefined);
    jest.mocked(reactivateAccount).mockRejectedValue(new Error("DB_DOWN"));
    for (let i = 0; i < ACCOUNT_REACTIVATE_MISS_RULE.limit; i += 1) {
      inventTicket();
      await reactivate(FROM_NETWORK);
    }
    jest.mocked(reactivateAccount).mockResolvedValue(REACTIVATED);
    inventTicket();

    const res = await reactivate(FROM_NETWORK);

    expect(res.status).toBe(200);
    log.mockRestore();
  });

  it("DELETE_unknownTickets_countAsMisses", async () => {
    jest.mocked(discardReactivationTicket).mockResolvedValue(false);
    for (let i = 0; i < ACCOUNT_REACTIVATE_MISS_RULE.limit; i += 1) {
      inventTicket();
      await decline(FROM_NETWORK);
    }
    inventTicket();

    const res = await decline(FROM_NETWORK);

    expect(res.status).toBe(429);
  });

  it("DELETE_foundTickets_neverFillMissBucket", async () => {
    for (let i = 0; i < ACCOUNT_REACTIVATE_MISS_RULE.limit; i += 1) {
      inventTicket();
      await decline(FROM_NETWORK);
    }
    inventTicket();

    const res = await decline(FROM_NETWORK);

    expect(res.status).toBe(200);
  });
});
