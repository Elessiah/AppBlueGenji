/**
 * Limiteur de débit à fenêtre fixe, en mémoire du processus.
 *
 * Il existe pour une raison très concrète : rien n'empêche aujourd'hui un
 * navigateur de marteler F5 sur une page dont chaque chargement déclenche
 * plusieurs agrégations SQL. Sur un Raspberry Pi partagé par une centaine de
 * joueurs, c'est le seul geste capable de mettre le site à genoux — sans la
 * moindre intention de nuire.
 *
 * Le cache ({@link lib/server/cache}) rend ces rafales presque gratuites ; le
 * limiteur pose la borne haute qui reste, en refusant poliment (429) plutôt que
 * de laisser la file d'attente du pool MySQL déborder.
 *
 * Volontairement approximatif : compteurs en mémoire, fenêtre fixe, un seul
 * processus. On ne cherche pas l'équité au jeton près, seulement un plafond.
 * Le contrôle et le débit sont **séparés** ({@link checkRateLimit} /
 * {@link chargeRateLimit}) pour les cas où l'on ne veut décompter qu'une action
 * réellement effectuée ; {@link consumeRateLimit} enchaîne les deux.
 */

/** Réglage d'un seau : combien d'actions, sur quelle fenêtre. */
export type RateLimitRule = {
  /** Nom du seau, préfixé aux clés (une route, une action). */
  name: string;
  /** Nombre maximal d'actions décomptées par fenêtre. */
  limit: number;
  /** Durée de la fenêtre, en millisecondes. */
  windowMs: number;
  /**
   * Plafond de clés suivies simultanément pour ce seau, pour que la mémoire
   * reste bornée face à des identités fabriquées.
   */
  maxKeys?: number;
  /**
   * Seau plein de fenêtres actives : `"evict"` (défaut) oublie la plus
   * ancienne fenêtre pour faire place — saturer le seau ne ferme la porte à
   * personne, mais rend un plafond neuf à la clé la plus ancienne, quelle
   * qu'elle soit (limite acceptée : le plafond est une première ligne) ;
   * `"refuse"` refuse toute clé nouvelle jusqu'à ce qu'une fenêtre expire, à
   * choisir quand une clé nouvelle ne doit jamais passer avant une ancienne
   * (registre « déjà vu » de la mesure d'audience). Le seau n'est **jamais
   * vidé d'un coup** : le vider rendait ses plafonds à tous, celui qui le
   * sature compris (dix mille réseaux fabriqués suffisaient, audit PQ m8).
   */
  overflow?: "refuse" | "evict";
  /**
   * Fenêtre glissante : chaque décompte d'une clé vivante repousse sa fin à
   * `windowMs` après lui. Pour un registre « déjà vu » (limite immense), où
   * une clé active ne doit pas redevenir nouvelle à chaque fenêtre. La clé
   * vit au plus `windowMs` après sa dernière requête.
   */
  slide?: boolean;
};

const DEFAULT_MAX_KEYS = 10_000;

type Counter = { count: number; resetAt: number };

const counters = new Map<string, Map<string, Counter>>();

function bucketOf(rule: RateLimitRule): Map<string, Counter> {
  let bucket = counters.get(rule.name);
  if (!bucket) {
    bucket = new Map<string, Counter>();
    counters.set(rule.name, bucket);
  }
  return bucket;
}

/**
 * Délai entre deux balayages des clés **épuisées** : fenêtre close, seau de
 * jetons rempli. Une telle clé vaut une clé absente ; la garder ne servait
 * qu'à retenir l'identité (une adresse IP, pour un visiteur sans compte) bien
 * au-delà de ce que le plafond exige — jusqu'à ce que le seau déborde, des
 * jours sans redémarrage. Une clé reste donc au plus sa fenêtre (ou le temps
 * de remplir son seau) **après la dernière requête**, plus un intervalle. Le
 * registre (T03) promet deux minutes au plus pour les plafonds de la fiche
 * publique et des images d'aperçu (fenêtres d'une minute au plus,
 * `rate-limit-sweep.test.ts`) ; un plafond à fenêtre plus longue garde sa
 * clé d'autant (code Discord : 15 min, signalement sans compte : 30 min),
 * durées déclarées à part au registre (T17, T02, T11).
 */
export const RATE_LIMIT_SWEEP_INTERVAL_MS = 30_000;

let lastSweepAt = Number.NEGATIVE_INFINITY;
let sweepTimer: ReturnType<typeof setInterval> | null = null;

/**
 * Efface toute clé qui ne retient plus rien : compteur dont la fenêtre est
 * close, seau de jetons revenu plein. Sans effet sur aucun plafond (ces états
 * valent l'absence de clé). Exporté pour les tests.
 */
export function sweepSpentRateKeys(now: number = Date.now()): void {
  lastSweepAt = now;
  for (const bucket of counters.values()) {
    for (const [key, counter] of bucket) {
      if (now >= counter.resetAt) bucket.delete(key);
    }
  }
  for (const [name, bucket] of tokenBuckets) {
    const rule = tokenRules.get(name);
    if (!rule) continue;
    for (const [key, state] of bucket) {
      if (tokensAt(rule, state, now) >= rule.capacity) bucket.delete(key);
    }
  }
}

/**
 * Arme le minuteur détaché du balayage (idempotent, `unref` : il ne retient pas
 * le processus). C'est lui qui borne la durée même quand plus rien n'arrive.
 */
export function armRateLimitSweepTimer(): void {
  if (sweepTimer !== null) return;
  sweepTimer = setInterval(() => sweepSpentRateKeys(), RATE_LIMIT_SWEEP_INTERVAL_MS);
  sweepTimer.unref?.();
}

/** Désarme le minuteur du balayage. */
export function disarmRateLimitSweepTimer(): void {
  if (sweepTimer !== null) clearInterval(sweepTimer);
  sweepTimer = null;
}

/**
 * Hors tests, arme le minuteur détaché, qui fait seul le balayage : aucune
 * requête ne paie le parcours de toutes les clés. Sous les tests (sans
 * minuteur), balayage paresseux, au plus un par intervalle, à l'heure de l'appel.
 */
function sweepWhenDue(now: number): void {
  if (sweepTimer !== null) return;
  if (process.env.NODE_ENV !== "test") {
    armRateLimitSweepTimer();
    return;
  }
  if (now - lastSweepAt >= RATE_LIMIT_SWEEP_INTERVAL_MS) sweepSpentRateKeys(now);
}

/**
 * Clé rendue pour une identité absente ou vide. Les appelants qui ne peuvent
 * pas distinguer leurs clients doivent la reconnaître plutôt que de tout
 * compter ensemble — voir `api-guard.enforceRateLimit`.
 */
export const ANONYMOUS_IDENTITY = "anonymous";

/** Clé d'identité normalisée. */
export function rateLimitIdentity(value: string | number | null | undefined): string {
  const text = typeof value === "number" ? String(value) : (value ?? "").trim();
  return text || ANONYMOUS_IDENTITY;
}

/** État courant d'une clé, sans rien décompter. */
export function checkRateLimit(
  rule: RateLimitRule,
  key: string,
  now: number = Date.now(),
): { allowed: boolean; remaining: number; retryAfterMs: number } {
  sweepWhenDue(now);
  const bucket = bucketOf(rule);
  const counter = bucket.get(key);
  if (!counter || now >= counter.resetAt) {
    // Un seau qui refuse, plein de fenêtres actives, refusera cette clé
    // nouvelle : le dire dès le contrôle, pour qu'un geste à plusieurs
    // plafonds ne décompte pas les premiers avant d'être refusé au dernier.
    const full = rule.overflow === "refuse" ? fullBucketRetry(rule, bucket, now) : null;
    if (full !== null) return { allowed: false, remaining: 0, retryAfterMs: full };
    return { allowed: true, remaining: rule.limit, retryAfterMs: 0 };
  }

  const remaining = Math.max(0, rule.limit - counter.count);
  return {
    allowed: remaining > 0,
    remaining,
    retryAfterMs: remaining > 0 ? 0 : counter.resetAt - now,
  };
}

/** Décompte une action. Renvoie l'état après décompte. */
export function chargeRateLimit(
  rule: RateLimitRule,
  key: string,
  now: number = Date.now(),
): { allowed: boolean; remaining: number; retryAfterMs: number } {
  sweepWhenDue(now);
  const bucket = bucketOf(rule);
  const counter = bucket.get(key);

  if (counter && now < counter.resetAt) {
    counter.count += 1;
    if (rule.slide) {
      // Repoussée et replacée en fin : l'ordre de la `Map` reste celui des fins de fenêtre.
      counter.resetAt = now + rule.windowMs;
      bucket.delete(key);
      bucket.set(key, counter);
    }
    const remaining = Math.max(0, rule.limit - counter.count);
    return {
      allowed: counter.count <= rule.limit,
      remaining,
      retryAfterMs: remaining > 0 ? 0 : counter.resetAt - now,
    };
  }

  const refusedFor = makeRoomForNewKey(rule, bucket, now);
  if (refusedFor !== null) return { allowed: false, remaining: 0, retryAfterMs: refusedFor };

  // Une fenêtre neuve se place en fin : la `Map` reste triée par fin de
  // fenêtre (même `windowMs` pour tout le seau), ce qui borne la purge.
  bucket.delete(key);
  bucket.set(key, { count: 1, resetAt: now + rule.windowMs });
  return { allowed: rule.limit >= 1, remaining: Math.max(0, rule.limit - 1), retryAfterMs: 0 };
}

/**
 * Fait place à une clé nouvelle dans un seau plein de fenêtres actives. Un
 * seau qui refuse garde les plafonds en cours (la clé nouvelle attend une
 * place : rend le délai) ; sinon (`evict`, défaut) la plus ancienne fenêtre
 * est oubliée, une seule — jamais tout le seau. Rend `null` quand la clé peut
 * entrer.
 */
function makeRoomForNewKey(rule: RateLimitRule, bucket: Map<string, Counter>, now: number): number | null {
  const full = fullBucketRetry(rule, bucket, now);
  if (full === null) return null;
  if (rule.overflow === "refuse") return full;
  // Tête de la `Map` = fin de fenêtre la plus proche : la plus ancienne.
  const oldest = bucket.keys().next().value;
  if (oldest !== undefined) bucket.delete(oldest);
  return null;
}

/**
 * Seau plein ? Retire d'abord, par la tête, les fenêtres closes — la `Map` est
 * triée par fin de fenêtre ({@link chargeRateLimit}), la purge s'arrête à la
 * première encore ouverte : un seau tenu plein ne coûte pas un parcours de
 * toutes ses clés à chaque clé nouvelle. Rend `null` s'il reste une place,
 * sinon le délai jusqu'à la fin de la plus ancienne fenêtre.
 */
function fullBucketRetry(rule: RateLimitRule, bucket: Map<string, Counter>, now: number): number | null {
  const maxKeys = rule.maxKeys ?? DEFAULT_MAX_KEYS;
  if (bucket.size < maxKeys) return null;
  for (const [trackedKey, tracked] of bucket) {
    if (now < tracked.resetAt) break;
    bucket.delete(trackedKey);
  }
  if (bucket.size < maxKeys) return null;
  const oldest = bucket.values().next().value;
  return Math.max(1, (oldest?.resetAt ?? now + rule.windowMs) - now);
}

/**
 * Rend une action décomptée (`consumeRateLimit`) qui n'a finalement pas eu
 * lieu — un refus métier après la réservation. Sans effet si la fenêtre a été
 * remise à zéro entre-temps.
 */
export function refundRateLimit(
  rule: RateLimitRule,
  key: string,
  now: number = Date.now(),
  windowResetAt?: number,
): void {
  const counter = bucketOf(rule).get(key);
  if (!counter || now >= counter.resetAt || counter.count <= 0) return;
  // Rattachée à la fenêtre de sa réservation : une fenêtre rouverte entre-temps
  // (autre `resetAt`) ne porte pas l'action réservée, la décrémenter rendrait
  // une place jamais prise.
  if (windowResetAt !== undefined && counter.resetAt !== windowResetAt) return;
  counter.count -= 1;
}

/**
 * Fenêtre courante d'une clé (`resetAt`, ms) — `null` si aucune n'est ouverte.
 * Lue juste après un décompte, elle identifie la fenêtre de la réservation
 * ({@link refundRateLimit}).
 */
export function rateLimitWindowOf(rule: RateLimitRule, key: string, now: number = Date.now()): number | null {
  const counter = bucketOf(rule).get(key);
  return counter && now < counter.resetAt ? counter.resetAt : null;
}

/**
 * Contrôle **et** décompte en une fois. `allowed: false` signifie que le quota
 * était déjà épuisé : rien n'a été décompté de plus.
 */
export function consumeRateLimit(
  rule: RateLimitRule,
  key: string,
  now: number = Date.now(),
): { allowed: boolean; remaining: number; retryAfterMs: number } {
  const state = checkRateLimit(rule, key, now);
  if (!state.allowed) return state;
  return chargeRateLimit(rule, key, now);
}

/**
 * Seau **à jetons** : un débit, pas une fenêtre. La fenêtre fixe laisse passer
 * deux plafonds d'affilée de part et d'autre de sa remise à zéro (60 actions
 * juste avant, 60 juste après : ~120 en une seconde) ; ici, une rafale ne
 * dépasse jamais `capacity`, puis le seau ne rend qu'un jeton par `refillMs`.
 */
export type TokenBucketRule = {
  /** Nom du seau, préfixé aux clés. */
  name: string;
  /** Jetons au plus (la rafale permise). */
  capacity: number;
  /** Délai de retour d'un jeton, en millisecondes. */
  refillMs: number;
  /** Plafond de clés suivies, comme {@link RateLimitRule.maxKeys}. */
  maxKeys?: number;
};

type Tokens = { tokens: number; updatedAt: number };

const tokenBuckets = new Map<string, Map<string, Tokens>>();
/** Dernier réglage vu par seau, pour que le balayage sache quand il est plein. */
const tokenRules = new Map<string, TokenBucketRule>();

function tokenBucketOf(rule: TokenBucketRule): Map<string, Tokens> {
  tokenRules.set(rule.name, rule);
  let bucket = tokenBuckets.get(rule.name);
  if (!bucket) {
    bucket = new Map<string, Tokens>();
    tokenBuckets.set(rule.name, bucket);
  }
  return bucket;
}

/** Jetons disponibles à l'instant (fractions comprises). */
function tokensAt(rule: TokenBucketRule, state: Tokens | undefined, now: number): number {
  if (!state) return rule.capacity;
  return Math.min(rule.capacity, state.tokens + Math.max(0, now - state.updatedAt) / rule.refillMs);
}

function tokenState(rule: TokenBucketRule, tokens: number): { allowed: boolean; remaining: number; retryAfterMs: number } {
  const allowed = tokens >= 1;
  return {
    allowed,
    remaining: Math.floor(tokens),
    retryAfterMs: allowed ? 0 : Math.ceil((1 - tokens) * rule.refillMs),
  };
}

/**
 * Libère une place quand le seau suit déjà `maxKeys` clés. Un seau plein vaut un
 * seau absent : ceux-là partent d'abord. S'il en reste trop, on évince une
 * dizaine de pour cent des places, jamais tout : vider le seau rendrait ses
 * jetons à chaque réseau, celui qui le sature compris. Les évincés sont les
 * seaux **au moins à moitié pleins** (les moins chers à remettre à neuf), pris
 * dans l'ordre de la `Map` — celui du dernier essai, chaque prise ou refus
 * réinsérant sa clé en fin — et, s'il n'y en a pas assez, les moins récemment
 * touchés. Deux parcours linéaires, sans tri : un tri O(n log n) par clé neuve
 * était un coût CPU déclenchable par rotation d'adresses.
 */
function makeRoomForTokenKey(rule: TokenBucketRule, bucket: Map<string, Tokens>, now: number): void {
  const maxKeys = rule.maxKeys ?? DEFAULT_MAX_KEYS;
  if (bucket.size < maxKeys) return;
  const target = bucket.size - Math.max(1, Math.ceil(maxKeys / 10));
  for (const [trackedKey, tracked] of bucket) {
    if (bucket.size <= target) return;
    if (tokensAt(rule, tracked, now) >= rule.capacity) bucket.delete(trackedKey);
  }
  if (bucket.size < maxKeys) return;
  for (const [trackedKey, tracked] of bucket) {
    if (bucket.size <= target) return;
    if (tokensAt(rule, tracked, now) >= rule.capacity / 2) bucket.delete(trackedKey);
  }
  for (const trackedKey of bucket.keys()) {
    if (bucket.size <= target) return;
    bucket.delete(trackedKey);
  }
}

/** Prend un jeton s'il y en a un ; `allowed: false` : rien n'est pris. */
export function takeTokenBucket(
  rule: TokenBucketRule,
  key: string,
  now: number = Date.now(),
): { allowed: boolean; remaining: number; retryAfterMs: number } {
  sweepWhenDue(now);
  const bucket = tokenBucketOf(rule);
  const tracked = bucket.get(key);
  const tokens = tokensAt(rule, tracked, now);
  if (tokens < 1) {
    // Refusée, la clé passe aussi en fin (état inchangé) : celle qui insiste
    // au plafond reste la plus récemment touchée, évincée en dernier — sinon
    // elle dériverait en tête et l'éviction lui rendrait ses jetons.
    if (tracked) {
      bucket.delete(key);
      bucket.set(key, tracked);
    }
    return tokenState(rule, tokens);
  }
  if (tracked) bucket.delete(key);
  else makeRoomForTokenKey(rule, bucket, now);
  // Réinsérée en fin : l'ordre de la `Map` reste celui de la dernière prise.
  bucket.set(key, { tokens: tokens - 1, updatedAt: now });
  // Accordé : le dernier jeton pris laisse un seau vide, pas un refus.
  return { ...tokenState(rule, tokens - 1), allowed: true, retryAfterMs: 0 };
}

/** Rend un jeton pris pour une action qui n'a finalement rien coûté. */
export function refundTokenBucket(rule: TokenBucketRule, key: string, now: number = Date.now()): void {
  const bucket = tokenBucketOf(rule);
  const state = bucket.get(key);
  if (!state) return;
  const tokens = Math.min(rule.capacity, tokensAt(rule, state, now) + 1);
  if (tokens >= rule.capacity) bucket.delete(key);
  else bucket.set(key, { tokens, updatedAt: now });
}

/** Nombre de clés qu'un seau (fenêtre ou jetons) retient en mémoire. Réservé aux tests. */
export function trackedRateKeyCount(ruleName: string): number {
  return (counters.get(ruleName)?.size ?? 0) + (tokenBuckets.get(ruleName)?.size ?? 0);
}

/** Vide un seau, ou tous les seaux. Réservé aux tests. */
export function resetRateLimit(ruleName?: string): void {
  if (ruleName === undefined) {
    counters.clear();
    tokenBuckets.clear();
    tokenRules.clear();
    lastSweepAt = Number.NEGATIVE_INFINITY;
    disarmRateLimitSweepTimer();
    return;
  }
  counters.delete(ruleName);
  tokenBuckets.delete(ruleName);
}
