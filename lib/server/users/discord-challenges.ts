import crypto from "node:crypto";
import type { ResultSetHeader, RowDataPacket } from "mysql2/promise";
import { getDatabase } from "@/lib/server/database";
import { NamedLockUnavailableError, withNamedLock } from "@/lib/server/named-lock";
import { DISCORD_CODE_VALIDITY_MINUTES } from "@/lib/shared/processing-register";
import { normalizeDiscordHandle } from "./tag-normalization";
import { DISCORD_CODE_PURPOSE_COLUMN as PURPOSE_COLUMN, type DiscordCodePurpose } from "@/lib/shared/discord-code-purpose";
import { DISCORD_CODE_ALPHABET, DISCORD_CODE_LENGTH, normalizeDiscordCode } from "@/lib/shared/discord-code";
import { deriveSubKey, loginCodePepper } from "@/lib/server/secrets";

/*
 * Codes de connexion Discord envoyés en message privé : création sous quotas,
 * consommation avec compte des essais, et leur jeton opaque.
 */

export type DiscordChallenge = {
  challengeId: number;
  /**
   * Jeton **imprévisible** qui désigne le défi auprès de la connexion
   * (`consumeDiscordLoginChallenge`). Seule son empreinte est rangée en base.
   * Le numéro de ligne, séquentiel, ne peut pas jouer ce rôle : qui le devine
   * brûle les codes d'autrui.
   */
  challengeToken: string;
  code: string;
  expiresAt: Date;
  /**
   * Comptes Discord distincts ayant reçu un code de **connexion** sur tout le
   * site dans les dernières {@link DISCORD_CODE_DAY_HOURS} heures, celui-ci
   * compris (`0` pour un code de tag, qui n'est pas compté). Lu par l'alerte au
   * staff (`discord-code-alert.ts`).
   */
  siteLoginAccountsToday: number;
};

/**
 * Ce qu'un code juste rend, en plus du « oui ».
 *
 * Le **tag** est celui qui a servi à résoudre l'identifiant à la demande, relu
 * sur la ligne du défi. La certification l'écrit tel quel, et ne prend pas celui
 * que le client renvoie à la confirmation : entre les deux requêtes, la seconde
 * valeur n'est plus couverte par la moindre preuve. `null` quand la demande
 * portait un identifiant numérique — il n'y avait alors aucun tag à retenir.
 */
export type DiscordChallengeProof = {
  handle: string | null;
};

/**
 * Ce que rend un code de **connexion** juste : la preuve, plus l'identifiant
 * Discord du défi — que la demande de code ne publie plus.
 */
export type DiscordLoginProof = DiscordChallengeProof & {
  discordId: string;
};

/** Empreinte SHA-256 d'un jeton de défi (192 bits aléatoires : rien à poivrer). */
function sha256Hex(value: string): string {
  return crypto.createHash("sha256").update(value).digest("hex");
}

/**
 * Étiquette HKDF de la clé des empreintes de codes : `LOGIN_CODE_PEPPER` sert
 * aussi à sceller les tickets de réactivation (autre étiquette) — un secret
 * maître ne sert jamais directement de clé (`deriveSubKey`, un usage par
 * étiquette). Les codes émis avant cette dérivation (dix minutes au plus) ne
 * se vérifient plus.
 */
const CODE_HASH_KEY_LABEL = "bg-discord-login-code:code-hash:v1";

/**
 * Empreinte d'un code : **HMAC-SHA-256** sous une sous-clé HKDF de
 * `LOGIN_CODE_PEPPER` (`lib/server/secrets.ts`), sur la forme canonique du code.
 *
 * Un SHA-256 nu se renversait par énumération dès la base lue : quarante bits
 * se parcourent hors ligne. Sous une clé que la base ne contient pas, l'empreinte
 * ne dit plus rien à qui n'a que la base ou une sauvegarde. Les codes émis
 * avant ce poivre ne se vérifient plus : ils expirent d'eux-mêmes en dix minutes.
 */
function hashCode(code: string): string {
  return crypto.createHmac("sha256", deriveSubKey(loginCodePepper(), CODE_HASH_KEY_LABEL)).update(code).digest("hex");
}

/**
 * Compare deux empreintes en temps constant.
 *
 * Les deux opérandes sont des HMAC-SHA-256 en hexadécimal, donc de longueur fixe et
 * connue : la comparaison ne fuit rien de plus que « égales ou non ». On
 * n'aurait pas pu extraire le code d'une fuite de temps sur `===` en pratique,
 * mais une comparaison de secret se fait en temps constant, sans exception à
 * évaluer au cas par cas.
 */
function timingSafeEquals(left: string, right: string): boolean {
  const a = Buffer.from(left, "utf8");
  const b = Buffer.from(right, "utf8");
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

/**
 * Jeton d'un défi : 32 octets aléatoires (256 bits, marge post-quantique),
 * soit 43 caractères base64url. Forme vérifiée par
 * {@link isDiscordChallengeToken} avant toute lecture en base.
 */
function randomChallengeToken(): string {
  return crypto.randomBytes(32).toString("base64url");
}

/**
 * Le **ticket** d'une demande de code de connexion : jeton de défi et
 * expiration, tirés **avant** de savoir à qui le code ira.
 *
 * La demande répond avec ce ticket, puis résout le tag et émet le défi sous ce
 * même jeton (`createDiscordLoginChallenge(…, challengeToken)`) — ou n'émet
 * rien (tag inconnu, message privé fermé, plafond du compte) : le jeton ne
 * désigne alors aucune ligne, et la vérification le refuse comme un code faux.
 * La réponse est donc **la même pour tout tag** (D117), jusque dans sa forme :
 * l'expiration est arrondie à la seconde, comme celle que rendait la base.
 */
export function newLoginChallengeTicket(now: number = Date.now()): Pick<DiscordChallenge, "challengeToken" | "expiresAt"> {
  const expiresAt = now + DISCORD_CODE_VALIDITY_MINUTES * 60 * 1000;
  return {
    challengeToken: randomChallengeToken(),
    expiresAt: new Date(expiresAt - (expiresAt % 1000)),
  };
}

/**
 * `true` si `value` a la forme d'un jeton de défi : 43 caractères (32 octets),
 * ou 32 pour un jeton de 24 octets tiré avant le passage à 256 bits — admis le
 * temps que les défis en vol expirent (dix minutes), puis à retirer.
 */
export function isDiscordChallengeToken(value: unknown): value is string {
  return typeof value === "string" && /^(?:[A-Za-z0-9_-]{43}|[A-Za-z0-9_-]{32})$/.test(value);
}

/**
 * Code neuf : {@link DISCORD_CODE_LENGTH} symboles de l'alphabet de Crockford,
 * chacun tiré par `crypto.randomInt(32)` — générateur du système, **uniforme**
 * (rejet interne, aucun biais de modulo).
 */
export function randomDiscordCode(): string {
  let code = "";
  for (let index = 0; index < DISCORD_CODE_LENGTH; index += 1) {
    code += DISCORD_CODE_ALPHABET[crypto.randomInt(DISCORD_CODE_ALPHABET.length)];
  }
  return code;
}

/**
 * Nombre d'essais accordés à un code de connexion Discord avant qu'il ne soit
 * brûlé.
 *
 * Le code fait huit caractères base32 (2^40 valeurs, `lib/shared/discord-code.ts`),
 * ce qui n'est un secret que si l'on **compte les essais**. La colonne `attempts` existait
 * depuis toujours et n'était lue nulle part — elle s'incrémentait sans jamais
 * rien refuser —, si bien qu'un tiers connaissant le pseudo Discord d'un joueur
 * (une information publique sur n'importe quel serveur) pouvait demander un
 * code puis énumérer les combinaisons jusqu'à ouvrir sa session. Cinq essais
 * suffisent à qui a lu son message privé, et ramènent l'attaque à une chance
 * sur deux cents milliards par code.
 */
export const MAX_DISCORD_CODE_ATTEMPTS = 5;

/**
 * Codes délivrables à un même compte Discord sur {@link DISCORD_CODE_WINDOW_MINUTES}.
 *
 * C'est **cette** borne, et non le plafond de débit en mémoire, qui tient la
 * force brute : `lib/server/rate-limit.ts` compte dans une `Map` d'un seul
 * processus, dont le seau se vide entièrement (`bucket.clear()`) dès qu'on lui
 * fabrique dix mille clés — et la clé est ici un identifiant Discord que
 * l'appelant choisit. Le plafond en mémoire reste utile comme première ligne,
 * gratuite ; la garantie, elle, est en base.
 *
 * Cinq codes par quart d'heure : cinq essais chacun, soit vingt-cinq
 * combinaisons sur 2^40, et cinq messages privés que la victime voit arriver.
 */
export const MAX_DISCORD_CODES_PER_WINDOW = 5;

/** Fenêtre de {@link MAX_DISCORD_CODES_PER_WINDOW}, en minutes. */
export const DISCORD_CODE_WINDOW_MINUTES = 15;

/**
 * Codes délivrables à un même compte Discord sur {@link DISCORD_CODE_DAY_HOURS}.
 *
 * Avec l'ancien code à six chiffres, vingt-cinq essais par quart d'heure
 * faisaient **60 % par an** de prendre la session d'un joueur nommé ; dix codes
 * par jour (cinquante essais) l'avaient ramené à 2 %. Avec huit caractères
 * base32, ces cinquante essais quotidiens pèsent environ 10^-8 par an et par
 * compte — la borne reste, pour les dix messages privés qu'elle épargne.
 *
 * Dix suffisent largement à l'usage réel — un joueur ne se connecte pas dix
 * fois par jour par code, et le bouton Discord (OAuth) ne passe pas par ici.
 */
export const MAX_DISCORD_CODES_PER_DAY = 10;

/** Fenêtre de {@link MAX_DISCORD_CODES_PER_DAY}, en heures. */
export const DISCORD_CODE_DAY_HOURS = 24;

/**
 * Comptes Discord **distincts** à qui le site peut envoyer un code de
 * **connexion** en {@link DISCORD_CODE_DAY_HOURS} heures.
 *
 * Les bornes par compte tiennent une victime, pas la devinette de masse : un
 * script qui demande un code pour chaque tag d'un serveur reste sous chacune.
 * Ce plafond borne le nombre de **comptes visés** — l'usage réel est de
 * quelques dizaines par jour. Compter les comptes et non les codes : trente
 * tags publics à dix codes chacun ne ferment pas la connexion de tout le site.
 * Plafond atteint, la demande de code se ferme **à tous**, comptes déjà servis
 * compris : le refus se dit avant la réponse ({@link siteLoginCodesPaused}),
 * quand aucun compte n'est encore connu. Il dure jusqu'à ce que la journée
 * glissante se vide (les boutons OAuth restent ouverts). Le staff est prévenu
 * (`discord-code-alert.ts`). Une demande passée juste avant la fermeture reste
 * servie si son compte l'était déjà (il n'ajoute rien au décompte).
 *
 * **Jamais dépassé**, sans verrou commun (le verrou est par compte : un verrou
 * global ferait attendre toutes les connexions derrière une seule) : un compte
 * neuf insère sa ligne, **puis** recompte, et retire la sienne si le total
 * dépasse le plafond ({@link createDiscordLoginChallenge}). Des demandes
 * simultanées peuvent alors se refuser toutes deux près du bord, jamais
 * s'admettre toutes deux au-delà.
 *
 * **Limite connue** : le décompte ne grandit que pour un tag résolu. Au bord
 * (299 comptes servis), une demande qui fait passer à 300 ferme la suivante :
 * un bit sur l'appartenance au serveur, au prix de 299 vrais membres déjà
 * visés (alerte au staff dès 100) et de la fermeture du site pour la journée.
 * Compter les demandes plutôt que les comptes ôterait ce bit mais laisserait
 * n'importe qui fermer la connexion avec des tags inventés (`AUTH_SYSTEM.md`).
 */
export const MAX_SITE_DISCORD_LOGIN_ACCOUNTS_PER_DAY = 300;

/** Requête : comptes distincts servis en codes de connexion sur la journée. */
const SITE_LOGIN_ACCOUNTS_SQL = `SELECT COUNT(DISTINCT discord_id) AS siteAccounts
   FROM bg_discord_login_challenges
   WHERE purpose = 'LOGIN' AND created_at > DATE_SUB(NOW(), INTERVAL ? HOUR)`;

/**
 * `true` quand le plafond du site ({@link MAX_SITE_DISCORD_LOGIN_ACCOUNTS_PER_DAY})
 * est atteint. Lu par la demande de code **avant** de répondre : le fait ne
 * dépend d'aucun compte, il se dit tel quel (`DISCORD_LOGIN_CODES_PAUSED`).
 */
export async function siteLoginCodesPaused(now: number = Date.now()): Promise<boolean> {
  // Lu par **chaque** demande anonyme : un `COUNT(DISTINCT)` sur la journée
  // entière à chaque appel ferait de la route une charge pour la base. Le
  // résultat se garde quelques secondes, appels simultanés partagés ; la borne
  // reste tenue **sans** ce cache par le recomptage sous verrou de
  // {@link createDiscordLoginChallenge}, qui ne dépasse jamais le plafond.
  if (pausedCache && pausedCache.until > now) return pausedCache.paused;
  inflightPausedRead ??= readSitePaused()
    .then((paused) => {
      pausedCache = { paused, until: Date.now() + SITE_PAUSED_CACHE_MS };
      return paused;
    })
    .finally(() => {
      inflightPausedRead = null;
    });
  return inflightPausedRead;
}

const SITE_PAUSED_CACHE_MS = 3000;
let pausedCache: { paused: boolean; until: number } | null = null;
let inflightPausedRead: Promise<boolean> | null = null;

/** Oublie le dernier décompte gardé (tests). */
export function resetSiteLoginCodesPausedCache(): void {
  pausedCache = null;
  inflightPausedRead = null;
}

async function readSitePaused(): Promise<boolean> {
  const db = await getDatabase();
  const [rows] = await db.execute<(RowDataPacket & { siteAccounts: SqlCount })[]>(
    SITE_LOGIN_ACCOUNTS_SQL,
    [DISCORD_CODE_DAY_HOURS],
  );
  return Number(rows[0]?.siteAccounts ?? 0) >= MAX_SITE_DISCORD_LOGIN_ACCOUNTS_PER_DAY;
}

/** Un décompte SQL : mysql2 rend `SUM` en DECIMAL (chaîne), `COUNT` en nombre. */
type SqlCount = number | string | null;

/**
 * Durée de rétention d'un code déjà expiré.
 *
 * Rien n'effaçait jamais une ligne de `bg_discord_login_challenges` : la table
 * grossissait d'une ligne par demande, définitivement. Le ménage se fait à la
 * création, comme celui des sessions dans `auth.ts`.
 *
 * **Au moins la journée de {@link MAX_DISCORD_CODES_PER_DAY}**, et c'est une
 * contrainte, pas un réglage : la purge vise `expires_at`, postérieur de dix
 * minutes à `created_at`, si bien qu'une ligne née dans les dernières
 * {@link DISCORD_CODE_DAY_HOURS} heures est toujours là pour être comptée.
 * Une rétention plus courte effacerait des codes avant la fin de leur journée
 * — et avec eux le plafond.
 */
const DISCORD_CHALLENGE_RETENTION_HOURS = DISCORD_CODE_DAY_HOURS;

/**
 * Préfixe du verrou nommé qui sérialise l'émission de codes d'un compte.
 *
 * Le verrou porte sur **un compte Discord**, pas sur la table : deux joueurs qui
 * demandent un code au même instant ne s'attendent pas. `discord_id` tient en 40
 * caractères, le nom reste donc loin des 64 que MySQL accorde.
 */
const DISCORD_CODE_LOCK_PREFIX = "bg_discord_code:";

/**
 * Attente maximale du verrou, en secondes.
 *
 * **Très court, et le chiffre compte.** `GET_LOCK` attend sur une connexion du
 * pool, qui n'en a que 25 : chaque demande en attente en immobilise une, et
 * elles manquent alors à *tout le site*, pas seulement à la connexion Discord.
 * Une attente de cinq secondes suffisait à ce que vingt-cinq demandes visant le
 * même compte fassent patienter l'accueil, les tournois et toute écriture
 * derrière elles — le verrou qui protège le plafond aurait fabriqué une panne
 * plus large que celle qu'il évite.
 *
 * Une seconde est déjà mille fois la durée de la section protégée (un comptage
 * et une insertion). Ce qui attend plus longtemps que cela n'est plus une file,
 * c'est une avalanche sur un seul compte — et une avalanche sur un seul compte
 * est exactement ce que le plafond refuse.
 */
const DISCORD_CODE_LOCK_TIMEOUT_SECONDS = 1;

/**
 * Empreinte qui désigne un défi. Sans `binding` (connexion, anonyme), celle du
 * seul jeton. Avec (`"<compte>:<parcours>"`, certification ou changement de
 * tag), celle du jeton **lié** au compte demandeur et au parcours : un couple
 * jeton + code fuité ne sert ni à un autre compte connecté, ni à l'autre
 * parcours — la lecture par jeton n'y trouve aucune ligne. Rien de plus n'est
 * écrit en base : le lien vit dans l'empreinte.
 */
function lookupHash(challengeToken: string, binding: string | undefined): string {
  return sha256Hex(binding === undefined ? challengeToken : `${challengeToken}:${binding}`);
}

/**
 * Émet un code de connexion.
 *
 * **Ne périme pas les codes précédents**, et n'a pas à le faire :
 * {@link consumeDiscordLoginChallenge} (clause `NOT EXISTS`) refuse un défi
 * qu'un plus récent **du même usage** (`purpose`) a remplacé, si bien qu'un code
 * neuf rend le précédent de cet usage inatteignable par sa seule existence — un
 * code de l'autre usage reste valable. Rien à
 * écrire, donc rien qui puisse échouer à mi-chemin. Le corollaire est tenu à
 * l'autre bout : un envoi raté **supprime** sa ligne
 * ({@link discardDiscordChallenge}), faute de quoi la mort-née resterait la
 * dernière et masquerait le code que le joueur tient réellement.
 *
 * **Comptage et insertion se font sous un verrou nommé.** Le plafond était un
 * `SELECT COUNT(*)` puis, un `await` plus loin, un `INSERT` : la forme exacte
 * que le quota d'essais vient d'abandonner un cran plus bas, et pour la même
 * raison. Des demandes lancées de front lisaient toutes le même compte et
 * inséraient chacune leur ligne — autant de codes en jeu, chacun rouvrant cinq
 * essais, sur la borne que ce module présente comme *celle qui tient réellement
 * la force brute*.
 *
 * Le remède évident — `SELECT … FOR UPDATE` dans une transaction — **ne marche
 * pas ici**, et il a fallu une vraie base pour le voir : sur la plage vide d'un
 * compte sans ligne, chaque transaction pose un verrou d'intervalle sur la même
 * plage puis demande, pour insérer, une intention qui entre en conflit avec
 * celui des autres. Douze demandes de front rendaient onze `ER_LOCK_DEADLOCK`
 * et **un** code, là où cinq étaient attendus. Le verrou nommé
 * (`lib/server/named-lock.ts`) n'a ni intervalle ni ordre de prise : il
 * sérialise les demandes d'un même compte, et ne gêne aucun autre.
 *
 * Connexion : le plafond du site {@link MAX_SITE_DISCORD_LOGIN_ACCOUNTS_PER_DAY}
 * est relu sous le verrou du compte, puis — pour un compte neuf — recompté
 * après l'insertion, qui se retire si elle fait déborder.
 *
 * `challengeToken` : le jeton déjà rendu au demandeur
 * ({@link newLoginChallengeTicket}) ; sans lui, un jeton neuf.
 *
 * @throws DISCORD_LOGIN_CODES_PAUSED quand le site a déjà servi
 *   {@link MAX_SITE_DISCORD_LOGIN_ACCOUNTS_PER_DAY} comptes dans la journée et
 *   que celui-ci n'en est pas.
 * @throws TOO_MANY_CODE_REQUESTS_TODAY quand le compte a déjà reçu
 *   {@link MAX_DISCORD_CODES_PER_DAY} codes dans la journée.
 * @throws TOO_MANY_CODE_REQUESTS quand le compte a déjà reçu
 *   {@link MAX_DISCORD_CODES_PER_WINDOW} codes dans la fenêtre — ou quand la
 *   file d'attente sur son verrou ne se vide pas dans le délai, ce qui est le
 *   même fait vu d'un peu plus loin.
 */
export async function createDiscordLoginChallenge(
  discordId: string,
  handle: string | null | undefined,
  purpose: DiscordCodePurpose,
  binding?: string,
  presetChallengeToken?: string,
): Promise<DiscordChallenge> {
  const db = await getDatabase();
  const code = randomDiscordCode();
  // Poivre lu **avant** tout travail : en production sans lui, rien n'est écrit.
  const codeHash = hashCode(code);
  const challengeToken = presetChallengeToken ?? randomChallengeToken();
  // Le tag n'est retenu que s'il en est un : une demande faite par identifiant
  // numérique n'a pas de tag à certifier, et écrire l'identifiant dans cette
  // colonne ferait passer un nombre pour un pseudo.
  const storedHandle = normalizeDiscordHandle(handle);

  // Ménage d'abord, et **hors verrou** : il ne regarde aucun compte en
  // particulier, et il ne pèse pas sur le comptage — une ligne expirée depuis un
  // jour est née bien avant la fenêtre de quinze minutes. Il borne la croissance
  // de la table, qui n'effaçait rien, jamais.
  await db.execute(
    `DELETE FROM bg_discord_login_challenges
     WHERE expires_at < DATE_SUB(NOW(), INTERVAL ? HOUR)`,
    [DISCORD_CHALLENGE_RETENTION_HOURS],
  );

  try {
    return await withNamedLock(
      db,
      `${DISCORD_CODE_LOCK_PREFIX}${discordId}`,
      DISCORD_CODE_LOCK_TIMEOUT_SECONDS,
      async (connection) => {
        // La borne qui tient réellement la force brute (voir
        // `MAX_DISCORD_CODES_PER_WINDOW`) : en base, donc commune à tous les
        // processus et insensible à la fabrication de clés.
        //
        // Deux horizons dans la même lecture : le quart d'heure (la rafale) et
        // la journée (la force brute lente, voir `MAX_DISCORD_CODES_PER_DAY`).
        // La journée d'abord — c'est le refus qui dit d'attendre le plus.
        //
        // **Par usage** : la connexion se demande sans compte, la certification
        // depuis un compte connecté. Un budget commun laissait dix demandes
        // anonymes fermer pour la journée la certification du joueur visé. Un
        // code de certification n'ouvre aucune session et ne sert qu'au compte
        // qui l'a demandé (`binding`) : il n'ajoute rien à la force brute de la
        // connexion.
        const [recent] = await connection.execute<
          (RowDataPacket & { windowCount: SqlCount; dayCount: SqlCount })[]
        >(
          `SELECT
             SUM(created_at > DATE_SUB(NOW(), INTERVAL ? MINUTE)) AS windowCount,
             COUNT(*) AS dayCount
           FROM bg_discord_login_challenges
           WHERE discord_id = ? AND purpose = ?
             AND created_at > DATE_SUB(NOW(), INTERVAL ? HOUR)`,
          [DISCORD_CODE_WINDOW_MINUTES, discordId, PURPOSE_COLUMN[purpose], DISCORD_CODE_DAY_HOURS],
        );
        const accountDayCount = Number(recent[0]?.dayCount ?? 0);
        // Plafond du site : en comptes distincts. Un compte déjà servi dans la
        // journée n'en ajoute pas ; seul un compte neuf est refusé.
        let siteLoginAccountsToday = 0;
        const alreadyServed = accountDayCount > 0;
        // Un compte **déjà servi** n'ajoute rien au décompte : une lecture. Un
        // compte neuf est compté **après** son insertion (plus bas) : une seule
        // lecture sous le verrou, au lieu de deux.
        if (purpose === "login" && alreadyServed) {
          const [site] = await connection.execute<(RowDataPacket & { siteAccounts: SqlCount })[]>(
            SITE_LOGIN_ACCOUNTS_SQL,
            [DISCORD_CODE_DAY_HOURS],
          );
          siteLoginAccountsToday = Number(site[0]?.siteAccounts ?? 0);
        }
        if (accountDayCount >= MAX_DISCORD_CODES_PER_DAY) {
          throw new Error("TOO_MANY_CODE_REQUESTS_TODAY");
        }
        if (Number(recent[0]?.windowCount ?? 0) >= MAX_DISCORD_CODES_PER_WINDOW) {
          throw new Error("TOO_MANY_CODE_REQUESTS");
        }

        const [insert] = await connection.execute<ResultSetHeader>(
          `INSERT INTO bg_discord_login_challenges (discord_id, lookup_hash, code_hash, handle, purpose, expires_at)
           VALUES (?, ?, ?, ?, ?, DATE_ADD(NOW(), INTERVAL ${DISCORD_CODE_VALIDITY_MINUTES} MINUTE))`,
          [discordId, lookupHash(challengeToken, binding), codeHash, storedHandle, PURPOSE_COLUMN[purpose]],
        );

        // Compte neuf : recompter **après** l'insertion. Le verrou est par
        // compte, deux comptes neufs lisent le même total avant d'insérer ;
        // relu après, le dernier venu voit toutes les lignes admises avant lui
        // et se retire s'il fait déborder — le plafond n'est jamais dépassé.
        if (purpose === "login" && accountDayCount === 0) {
          const [after] = await connection.execute<(RowDataPacket & { siteAccounts: SqlCount })[]>(
            SITE_LOGIN_ACCOUNTS_SQL,
            [DISCORD_CODE_DAY_HOURS],
          );
          const siteAfter = Number(after[0]?.siteAccounts ?? 0);
          if (siteAfter > MAX_SITE_DISCORD_LOGIN_ACCOUNTS_PER_DAY) {
            await connection.execute(`DELETE FROM bg_discord_login_challenges WHERE id = ?`, [insert.insertId]);
            throw new Error("DISCORD_LOGIN_CODES_PAUSED");
          }
          siteLoginAccountsToday = siteAfter;
        }

        const [rows] = await connection.execute<(RowDataPacket & { expires_at: Date | string })[]>(
          `SELECT expires_at FROM bg_discord_login_challenges WHERE id = ? LIMIT 1`,
          [insert.insertId],
        );

        const rawExpiresAt = rows[0]?.expires_at;
        return {
          challengeId: Number(insert.insertId),
          challengeToken,
          code,
          // mysql2 peut renvoyer expires_at en string selon la config du pool : on normalise en Date.
          expiresAt: rawExpiresAt ? new Date(rawExpiresAt) : new Date(Date.now() + DISCORD_CODE_VALIDITY_MINUTES * 60 * 1000),
          siteLoginAccountsToday,
        };
      },
    );
  } catch (error) {
    // Le verrou qui ne se libère pas en une seconde, sur un compte dont trois
    // instructions font tout le travail, **est** une avalanche de demandes pour
    // ce compte : on la refuse comme telle, plutôt que de rendre une panne
    // interne à un joueur qui n'y peut rien. Refuser est aussi le sens sûr — le
    // contraire délivrerait un code de plus sans l'avoir compté.
    if (error instanceof NamedLockUnavailableError) {
      throw new Error("TOO_MANY_CODE_REQUESTS");
    }
    throw error;
  }
}

/**
 * Efface un code dont l'envoi a échoué.
 *
 * **Un code qui n'est pas parti ne doit pas survivre à son échec.**
 * `consumeDiscordLoginChallenge` refuse un défi qu'un plus récent du même usage
 * a remplacé : la ligne mort-née masquerait celui que le joueur a réellement reçu, qui serait alors refusé
 * comme invalide — et chaque essai brûlerait le quota de la mauvaise ligne
 * jusqu'à ce qu'elle se consume.
 *
 * **Supprimée et non consommée** : le comptage de
 * {@link MAX_DISCORD_CODES_PER_WINDOW} porte sur `created_at`, sans regarder
 * `consumed_at`. Un message privé jamais parti n'a spammé personne, il ne doit
 * pas dépenser le budget de codes de la victime.
 */
export async function discardDiscordChallenge(challengeId: number): Promise<void> {
  const db = await getDatabase();
  await db.execute(`DELETE FROM bg_discord_login_challenges WHERE id = ?`, [challengeId]);
}

/**
 * Consomme un code **désigné par le jeton de son défi** — chemin de la
 * connexion.
 *
 * La demande de code rendait l'identifiant Discord résolu (et si un compte du
 * site y était rattaché) à qui envoyait n'importe quel pseudo : un oracle
 * anonyme, alors que l'annuaire est derrière une connexion et que le flux
 * public du bot masque ces identifiants comme des coordonnées. Elle ne rend
 * plus que le jeton du défi, qui ne désigne personne ; l'identifiant n'est
 * relu qu'**ici**, une fois le code juste.
 *
 * **Un jeton imprévisible, pas le numéro de ligne.** Séquentiel, le numéro se
 * devine — et la demande en rend un récent à chaque appel : cinq codes faux
 * sur chacun des derniers numéros brûlaient tous les codes en vol du site,
 * connexions et certifications de tag confondues, sans connaître personne.
 * Seule l'empreinte du jeton est en base.
 *
 * La règle « seul le dernier code émis vaut » est gardée **par usage** : un
 * défi que suit un défi plus récent du même usage pour le même compte est
 * refusé. Une demande de connexion (anonyme) n'annule donc pas le code de
 * certification qu'attend le joueur, ni l'inverse.
 *
 * `binding` doit être celui donné à l'émission ({@link lookupHash}) : un défi de
 * certification n'est trouvé que par le compte et le parcours qui l'ont demandé.
 *
 * @throws LOGIN_CODE_PEPPER_NOT_CONFIGURED Production sans poivre, avant toute
 *   lecture : le même refus pour tout jeton.
 */
export async function consumeDiscordLoginChallenge(
  challengeToken: string,
  code: string,
  purpose: DiscordCodePurpose,
  binding?: string,
): Promise<DiscordLoginProof | null> {
  // Poivre lu **avant** toute lecture : sans lui, le refus (503) doit tomber
  // pareil pour tout jeton, sans dire si une ligne existe ni brûler d'essai.
  loginCodePepper();
  if (!isDiscordChallengeToken(challengeToken)) return null;
  // Forme canonique (casse, espaces, tirets) : c'est elle qui a été hachée.
  const canonical = normalizeDiscordCode(code);
  if (canonical === null) return null;
  const db = await getDatabase();

  const [rows] = await db.execute<ChallengeRow[]>(
    `SELECT c.id, c.discord_id, c.code_hash, c.handle, c.purpose, c.expires_at, c.consumed_at, c.attempts
     FROM bg_discord_login_challenges c
     WHERE c.lookup_hash = ? AND c.purpose = ?
       AND NOT EXISTS (
         SELECT 1 FROM bg_discord_login_challenges newer
         WHERE newer.discord_id = c.discord_id AND newer.id > c.id
           AND newer.purpose = c.purpose
       )
     LIMIT 1`,
    [lookupHash(challengeToken, binding), PURPOSE_COLUMN[purpose]],
  );

  if (rows.length === 0) return null;
  const proof = await settleChallengeAttempt(db, rows[0], canonical);
  return proof ? { ...proof, discordId: String(rows[0].discord_id) } : null;
}

type ChallengeRow = RowDataPacket & {
  id: number;
  discord_id: string;
  code_hash: string;
  handle: string | null;
  /** Usage du défi ; les deux lectures ne prennent que celui demandé (`purpose = ?`). */
  purpose: "LOGIN" | "HANDLE";
  expires_at: Date;
  consumed_at: Date | null;
  attempts: number;
};

/**
 * Réserve un essai sur la ligne d'un défi puis compare le code : l'unique
 * implémentation, partagée par les deux façons de désigner le défi.
 */
async function settleChallengeAttempt(
  db: Awaited<ReturnType<typeof getDatabase>>,
  challenge: ChallengeRow,
  code: string,
): Promise<DiscordChallengeProof | null> {
  // **Un code ne sert qu'à l'usage annoncé par son message** : les deux
  // lecteurs ne lisent que les défis de cet usage (`purpose = ?` en SQL). Celui
  // d'une certification dit qu'il ne connecte pas : accepté par la connexion,
  // il ouvrirait le compte de qui le transmet en confiance. Un défi d'un autre
  // usage n'est donc jamais lu ni comparé, et ne coûte aucun essai.
  if (challenge.consumed_at !== null) return null;
  if (new Date(challenge.expires_at).getTime() < Date.now()) return null;

  // **L'essai se réserve avant d'être joué**, en une seule instruction.
  //
  // Le quota était relu sur la ligne déjà chargée, puis décompté par une
  // écriture séparée : entre les deux, un `await`. Dix vérifications lancées de
  // front lisaient donc toutes `attempts = 0`, passaient toutes le contrôle et
  // comparaient toutes une combinaison — cinq essais annoncés, dix accordés, et
  // jusqu'à la taille du pool. La course était sur la **lecture**, que le `CASE`
  // de l'écriture ne pouvait pas fermer.
  //
  // Ici c'est le `WHERE attempts < ?` qui tranche, sous le verrou de ligne de
  // l'`UPDATE` : chaque réservation voit le compte des précédentes, et
  // `affectedRows` dit si celle-ci a eu lieu. Un essai est donc décompté même
  // quand le code est bon — sans conséquence, la réussite consommant la ligne.
  //
  // `consumed_at` **avant** `attempts` : MySQL évalue les affectations de
  // gauche à droite et les suivantes lisent déjà la nouvelle valeur. Dans
  // l'autre ordre, le `CASE` compterait un essai de trop et brûlerait le code
  // une tentative trop tôt.
  const [reserved] = await db.execute<ResultSetHeader>(
    `UPDATE bg_discord_login_challenges
     SET consumed_at = CASE WHEN attempts + 1 >= ? THEN NOW() ELSE consumed_at END,
         attempts = attempts + 1
     WHERE id = ?
       AND consumed_at IS NULL
       AND attempts < ?`,
    [MAX_DISCORD_CODE_ATTEMPTS, challenge.id, MAX_DISCORD_CODE_ATTEMPTS],
  );
  if (Number(reserved.affectedRows) === 0) return null;

  if (!timingSafeEquals(challenge.code_hash, hashCode(code))) return null;

  // **Un code juste ne sert qu'une fois**, même à deux requêtes de front :
  // seule celle dont l'écriture efface l'empreinte lue obtient la preuve. La
  // garde porte sur `code_hash`, pas sur `consumed_at` : la réservation du
  // dernier essai permis a déjà posé `consumed_at`, et un code juste à ce
  // dernier essai doit rester accepté.
  const [consumed] = await db.execute<ResultSetHeader>(
    `UPDATE bg_discord_login_challenges
     SET consumed_at = NOW(), code_hash = ''
     WHERE id = ? AND code_hash = ?`,
    [challenge.id, challenge.code_hash],
  );
  if (Number(consumed.affectedRows) !== 1) return null;

  return { handle: normalizeDiscordHandle(challenge.handle) };
}
