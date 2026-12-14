/**
 * Contrôles SQL joués par le seed sur la **vraie** base (MySQL en local,
 * MariaDB en production) : le seed est le seul passage où ces requêtes
 * tournent ailleurs que sur une base simulée (`docs/seed/SEED_RULES.md`).
 *
 * Défis Discord (`lib/server/users/discord-challenges.ts`) : la règle « seul le
 * dernier code émis vaut » se garde **par usage** — le `NOT EXISTS` de
 * `consumeDiscordLoginChallenge` (`newer.purpose = c.purpose`). Les tests
 * unitaires n'en lisent que le texte ; ici, elle s'exécute.
 *
 * Un identifiant Discord fictif, propre au seed, porte les défis ; ses lignes
 * sont effacées avant et après. Un écart fait échouer le seed.
 */
import type { Pool, RowDataPacket } from "mysql2/promise";
import { VIEWER_PARTY_SQL } from "@/lib/server/tournaments/match-launch-info";
import {
  consumeDiscordLoginChallenge,
  createDiscordLoginChallenge,
} from "@/lib/server/users/discord-challenges";

/** Identifiant Discord fictif (aucun compte réel n'a 20 chiffres commençant par 0). */
export const SEED_CHECK_DISCORD_ID = "00000000000000000001";

/** Lien d'un défi de tag, comme `challengeBinding` (`discord-verification.ts`). */
const HANDLE_BINDING = "0:certify";

/** Effacer les défis du contrôle (avant et après). */
async function clearCheckChallenges(db: Pool): Promise<void> {
  await db.execute(`DELETE FROM bg_discord_login_challenges WHERE discord_id = ?`, [SEED_CHECK_DISCORD_ID]);
}

function expectProof(label: string, proof: unknown, expected: boolean): void {
  if ((proof !== null) !== expected) {
    throw new Error(`Contrôle SQL des défis Discord : ${label} — attendu ${expected ? "accepté" : "refusé"}`);
  }
}

/**
 * Joue la règle de remplacement par usage sur la vraie base :
 * - un code de tag (HANDLE) émis après un code de connexion n'annule pas ce dernier ;
 * - un second code de connexion annule le premier, et vaut lui-même.
 */
export async function checkDiscordChallengeRules(db: Pool): Promise<void> {
  await clearCheckChallenges(db);
  try {
    const login = await createDiscordLoginChallenge(SEED_CHECK_DISCORD_ID, null, "login");
    await createDiscordLoginChallenge(SEED_CHECK_DISCORD_ID, "seed_check", "handle", HANDLE_BINDING);
    expectProof(
      "code de connexion suivi d'un code de tag",
      await consumeDiscordLoginChallenge(login.challengeToken, login.code, "login"),
      true,
    );

    const older = await createDiscordLoginChallenge(SEED_CHECK_DISCORD_ID, null, "login");
    const newer = await createDiscordLoginChallenge(SEED_CHECK_DISCORD_ID, null, "login");
    expectProof(
      "code de connexion remplacé par un plus récent",
      await consumeDiscordLoginChallenge(older.challengeToken, older.code, "login"),
      false,
    );
    expectProof(
      "dernier code de connexion",
      await consumeDiscordLoginChallenge(newer.challengeToken, newer.code, "login"),
      true,
    );
    console.log("🔎 Contrôle SQL des défis Discord : remplacement par usage vérifié");
  } finally {
    await clearCheckChallenges(db);
  }
}

/**
 * Forme d'origine de « le lecteur est partie du match » (`VIEWER_PARTY_SQL`),
 * gardée comme **référence** : un `IN (… UNION …)` par côté, que la réécriture
 * en `EXISTS` remplace (`docs/features/DB_PERFORMANCE.md`). Six paramètres.
 */
const REFERENCE_VIEWER_PARTY_SQL = `EXISTS (SELECT 1 FROM bg_match_casters mc WHERE mc.match_id = m.id AND mc.user_id = ?)
  OR m.referee_user_id = ?
  OR m.team1_id IN (SELECT tm.team_id FROM bg_team_members tm WHERE tm.user_id = ? AND tm.left_at IS NULL
                    UNION SELECT st.id FROM bg_teams st WHERE st.solo_user_id = ?)
  OR m.team2_id IN (SELECT tm.team_id FROM bg_team_members tm WHERE tm.user_id = ? AND tm.left_at IS NULL
                    UNION SELECT st.id FROM bg_teams st WHERE st.solo_user_id = ?)`;

/** Identifiants des matchs dont `userId` est partie, selon un prédicat. */
async function partyMatchIds(db: Pool, predicate: string, userId: number, params: number): Promise<string> {
  const [rows] = await db.execute<(RowDataPacket & { id: number })[]>(
    `SELECT m.id FROM bg_matches m WHERE ${predicate} ORDER BY m.id`,
    Array.from({ length: params }, () => userId),
  );
  return rows.map((row) => row.id).join(",");
}

/**
 * Joue la forme réécrite et la forme d'origine sur **tous** les matchs de la
 * base, pour chaque compte (membres actuels et partis, entrées solo, casters,
 * arbitres, équipes fantômes) : les mêmes matchs, sans quoi le seed échoue.
 *
 * @returns le nombre de comptes comparés et de ceux qui sont partie d'au moins un match.
 */
export async function checkLaunchPartyEquivalence(db: Pool): Promise<{ users: number; parties: number }> {
  const [users] = await db.execute<(RowDataPacket & { id: number })[]>(`SELECT id FROM bg_users ORDER BY id`);
  let parties = 0;
  for (const { id } of users) {
    const rewritten = await partyMatchIds(db, `(${VIEWER_PARTY_SQL})`, id, 4);
    const reference = await partyMatchIds(db, `(${REFERENCE_VIEWER_PARTY_SQL})`, id, 6);
    if (rewritten !== reference) {
      throw new Error(`Contrôle SQL des matchs du lecteur : écart pour le compte ${id} (réécrit [${rewritten}] ≠ origine [${reference}])`);
    }
    if (rewritten !== "") parties += 1;
  }
  console.log(`🔎 Contrôle SQL des matchs du lecteur : ${users.length} comptes, ${parties} partie d'un match, mêmes lignes`);
  return { users: users.length, parties };
}
