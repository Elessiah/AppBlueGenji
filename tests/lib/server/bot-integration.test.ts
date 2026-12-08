import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import {
  BotDeliveryUnknownError,
  assertBotReadyForLoginCode,
  resetBotReadyCache,
  fetchBotServers,
  fetchBotStats,
  isDiscordIdHandle,
  pushDiscordDirectMessages,
  pushLeadershipAlert,
  pushRefereeAlert,
  pushSiteVisitStats,
  resolveDiscordUser,
  sendDiscordLoginCode,
} from "@/lib/server/bot-integration";
import type { SiteVisitStats } from "@/lib/shared/types";

const originalEnv = { ...process.env };

describe("bot-integration", () => {
  beforeEach(() => {
    process.env = { ...originalEnv };
    delete process.env.BOT_INTERNAL_URL;
    delete process.env.BOT_INTERNAL_HOST;
    delete process.env.BOT_INTERNAL_PORT;
    delete process.env.BOT_INTERNAL_TOKEN;
  });

  afterEach(() => {
    process.env = { ...originalEnv };
    jest.restoreAllMocks();
    jest.useRealTimers();
  });

  it("uses localhost fallback URL when BOT_INTERNAL_URL is missing", async () => {
    const fetchMock = jest.spyOn(global, "fetch").mockResolvedValue(new Response(null, { status: 200 }));

    await sendDiscordLoginCode("123456789", "123456", null, "login");

    expect(fetchMock).toHaveBeenCalledWith(
      "http://127.0.0.1:4400/internal/auth/send-code",
      expect.objectContaining({ method: "POST" }),
    );
  });

  it("sendDiscordLoginCode_handlePurpose_sentInBody", async () => {
    const fetchMock = jest.spyOn(global, "fetch").mockResolvedValue(new Response(null, { status: 200 }));

    await sendDiscordLoginCode("123456789", "123456", "fr", "handle");

    expect(JSON.parse(String(fetchMock.mock.calls[0][1]?.body))).toEqual({
      discordId: "123456789",
      code: "123456",
      locale: "fr",
      purpose: "handle",
    });
  });

  it("sends the account locale with the login code, null when unknown", async () => {
    const fetchMock = jest.spyOn(global, "fetch").mockResolvedValue(new Response(null, { status: 200 }));

    await sendDiscordLoginCode("123456789", "123456", "en", "login");
    await sendDiscordLoginCode("123456789", "654321", null, "login");

    const bodies = fetchMock.mock.calls.map(([, init]) => JSON.parse(String(init?.body)));
    expect(bodies).toEqual([
      { discordId: "123456789", code: "123456", locale: "en", purpose: "login" },
      { discordId: "123456789", code: "654321", locale: null, purpose: "login" },
    ]);
  });

  it("uses BOT_INTERNAL_HOST and BOT_INTERNAL_PORT fallback values", async () => {
    process.env.BOT_INTERNAL_HOST = "10.10.10.7";
    process.env.BOT_INTERNAL_PORT = "4510";
    const fetchMock = jest.spyOn(global, "fetch").mockResolvedValue(new Response(null, { status: 200 }));

    await sendDiscordLoginCode("123456789", "123456", null, "login");

    expect(fetchMock).toHaveBeenCalledWith(
      "http://10.10.10.7:4510/internal/auth/send-code",
      expect.objectContaining({ method: "POST" }),
    );
  });

  it("throws BOT_INTERNAL_UNREACHABLE when bot API cannot be reached", async () => {
    jest.spyOn(global, "fetch").mockRejectedValue(new Error("ECONNREFUSED"));

    await expect(sendDiscordLoginCode("123456789", "123456", null, "login")).rejects.toThrow("BOT_INTERNAL_UNREACHABLE");
  });

  it("sendDiscordLoginCode_fetchTimesOut_throwsDeliveryUnknown", async () => {
    jest.spyOn(global, "fetch").mockRejectedValue(new DOMException("The operation timed out.", "TimeoutError"));

    const error = await sendDiscordLoginCode("123456789", "123456", null, "login").catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(BotDeliveryUnknownError);
    expect((error as BotDeliveryUnknownError).timedOut).toBe(true);
    expect((error as Error).message).toBe("BOT_INTERNAL_UNREACHABLE");
  });

  it("sendDiscordLoginCode_botDmUncertain_throwsDeliveryUnknownTimedOut", async () => {
    // Message lancé vers Discord sans refus net : il a pu arriver, le défi doit rester.
    jest.spyOn(global, "fetch").mockResolvedValue(new Response(JSON.stringify({ error: "DISCORD_DM_UNCERTAIN" }), { status: 502 }));

    const error = await sendDiscordLoginCode("123456789", "7K3QX9MD", null, "login").catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(BotDeliveryUnknownError);
    expect((error as BotDeliveryUnknownError).timedOut).toBe(true);
  });

  it("sendDiscordLoginCode_connectionRefused_throwsPlainUnreachable", async () => {
    jest.spyOn(global, "fetch").mockRejectedValue(new TypeError("fetch failed"));

    const error = await sendDiscordLoginCode("123456789", "123456", null, "login").catch((caught: unknown) => caught);

    expect(error).not.toBeInstanceOf(BotDeliveryUnknownError);
    expect((error as Error).message).toBe("BOT_INTERNAL_UNREACHABLE");
  });

  it("resolveDiscordUser_botQuotaBusy_throwsResolveTimeout", async () => {
    jest.spyOn(global, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ error: "BOT_RESOLVE_BUSY" }), { status: 503, headers: { "content-type": "application/json" } }),
    );

    await expect(resolveDiscordUser("joueur")).rejects.toThrow("BOT_RESOLVE_TIMEOUT");
  });

  it("sendDiscordLoginCode_socketResetAfterSend_throwsDeliveryUnknown", async () => {
    // Bot redémarré pendant l'envoi : le message privé a pu partir.
    jest.spyOn(global, "fetch").mockRejectedValue(new TypeError("fetch failed", { cause: { code: "ECONNRESET" } }));

    const error = await sendDiscordLoginCode("123456789", "7K3QX9MD", null, "login").catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(BotDeliveryUnknownError);
    expect((error as BotDeliveryUnknownError).timedOut).toBe(false);
  });

  it("sendDiscordLoginCode_connectionRefusedCause_throwsPlainUnreachable", async () => {
    jest.spyOn(global, "fetch").mockRejectedValue(new TypeError("fetch failed", { cause: { code: "ECONNREFUSED" } }));

    const error = await sendDiscordLoginCode("123456789", "7K3QX9MD", null, "login").catch((caught: unknown) => caught);

    expect(error).not.toBeInstanceOf(BotDeliveryUnknownError);
    expect((error as Error).message).toBe("BOT_INTERNAL_UNREACHABLE");
  });

  it("throws BOT_INTERNAL_UNAUTHORIZED on 401", async () => {
    jest.spyOn(global, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ error: "UNAUTHORIZED" }), {
        status: 401,
        headers: { "content-type": "application/json" },
      }),
    );

    await expect(sendDiscordLoginCode("123456789", "123456", null, "login")).rejects.toThrow("BOT_INTERNAL_UNAUTHORIZED");
  });

  it("throws DISCORD_DM_FAILED when bot reports DM failure", async () => {
    jest.spyOn(global, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ error: "DISCORD_DM_FAILED" }), {
        status: 500,
        headers: { "content-type": "application/json" },
      }),
    );

    await expect(sendDiscordLoginCode("123456789", "123456", null, "login")).rejects.toThrow("DISCORD_DM_FAILED");
  });

  it("resolveDiscordUser returns a numeric id without calling the bot", async () => {
    const fetchMock = jest.spyOn(global, "fetch");

    await expect(resolveDiscordUser("123456789012345678")).resolves.toBe("123456789012345678");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("resolveDiscordUser resolves a tag via the bot resolve endpoint", async () => {
    const fetchMock = jest.spyOn(global, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ discordId: "999888777666555444", matchedBy: "tag" }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );

    await expect(resolveDiscordUser("keryan")).resolves.toBe("999888777666555444");
    expect(fetchMock).toHaveBeenCalledWith(
      "http://127.0.0.1:4400/internal/auth/resolve",
      expect.objectContaining({ method: "POST" }),
    );
  });

  it("resolveDiscordUser throws DISCORD_USER_NOT_FOUND on 404", async () => {
    jest.spyOn(global, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ error: "DISCORD_USER_NOT_FOUND" }), {
        status: 404,
        headers: { "content-type": "application/json" },
      }),
    );

    await expect(resolveDiscordUser("ghost")).rejects.toThrow("DISCORD_USER_NOT_FOUND");
  });

  it("resolveDiscordUser throws DISCORD_USER_NOT_FOUND when the bot returns no id", async () => {
    jest.spyOn(global, "fetch").mockResolvedValue(
      new Response(JSON.stringify({}), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );

    await expect(resolveDiscordUser("ghost")).rejects.toThrow("DISCORD_USER_NOT_FOUND");
  });

  it("resolveDiscordUser throws BOT_INTERNAL_UNREACHABLE when the bot is down", async () => {
    jest.spyOn(global, "fetch").mockRejectedValue(new Error("ECONNREFUSED"));

    await expect(resolveDiscordUser("keryan")).rejects.toThrow("BOT_INTERNAL_UNREACHABLE");
  });

  it("resolveDiscordUser distingue un bot trop lent d'un bot injoignable", async () => {
    // Un bot trop chargé (ou d'avant sa recherche bornée) dépasse notre délai.
    // Le rendre en « injoignable » faisait passer un joueur hors des serveurs
    // du bot pour une panne d'infrastructure.
    jest
      .spyOn(global, "fetch")
      .mockRejectedValue(new DOMException("The operation timed out.", "TimeoutError"));

    await expect(resolveDiscordUser("keryan")).rejects.toThrow("BOT_RESOLVE_TIMEOUT");
  });

  it("resolveDiscordUser lit le 504 du bot comme une recherche expirée, pas un tag introuvable", async () => {
    // Le bot borne sa recherche sous notre délai : à l'échéance, des serveurs
    // n'ont pas répondu et le joueur y est peut-être.
    jest.spyOn(global, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ error: "BOT_RESOLVE_TIMEOUT" }), {
        status: 504,
        headers: { "content-type": "application/json" },
      }),
    );

    await expect(resolveDiscordUser("keryan")).rejects.toThrow("BOT_RESOLVE_TIMEOUT");
  });

  it("resolveDiscordUser se fie au statut 504, quel que soit le corps", async () => {
    // Un relais qui répond à la place du bot n'écrit pas notre code d'erreur.
    jest
      .spyOn(global, "fetch")
      .mockResolvedValue(new Response("<html>Gateway Timeout</html>", { status: 504 }));

    await expect(resolveDiscordUser("keryan")).rejects.toThrow("BOT_RESOLVE_TIMEOUT");
  });

  it("resolveDiscordUser garde le code du bot sur une autre erreur", async () => {
    jest.spyOn(global, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ error: "INTERNAL_RESOLVE_ERROR" }), {
        status: 500,
        headers: { "content-type": "application/json" },
      }),
    );

    await expect(resolveDiscordUser("keryan")).rejects.toThrow("INTERNAL_RESOLVE_ERROR");
  });

  it("sendDiscordLoginCode ne rend pas son délai dépassé en échec de recherche", async () => {
    // L'envoi suit une résolution **réussie** : le tag n'y est pour rien, et le
    // message privé est peut-être parti. Le code de la recherche serait faux.
    jest
      .spyOn(global, "fetch")
      .mockRejectedValue(new DOMException("The operation timed out.", "TimeoutError"));

    await expect(sendDiscordLoginCode("123456789", "123456", null, "login")).rejects.toThrow(
      "BOT_INTERNAL_UNREACHABLE",
    );
  });

  it("returns empty stats when stats endpoint fails", async () => {
    jest.spyOn(global, "fetch").mockRejectedValue(new Error("ECONNREFUSED"));

    const stats = await fetchBotStats();
    expect(stats).toEqual({
      affiliatedServers: 0,
      affiliatedChannels: 0,
      messagesLast7Days: 0,
      relayedMessagesLast7Days: 0,
      uniqueUsersLast7Days: 0,
    });
  });

  // Le bot et le site se déploient séparément : les deux noms de champ
  // doivent être lus, le nouveau d'abord.
  it.each<[string, Record<string, number>]>([
    ["un bot à jour", { messagesLast7Days: 12, relayedMessagesLast7Days: 34, uniqueUsersLast7Days: 5, windowDays: 7 }],
    ["un bot d'avant", { messagesLast30Days: 12, relayedMessagesLast30Days: 34, uniqueUsersLast30Days: 5 }],
  ])("fetchBotStats lit les compteurs de %s", async (_label, counters) => {
    jest.spyOn(global, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ affiliatedServers: 3, affiliatedChannels: 9, ...counters }), { status: 200 }),
    );

    expect(await fetchBotStats()).toEqual({
      affiliatedServers: 3,
      affiliatedChannels: 9,
      messagesLast7Days: 12,
      relayedMessagesLast7Days: 34,
      uniqueUsersLast7Days: 5,
    });
  });

  it("fetchBotServers rend relays7j, y compris depuis le relays30j d'un bot d'avant", async () => {
    jest.spyOn(global, "fetch").mockResolvedValue(
      new Response(
        JSON.stringify({
          servers: [
            { id: "1", name: "A", relays7j: 40 },
            { id: "2", name: "B", relays30j: 12 },
          ],
          total: 2,
          limit: 8,
          offset: 0,
        }),
        { status: 200 },
      ),
    );

    const payload = await fetchBotServers();
    expect(payload?.servers.map((s) => s.relays7j)).toEqual([40, 12]);
    expect(payload?.servers[1]).not.toHaveProperty("relays30j");
    expect(payload?.total).toBe(2);
  });
  describe("pushSiteVisitStats", () => {
    const stats: SiteVisitStats = {
      totalVisits: 1240,
      uniqueVisitors: 310,
      visitsLast24h: 42,
      uniqueVisitorsLast24h: 20,
      visitsLast7Days: 260,
      uniqueVisitorsLast7Days: 95,
      visitsLast30Days: 900,
      uniqueVisitorsLast30Days: 240,
      identifiedVisitors: 58,
      firstVisitAt: "2026-01-05T10:00:00.000Z",
      lastVisitAt: "2026-08-18T09:30:00.000Z",
    };

    it("poste la fréquentation sur le canal interne du bot", async () => {
      const fetchMock = jest
        .spyOn(global, "fetch")
        .mockResolvedValue(new Response(null, { status: 200 }));

      await pushSiteVisitStats(stats);

      expect(fetchMock).toHaveBeenCalledWith(
        "http://127.0.0.1:4400/internal/site-visits",
        expect.objectContaining({ method: "POST", body: JSON.stringify(stats) }),
      );
    });

    it("joint le jeton interne partagé", async () => {
      process.env.BOT_INTERNAL_TOKEN = "secret-token";
      const fetchMock = jest
        .spyOn(global, "fetch")
        .mockResolvedValue(new Response(null, { status: 200 }));

      await pushSiteVisitStats(stats);

      expect(fetchMock.mock.calls[0][1]).toMatchObject({
        headers: expect.objectContaining({ "x-internal-token": "secret-token" }),
      });
    });

    it("avale une erreur réseau : la fréquentation ne casse jamais une visite", async () => {
      jest.spyOn(global, "fetch").mockRejectedValue(new Error("ECONNREFUSED"));

      await expect(pushSiteVisitStats(stats)).resolves.toBeUndefined();
    });

    it("avale une réponse en erreur du bot", async () => {
      jest.spyOn(global, "fetch").mockResolvedValue(new Response(null, { status: 500 }));

      await expect(pushSiteVisitStats(stats)).resolves.toBeUndefined();
    });
  });

  describe("notifications Discord", () => {
    const recipients = [{ discordId: "555000111", handle: "kiro", label: "Kiro" }];

    /** Ouvre le coupe-circuit : trois échecs consécutifs suffisent. */
    async function tripCircuit() {
      jest.spyOn(global, "fetch").mockResolvedValue(new Response(null, { status: 500 }));
      for (let i = 0; i < 3; i++) await pushSiteVisitStats({} as SiteVisitStats);
      jest.restoreAllMocks();
    }

    it("poste un message privé sur le canal interne", async () => {
      const fetchMock = jest
        .spyOn(global, "fetch")
        .mockResolvedValue(Response.json({ sent: 1, unresolved: [], failed: [] }));

      const report = await pushDiscordDirectMessages("Rappel", recipients, "match-reminder");

      expect(report).toEqual({ sent: 1, unresolved: [], failed: [] });
      expect(fetchMock).toHaveBeenCalledWith(
        "http://127.0.0.1:4400/internal/notify/dm",
        expect.objectContaining({ method: "POST" }),
      );
    });

    it("joint le texte bilingue des messages privés sans toucher la ligne du canal, et l'omet sans lui", async () => {
      const fetchMock = jest.spyOn(global, "fetch").mockResolvedValue(Response.json({ sent: 1 }));

      await pushRefereeAlert("Ligne FR", "issue-report", { dmMessage: "FR + EN" });
      await pushRefereeAlert("Ligne FR", "issue-report");
      await pushLeadershipAlert("Alerte FR", "content-report", "FR + EN");
      await pushLeadershipAlert("Alerte FR", "content-report");

      const bodies = fetchMock.mock.calls.map(([, init]) => JSON.parse(String(init?.body)));
      expect(bodies).toEqual([
        { message: "Ligne FR", context: "issue-report", dmMessage: "FR + EN" },
        { message: "Ligne FR", context: "issue-report" },
        { message: "Alerte FR", context: "content-report", dmMessage: "FR + EN" },
        { message: "Alerte FR", context: "content-report" },
      ]);
    });

    it("complète un bilan partiel du bot", async () => {
      jest.spyOn(global, "fetch").mockResolvedValue(Response.json({ sent: 2 }));

      expect(await pushRefereeAlert("Signalement", "issue-report")).toEqual({
        sent: 2,
        unresolved: [],
        failed: [],
      });
    });

    it("rend un bilan neuf à chaque appel — pas de tableaux partagés", async () => {
      jest.spyOn(global, "fetch").mockResolvedValue(Response.json({ sent: 0 }));

      const first = await pushRefereeAlert("A", "issue-report");
      const second = await pushRefereeAlert("B", "issue-report");

      expect(first?.unresolved).not.toBe(second?.unresolved);
    });

    it("n'appelle pas le bot sans destinataire", async () => {
      const fetchMock = jest.spyOn(global, "fetch");

      expect(await pushDiscordDirectMessages("Rappel", [], "match-reminder")).toEqual({
        sent: 0,
        unresolved: [],
        failed: [],
      });
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it("rend null quand le bot ne joint aucun serveur BlueGenji (503)", async () => {
      // Le contrat qui fait réessayer : un `null` rend la réservation. Le bot
      // répondait `200` + « tous introuvables », lu comme un résultat définitif.
      jest
        .spyOn(global, "fetch")
        .mockResolvedValue(Response.json({ error: "HOME_GUILD_UNAVAILABLE" }, { status: 503 }));

      expect(await pushDiscordDirectMessages("Rappel", recipients, "match-reminder")).toBeNull();
    });

    it("rend null quand le bot est injoignable", async () => {
      jest.spyOn(global, "fetch").mockRejectedValue(new Error("ECONNREFUSED"));

      expect(await pushRefereeAlert("Signalement", "issue-report")).toBeNull();
    });

    it("court-circuite les rappels quand le bot vient d'échouer en série", async () => {
      await tripCircuit();
      const fetchMock = jest.spyOn(global, "fetch");

      expect(await pushDiscordDirectMessages("Rappel", recipients, "match-reminder")).toBeNull();
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it("pushDiscordDirectMessages_circuitOpenHonourFalse_stillCallsBot", async () => {
      await tripCircuit();
      const fetchMock = jest
        .spyOn(global, "fetch")
        .mockResolvedValue(Response.json({ sent: 1, unresolved: [], failed: [] }));

      const report = await pushDiscordDirectMessages("Test", recipients, "dm-test", { honourCircuit: false });

      expect(report).toEqual({ sent: 1, unresolved: [], failed: [] });
      expect(fetchMock).toHaveBeenCalled();
    });

    it("pushDiscordDirectMessages_bypassSuccess_doesNotCloseCircuit", async () => {
      await tripCircuit();
      const fetchMock = jest
        .spyOn(global, "fetch")
        .mockResolvedValue(Response.json({ sent: 1, unresolved: [], failed: [] }));
      await pushDiscordDirectMessages("Test", recipients, "dm-test", { honourCircuit: false });
      fetchMock.mockClear();

      const report = await pushDiscordDirectMessages("Rappel", recipients, "match-reminder");

      expect(report).toBeNull();
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it("pushDiscordDirectMessages_bypassSuccessWhileClosed_resetsFailureStreak", async () => {
      // Au-delà du délai d'un coupe-circuit ouvert par un test précédent : fermé.
      jest.useFakeTimers({ now: Date.now() + 120_000, doNotFake: ["nextTick", "setImmediate", "queueMicrotask"] });
      const failing = jest.spyOn(global, "fetch").mockResolvedValue(new Response(null, { status: 500 }));
      await pushSiteVisitStats({} as SiteVisitStats);
      await pushSiteVisitStats({} as SiteVisitStats);
      failing.mockResolvedValue(Response.json({ sent: 1, unresolved: [], failed: [] }));
      await pushRefereeAlert("Signalement", "issue-report");
      failing.mockResolvedValue(new Response(null, { status: 500 }));
      await pushSiteVisitStats({} as SiteVisitStats);
      failing.mockResolvedValue(Response.json({ sent: 1, unresolved: [], failed: [] }));
      failing.mockClear();

      const report = await pushDiscordDirectMessages("Rappel", recipients, "match-reminder");

      expect(report).toEqual({ sent: 1, unresolved: [], failed: [] });
      expect(failing).toHaveBeenCalled();
    });

    it("pushDiscordDirectMessages_bypassSuccessWhileOpen_resetsFailureStreakWithoutClosing", async () => {
      // Au-delà du délai de tout coupe-circuit ouvert par un test précédent.
      jest.useFakeTimers({ now: Date.now() + 240_000, doNotFake: ["nextTick", "setImmediate", "queueMicrotask"] });
      await tripCircuit();
      const fetchMock = jest.spyOn(global, "fetch").mockResolvedValue(new Response(null, { status: 500 }));
      await pushDiscordDirectMessages("Test", recipients, "dm-test", { honourCircuit: false });
      await pushRefereeAlert("Signalement", "issue-report");
      fetchMock.mockResolvedValue(Response.json({ sent: 1, unresolved: [], failed: [] }));
      await pushDiscordDirectMessages("Test", recipients, "dm-test", { honourCircuit: false });
      fetchMock.mockClear();
      expect(await pushDiscordDirectMessages("Rappel", recipients, "match-reminder")).toBeNull();
      expect(fetchMock).not.toHaveBeenCalled();
      jest.setSystemTime(Date.now() + 31_000);
      fetchMock.mockResolvedValue(new Response(null, { status: 500 }));
      await pushSiteVisitStats({} as SiteVisitStats);
      fetchMock.mockResolvedValue(Response.json({ sent: 1, unresolved: [], failed: [] }));
      fetchMock.mockClear();

      const report = await pushDiscordDirectMessages("Rappel", recipients, "match-reminder");

      expect(report).toEqual({ sent: 1, unresolved: [], failed: [] });
      expect(fetchMock).toHaveBeenCalled();
    });

    it("tente quand même l'alerte arbitres : un signalement est une action de joueur", async () => {
      await tripCircuit();
      const fetchMock = jest
        .spyOn(global, "fetch")
        .mockResolvedValue(Response.json({ sent: 1, unresolved: [], failed: [] }));

      expect(await pushRefereeAlert("Signalement", "issue-report")).toEqual({
        sent: 1,
        unresolved: [],
        failed: [],
      });
      expect(fetchMock).toHaveBeenCalled();
    });
  });
});

// En dernier : chaque cas enregistre un échec, et trois échecs ouvrent le
// coupe-circuit partagé du module pour les cas qui suivraient.
describe("pushDiscordDirectMessages — issue incertaine (onUncertain)", () => {
  const recipients = [{ discordId: "555000111", handle: "kiro", label: "Kiro" }];

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it("pushDiscordDirectMessages_timeout_callsOnUncertainAndReturnsNull", async () => {
    jest.spyOn(global, "fetch").mockRejectedValue(Object.assign(new Error("délai"), { name: "TimeoutError" }));
    const onUncertain = jest.fn();

    const actual = await pushDiscordDirectMessages("Message", recipients, "ctx", { honourCircuit: false, onUncertain });

    expect(actual).toBeNull();
    expect(onUncertain).toHaveBeenCalledTimes(1);
  });

  it("pushDiscordDirectMessages_connectionReset_callsOnUncertain", async () => {
    jest
      .spyOn(global, "fetch")
      .mockRejectedValue(Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNRESET" } }));
    const onUncertain = jest.fn();

    await pushDiscordDirectMessages("Message", recipients, "ctx", { honourCircuit: false, onUncertain });

    expect(onUncertain).toHaveBeenCalledTimes(1);
  });

  it("pushDiscordDirectMessages_okWithUnreadableBody_callsOnUncertain", async () => {
    jest.spyOn(global, "fetch").mockResolvedValue(new Response("pas du json", { status: 200 }));
    const onUncertain = jest.fn();

    const actual = await pushDiscordDirectMessages("Message", recipients, "ctx", { honourCircuit: false, onUncertain });

    expect(actual).toBeNull();
    expect(onUncertain).toHaveBeenCalledTimes(1);
  });

  it("pushDiscordDirectMessages_connectionRefused_doesNotCallOnUncertain", async () => {
    jest
      .spyOn(global, "fetch")
      .mockRejectedValue(Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNREFUSED" } }));
    const onUncertain = jest.fn();

    await pushDiscordDirectMessages("Message", recipients, "ctx", { honourCircuit: false, onUncertain });

    expect(onUncertain).not.toHaveBeenCalled();
  });

  it("pushDiscordDirectMessages_bot500_callsOnUncertainAndReturnsNull", async () => {
    jest.spyOn(global, "fetch").mockResolvedValue(new Response(JSON.stringify({ error: "NOTIFICATION_DELIVERY_FAILED" }), { status: 500 }));
    const onUncertain = jest.fn();

    const actual = await pushDiscordDirectMessages("Message", recipients, "ctx", { honourCircuit: false, onUncertain });

    expect(actual).toBeNull();
    expect(onUncertain).toHaveBeenCalledTimes(1);
  });

  it("pushDiscordDirectMessages_bot400_doesNotCallOnUncertain", async () => {
    jest.spyOn(global, "fetch").mockResolvedValue(new Response(JSON.stringify({ error: "INVALID_NOTIFICATION_PAYLOAD" }), { status: 400 }));
    const onUncertain = jest.fn();

    await pushDiscordDirectMessages("Message", recipients, "ctx", { honourCircuit: false, onUncertain });

    expect(onUncertain).not.toHaveBeenCalled();
  });

  it("pushDiscordDirectMessages_non2xx_doesNotCallOnUncertain", async () => {
    jest.spyOn(global, "fetch").mockResolvedValue(new Response(null, { status: 503 }));
    const onUncertain = jest.fn();

    await pushDiscordDirectMessages("Message", recipients, "ctx", { honourCircuit: false, onUncertain });

    expect(onUncertain).not.toHaveBeenCalled();
  });
});

// Coupe-circuit partagé du module : chaque cas avance l'horloge au-delà du
// refroidissement de tout coupe-circuit ouvert avant lui.
describe("pushDiscordDirectMessages — issue incertaine et coupe-circuit", () => {
  const recipients = [{ discordId: "555000111", handle: "kiro", label: "Kiro" }];
  const reported = () => Response.json({ sent: 1, unresolved: [], failed: [] });

  afterEach(() => {
    jest.restoreAllMocks();
    jest.useRealTimers();
  });

  it("pushDiscordDirectMessages_uncertainTimeoutsOnExplicitSend_doNotOpenTheCircuit", async () => {
    jest.useFakeTimers({ now: Date.now() + 3_600_000, doNotFake: ["nextTick", "setImmediate", "queueMicrotask"] });
    const fetchMock = jest.spyOn(global, "fetch").mockRejectedValue(Object.assign(new Error("délai"), { name: "TimeoutError" }));
    for (let i = 0; i < 3; i++) {
      await pushDiscordDirectMessages("Staff", recipients, "ctx", { honourCircuit: false, onUncertain: jest.fn() });
    }
    fetchMock.mockReset().mockResolvedValue(reported());

    const actual = await pushDiscordDirectMessages("Rappel", recipients, "match-reminder");

    expect(actual).toEqual({ sent: 1, unresolved: [], failed: [] });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("pushDiscordDirectMessages_refusedConnectionsOnExplicitSend_stillOpenTheCircuit", async () => {
    jest.useFakeTimers({ now: Date.now() + 7_200_000, doNotFake: ["nextTick", "setImmediate", "queueMicrotask"] });
    const fetchMock = jest
      .spyOn(global, "fetch")
      .mockRejectedValue(Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNREFUSED" } }));
    for (let i = 0; i < 3; i++) {
      await pushDiscordDirectMessages("Staff", recipients, "ctx", { honourCircuit: false, onUncertain: jest.fn() });
    }
    fetchMock.mockReset().mockResolvedValue(reported());

    const actual = await pushDiscordDirectMessages("Rappel", recipients, "match-reminder");

    expect(actual).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("isDiscordIdHandle", () => {
  it("isDiscordIdHandle_numericWithSpaces_true", () => {
    expect(isDiscordIdHandle(" 123456789012345678 ")).toBe(true);
  });

  it("isDiscordIdHandle_tag_false", () => {
    expect(isDiscordIdHandle("keryan")).toBe(false);
  });

  it("isDiscordIdHandle_fiveDigits_true", () => {
    expect(isDiscordIdHandle("12345")).toBe(true);
  });

  it("isDiscordIdHandle_fourDigits_false", () => {
    expect(isDiscordIdHandle("1234")).toBe(false);
  });

  it("isDiscordIdHandle_32Digits_true", () => {
    expect(isDiscordIdHandle("1".repeat(32))).toBe(true);
  });

  it("isDiscordIdHandle_33Digits_false", () => {
    expect(isDiscordIdHandle("1".repeat(33))).toBe(false);
  });
});

describe("assertBotReadyForLoginCode", () => {
  const health = (status: number, discord: string) =>
    new Response(JSON.stringify({ status: status === 200 ? "healthy" : "unhealthy", checks: { discord } }), { status });

  beforeEach(() => {
    resetBotReadyCache();
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it("assertBotReadyForLoginCode_successWithinWindow_probesOnce", async () => {
    const fetchMock = jest.spyOn(global, "fetch").mockImplementation(async () => health(200, "ok"));

    await assertBotReadyForLoginCode(1_000);
    await assertBotReadyForLoginCode(1_000);

    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("assertBotReadyForLoginCode_concurrentCalls_shareOneProbe", async () => {
    const fetchMock = jest.spyOn(global, "fetch").mockImplementation(async () => health(200, "ok"));

    await Promise.all([assertBotReadyForLoginCode(), assertBotReadyForLoginCode(), assertBotReadyForLoginCode()]);

    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("assertBotReadyForLoginCode_afterWindow_probesAgainAndSeesBotDown", async () => {
    const fetchMock = jest.spyOn(global, "fetch").mockImplementationOnce(async () => health(200, "ok"));
    await assertBotReadyForLoginCode();
    fetchMock.mockImplementationOnce(async () => health(503, "down"));

    await expect(assertBotReadyForLoginCode(Date.now() + 60_000)).rejects.toThrow("BOT_INTERNAL_UNREACHABLE");
  });

  it("assertBotReadyForLoginCode_failure_isNeverCached", async () => {
    const fetchMock = jest.spyOn(global, "fetch").mockImplementationOnce(async () => health(503, "down"));
    await expect(assertBotReadyForLoginCode()).rejects.toThrow("BOT_INTERNAL_UNREACHABLE");
    fetchMock.mockImplementationOnce(async () => health(200, "ok"));

    await expect(assertBotReadyForLoginCode()).resolves.toBeUndefined();
  });

  it("assertBotReadyForLoginCode_concurrentCallsFailingProbe_allRejectNextProbesAgain", async () => {
    const fetchMock = jest.spyOn(global, "fetch").mockImplementation(async () => health(503, "down"));

    const results = await Promise.allSettled([assertBotReadyForLoginCode(), assertBotReadyForLoginCode()]);
    await expect(assertBotReadyForLoginCode()).rejects.toThrow("BOT_INTERNAL_UNREACHABLE");

    expect(results.map((result) => result.status)).toEqual(["rejected", "rejected"]);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("assertBotReadyForLoginCode_resetDuringProbe_staleProbeDoesNotMarkReady", async () => {
    // La sonde caduque ne remet pas le bot « prêt » : son appelant resonde.
    const probe: { answer?: (response: Response) => void } = {};
    const fetchMock = jest.spyOn(global, "fetch")
      .mockImplementationOnce(() => new Promise<Response>((resolve) => { probe.answer = resolve; }))
      .mockImplementationOnce(async () => health(503, "down"));
    const stale = assertBotReadyForLoginCode();
    resetBotReadyCache();
    probe.answer?.(health(200, "ok"));

    await expect(stale).rejects.toThrow("BOT_INTERNAL_UNREACHABLE");
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("assertBotReadyForLoginCode_resetDuringProbe_staleProbeKeepsNewerProbe", async () => {
    // La sonde caduque n'efface pas celle qui l'a remplacée : son appelant la rejoint.
    const probes: { stale?: (response: Response) => void; fresh?: (response: Response) => void } = {};
    const fetchMock = jest.spyOn(global, "fetch")
      .mockImplementationOnce(() => new Promise<Response>((resolve) => { probes.stale = resolve; }))
      .mockImplementationOnce(() => new Promise<Response>((resolve) => { probes.fresh = resolve; }));
    const stale = assertBotReadyForLoginCode();
    resetBotReadyCache();
    const fresh = assertBotReadyForLoginCode();
    probes.stale?.(health(200, "ok"));
    await new Promise((resolve) => setImmediate(resolve));
    const joined = assertBotReadyForLoginCode();
    probes.fresh?.(health(200, "ok"));

    await expect(Promise.all([stale, fresh, joined])).resolves.toEqual([undefined, undefined, undefined]);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("resolveDiscordUser_fetchFails_forgetsReadyCache", async () => {
    const fetchMock = jest.spyOn(global, "fetch").mockImplementationOnce(async () => health(200, "ok"));
    await assertBotReadyForLoginCode();
    fetchMock.mockRejectedValueOnce(new Error("ECONNRESET"));
    await expect(resolveDiscordUser("keryan")).rejects.toThrow("BOT_INTERNAL_UNREACHABLE");
    fetchMock.mockImplementationOnce(async () => health(503, "down"));

    await expect(assertBotReadyForLoginCode()).rejects.toThrow("BOT_INTERNAL_UNREACHABLE");
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("assertBotReadyForLoginCode_resetDuringProbe_joinedCallerReprobesAndResolves", async () => {
    // Un envoi trouve la connexion coupée pendant la sonde : qui l'attendait
    // ne lit pas « prêt » d'une sonde caduque, il resonde — et un bot vivant
    // ne refuse personne.
    const probe: { answer?: (response: Response) => void } = {};
    const fetchMock = jest.spyOn(global, "fetch")
      .mockImplementationOnce(() => new Promise<Response>((resolve) => { probe.answer = resolve; }))
      .mockImplementationOnce(async () => health(200, "ok"));
    const first = assertBotReadyForLoginCode();
    const joined = assertBotReadyForLoginCode();
    resetBotReadyCache();
    probe.answer?.(health(200, "ok"));

    await expect(Promise.all([first, joined])).resolves.toEqual([undefined, undefined]);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("assertBotReadyForLoginCode_secondResetDuringReprobe_rejectsUnreachable", async () => {
    const probes: { first?: (response: Response) => void; second?: (response: Response) => void } = {};
    jest.spyOn(global, "fetch")
      .mockImplementationOnce(() => new Promise<Response>((resolve) => { probes.first = resolve; }))
      .mockImplementationOnce(() => new Promise<Response>((resolve) => { probes.second = resolve; }));
    const pending = assertBotReadyForLoginCode();
    resetBotReadyCache();
    probes.first?.(health(200, "ok"));
    await new Promise((resolve) => setImmediate(resolve));
    resetBotReadyCache();
    probes.second?.(health(200, "ok"));

    await expect(pending).rejects.toThrow("BOT_INTERNAL_UNREACHABLE");
  });

  it("assertBotReadyForLoginCode_wallClockStepsBack_cacheNotExtended", async () => {
    // Le « prêt » se lit sur l'horloge monotone : reculer l'horloge murale ne le prolonge pas.
    const fetchMock = jest.spyOn(global, "fetch").mockImplementation(async () => health(200, "ok"));
    await assertBotReadyForLoginCode();
    jest.spyOn(Date, "now").mockReturnValue(Date.now() - 10 * 60_000);

    await assertBotReadyForLoginCode(performance.now() + 5_001);

    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("resolveDiscordUser_siteTimeout_keepsReadyCache", async () => {
    // Le site cesse d'attendre un bot lent — surtout sur un tag absent :
    // le contrôle « prêt » n'en est pas oublié, la demande suivante ne trahit rien.
    const fetchMock = jest.spyOn(global, "fetch").mockImplementationOnce(async () => health(200, "ok"));
    await assertBotReadyForLoginCode();
    fetchMock.mockRejectedValueOnce(new DOMException("The operation timed out.", "TimeoutError"));
    await expect(resolveDiscordUser("keryan")).rejects.toThrow("BOT_RESOLVE_TIMEOUT");

    await assertBotReadyForLoginCode();

    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("resolveDiscordUser_bot504_keepsReadyCache", async () => {
    // Un 504 vient d'un bot vivant dont des serveurs tardent — plus souvent
    // pour un tag absent : il ne doit rien changer au contrôle « prêt ».
    const fetchMock = jest.spyOn(global, "fetch").mockImplementationOnce(async () => health(200, "ok"));
    await assertBotReadyForLoginCode();
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ error: "BOT_RESOLVE_TIMEOUT" }), { status: 504 }));
    await expect(resolveDiscordUser("keryan")).rejects.toThrow("BOT_RESOLVE_TIMEOUT");

    await assertBotReadyForLoginCode();

    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("assertBotReadyForLoginCode_discordOk_resolves", async () => {
    const fetchMock = jest.spyOn(global, "fetch").mockResolvedValue(health(200, "ok"));

    await expect(assertBotReadyForLoginCode()).resolves.toBeUndefined();
    expect(String(fetchMock.mock.calls[0][0])).toMatch(/\/internal\/health\?scope=discord$/);
  });

  it("assertBotReadyForLoginCode_unhealthyButDiscordOk_resolves", async () => {
    // Latence ou base du bot jugées mauvaises : un message privé part quand même.
    jest.spyOn(global, "fetch").mockResolvedValue(health(503, "ok"));

    await expect(assertBotReadyForLoginCode()).resolves.toBeUndefined();
  });

  it("assertBotReadyForLoginCode_discordDown_throwsUnreachable", async () => {
    jest.spyOn(global, "fetch").mockResolvedValue(health(503, "down"));

    await expect(assertBotReadyForLoginCode()).rejects.toThrow("BOT_INTERNAL_UNREACHABLE");
  });

  it("assertBotReadyForLoginCode_fetchRejects_throwsUnreachable", async () => {
    jest.spyOn(global, "fetch").mockRejectedValue(new Error("ECONNREFUSED"));

    await expect(assertBotReadyForLoginCode()).rejects.toThrow("BOT_INTERNAL_UNREACHABLE");
  });

  it("assertBotReadyForLoginCode_tokenRefused_throwsUnauthorized", async () => {
    jest.spyOn(global, "fetch").mockResolvedValue(new Response(JSON.stringify({ error: "UNAUTHORIZED" }), { status: 401 }));

    await expect(assertBotReadyForLoginCode()).rejects.toThrow("BOT_INTERNAL_UNAUTHORIZED");
  });

  it("assertBotReadyForLoginCode_unreadableBody_throwsUnreachable", async () => {
    jest.spyOn(global, "fetch").mockResolvedValue(new Response("<html>proxy</html>", { status: 502 }));

    await expect(assertBotReadyForLoginCode()).rejects.toThrow("BOT_INTERNAL_UNREACHABLE");
  });
});
