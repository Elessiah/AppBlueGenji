import { afterEach, describe, expect, it, jest } from "@jest/globals";
import {
  ACCOUNT_SECURITY_ACCOUNT_RULE,
  ACCOUNT_SECURITY_RULE,
  ACCOUNT_WRITE_RULE,
  LANDING_READ_RULE,
  OAUTH_CALLBACK_FAILED_NETWORK_RULE,
  OAUTH_CALLBACK_FAILED_RULE,
  OAUTH_CALLBACK_FAILED_WIDE_RULE,
  OAUTH_CALLBACK_RULE,
  OAUTH_CALLBACK_SUBNET_RULE,
  MATCH_PROPOSALS_READ_RULE,
  STREAM_OPEN_RULE,
  TOURNAMENT_READ_RULE,
  VISIT_REQUEST_RULE,
  VISIT_REQUEST_WIDE_RULE,
  VISIT_REQUEST_OVERFLOW_RULE,
  VISIT_REQUEST_UNKNOWN_RULE,
  AUDIENCE_MAX_KEYS,
  AUDIENCE_REQUEST_RULE,
  AUDIENCE_REQUEST_OVERFLOW_RULE,
  throttleAudienceRequest,
  throttleVisitRequest,
  resetUnknownVisitWarning,
  clientNetworkKey,
  loginCodeNetworkKey,
  enforceRateLimit,
  refundRateToken,
  takeRateToken,
  peekRateLimit,
  requestClientIp,
  reserveRateLimit,
  throttleAccountDeletion,
  throttleAccountSecurity,
  throttleNetwork,
  networkTiers,
  reserveOAuthCallback,
} from "@/lib/server/api-guard";
import {
  chargeRateLimit,
  checkRateLimit,
  consumeRateLimit,
  resetRateLimit,
  trackedRateKeyCount,
  type RateLimitRule,
  type TokenBucketRule,
} from "@/lib/server/rate-limit";

const RULE: RateLimitRule = { name: "guard-test", limit: 2, windowMs: 60_000 };

afterEach(() => {
  resetRateLimit();
  delete process.env.TRUSTED_PROXY_HOPS;
  delete process.env.TRUSTED_PROXY_REAL_IP;
});

const request = (headers: Record<string, string>) =>
  new Request("https://bluegenji.test/api/landing/live", { headers });

describe("requestClientIp", () => {
  it("retient l'IP ajoutée par le proxy de confiance", () => {
    // `X-Forwarded-For` se lit de gauche à droite : chaque relais ajoute à
    // droite l'adresse dont il a reçu la requête. La partie gauche vient du
    // client et est falsifiable — sans quoi il suffirait de forger l'en-tête
    // pour se fabriquer une identité neuve à chaque requête et échapper au
    // plafond. Avec un seul nginx devant l'app, la bonne valeur est la dernière.
    expect(requestClientIp(request({ "x-forwarded-for": "1.1.1.1, 2.2.2.2" }))).toBe("2.2.2.2");
  });

  it("suit le nombre de relais déclarés", () => {
    process.env.TRUSTED_PROXY_HOPS = "2";
    expect(
      requestClientIp(request({ "x-forwarded-for": "9.9.9.9, 1.1.1.1, 2.2.2.2" })),
    ).toBe("1.1.1.1");
  });

  it("ne sort pas des bornes si la chaîne est plus courte qu'annoncé", () => {
    process.env.TRUSTED_PROXY_HOPS = "5";
    expect(requestClientIp(request({ "x-forwarded-for": "1.1.1.1" }))).toBe("1.1.1.1");
  });

  it("ignore x-real-ip tant que l'exploitant ne l'a pas déclaré", () => {
    // Le cœur du correctif, et il est contre-intuitif. Ce repli ne se
    // déclenchait que là où `X-Forwarded-For` manquait — donc là où aucun relais
    // de confiance n'avait rien écrit, donc là où l'en-tête est forgeable par
    // l'appelant. Il n'aidait jamais un déploiement mandaté (l'en-tête y est
    // toujours présent) et donnait à un appelant non mandaté un seau neuf à
    // chaque requête : il affaiblissait le plafond au lieu de le servir.
    expect(requestClientIp(request({ "x-real-ip": "3.3.3.3" }))).toBeNull();
  });

  it("accepte x-real-ip lorsqu'il est déclaré", () => {
    // Une installation dont le proxy pose `X-Real-IP` et pas `X-Forwarded-For`
    // garde la capacité — mais par une décision écrite, pas par un repli.
    process.env.TRUSTED_PROXY_REAL_IP = "true";
    expect(requestClientIp(request({ "x-real-ip": "3.3.3.3" }))).toBe("3.3.3.3");
  });

  it("ne prend x-real-ip que si le proxy n'a rien dit", () => {
    // Déclaré ou non, l'en-tête du relais l'emporte : c'est le seul des deux
    // qu'un tiers ne peut pas choisir.
    process.env.TRUSTED_PROXY_REAL_IP = "true";
    expect(
      requestClientIp(request({ "x-forwarded-for": "1.1.1.1, 2.2.2.2", "x-real-ip": "3.3.3.3" })),
    ).toBe("2.2.2.2");
  });

  it("n'accepte que la déclaration exacte", () => {
    // Un `TRUSTED_PROXY_REAL_IP=1` ou `=yes` posé de mémoire ne doit pas
    // rouvrir la porte sans qu'on s'en aperçoive.
    for (const valeur of ["1", "yes", "TRUE", "", "false"]) {
      process.env.TRUSTED_PROXY_REAL_IP = valeur;
      expect(requestClientIp(request({ "x-real-ip": "3.3.3.3" }))).toBeNull();
    }
  });

  it("rend null quand rien n'identifie le client", () => {
    expect(requestClientIp(request({}))).toBeNull();
  });
});

describe("enforceRateLimit", () => {
  it("laisse passer sous le plafond", () => {
    expect(enforceRateLimit(RULE, "a")).toBeNull();
    expect(enforceRateLimit(RULE, "a")).toBeNull();
  });

  it("refuse en 429 au-delà", async () => {
    enforceRateLimit(RULE, "a");
    enforceRateLimit(RULE, "a");

    const response = enforceRateLimit(RULE, "a");
    expect(response).not.toBeNull();
    expect(response!.status).toBe(429);
    await expect(response!.json()).resolves.toEqual({ error: "TOO_MANY_REQUESTS" });
  });

  it("indique au client combien de temps attendre", () => {
    enforceRateLimit(RULE, "a");
    enforceRateLimit(RULE, "a");

    const response = enforceRateLimit(RULE, "a")!;
    const retryAfter = Number(response.headers.get("Retry-After"));
    expect(retryAfter).toBeGreaterThan(0);
    expect(retryAfter).toBeLessThanOrEqual(60);
    // La réponse de refus ne doit jamais être mise en cache à la place de la
    // vraie donnée.
    expect(response.headers.get("Cache-Control")).toBe("no-store");
  });

  it("ne plafonne pas ce qu'il ne sait pas distinguer", () => {
    // Sans en-tête de proxy, TOUS les visiteurs partagent la même identité : les
    // plafonner ensemble refuserait la page d'accueil à cent joueurs au bout de
    // 180 requêtes cumulées. On préfère ne pas compter que compter faux.
    for (let i = 0; i < 20; i += 1) {
      expect(enforceRateLimit(RULE, null)).toBeNull();
      expect(enforceRateLimit(RULE, undefined)).toBeNull();
      expect(enforceRateLimit(RULE, "   ")).toBeNull();
    }

    // Une identité connue reste plafonnée normalement.
    enforceRateLimit(RULE, "1.2.3.4");
    enforceRateLimit(RULE, "1.2.3.4");
    expect(enforceRateLimit(RULE, "1.2.3.4")).not.toBeNull();
  });
});

describe("peekRateLimit", () => {
  it("ne décompte rien sous le plafond", () => {
    for (let i = 0; i < 5; i += 1) expect(peekRateLimit(RULE, "a")).toBeNull();
    // Les deux actions du plafond restent entières.
    expect(enforceRateLimit(RULE, "a")).toBeNull();
    expect(enforceRateLimit(RULE, "a")).toBeNull();
  });

  it("refuse en 429, avec le même corps et les mêmes en-têtes, une fois le plafond atteint", async () => {
    enforceRateLimit(RULE, "a");
    enforceRateLimit(RULE, "a");

    const response = peekRateLimit(RULE, "a")!;
    expect(response.status).toBe(429);
    await expect(response.json()).resolves.toEqual({ error: "TOO_MANY_REQUESTS" });
    expect(Number(response.headers.get("Retry-After"))).toBeGreaterThan(0);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    // Une autre identité n'est pas touchée.
    expect(peekRateLimit(RULE, "b")).toBeNull();
  });

  it("ne refuse pas ce qu'il ne sait pas distinguer", () => {
    enforceRateLimit(RULE, null);
    enforceRateLimit(RULE, null);
    enforceRateLimit(RULE, null);
    expect(peekRateLimit(RULE, null)).toBeNull();
  });
});

describe("plafonds des routes", () => {
  it("reste large devant les cadences de rafraîchissement", () => {
    // La liste se rafraîchit au mieux une fois par minute, le détail au mieux
    // toutes les 15 s : personne ne doit rencontrer ces plafonds en naviguant.
    expect(TOURNAMENT_READ_RULE.limit).toBeGreaterThanOrEqual(60);
    expect(TOURNAMENT_READ_RULE.windowMs).toBe(60_000);
    expect(LANDING_READ_RULE.limit).toBeGreaterThanOrEqual(TOURNAMENT_READ_RULE.limit);
  });

  it("garde des seaux distincts par route", () => {
    const names = [
      TOURNAMENT_READ_RULE,
      MATCH_PROPOSALS_READ_RULE,
      LANDING_READ_RULE,
      STREAM_OPEN_RULE,
      VISIT_REQUEST_RULE,
      VISIT_REQUEST_WIDE_RULE,
    ].map((rule) => rule.name);
    expect(new Set(names).size).toBe(names.length);
  });

  it("rassemble tous les plafonds au même endroit", () => {
    // Un plafond déclaré dans son fichier de route échapperait à cet inventaire
    // — et donc à toute vérification de cohérence.
    for (const rule of [TOURNAMENT_READ_RULE, MATCH_PROPOSALS_READ_RULE, LANDING_READ_RULE, STREAM_OPEN_RULE, VISIT_REQUEST_RULE]) {
      expect(rule.limit).toBeGreaterThan(0);
      expect(rule.windowMs).toBeGreaterThan(0);
    }
  });

  it("visitRequestRules_fullBucket_refuseNewKeysInsteadOfEvicting", () => {
    // L'éviction rendait un plafond neuf au client qui l'avait atteint
    // (revue de sécurité PQ-2, cycle 5).
    expect(VISIT_REQUEST_RULE.overflow).toBe("refuse");
    expect(VISIT_REQUEST_WIDE_RULE.overflow).toBe("refuse");
    expect(VISIT_REQUEST_WIDE_RULE.limit).toBeGreaterThan(VISIT_REQUEST_RULE.limit);
  });

  it("borne le rythme d'ouverture des flux, que le plafond de flux simultanés laisse passer", () => {
    // Une fermeture libère aussitôt la place : sans ce seau, une boucle
    // ouverture/fermeture referait indéfiniment le travail le plus cher.
    expect(STREAM_OPEN_RULE.limit).toBeLessThan(TOURNAMENT_READ_RULE.limit);
  });
});

describe("loginCodeNetworkKey", () => {
  it("loginCodeNetworkKey_ipv4_unchanged", () => {
    expect(loginCodeNetworkKey("203.0.113.7")).toBe("203.0.113.7");
  });

  it("loginCodeNetworkKey_mappedIpv4_returnsIpv4", () => {
    expect(loginCodeNetworkKey("::ffff:203.0.113.7")).toBe("203.0.113.7");
  });

  it("loginCodeNetworkKey_twoSlash64InSameSlash56_sameKey", () => {
    expect(loginCodeNetworkKey("2001:db8:1:200::1")).toBe("2001:db8:1:200::/56");
    expect(loginCodeNetworkKey("2001:db8:1:2ff:abcd::9")).toBe("2001:db8:1:200::/56");
  });

  it("loginCodeNetworkKey_differentSlash56_differentKeys", () => {
    expect(loginCodeNetworkKey("2001:db8:1:300::1")).toBe("2001:db8:1:300::/56");
    expect(loginCodeNetworkKey("2001:db8:1:ff::1")).toBe("2001:db8:1:0::/56");
  });

  it("loginCodeNetworkKey_null_returnsNull", () => {
    expect(loginCodeNetworkKey(null)).toBeNull();
  });

  it("loginCodeNetworkKey_unreadable_returnedAsIs", () => {
    expect(loginCodeNetworkKey("not:an:address:::")).toBe(clientNetworkKey("not:an:address:::"));
  });
});

describe("clientNetworkKey", () => {
  it("garde une adresse IPv4 telle quelle", () => {
    expect(clientNetworkKey("203.0.113.7")).toBe("203.0.113.7");
  });

  it("ramène une IPv4 encapsulée à son adresse", () => {
    expect(clientNetworkKey("::ffff:203.0.113.7")).toBe("203.0.113.7");
  });

  it("réduit une IPv6 à son /64, quelle que soit l'écriture", () => {
    const key = "2001:db8:1:2::/64";
    expect(clientNetworkKey("2001:db8:1:2::1")).toBe(key);
    expect(clientNetworkKey("2001:0DB8:0001:0002:ffff:ffff:ffff:ffff")).toBe(key);
    expect(clientNetworkKey("[2001:db8:1:2:a::9]")).toBe(key);
    expect(clientNetworkKey("2001:db8:1:2::1%eth0")).toBe(key);
    expect(clientNetworkKey("2001:db8:1:3::1")).not.toBe(key);
    expect(clientNetworkKey("::1")).toBe("0:0:0:0::/64");
    expect(clientNetworkKey("2001:db8:1:2:3:4:1.2.3.4")).toBe(key);
  });

  it("retire le port d'une adresse : une clé par connexion contournerait les plafonds", () => {
    expect(clientNetworkKey("203.0.113.7:51234")).toBe("203.0.113.7");
    expect(clientNetworkKey("203.0.113.7:51235")).toBe(clientNetworkKey("203.0.113.7:51234"));
    expect(clientNetworkKey("[2001:db8:1:2::1]:51234")).toBe("2001:db8:1:2::/64");
    expect(clientNetworkKey("[::ffff:203.0.113.7]:80")).toBe("203.0.113.7");
  });

  it("clientNetworkKey_mappedIpv4WithPortWithoutBrackets_portRemoved", () => {
    expect(clientNetworkKey("::ffff:203.0.113.7:51234")).toBe("203.0.113.7");
    expect(clientNetworkKey("::FFFF:203.0.113.7:80")).toBe("203.0.113.7");
    expect(clientNetworkKey("::ffff:203.0.113.8:80")).not.toBe(clientNetworkKey("::ffff:203.0.113.7:80"));
  });

  it("ne prend pas les deux-points d'une IPv6 sans crochets pour un port", () => {
    expect(clientNetworkKey("2001:db8:1:2:3:4:5:6")).toBe("2001:db8:1:2::/64");
    expect(clientNetworkKey("203.0.113.7:99999999")).toBe("203.0.113.7:99999999");
  });

  it("rend une valeur illisible telle quelle, et null pour un inconnu", () => {
    expect(clientNetworkKey("2001:db8::1::2")).toBe("2001:db8::1::2");
    expect(clientNetworkKey("2001:db8:zz::1")).toBe("2001:db8:zz::1");
    expect(clientNetworkKey("1:2:3:4:5:6:7")).toBe("1:2:3:4:5:6:7");
    expect(clientNetworkKey(null)).toBeNull();
    expect(clientNetworkKey("  ")).toBeNull();
  });
});

describe("takeRateToken / refundRateToken", () => {
  const BUCKET: TokenBucketRule = { name: "guard-bucket", capacity: 2, refillMs: 60_000 };

  it("refuse en 429 une fois la rafale prise, sans rien prendre de plus", async () => {
    expect(takeRateToken(BUCKET, "1.2.3.4")).toBeNull();
    expect(takeRateToken(BUCKET, "1.2.3.4")).toBeNull();
    const refused = takeRateToken(BUCKET, "1.2.3.4");
    expect(refused?.status).toBe(429);
    expect(refused?.headers.get("retry-after")).not.toBeNull();
  });

  it("rend le jeton remboursé", () => {
    takeRateToken(BUCKET, "1.2.3.4");
    takeRateToken(BUCKET, "1.2.3.4");
    refundRateToken(BUCKET, "1.2.3.4");
    expect(takeRateToken(BUCKET, "1.2.3.4")).toBeNull();
  });

  it("ne plafonne jamais l'identité inconnue", () => {
    for (let i = 0; i < 5; i += 1) expect(takeRateToken(BUCKET, null)).toBeNull();
    refundRateToken(BUCKET, null);
  });
});

describe("reserveRateLimit", () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it("reserveRateLimit_withinLimit_reservesOneSlot", () => {
    const reservation = reserveRateLimit(RULE, 7);

    expect(reservation.refused).toBeNull();
    expect(checkRateLimit(RULE, "7").remaining).toBe(1);
  });

  it("reserveRateLimit_overLimit_returns429", async () => {
    reserveRateLimit(RULE, 7);
    reserveRateLimit(RULE, 7);

    const { refused } = reserveRateLimit(RULE, 7);

    expect(refused?.status).toBe(429);
    expect(await refused?.json()).toEqual({ error: "TOO_MANY_REQUESTS" });
  });

  it("reserveRateLimit_refundTwice_givesBackOnlyOnce", () => {
    reserveRateLimit(RULE, 7);
    const reservation = reserveRateLimit(RULE, 7);

    reservation.refund();
    reservation.refund();

    expect(checkRateLimit(RULE, "7").remaining).toBe(1);
  });

  it("reserveRateLimit_refundAfterWindowReopened_leavesNewWindowAlone", () => {
    const now = jest.spyOn(Date, "now").mockReturnValue(1_000_000);
    const reservation = reserveRateLimit(RULE, 7);
    now.mockReturnValue(1_000_000 + RULE.windowMs);
    reserveRateLimit(RULE, 7); // nouvelle fenêtre

    reservation.refund();

    expect(checkRateLimit(RULE, "7", 1_000_000 + RULE.windowMs).remaining).toBe(1);
  });

  it("reserveRateLimit_anonymous_neitherCappedNorCounted", () => {
    for (let i = 0; i < RULE.limit + 1; i += 1) expect(reserveRateLimit(RULE, null).refused).toBeNull();
  });
});

describe("throttleNetwork (audit PQ m9)", () => {
  const NET: RateLimitRule = { name: "guard-network-test", limit: 1, windowMs: 60_000 };
  const from = (ip: string) => new Request("https://bluegenji.test/api/landing/sponsors", { headers: { "x-forwarded-for": ip } });

  it("throttleNetwork_underLimit_returnsNull", () => {
    expect(throttleNetwork(NET, from("203.0.113.7"))).toBeNull();
  });

  it("throttleNetwork_overLimit_returns429WithRetryAfter", async () => {
    throttleNetwork(NET, from("203.0.113.7"));

    const refused = throttleNetwork(NET, from("203.0.113.7"));

    expect(refused?.status).toBe(429);
    expect(refused?.headers.get("Retry-After")).toBe("60");
    await expect(refused?.json()).resolves.toEqual({ error: "TOO_MANY_REQUESTS" });
  });

  it("throttleNetwork_sameIpv6Slash64_sharesCounter", () => {
    throttleNetwork(NET, from("2001:db8:1:2::1"));

    expect(throttleNetwork(NET, from("2001:db8:1:2::ffff"))?.status).toBe(429);
  });

  it("throttleNetwork_otherNetwork_keepsOwnCounter", () => {
    throttleNetwork(NET, from("203.0.113.7"));

    expect(throttleNetwork(NET, from("198.51.100.4"))).toBeNull();
  });
});

describe("networkTiers (revue PQ-2, sécurité 2)", () => {
  it("networkTiers_ipv4_networkOnlyNoWider", () => {
    expect(networkTiers("203.0.113.7")).toEqual({ network: "203.0.113.7", wider: null });
  });

  it("networkTiers_ipv6_returnsSlash64Slash56Slash48", () => {
    expect(networkTiers("2001:db8:0:1234::1")).toEqual({
      network: "2001:db8:0:1234::/64",
      wider: ["2001:db8:0:1200::/56", "2001:db8:0::/48"],
    });
  });

  it("networkTiers_noIp_returnsNull", () => {
    expect(networkTiers(null)).toBeNull();
  });
});

describe("reserveOAuthCallback (revue PQ-2, sécurité 2)", () => {
  const from = (ip?: string) =>
    new Request("https://bluegenji.test/api/auth/google/callback", { headers: ip ? { "x-forwarded-for": ip } : {} });
  /** `count` retours en échec (jamais `succeeded()`), un `/64` différent du `/56` de `prefix` chacun. */
  const failAcrossSlash64 = (prefix: string, count: number) => {
    for (let i = 0; i < count; i += 1) reserveOAuthCallback(from(`${prefix}${(i % 256).toString(16)}:${Math.floor(i / 256) + 1}::1`));
  };

  it("reserveOAuthCallback_threeHundredPlayersTwoTriesEach_neverRefused", () => {
    for (let attempt = 0; attempt < 600; attempt += 1) {
      expect(reserveOAuthCallback(from("203.0.113.50")).refused).toBeNull();
    }
  });

  it("reserveOAuthCallback_ipv4At600_returns429", () => {
    for (let i = 0; i < OAUTH_CALLBACK_RULE.limit; i += 1) reserveOAuthCallback(from("203.0.113.50")).succeeded();

    expect(reserveOAuthCallback(from("203.0.113.50")).refused?.status).toBe(429);
  });

  it("reserveOAuthCallback_noIp_neverRefused", () => {
    for (let i = 0; i < OAUTH_CALLBACK_RULE.limit; i += 1) reserveOAuthCallback(from());

    expect(reserveOAuthCallback(from()).refused).toBeNull();
  });

  it("reserveOAuthCallback_sameSlash64_countsEvenWhenSucceeded", () => {
    for (let i = 0; i < OAUTH_CALLBACK_RULE.limit; i += 1) reserveOAuthCallback(from("2001:db8:0:1::1")).succeeded();

    expect(reserveOAuthCallback(from("2001:db8:0:1::2")).refused?.status).toBe(429);
  });

  it("reserveOAuthCallback_successfulExchangesFromSameSlash56_neverRefused", () => {
    // 700 connexions réussies de voisins d'un même /56 (un /64 chacun, opérateur mobile).
    for (let i = 0; i < 700; i += 1) {
      const reservation = reserveOAuthCallback(from(`2001:db8:0:${(i % 256).toString(16)}:${Math.floor(i / 256) + 1}::1`));
      expect(reservation.refused).toBeNull();
      reservation.succeeded();
    }
  });

  it("reserveOAuthCallback_failedExchangesAcrossSlash64s_slash56RefusedAt600", () => {
    failAcrossSlash64("2001:db8:0:", OAUTH_CALLBACK_FAILED_RULE.limit);

    expect(reserveOAuthCallback(from("2001:db8:0:ff:9::1")).refused?.status).toBe(429);
  });

  it("reserveOAuthCallback_failedSlash56Full_otherSlash56Admitted", () => {
    failAcrossSlash64("2001:db8:0:", OAUTH_CALLBACK_FAILED_RULE.limit);

    expect(reserveOAuthCallback(from("2001:db8:0:100::1")).refused).toBeNull();
  });

  it("reserveOAuthCallback_failuresFillSlash48_otherSlash56Refused", () => {
    for (const sub of ["1", "2", "3", "4"]) {
      for (let i = 0; i < 600; i += 1) reserveOAuthCallback(from(`2001:db8:0:${sub}${(i % 256).toString(16).padStart(2, "0")}:${Math.floor(i / 256) + 1}::1`));
    }

    expect(OAUTH_CALLBACK_FAILED_WIDE_RULE.limit).toBe(2400);
    expect(reserveOAuthCallback(from("2001:db8:0:500::1")).refused?.status).toBe(429);
  });

  // Revue de sécurité PQ-2, cycle 3 : un seul /64 qui forge des retours ne
  // remplit qu'un dixième du seau d'échecs de son /56.
  it("reserveOAuthCallback_oneSlash64Failures_429After60", () => {
    for (let i = 0; i < OAUTH_CALLBACK_FAILED_NETWORK_RULE.limit; i += 1) reserveOAuthCallback(from("2001:db8:0:1::1"));

    expect(reserveOAuthCallback(from("2001:db8:0:1::1")).refused?.status).toBe(429);
  });

  it("reserveOAuthCallback_neighbourSlash64AfterOneFull_admitted", () => {
    for (let i = 0; i < OAUTH_CALLBACK_FAILED_NETWORK_RULE.limit + 40; i += 1) reserveOAuthCallback(from("2001:db8:0:1::1"));

    expect(reserveOAuthCallback(from("2001:db8:0:2::1")).refused).toBeNull();
    expect(checkRateLimit(OAUTH_CALLBACK_FAILED_RULE, "2001:db8:0:0::/56").remaining).toBe(
      OAUTH_CALLBACK_FAILED_RULE.limit - OAUTH_CALLBACK_FAILED_NETWORK_RULE.limit - 1,
    );
  });

  it("reserveOAuthCallback_successesFromOneSlash64_neverFillFailureTier", () => {
    for (let i = 0; i < OAUTH_CALLBACK_FAILED_NETWORK_RULE.limit + 1; i += 1) reserveOAuthCallback(from("2001:db8:0:1::1")).succeeded();

    expect(reserveOAuthCallback(from("2001:db8:0:1::1")).refused).toBeNull();
  });

  // Un client qui enchaîne de vrais codes compte quand même au-delà de son /64.
  it("reserveOAuthCallback_successesAcrossSlash56_429AtSubnetLimit", () => {
    for (let i = 0; i < OAUTH_CALLBACK_SUBNET_RULE.limit; i += 1) {
      reserveOAuthCallback(from(`2001:db8:0:${(i % 256).toString(16)}:${Math.floor(i / 256) + 1}::1`)).succeeded();
    }

    expect(OAUTH_CALLBACK_SUBNET_RULE.limit).toBe(3000);
    expect(reserveOAuthCallback(from("2001:db8:0:ff:99::1")).refused?.status).toBe(429);
  });

  it("reserveOAuthCallback_ipv4Failures_noPerNetworkFailureTier", () => {
    for (let i = 0; i < OAUTH_CALLBACK_FAILED_NETWORK_RULE.limit + 1; i += 1) reserveOAuthCallback(from("203.0.113.50"));

    expect(reserveOAuthCallback(from("203.0.113.50")).refused).toBeNull();
  });

  it("reserveOAuthCallback_succeededTwice_refundsOnce", () => {
    reserveOAuthCallback(from("2001:db8:0:1::1"));
    const reservation = reserveOAuthCallback(from("2001:db8:0:2::1"));

    reservation.succeeded();
    reservation.succeeded();

    expect(checkRateLimit(OAUTH_CALLBACK_FAILED_RULE, "2001:db8:0:0::/56").remaining).toBe(OAUTH_CALLBACK_FAILED_RULE.limit - 1);
  });

  it("reserveOAuthCallback_refusedByWide_doesNotChargeSlash64", () => {
    for (const sub of ["1", "2", "3", "4"]) {
      for (let i = 0; i < 600; i += 1) reserveOAuthCallback(from(`2001:db8:0:${sub}${(i % 256).toString(16).padStart(2, "0")}:${Math.floor(i / 256) + 1}::1`));
    }
    reserveOAuthCallback(from("2001:db8:0:500::1"));

    expect(checkRateLimit(OAUTH_CALLBACK_RULE, "2001:db8:0:500::/64").remaining).toBe(OAUTH_CALLBACK_RULE.limit);
  });
});

describe("throttleAccountSecurity (revue PQ-2)", () => {
  const exhaust = (sessionHash: string) => {
    for (let i = 0; i < ACCOUNT_SECURITY_RULE.limit; i += 1) throttleAccountSecurity(7, sessionHash);
  };
  const exhaustDeletion = (sessionHash: string) => {
    for (let i = 0; i < ACCOUNT_SECURITY_RULE.limit; i += 1) throttleAccountDeletion(7, sessionHash);
  };

  it("throttleAccountSecurity_underLimit_returnsNull", () => {
    for (let i = 0; i < ACCOUNT_SECURITY_RULE.limit - 1; i += 1) throttleAccountSecurity(7, "hashA");

    expect(throttleAccountSecurity(7, "hashA")).toBeNull();
  });

  it("throttleAccountSecurity_overLimit_returns429", async () => {
    exhaust("hashA");

    const refused = throttleAccountSecurity(7, "hashA");

    expect(refused?.status).toBe(429);
    await expect(refused?.json()).resolves.toEqual({ error: "TOO_MANY_REQUESTS" });
  });

  it("throttleAccountSecurity_otherSessionExhausted_stillAllowed", () => {
    exhaust("stolen");

    expect(throttleAccountSecurity(7, "victim")).toBeNull();
  });

  it("throttleAccountSecurity_emptyTokenHash_usesNoSessionBucket", () => {
    exhaust("");

    expect(throttleAccountSecurity(7, "hashA")).toBeNull();
    expect(throttleAccountSecurity(7, "")?.status).toBe(429);
  });

  it("throttleAccountSecurity_accountWriteExhausted_unaffected", () => {
    for (let i = 0; i < ACCOUNT_WRITE_RULE.limit; i += 1) enforceRateLimit(ACCOUNT_WRITE_RULE, 7);

    expect(throttleAccountSecurity(7, "hashA")).toBeNull();
  });

  // Plafond du compte, toutes sessions ensemble (revue PQ-2, cycle 2) : cinq
  // sessions pleines l'épuisent, une session volée seule jamais.
  it("throttleAccountDeletion_accountCeilingReachedAcrossSessions_returns429", () => {
    exhaustDeletion("s1");
    exhaustDeletion("s2");
    exhaustDeletion("s3");
    exhaustDeletion("s4");
    exhaustDeletion("s5");

    expect(ACCOUNT_SECURITY_ACCOUNT_RULE.limit).toBe(100);
    expect(throttleAccountDeletion(7, "s6")?.status).toBe(429);
  });

  it("throttleAccountDeletion_oneLessThanCeiling_returnsNull", () => {
    exhaustDeletion("s1");
    exhaustDeletion("s2");
    exhaustDeletion("s3");
    exhaustDeletion("s4");
    for (let i = 0; i < ACCOUNT_SECURITY_RULE.limit - 1; i += 1) throttleAccountDeletion(7, "s5");

    expect(throttleAccountDeletion(7, "s6")).toBeNull();
  });

  it("throttleAccountDeletion_sessionRefused_doesNotConsumeAccountCeiling", () => {
    exhaustDeletion("s1");
    for (let i = 0; i < 30; i += 1) throttleAccountDeletion(7, "s1");
    exhaustDeletion("s2");
    exhaustDeletion("s3");
    exhaustDeletion("s4");
    for (let i = 0; i < ACCOUNT_SECURITY_RULE.limit - 1; i += 1) throttleAccountDeletion(7, "s5");

    expect(throttleAccountDeletion(7, "s5")).toBeNull();
  });

  it("throttleAccountDeletion_otherAccountCeiling_independent", () => {
    exhaustDeletion("s1");
    exhaustDeletion("s2");
    exhaustDeletion("s3");
    exhaustDeletion("s4");
    exhaustDeletion("s5");

    expect(throttleAccountDeletion(8, "s1")).toBeNull();
  });

  it("throttleAccountSecurity_fiveOtherSessionsExhausted_victimSessionAllowed", () => {
    exhaust("s1");
    exhaust("s2");
    exhaust("s3");
    exhaust("s4");
    exhaust("s5");

    expect(throttleAccountSecurity(7, "victim")).toBeNull();
  });

  it("throttleAccountDeletion_securityGesturesDoNotFillCeiling", () => {
    exhaust("s1");
    exhaust("s2");
    exhaust("s3");
    exhaust("s4");
    exhaust("s5");

    expect(throttleAccountDeletion(7, "s6")).toBeNull();
  });
});

describe("throttleVisitRequest / throttleAudienceRequest — seaux pleins et adresses illisibles (revue PQ-2, cycle 6)", () => {
  const visit = (headers: Record<string, string> = {}) =>
    new Request("https://bluegenji.test/api/visits", { method: "POST", headers });

  /** Remplit un seau par réseau de clés IPv4 actives (comme un client qui en tient des milliers). */
  const fillBucket = (rule: RateLimitRule) => {
    for (let i = 0; i < AUDIENCE_MAX_KEYS; i += 1) {
      chargeRateLimit(rule, `10.${(i >> 16) & 255}.${(i >> 8) & 255}.${i & 255}`);
    }
  };

  afterEach(() => {
    resetUnknownVisitWarning();
    jest.restoreAllMocks();
  });

  it("throttleVisitRequest_noClientIp_sharedUnknownBucketThenWarns", () => {
    const warned = jest.spyOn(console, "warn").mockImplementation(() => undefined);
    for (let i = 0; i < VISIT_REQUEST_UNKNOWN_RULE.limit; i += 1) expect(throttleVisitRequest(visit())).toBeNull();

    const refused = throttleVisitRequest(visit());
    throttleVisitRequest(visit());

    expect(refused?.status).toBe(429);
    expect(warned).toHaveBeenCalledTimes(1);
  });

  it("throttleVisitRequest_junkForwardedValues_shareUnknownBucketWithoutKeys", () => {
    throttleVisitRequest(visit({ "x-forwarded-for": "junk-1" }));
    throttleVisitRequest(visit({ "x-forwarded-for": "junk-2" }));

    expect(trackedRateKeyCount(VISIT_REQUEST_RULE.name)).toBe(0);
  });

  it("throttleVisitRequest_networkBucketFull_newcomerUsesOverflowReserve", () => {
    fillBucket(VISIT_REQUEST_RULE);

    const result = throttleVisitRequest(visit({ "x-forwarded-for": "203.0.113.50" }));

    expect(result).toBeNull();
    expect(checkRateLimit(VISIT_REQUEST_OVERFLOW_RULE, "site").remaining).toBe(VISIT_REQUEST_OVERFLOW_RULE.limit - 1);
  });

  it("throttleVisitRequest_overflowReserveExhausted_returns429", () => {
    fillBucket(VISIT_REQUEST_RULE);
    for (let i = 0; i < VISIT_REQUEST_OVERFLOW_RULE.limit; i += 1) consumeRateLimit(VISIT_REQUEST_OVERFLOW_RULE, "site");

    const result = throttleVisitRequest(visit({ "x-forwarded-for": "203.0.113.50" }));

    expect(result?.status).toBe(429);
  });

  it("throttleVisitRequest_trackedKeyAtOwnLimitInFullBucket_stillRefused", () => {
    // Le client qui a rempli le seau ne regagne pas un plafond neuf par la réserve.
    fillBucket(VISIT_REQUEST_RULE);
    for (let i = 1; i < VISIT_REQUEST_RULE.limit; i += 1) chargeRateLimit(VISIT_REQUEST_RULE, "10.0.0.0");

    const result = throttleVisitRequest(visit({ "x-forwarded-for": "10.0.0.0" }));

    expect(result?.status).toBe(429);
    expect(checkRateLimit(VISIT_REQUEST_OVERFLOW_RULE, "site").remaining).toBe(VISIT_REQUEST_OVERFLOW_RULE.limit);
  });

  it("throttleAudienceRequest_networkBucketFull_newcomerUsesOverflowReserve", () => {
    fillBucket(AUDIENCE_REQUEST_RULE);

    const result = throttleAudienceRequest("203.0.113.50");

    expect(result).toBeNull();
    expect(checkRateLimit(AUDIENCE_REQUEST_OVERFLOW_RULE, "site").remaining).toBe(AUDIENCE_REQUEST_OVERFLOW_RULE.limit - 1);
  });
});
