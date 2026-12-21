/**
 * Reconnaître les erreurs MySQL qu'on a le droit d'ignorer — et surtout celles
 * qu'on n'a pas le droit d'ignorer.
 *
 * Le projet avale volontiers les échecs des chemins de notification : une
 * alerte perdue vaut mieux qu'un report de score en erreur. Mais un `catch`
 * large y devient dangereux, parce que toutes les erreurs MySQL n'ont pas la
 * même portée : un **interblocage** (`ER_LOCK_DEADLOCK`) fait annuler par InnoDB
 * la **transaction entière**, pas seulement la requête. L'avaler laisserait le
 * moteur poursuivre — propager une qualifiée, commiter — sur une transaction
 * déjà défaite, et rendre un 200 pour une écriture qui n'existe plus.
 */

import type { PoolConnection, ResultSetHeader } from "mysql2/promise";

/** Code d'erreur mysql2, quand l'objet en porte un. */
function errorCode(error: unknown): string | null {
  if (typeof error !== "object" || error === null) return null;
  const code = (error as { code?: unknown }).code;
  return typeof code === "string" ? code : null;
}

/**
 * `true` si l'erreur a fait **annuler la transaction en cours** par le serveur.
 *
 * Le cas ordinaire est l'interblocage : MySQL choisit une victime et la
 * défait entièrement. Un dépassement de délai de verrou
 * (`ER_LOCK_WAIT_TIMEOUT`) n'annule, lui, que la requête —
 * `innodb_rollback_on_timeout` est désactivé par défaut —, et n'a donc pas à
 * interrompre l'appelant.
 *
 * L'autre cas est le même interblocage **sous un autre nom**
 * ({@link isAutoIncrementContention}) : la transaction est défaite tout
 * pareil, et la poursuivre serait la même faute. Ce code-là ne dit pas à lui
 * seul si le serveur l'a défaite (voir le prédicat) : il est tenu pour
 * « défaite » par prudence, et l'appelant fait **toujours** son `ROLLBACK`
 * lui-même avant de rejouer ou de rendre la connexion.
 */
export function isTransactionAborted(error: unknown): boolean {
  return errorCode(error) === "ER_LOCK_DEADLOCK" || isAutoIncrementContention(error);
}

/**
 * `ER_AUTOINC_READ_FAILED` (1467, « Failed to read auto-increment value from
 * storage engine ») : sous InnoDB, ce n'est pas une table abîmée mais une
 * **attente du verrou AUTO-INC de la table** qui n'a pas abouti. Un
 * `INSERT … SELECT` tient ce verrou de table jusqu'à la fin de l'instruction
 * (`innodb_autoinc_lock_mode = 1`) ; s'il attend lui-même un verrou que tient
 * la transaction qui veut insérer, c'est un interblocage — que MariaDB rend à
 * la victime sous ce code au lieu d'`ER_LOCK_DEADLOCK`, transaction défaite.
 *
 * Rencontré en production sur `bg_match_reminders` (deux fois, novembre
 * 2026). Même remède que l'interblocage : rejouer la transaction entière.
 *
 * Le même code couvre l'attente de ce verrou qui dépasse son délai
 * (`innodb_lock_wait_timeout`) : la requête seule est alors annulée, la
 * transaction reste ouverte. Rien ne les distingue dans l'erreur — d'où le
 * `ROLLBACK` explicite de tout appelant, dans les deux cas.
 */
export function isAutoIncrementContention(error: unknown): boolean {
  return errorCode(error) === "ER_AUTOINC_READ_FAILED" || errorNumber(error) === 1467;
}

/** Drapeau `SERVER_STATUS_IN_TRANS` du protocole : une transaction est ouverte. */
const SERVER_STATUS_IN_TRANS = 1;

/**
 * Comme {@link isTransactionAborted}, mais **tranche** le cas ambigu de
 * `ER_AUTOINC_READ_FAILED` en demandant au serveur si la transaction de cette
 * connexion est encore ouverte : défaite (interblocage) → `true` ; encore
 * ouverte (délai de verrou dépassé, requête seule annulée) → `false`, et
 * l'appelant « au mieux » peut poursuivre sans rejeter le geste entier.
 *
 * `DO 0` ne touche aucune table, donc n'ouvre pas de transaction, et son
 * paquet de réponse porte l'état du serveur. Une vérification qui échoue
 * retombe sur la prudence : défaite.
 */
export async function isTransactionAbortedOn(connection: PoolConnection, error: unknown): Promise<boolean> {
  if (!isAutoIncrementContention(error)) return isTransactionAborted(error);
  try {
    const [header] = await connection.query<ResultSetHeader>("DO 0");
    return (header.serverStatus & SERVER_STATUS_IN_TRANS) === 0;
  } catch {
    return true;
  }
}

/**
 * Message qu'InnoDB (MySQL comme MariaDB) attache à un interblocage.
 *
 * Les routes ne voient pas l'erreur mysql2 mais seulement son message —
 * `fail(error.message, 500)` est le motif de toutes —, si bien que la
 * reconnaissance doit aussi se faire sur le texte.
 */
const DEADLOCK_MESSAGE = /^Deadlock found when trying to get lock\b/i;

/**
 * `true` si ce message d'exception est celui d'un **interblocage**.
 *
 * Pendant de `isTransactionAborted` pour qui ne tient que le message :
 * `fail()` (`lib/server/http.ts`) s'en sert pour rendre, sur **toute** route,
 * un refus lisible (« réessaie ») plutôt qu'une panne générique.
 */
export function isDeadlockMessage(message: unknown): boolean {
  return typeof message === "string" && DEADLOCK_MESSAGE.test(message);
}

/**
 * Messages d'une **contention** passagère que le rejeu (`retryOnDeadlock`) n'a
 * pas pu vaincre — la liste unique que lisent `fail()` et `isContentionError` :
 * une nouvelle signature ne s'ajoute qu'ici.
 *
 * - l'interblocage (`DEADLOCK_MESSAGE`) ;
 * - `ER_CHECKREAD` (1020, MariaDB 11.6.2 et plus, `innodb_snapshot_isolation`) :
 *   la ligne a changé depuis l'image lue par la transaction ;
 * - `ER_LOCK_WAIT_TIMEOUT` (1205) : le verrou n'est pas venu dans le délai ;
 * - `ER_AUTOINC_READ_FAILED` (1467) : l'interblocage sur le verrou AUTO-INC
 *   d'une table (`isAutoIncrementContention`).
 *
 * Ni panne ni requête fautive : un conflit (409) que l'interface traduit en
 * « réessaie », comme l'interblocage.
 */
const CONTENTION_MESSAGES = [
  DEADLOCK_MESSAGE,
  /^Record has changed since last read in table\b/i,
  /^Lock wait timeout exceeded\b/i,
  /^Failed to read auto-increment value from storage engine\b/i,
];

/**
 * `true` si ce message d'exception est celui d'une contention passagère
 * (interblocage, `ER_CHECKREAD`, `ER_LOCK_WAIT_TIMEOUT`,
 * `ER_AUTOINC_READ_FAILED`) : `fail()` la rend en
 * `CONCURRENT_UPDATE_RETRY`.
 */
export function isContentionMessage(message: unknown): boolean {
  return typeof message === "string" && CONTENTION_MESSAGES.some((pattern) => pattern.test(message));
}

/**
 * MariaDB (11.6.2 et plus, `innodb_snapshot_isolation`) refuse d'écrire une
 * ligne changée depuis l'image lue par la transaction : `ER_CHECKREAD` (1020).
 * Rejouer la transaction entière relit l'état récent — même remède qu'un
 * interblocage (`retryOnDeadlock`).
 */
export function isSnapshotConflict(error: unknown): boolean {
  return errorCode(error) === "ER_CHECKREAD" || errorNumber(error) === 1020;
}

/** Numéro d'erreur du serveur, quand l'objet en porte un. */
function errorNumber(error: unknown): number | null {
  if (typeof error !== "object" || error === null) return null;
  const errno = (error as { errno?: unknown }).errno;
  return typeof errno === "number" ? errno : null;
}

/**
 * `true` si l'erreur est une contention passagère — interblocage
 * (`ER_AUTOINC_READ_FAILED` compris), `ER_CHECKREAD`, délai de verrou —, lue sur le **code** de l'erreur d'abord
 * (indépendant de la langue des messages du serveur, `lc_messages`), sur son
 * message ensuite. Règle des routes qui remplacent le message par un code fixe
 * avant `fail()`, et ne profitent donc pas de sa reconnaissance.
 */
export function isContentionError(error: unknown): boolean {
  // Les prédicats du rejeu (`retryOnDeadlock`), plus le délai de verrou dépassé.
  // Le numéro autant que le code : une erreur relayée peut ne garder que l'un.
  if (isTransactionAborted(error) || errorNumber(error) === 1213 || isSnapshotConflict(error)) return true;
  if (errorCode(error) === "ER_LOCK_WAIT_TIMEOUT" || errorNumber(error) === 1205) return true;
  const message = error instanceof Error ? error.message : undefined;
  return isContentionMessage(message);
}

/**
 * `true` si la table n'existe pas.
 *
 * Sept tables de `lib/server/database/schema/` — et elles seules — sont créées dans
 * un `try` dont le `catch` est muet : `bg_match_reminders`,
 * `bg_referee_alerts`, `bg_endurance_penalties`, les trois tables des
 * notifications push (`bg_push_subscriptions`, `bg_push_topic_optouts`,
 * `bg_match_start_notices`) et les annonces de live
 * (`bg_live_announcements`). Une base où leur création a
 * échoué reste debout, et c'est à leurs lecteurs de s'en accommoder plutôt que
 * d'emporter la fonctionnalité qui les appelle : un rappel perdu vaut mieux
 * qu'un report de score en erreur. Les purges — suppression d'un tournoi,
 * retour en arrière, réécriture d'un tour de play-off — passent toutes par
 * `ignoreMissingTable` : sans quoi une base qui en manque rendrait tout tournoi
 * indélébile pour une table de notifications. Les lectures des **sanctions**
 * passent par `rowsOrEmptyIfMissingTable` : une table absente n'a rien pu
 * enregistrer, et la lire vide est exact. Pas celles des réservations
 * (`refereeAlertExists`, `loadSentReminders`) : lire vide y laisserait passer
 * une réservation, et leurs appelants avalent déjà l'échec.
 *
 * Les autres tables ne sont **pas** tolérées : le site n'a rien à servir sans
 * elles, et ce prédicat n'a donc pas à couvrir leur absence.
 */
export function isMissingTableError(error: unknown): boolean {
  return errorCode(error) === "ER_NO_SUCH_TABLE";
}

/**
 * Attend une écriture sur l'une des tables tolérées, en tenant son
 * absence pour « rien à faire ».
 *
 * Toute autre erreur remonte — un interblocage, en particulier, a déjà défait
 * la transaction, et poursuivre sur elle laisserait une purge à moitié faite.
 */
export async function ignoreMissingTable(write: Promise<unknown>): Promise<void> {
  try {
    await write;
  } catch (error) {
    if (!isMissingTableError(error)) throw error;
  }
}

/**
 * Lit les lignes d'un `SELECT` sur l'une des tables tolérées, en tenant
 * son absence pour « aucune ligne ».
 *
 * Aucune ligne n'a pu être écrite dans une table qui n'existe pas : la lire
 * vide n'invente rien. Sans cette garde, une base privée de
 * `bg_endurance_penalties` faisait échouer **toute** réconciliation Tournoi annuel —
 * donc tout report de score du mode — pour une table de sanctions. Toute autre
 * erreur remonte, pour la même raison qu'`ignoreMissingTable`.
 */
export async function rowsOrEmptyIfMissingTable<T>(read: Promise<[T[], unknown]>): Promise<T[]> {
  try {
    const [rows] = await read;
    return rows;
  } catch (error) {
    if (!isMissingTableError(error)) throw error;
    return [];
  }
}

/**
 * `true` si l'écriture a buté sur une contrainte d'unicité.
 *
 * Le motif est toujours le même dans ce projet : un `SELECT` préalable donne le
 * refus **lisible** (« ce tag est déjà certifié »), l'index unique tranche la
 * **course** entre deux écritures simultanées que ce `SELECT` ne peut pas voir.
 * Les deux ne font pas double emploi, et c'est cette seconde moitié que le
 * prédicat sert à traduire.
 *
 * Il ne dit **pas laquelle** des contraintes a cédé : une table qui en porte
 * plusieurs (`bg_teams` : le nom et le sigle) doit lire le nom de l'index, ce
 * que fait `mapTeamTagConflict`. Là où il n'y en a qu'une, ce prédicat suffit.
 */
export function isDuplicateEntryError(error: unknown): boolean {
  return errorCode(error) === "ER_DUP_ENTRY";
}

/**
 * `true` si une clé étrangère en `RESTRICT` a refusé l'effacement d'une ligne
 * encore référencée.
 *
 * Le cas est atteignable par une **course** que le code ne peut pas fermer :
 * les contrôles de clé étrangère lisent la dernière version commitée et non
 * l'instantané de la transaction, si bien qu'une ligne créée après la lecture
 * des traces peut retenir une suppression que celle-ci avait jugée possible.
 * Le message brut de MySQL nomme alors la table, la contrainte et la base —
 * il n'a rien à faire dans une notification d'interface.
 */
export function isReferencedRowError(error: unknown): boolean {
  const code = errorCode(error);
  return code === "ER_ROW_IS_REFERENCED_2" || code === "ER_ROW_IS_REFERENCED";
}

/**
 * `true` si une clé étrangère a refusé l'insertion d'une ligne dont le parent
 * n'existe plus — typiquement un compte effacé entre la lecture et l'écriture.
 */
export function isMissingParentRowError(error: unknown): boolean {
  const code = errorCode(error);
  return code === "ER_NO_REFERENCED_ROW_2" || code === "ER_NO_REFERENCED_ROW";
}

/**
 * `true` si l'instruction nomme une colonne que la table n'a pas.
 *
 * Sert aux reports de données d'une colonne vers une autre, joués avant le
 * retrait de la source : sur une base déjà migrée, la source n'existe plus et
 * l'échec est la réussite attendue.
 */
export function isUnknownColumnError(error: unknown): boolean {
  return errorCode(error) === "ER_BAD_FIELD_ERROR";
}

/**
 * `true` si la migration n'avait **rien à faire** — au regard de l'instruction
 * qu'elle jouait.
 *
 * C'est le cas nominal des migrations de `lib/server/database/`, rejouées à
 * chaque démarrage, et le **seul** qu'un `catch` a le droit d'avaler. Tout autre
 * échec — droit `ALTER` manquant, verrou de métadonnées sur une table chaude —
 * laisse le schéma dans un état que le code ne suppose plus : la base démarre,
 * et la panne se lit plus tard sur une requête qui nomme la colonne.
 *
 * Le distinguer n'est pas de la coquetterie sur un `DROP` : la colonne
 * `bg_users.email` est retirée **pour effacer les adresses**, et un échec avalé
 * les garde indéfiniment sans que rien ne le dise, l'anonymisation ne les
 * effaçant plus non plus.
 *
 * **Le même code ne dit pas la même chose selon l'instruction**, et c'est la
 * raison d'être du second paramètre. `ER_DUP_KEYNAME` en est l'exemple entier :
 *
 * - sur `ADD COLUMN blizzard_sub … UNIQUE`, il ne peut signifier que l'inverse
 *   d'un no-op. MySQL voit la colonne avant l'index et rendrait
 *   `ER_DUP_FIELDNAME` si elle était là ; recevoir `ER_DUP_KEYNAME` dit donc que
 *   la colonne n'a **pas** été ajoutée et qu'un index porte déjà son nom. C'est
 *   une anomalie, et il faut la dire.
 * - sur `ADD UNIQUE INDEX uniq_bg_teams_tag …`, il dit exactement « l'index est
 *   déjà là » — le cas nominal, à chaque démarrage. Le traiter en anomalie
 *   poserait une fausse ligne d'échec à chaque redémarrage, et une alerte
 *   permanente cesse d'être lue : ce serait éroder le signal même qu'on a posé
 *   pour protéger le retrait des adresses.
 *
 * Même règle pour une **clé étrangère** : le doublon de son nom n'est un no-op
 * que sur un `ADD … FOREIGN KEY` (voir `isDuplicateForeignKeyName`). La
 * migration de `fk_bg_logo_quarantines_quarantined_user` journalisait sinon un
 * faux « le schéma reste en arrière du code » à chaque redémarrage.
 *
 * Sans `statement`, seuls les deux codes inconditionnels sont tolérés — le
 * défaut prudent.
 */
export function isSchemaNoOpError(error: unknown, statement?: string): boolean {
  const code = errorCode(error);
  if (code === null) return false;

  // Vrais quelle que soit l'instruction.
  if (code === "ER_DUP_FIELDNAME" || code === "ER_CANT_DROP_FIELD_OR_KEY") return true;
  if (!statement) return false;

  const sql = statement.toUpperCase();
  // « Ajoute une colonne » l'emporte : `ADD COLUMN x … UNIQUE` pose bien un
  // index, mais son no-op se lit sur la colonne, jamais sur l'index.
  const addsColumn =
    /\bADD\s+(?!COLUMN\b)(?!INDEX\b|KEY\b|UNIQUE\b|PRIMARY\b|CONSTRAINT\b|FULLTEXT\b|SPATIAL\b|FOREIGN\b)`?[A-Z_]+`?\s/.test(
      sql,
    ) || /\bADD\s+COLUMN\b/.test(sql);

  if (!addsColumn) {
    // L'index (ou la contrainte unique) existe déjà.
    if (code === "ER_DUP_KEYNAME" && /\bADD\s+(UNIQUE\s+)?(INDEX|KEY)\b/.test(sql)) return true;
    // La table a déjà une clé primaire : la recomposition est faite.
    if (code === "ER_MULTIPLE_PRI_KEY" && /\bADD\s+PRIMARY\s+KEY\b/.test(sql)) return true;
    // La clé étrangère nommée existe déjà.
    if (addsForeignKey(sql) && isDuplicateForeignKeyName(code, error)) return true;
  }

  return false;
}

/** `ADD [CONSTRAINT nom] FOREIGN KEY` — l'instruction pose une clé étrangère. */
function addsForeignKey(sql: string): boolean {
  return /\bADD\s+(CONSTRAINT\s+`?[A-Z0-9_]+`?\s+)?FOREIGN\s+KEY\b/.test(sql);
}

/**
 * Le refus d'une clé étrangère dont le **nom** est déjà pris, sous ses deux
 * formes.
 *
 * MySQL rend `ER_FK_DUP_NAME` (1826 — que MariaDB appelle
 * `ER_DUP_CONSTRAINT_NAME` sous le même numéro, mysql2 le nommant d'après la
 * table de MySQL). InnoDB sous MariaDB peut aussi le rendre en
 * `ER_CANT_CREATE_TABLE` (1005) portant `errno: 121` — « Duplicate key on write
 * or update », la collision dans le dictionnaire des clés étrangères. Ce 1005
 * n'est reconnu **que** portant ce 121 : il couvre aussi une colonne de type
 * incompatible ou une table référencée absente, qui sont de vraies anomalies.
 */
function isDuplicateForeignKeyName(code: string, error: unknown): boolean {
  if (code === "ER_FK_DUP_NAME" || code === "ER_DUP_CONSTRAINT_NAME") return true;
  if (code !== "ER_CANT_CREATE_TABLE") return false;
  const message = error instanceof Error ? error.message : "";
  return /errno:?\s*121\b/i.test(message);
}

