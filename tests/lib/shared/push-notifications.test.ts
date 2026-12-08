import { describe, expect, it } from "@jest/globals";
import {
  PUSH_BODY_MAX,
  PUSH_ENDPOINT_MAX,
  PUSH_SUPPORT_NOTICES,
  PUSH_TITLE_MAX,
  PUSH_TOPICS,
  PUSH_TOPIC_KEYS,
  buildPushPayload,
  canReceivePushTopic,
  clipPushText,
  decodeBase64Url,
  isAllowedPushEndpoint,
  isIosUserAgent,
  isPushTopic,
  isSameServerKey,
  parsePushSubscription,
  pushErrorMessage,
  pushSupport,
  pushTargetPath,
  sanitizeDisabledTopics,
  visiblePushTopics,
} from "@/lib/shared/push-notifications";

const P256DH = Buffer.concat([Buffer.from([0x04]), Buffer.alloc(64, 7)]).toString("base64url");
const AUTH = Buffer.alloc(16, 3).toString("base64url");
const ENDPOINT = "https://fcm.googleapis.com/fcm/send/abc:def";

describe("registre des sujets", () => {
  it("donne à chaque sujet un libellé et une description", () => {
    for (const topic of PUSH_TOPIC_KEYS) {
      expect(PUSH_TOPICS[topic].label.length).toBeGreaterThan(0);
      expect(PUSH_TOPICS[topic].description.length).toBeGreaterThan(0);
    }
  });

  it("met le départ de match en tête : l'ordre des clés est celui de l'écran", () => {
    expect(PUSH_TOPIC_KEYS[0]).toBe("MATCH_START");
  });

  it("reconnaît ses sujets et rien d'autre", () => {
    expect(isPushTopic("MATCH_START")).toBe(true);
    expect(isPushTopic("toString")).toBe(false);
    expect(isPushTopic(42)).toBe(false);
  });

  it("réserve les alertes de staff à la permission qui les reçoit", () => {
    const player = { roles: [] };
    const referee = { roles: ["ARBITRE" as const] };
    expect(canReceivePushTopic(player, "REFEREE_ALERT")).toBe(false);
    expect(canReceivePushTopic(referee, "REFEREE_ALERT")).toBe(true);
    expect(canReceivePushTopic(referee, "STAFF_REPORT")).toBe(false);
    expect(canReceivePushTopic({ isAdmin: true }, "STAFF_REPORT")).toBe(true);
    expect(visiblePushTopics(player)).not.toContain("REFEREE_ALERT");
    expect(visiblePushTopics(player)).toContain("MATCH_START");
    expect(visiblePushTopics({ isAdmin: true })).toEqual(PUSH_TOPIC_KEYS);
  });

  it("réserve les matchs programmés à l'arbitrage (permission `tournaments`)", () => {
    expect(PUSH_TOPICS.MATCH_SCHEDULED.audience).toBe("tournaments");
    expect(canReceivePushTopic({ roles: [] }, "MATCH_SCHEDULED")).toBe(false);
    expect(canReceivePushTopic({ roles: ["CASTER" as const] }, "MATCH_SCHEDULED")).toBe(false);
    expect(canReceivePushTopic({ roles: ["ARBITRE" as const] }, "MATCH_SCHEDULED")).toBe(true);
    expect(canReceivePushTopic({ isAdmin: true }, "MATCH_SCHEDULED")).toBe(true);
  });

  it("ne promet plus le rappel « 1 h avant » dans la description des rappels", () => {
    expect(PUSH_TOPICS.MATCH_REMINDER.description).not.toMatch(/1 h/);
  });

  it("nettoie une liste de sujets coupés reçue du réseau", () => {
    expect(sanitizeDisabledTopics(["MATCH_REMINDER", "INCONNU", "MATCH_START", "MATCH_START", 3])).toEqual([
      "MATCH_START",
      "MATCH_REMINDER",
    ]);
    expect(sanitizeDisabledTopics("MATCH_START")).toEqual([]);
    expect(sanitizeDisabledTopics(null)).toEqual([]);
  });
});

describe("pushTargetPath", () => {
  it("garde un chemin du site", () => {
    expect(pushTargetPath("/tournois/4#match-9")).toBe("/tournois/4#match-9");
  });

  it("ramène une URL absolue du site à son chemin", () => {
    expect(pushTargetPath("https://site.test/equipes/3", "https://site.test")).toBe("/equipes/3");
    expect(pushTargetPath("https://site.test", "https://site.test")).toBe("/");
  });

  it.each([
    "https://ailleurs.test/piege",
    "//ailleurs.test",
    "/\\ailleurs.test",
    "javascript:alert(1)",
    "relatif",
    "/\nailleurs",
  ])("refuse %j et retombe sur l'accueil", (url) => {
    expect(pushTargetPath(url, "https://site.test")).toBe("/");
  });

  it.each([
    "/api/auth/google/start?terms=1&lang=en",
    "https://site.test/api/auth/discord/start",
    "/en/api/profile/locale",
    "/en//api/auth/google/start?terms=1",
    "/fr///api/x",
    "/fr/en//api/auth/google/start?terms=1",
    "/x/..%2fapi/auth/google/start",
    "/%61pi/auth/google/start",
    "/tournois/../api/x",
  ])("ne mène jamais à une route d'API, qui partirait du site comme un clic (%s)", (url) => {
    expect(pushTargetPath(url, "https://site.test")).toBe("/");
  });
});

describe("buildPushPayload", () => {
  it("borne titre et corps, et étiquette par sujet par défaut", () => {
    const payload = buildPushPayload("MATCH_START", {
      title: "T".repeat(200),
      body: `  ${"b".repeat(1000)}  `,
      url: "/tournois",
    }, null, "fr");
    expect(Array.from(payload.title)).toHaveLength(PUSH_TITLE_MAX);
    expect(payload.title.endsWith("…")).toBe(true);
    expect(Array.from(payload.body)).toHaveLength(PUSH_BODY_MAX);
    expect(payload.tag).toBe("MATCH_START");
    expect(payload.topic).toBe("MATCH_START");
  });

  it("déclare la langue du texte (lot 9-3)", () => {
    expect(buildPushPayload("MATCH_START", { title: "t", body: "b", url: "/" }, null, "fr").lang).toBe("fr");
    expect(buildPushPayload("MATCH_START", { title: "t", body: "b", url: "/" }, null, "en").lang).toBe("en");
  });

  it("replie les espaces et retombe sur le nom du site sans titre", () => {
    const payload = buildPushPayload("MATCH_START", { title: "   ", body: "a  \n\n b\tc", url: "/", tag: "x" }, null, "fr");
    expect(payload.title).toBe("BlueGenji Esport");
    // Un nom porteur d'un retour à la ligne n'ouvre pas de fausse ligne.
    expect(payload.body).toBe("a b c");
    // Seul un corps écrit en lignes (programme d'arbitrage) les garde, sans ligne vide ; le titre, jamais.
    const lines = { title: "t", body: "a  \n\n b\tc", url: "/", multiline: true };
    expect(buildPushPayload("REFEREE_DIGEST", lines, null, "fr").body).toBe("a\nb c");
    expect(buildPushPayload("REFEREE_DIGEST", lines, null, "fr")).not.toHaveProperty("multiline");
    expect(buildPushPayload("MATCH_START", { title: "a\nb", body: "", url: "/" }, null, "fr").title).toBe("a b");
    expect(payload.tag).toBe("x");
  });

  it("ne porte renotify que lorsqu'il est demandé", () => {
    const base = { title: "t", body: "b", url: "/", tag: "x" };
    expect(buildPushPayload("MATCH_REMINDER", { ...base, renotify: true }, null, "fr").renotify).toBe(true);
    expect(buildPushPayload("MATCH_REMINDER", base, null, "fr")).not.toHaveProperty("renotify");
    expect(buildPushPayload("MATCH_REMINDER", { ...base, renotify: false }, null, "fr")).not.toHaveProperty("renotify");
  });

  it("filtre le lien", () => {
    expect(buildPushPayload("MATCH_START", { title: "t", body: "b", url: "https://evil.test" }, null, "fr").url).toBe("/");
  });

  it("coupe par caractère, sans casser un emoji", () => {
    const payload = buildPushPayload("MATCH_START", { title: "🎮".repeat(100), body: "", url: "/" }, null, "fr");
    expect(Array.from(payload.title).every((char) => char === "🎮" || char === "…")).toBe(true);
  });
});

describe("isAllowedPushEndpoint", () => {
  it.each([
    "https://fcm.googleapis.com/fcm/send/x",
    "https://updates.push.services.mozilla.com/wpush/v2/x",
    "https://wns2-par02p.notify.windows.com/w/?token=x",
    "https://web.push.apple.com/QJ",
  ])("accepte %s", (endpoint) => {
    expect(isAllowedPushEndpoint(endpoint)).toBe(true);
  });

  it.each([
    "http://fcm.googleapis.com/fcm/send/x",
    "https://fcm.googleapis.com:8443/x",
    "https://127.0.0.1/x",
    "https://evilfcm.googleapis.com.evil.test/x",
    "https://notfcm.googleapis.com.attacker.test/x",
    "https://user:pass@fcm.googleapis.com/x",
    "https://localhost/x",
    "pas une url",
  ])("refuse %s", (endpoint) => {
    expect(isAllowedPushEndpoint(endpoint)).toBe(false);
  });

  it("refuse une adresse démesurée", () => {
    expect(isAllowedPushEndpoint(`https://fcm.googleapis.com/${"x".repeat(PUSH_ENDPOINT_MAX)}`)).toBe(false);
  });
});

describe("decodeBase64Url", () => {
  it("décode avec ou sans remplissage", () => {
    expect(Array.from(decodeBase64Url("AQID") ?? [])).toEqual([1, 2, 3]);
    expect(Array.from(decodeBase64Url("AQ==") ?? [])).toEqual([1]);
    expect(Array.from(decodeBase64Url("AQ") ?? [])).toEqual([1]);
    expect(Array.from(decodeBase64Url("-_8") ?? [])).toEqual([0xfb, 0xff]);
  });

  it("refuse ce qui n'est pas du base64url", () => {
    expect(decodeBase64Url("a+b/")).toBeNull();
    expect(decodeBase64Url("a b")).toBeNull();
    expect(decodeBase64Url("A")).toBeNull();
  });
});

describe("parsePushSubscription", () => {
  it("accepte l'abonnement que rend PushSubscription.toJSON()", () => {
    expect(
      parsePushSubscription({ endpoint: ENDPOINT, expirationTime: null, keys: { p256dh: P256DH, auth: AUTH } }),
    ).toEqual({ ok: true, value: { endpoint: ENDPOINT, p256dh: P256DH, auth: AUTH } });
  });

  it("refuse un service de push inconnu, par un refus distinct", () => {
    expect(
      parsePushSubscription({ endpoint: "https://intranet.local/x", keys: { p256dh: P256DH, auth: AUTH } }),
    ).toEqual({ ok: false, error: "PUSH_SERVICE_NOT_ALLOWED" });
  });

  it.each([
    null,
    "abonnement",
    { endpoint: ENDPOINT },
    { endpoint: ENDPOINT, keys: { p256dh: P256DH } },
    { endpoint: ENDPOINT, keys: { p256dh: AUTH, auth: AUTH } },
    { endpoint: ENDPOINT, keys: { p256dh: Buffer.alloc(65, 5).toString("base64url"), auth: AUTH } },
    { endpoint: ENDPOINT, keys: { p256dh: P256DH, auth: P256DH } },
    { endpoint: 12, keys: { p256dh: P256DH, auth: AUTH } },
  ])("refuse une forme illisible (%#)", (input) => {
    expect(parsePushSubscription(input)).toEqual({ ok: false, error: "INVALID_PUSH_SUBSCRIPTION" });
  });
});

describe("pushSupport", () => {
  const base = {
    serviceWorker: true,
    pushManager: true,
    notification: true,
    permission: "default" as const,
    ios: false,
    standalone: false,
  };

  it("est disponible sur un navigateur complet", () => {
    expect(pushSupport(base)).toBe("AVAILABLE");
  });

  it("demande l'écran d'accueil sur iOS, avant même de chercher l'API", () => {
    expect(pushSupport({ ...base, ios: true, pushManager: false })).toBe("IOS_NEEDS_INSTALL");
    expect(pushSupport({ ...base, ios: true, standalone: true })).toBe("AVAILABLE");
  });

  it("dit l'absence d'API, puis la permission bloquée", () => {
    expect(pushSupport({ ...base, serviceWorker: false })).toBe("UNSUPPORTED");
    expect(pushSupport({ ...base, notification: false })).toBe("UNSUPPORTED");
    expect(pushSupport({ ...base, permission: "denied" })).toBe("DENIED");
  });

  it("a une phrase pour chaque cas où le bouton n'est pas offert", () => {
    for (const notice of Object.values(PUSH_SUPPORT_NOTICES)) expect(notice.length).toBeGreaterThan(10);
  });
});

describe("isIosUserAgent", () => {
  it("reconnaît iPhone, iPad et l'iPad qui se dit Macintosh", () => {
    expect(isIosUserAgent("Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)", 5)).toBe(true);
    expect(isIosUserAgent("Mozilla/5.0 (iPad; CPU OS 16_0 like Mac OS X)", 5)).toBe(true);
    expect(isIosUserAgent("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)", 5)).toBe(true);
  });

  it("ne prend ni un Mac ni un Android pour un iPhone", () => {
    expect(isIosUserAgent("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)", 0)).toBe(false);
    expect(isIosUserAgent("Mozilla/5.0 (Linux; Android 14)", 5)).toBe(false);
  });
});

describe("pushErrorMessage", () => {
  it("traduit un code connu et retombe sur une phrase sinon", () => {
    expect(pushErrorMessage("PUSH_SERVICE_NOT_ALLOWED")).toMatch(/navigateur/);
    expect(pushErrorMessage("PUSH_LOAD_FAILED")).toMatch(/pas pu être lus/);
    expect(pushErrorMessage("INCONNU")).toMatch(/Réessaie/);
    expect(pushErrorMessage(null)).toMatch(/Réessaie/);
  });
});

describe("déclaration du traitement", () => {
  it("figure au registre avec la durée que le serveur applique, et aux changements de politique", async () => {
    const { PROCESSING_ACTIVITIES } = await import("@/lib/shared/processing-register");
    const { PRIVACY_CHANGES } = await import("@/lib/shared/privacy-changes");
    const { PUSH_SUBSCRIPTION_RETENTION_DAYS } = await import("@/lib/shared/push-notifications");
    const activity = PROCESSING_ACTIVITIES.find((entry) => entry.name === "Notifications push");
    expect(activity?.retention.join(" ")).toContain(`${PUSH_SUBSCRIPTION_RETENTION_DAYS} jours`);
    expect(activity?.legalBasis).toMatch(/Consentement/);
    const change = PRIVACY_CHANGES.find((entry) => entry.id === "2026-09-notifications-push");
    expect(change?.details.join(" ")).toContain(`${PUSH_SUBSCRIPTION_RETENTION_DAYS} jours`);
  });

  // Un report unique se valide d'office après 2 h (SCORE_DISPUTE_LOCK.md) :
  // l'escalade « délai dépassé » ne vise plus qu'un litige sans arbitrage, et le
  // réglage comme le registre doivent dire ce qui part réellement.
  it("décrit l'alerte d'arbitrage comme un litige sans arbitrage, plus un score sans confirmation (FR et EN)", async () => {
    const { PROCESSING_ACTIVITIES } = await import("@/lib/shared/processing-register");
    const { PROCESSING_ACTIVITIES_EN } = await import("@/lib/shared/processing-register-en");
    const fr = (await import("@/messages/fr/push.json")).default;
    const en = (await import("@/messages/en/push.json")).default;
    const frTexts = [
      PUSH_TOPICS.REFEREE_ALERT.description,
      fr.topics.REFEREE_ALERT.description,
      JSON.stringify(PROCESSING_ACTIVITIES),
    ].join(" ");
    const enTexts = [en.topics.REFEREE_ALERT.description, JSON.stringify(PROCESSING_ACTIVITIES_EN)].join(" ");
    expect(PUSH_TOPICS.REFEREE_ALERT.description).toBe(fr.topics.REFEREE_ALERT.description);
    expect(fr.topics.REFEREE_ALERT.description).toContain("litige de score resté trop longtemps sans arbitrage");
    expect(en.topics.REFEREE_ALERT.description).toContain("score dispute left too long without a referee");
    expect(frTexts).not.toContain("sans confirmation");
    expect(enTexts).not.toContain("unconfirmed for too long");
  });
});

describe("isSameServerKey", () => {
  const key = Buffer.concat([Buffer.from([4]), Buffer.alloc(64, 9)]);
  const buffer = (bytes: Buffer) => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;

  it("reconnaît la clé actuelle, et refuse une ancienne paire", () => {
    expect(isSameServerKey(buffer(key), key.toString("base64url"))).toBe(true);
    const other = Buffer.concat([Buffer.from([4]), Buffer.alloc(64, 8)]);
    expect(isSameServerKey(buffer(other), key.toString("base64url"))).toBe(false);
  });

  it("ne conclut rien sans clé lisible", () => {
    expect(isSameServerKey(null, key.toString("base64url"))).toBe(true);
    expect(isSameServerKey(buffer(key), "!!")).toBe(true);
  });
});

describe("clipPushText", () => {
  it("clipPushText_nonBreakingSpaceAroundQuotedName_keptAsIs", () => {
    expect(clipPushText("L'équipe «\u00a0Glace\u00a0» t'invite", 100)).toBe("L'équipe «\u00a0Glace\u00a0» t'invite");
  });

  it("clipPushText_narrowNoBreakSpace_keptAsIs", () => {
    expect(clipPushText("Score\u202f: 2", 100)).toBe("Score\u202f: 2");
  });

  it("clipPushText_breakingSpacesRun_foldedToOneSpace", () => {
    expect(clipPushText("  a \t\n b  ", 100)).toBe("a b");
  });

  it("clipPushText_keepLinesNbspOnlyLine_dropped", () => {
    expect(clipPushText("a\n\u00a0\nb", 100, true)).toBe("a\nb");
  });

  it("clipPushText_keepLines_foldsEachLineAndDropsEmptyOnes", () => {
    expect(clipPushText(" a  b \n\n c\u00a0d ", 100, true)).toBe("a b\nc\u00a0d");
  });

  it("clipPushText_overMax_cutWithEllipsis", () => {
    expect(clipPushText("abcdef", 4)).toBe("abc…");
  });
});

describe("PUSH_TOPICS — alertes de connexion par code", () => {
  it("PUSH_TOPICS_loginCodeAlert_isDevAudience", () => {
    // Un volume anormal de codes concerne l'équipe technique, pas l'arbitrage.
    expect(PUSH_TOPICS.LOGIN_CODE_ALERT.audience).toBe("dev");
  });
});
