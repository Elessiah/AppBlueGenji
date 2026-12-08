/**
 * Échecs de l'échange d'un code OAuth : seul un **refus du code** par le
 * fournisseur (réponse 4xx autre que 429 : `invalid_grant`, code expiré ou
 * forgé) compte comme un retour en échec dans les seaux d'échecs de
 * `reserveOAuthCallback`. Une panne du fournisseur (5xx), son propre
 * étranglement (429) ou une erreur réseau ne disent rien d'un code forgé : les
 * compter fermait la connexion à toute une salle (un `/64` partagé) le temps
 * d'une panne passagère (revue de sécurité PQ-2, cycle 4).
 */
export class OAuthCodeRejectedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "OAuthCodeRejectedError";
  }
}

/** Erreur d'un échange de code refusé, nommée `<FOURNISSEUR>_TOKEN_EXCHANGE_FAILED`. */
export function tokenExchangeFailure(provider: "GOOGLE" | "DISCORD" | "BLIZZARD", status: number): Error {
  const message = `${provider}_TOKEN_EXCHANGE_FAILED`;
  const codeRejected = status >= 400 && status < 500 && status !== 429;
  return codeRejected ? new OAuthCodeRejectedError(message) : new Error(message);
}

/** Le fournisseur a-t-il refusé le code lui-même (et non échoué de son côté) ? */
export function isOAuthCodeRejected(error: unknown): boolean {
  return error instanceof OAuthCodeRejectedError;
}
