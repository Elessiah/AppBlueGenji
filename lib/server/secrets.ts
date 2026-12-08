/**
 * Secrets de l'application : longueur exigée, séparation des usages, contrôle
 * au démarrage.
 *
 * Règle « post-quantique, sinon post-IA » (`CLAUDE.md`) : faute d'option
 * post-quantique pour un secret symétrique, la marge classique maximale —
 * **256 bits**, soit 64 caractères hexadécimaux (`openssl rand -hex 32`).
 *
 * **Un secret, un usage.** `BOT_INTERNAL_TOKEN` authentifie le site auprès du
 * bot ; il ne sert plus de clé de hachage (repli retiré du sel des visites et
 * des empreintes d'arbitre) : une fuite du `.env` du bot, qui le détient aussi,
 * ne rend plus réversible ce que le site a haché. Les clés de hachage se
 * dérivent d'un secret dédié par HKDF-SHA-256, une étiquette par usage
 * ({@link deriveSubKey}).
 *
 * Module serveur.
 */
import crypto from "node:crypto";

/** Longueur minimale d'un secret : 64 caractères, 256 bits en hexadécimal. */
export const SECRET_MIN_LENGTH = 64;

/** Le poivre des codes Discord manque (ou est trop court) en production. */
export const LOGIN_CODE_PEPPER_NOT_CONFIGURED = "LOGIN_CODE_PEPPER_NOT_CONFIGURED";

/**
 * Poivre de développement : un poste ou les tests n'ont pas à régler la
 * variable. **Jamais en production** ({@link loginCodePepper} y refuse).
 */
const DEV_LOGIN_CODE_PEPPER = "bg-dev-login-code-pepper-not-for-production";

/**
 * Sous-clé de 32 octets dérivée de `base` pour l'usage `label` (HKDF-SHA-256,
 * RFC 5869). Deux étiquettes donnent deux clés indépendantes : connaître l'une
 * n'apprend rien de l'autre ni du secret d'origine.
 */
export function deriveSubKey(base: string, label: string): Buffer {
  return Buffer.from(crypto.hkdfSync("sha256", Buffer.from(base, "utf8"), Buffer.alloc(0), Buffer.from(label, "utf8"), 32));
}

/**
 * Clé HMAC des codes Discord (`LOGIN_CODE_PEPPER`).
 *
 * Le code est haché en HMAC-SHA-256 sous cette clé, et non en SHA-256 nu : une
 * lecture de la base (ou d'une sauvegarde) pendant les dix minutes de validité
 * ne renverse plus les codes en vol par simple énumération — il faudrait aussi
 * le `.env` du site.
 *
 * @throws LOGIN_CODE_PEPPER_NOT_CONFIGURED en production si la variable manque
 *   ou compte moins de {@link SECRET_MIN_LENGTH} caractères : aucun code n'est
 *   alors émis ni vérifié (le bouton Discord OAuth reste ouvert).
 */
export function loginCodePepper(env: NodeJS.ProcessEnv = process.env): string {
  const value = env.LOGIN_CODE_PEPPER?.trim() ?? "";
  if (value.length >= SECRET_MIN_LENGTH) return value;
  if (env.NODE_ENV === "production") throw new Error(LOGIN_CODE_PEPPER_NOT_CONFIGURED);
  return value || DEV_LOGIN_CODE_PEPPER;
}

/** Un constat du contrôle de démarrage. */
export type SecretFinding = { variable: string; problem: "missing" | "short" | "reused" };

/**
 * Les secrets que le site attend, et leurs défauts : absent, plus court que
 * {@link SECRET_MIN_LENGTH}, ou égal à un autre (un secret, un usage).
 *
 * `BOT_INTERNAL_TOKEN` et `SITE_INTERNAL_TOKEN` peuvent manquer sur un poste
 * sans bot : seul un jeton **présent** mais court ou réutilisé est signalé ;
 * leur absence l'est en production seulement.
 */
export function auditSecrets(env: NodeJS.ProcessEnv = process.env): SecretFinding[] {
  const production = env.NODE_ENV === "production";
  const names = ["LOGIN_CODE_PEPPER", "VISIT_HASH_SALT", "BOT_INTERNAL_TOKEN", "SITE_INTERNAL_TOKEN"] as const;
  const findings: SecretFinding[] = [];
  const seen = new Map<string, string>();
  for (const name of names) {
    const value = env[name]?.trim() ?? "";
    if (!value) {
      if (production) findings.push({ variable: name, problem: "missing" });
      continue;
    }
    if (value.length < SECRET_MIN_LENGTH) findings.push({ variable: name, problem: "short" });
    if (seen.has(value)) findings.push({ variable: name, problem: "reused" });
    else seen.set(value, name);
  }
  return findings;
}

const PROBLEM_TEXT: Record<SecretFinding["problem"], string> = {
  missing: "absente",
  short: `plus courte que ${SECRET_MIN_LENGTH} caractères (256 bits : \`openssl rand -hex 32\`)`,
  reused: "identique à un autre secret (un secret, un usage)",
};

/**
 * Contrôle de démarrage (`instrumentation.ts`) : chaque défaut est écrit dans
 * le journal du processus — **erreur** en production, avertissement ailleurs.
 * Jamais la valeur, seulement le nom de la variable. Rend les constats.
 */
export function reportSecretsAtBoot(env: NodeJS.ProcessEnv = process.env): SecretFinding[] {
  const findings = auditSecrets(env);
  const log = env.NODE_ENV === "production" ? console.error : console.warn;
  for (const finding of findings) {
    log(`[secrets] ${finding.variable} ${PROBLEM_TEXT[finding.problem]} — docs/ENVIRONMENT.md`);
  }
  return findings;
}
