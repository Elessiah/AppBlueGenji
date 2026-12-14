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
import type { Pool, PoolConnection, RowDataPacket } from "mysql2/promise";
import { VIEWER_PARTY_SQL, viewerPartyParams } from "@/lib/server/tournaments/match-launch-info";
import { groupTeamPlayers, teamPlayersSql, type TeamPlayerRow } from "@/lib/server/tournaments/match-players";
import { SEED_TOURNAMENT_PREFIX } from "./cases";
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

type Executor = Pick<PoolConnection, "execute">;

/** Préfixe des comptes du jeu de test (`Test_…`). */
const SEED_ACCOUNT_PREFIX = "Test_";

/**
 * Motif `LIKE` lié (avec `ESCAPE '!'`) qui ne retient que les valeurs
 * commençant **exactement** par `prefix` : `_`, `%` et `!` y sont échappés par
 * `!`, jamais par une barre oblique inverse (sans effet sous
 * `NO_BACKSLASH_ESCAPES`). « Tester… » ou « Test -Scrim » n'y passent pas.
 */
export function seedPrefixLike(prefix: string): string {
  return prefix.replace(/[!%_]/g, "!$&") + "%";
}

/** Clause des comptes du jeu de test, un paramètre : {@link SEEDED_ACCOUNT_PATTERN}. */
const SEEDED_ACCOUNT_SQL = "pseudo LIKE ? ESCAPE '!'";
const SEEDED_ACCOUNT_PATTERN = seedPrefixLike(SEED_ACCOUNT_PREFIX);

/** Clause des tournois du jeu de test (alias `t`), un paramètre : {@link SEEDED_TOURNAMENT_PATTERN}. */
const SEEDED_TOURNAMENT_SQL = "t.name LIKE ? ESCAPE '!'";
const SEEDED_TOURNAMENT_PATTERN = seedPrefixLike(SEED_TOURNAMENT_PREFIX);

/** Matchs des tournois du jeu de test (`Test - …`), seuls comparés ; premier paramètre : le motif. */
const SEEDED_MATCHES_SQL = `SELECT m.id FROM bg_matches m JOIN bg_tournaments t ON t.id = m.tournament_id
  WHERE ${SEEDED_TOURNAMENT_SQL} AND`;

/** Identifiants des matchs du jeu de test dont `userId` est partie, selon un prédicat. */
async function partyMatchIds(connection: Executor, predicate: string, params: number[]): Promise<number[]> {
  const [rows] = await connection.execute<(RowDataPacket & { id: number })[]>(
    `${SEEDED_MATCHES_SQL} (${predicate}) ORDER BY m.id`,
    [SEEDED_TOURNAMENT_PATTERN, ...params],
  );
  return rows.map((row) => Number(row.id));
}

/** Comptes posés par {@link stageDepartedMembers} sur un match lançable. */
type StagedMembers = { matchId: number; departed: number; rejoined: number };

/**
 * Pose, dans la transaction du contrôle (annulée ensuite), les cas que la
 * matrice n'a pas : un compte **parti** de l'équipe 1 d'un match lançable, et
 * un compte parti de l'équipe 1 puis **entré** dans l'équipe 2. Sans eux, le
 * filtre `left_at IS NULL` ne serait jamais éprouvé sur la vraie base.
 * Les deux comptes sont **libres** (non supprimés, sans équipe active ni entrée
 * solo) : l'état posé reste un état que l'application peut produire (une seule
 * équipe active par compte).
 *
 * @returns `null` si la matrice n'a ni match lançable ni deux comptes libres étrangers à ce match.
 */
async function stageDepartedMembers(connection: Executor): Promise<StagedMembers | null> {
  const [matches] = await connection.execute<
    (RowDataPacket & { id: number; team1_id: number; team2_id: number; referee_user_id: number | null })[]
  >(
    `SELECT m.id, m.team1_id, m.team2_id, m.referee_user_id
       FROM bg_matches m
       JOIN bg_tournaments t ON t.id = m.tournament_id
       JOIN bg_teams a ON a.id = m.team1_id
       JOIN bg_teams b ON b.id = m.team2_id
      WHERE ${SEEDED_TOURNAMENT_SQL}
        AND m.status IN ('READY', 'AWAITING_CONFIRMATION')
        AND a.solo_user_id IS NULL AND b.solo_user_id IS NULL
      ORDER BY m.id
      LIMIT 1`,
    [SEEDED_TOURNAMENT_PATTERN],
  );
  const match = matches[0];
  if (!match) return null;
  const [strangers] = await connection.execute<(RowDataPacket & { id: number })[]>(
    `SELECT u.id FROM bg_users u
      WHERE u.${SEEDED_ACCOUNT_SQL}
        AND u.is_deleted = 0
        AND NOT EXISTS (SELECT 1 FROM bg_teams solo WHERE solo.solo_user_id = u.id)
        AND NOT EXISTS (SELECT 1 FROM bg_team_members tm
                         WHERE tm.user_id = u.id AND (tm.left_at IS NULL OR tm.team_id IN (?, ?)))
        AND NOT EXISTS (SELECT 1 FROM bg_match_casters mc WHERE mc.match_id = ? AND mc.user_id = u.id)
        AND u.id <> ?
      ORDER BY u.id
      LIMIT 2`,
    [SEEDED_ACCOUNT_PATTERN, match.team1_id, match.team2_id, match.id, match.referee_user_id ?? 0],
  );
  if (strangers.length < 2) return null;
  const [departed, rejoined] = strangers.map((row) => Number(row.id));
  await connection.execute(
    `INSERT INTO bg_team_members (team_id, user_id, roles_json, joined_at, left_at)
     VALUES (?, ?, '["DPS"]', '2020-01-01 00:00:00', NOW()),
            (?, ?, '["DPS"]', '2020-01-01 00:00:00', NOW()),
            (?, ?, '["DPS"]', NOW(), NULL)`,
    [match.team1_id, departed, match.team1_id, rejoined, match.team2_id, rejoined],
  );
  return { matchId: Number(match.id), departed, rejoined };
}

/** Lève si un compte posé n'a pas le verdict attendu sur le match posé. */
function assertStaged(staged: StagedMembers, userId: number, ids: number[]): void {
  const party = ids.includes(staged.matchId);
  if (userId === staged.departed && party) {
    throw new Error(`Contrôle SQL des matchs du lecteur : le compte ${userId}, parti, reste partie du match ${staged.matchId}`);
  }
  if (userId === staged.rejoined && !party) {
    throw new Error(`Contrôle SQL des matchs du lecteur : le compte ${userId}, entré chez l'adversaire, n'est pas partie du match ${staged.matchId}`);
  }
}

/**
 * Joue la forme réécrite et la forme d'origine sur les matchs du jeu de test,
 * pour chaque compte `Test…` (membres actuels, entrées solo, casters, arbitres,
 * équipes fantômes, compte supprimé), plus deux membres **partis** posés pour
 * l'occasion ({@link stageDepartedMembers}) : les mêmes matchs, et le bon
 * verdict pour les partis, sans quoi le seed échoue. Tout se joue dans une
 * transaction **annulée** : la matrice n'en garde rien.
 *
 * @returns le nombre de comptes comparés et de ceux qui sont partie d'au moins un match.
 */
export async function checkLaunchPartyEquivalence(db: Pool): Promise<{ users: number; parties: number }> {
  const connection = await db.getConnection();
  try {
    await connection.beginTransaction();
    const staged = await stageDepartedMembers(connection);
    const [users] = await connection.execute<(RowDataPacket & { id: number })[]>(
      `SELECT id FROM bg_users WHERE ${SEEDED_ACCOUNT_SQL} ORDER BY id`,
      [SEEDED_ACCOUNT_PATTERN],
    );
    if (users.length === 0) throw new Error("Contrôle SQL des matchs du lecteur : aucun compte dans le jeu de test");
    let parties = 0;
    for (const { id } of users) {
      const userId = Number(id);
      const rewritten = await partyMatchIds(connection, VIEWER_PARTY_SQL, viewerPartyParams(userId));
      const reference = await partyMatchIds(connection, REFERENCE_VIEWER_PARTY_SQL, Array.from({ length: 6 }, () => userId));
      if (rewritten.join(",") !== reference.join(",")) {
        throw new Error(
          `Contrôle SQL des matchs du lecteur : écart pour le compte ${userId} (réécrit [${rewritten.join(",")}] ≠ origine [${reference.join(",")}])`,
        );
      }
      if (staged) assertStaged(staged, userId, rewritten);
      if (rewritten.length > 0) parties += 1;
    }
    const stagedNote = staged ? ", membres partis éprouvés" : ", aucun match lançable pour éprouver les membres partis";
    console.log(`🔎 Contrôle SQL des matchs du lecteur : ${users.length} comptes, ${parties} partie d'un match, mêmes lignes${stagedNote}`);
    return { users: users.length, parties };
  } finally {
    try {
      await connection.rollback();
    } finally {
      connection.release();
    }
  }
}

/**
 * Forme d'origine de la lecture des joueurs d'une engagée (`teamPlayersSql`),
 * gardée comme **référence** : `membres UNION solos`, que la jointure remplace
 * (`docs/features/DB_PERFORMANCE.md`). Paramètres : les identifiants, deux fois.
 */
function referenceTeamPlayersSql(count: number): string {
  const placeholders = Array.from({ length: count }, () => "?").join(", ");
  return `SELECT tm.team_id, tm.user_id FROM bg_team_members tm WHERE tm.left_at IS NULL AND tm.team_id IN (${placeholders})
     UNION
     SELECT id AS team_id, solo_user_id AS user_id FROM bg_teams WHERE solo_user_id IS NOT NULL AND id IN (${placeholders})`;
}

/** Ordre de texte stable, le même pour les deux lectures comparées. */
const byText = (a: string, b: string): number => a.localeCompare(b);

/** Paires `équipe:compte` triées, pour comparer deux lectures. */
function playerPairs(byTeam: Map<number, Set<number>>): string[] {
  return [...byTeam].flatMap(([teamId, players]) => [...players].map((userId) => `${teamId}:${userId}`)).sort(byText);
}

/**
 * Joue la lecture réécrite des joueurs des engagées (`teamPlayersSql`, une
 * jointure) et sa forme d'origine (`UNION`) sur **toutes** les engagées des
 * tournois du jeu de test — équipes, entrées solo, fantômes, comptes supprimés —
 * plus les deux membres partis posés par {@link stageDepartedMembers} : les
 * mêmes paires, et aucun parti compté, sans quoi le seed échoue. Transaction
 * **annulée**.
 *
 * @returns le nombre d'engagées comparées et de paires lues.
 */
export async function checkTeamPlayersEquivalence(db: Pool): Promise<{ teams: number; pairs: number }> {
  const connection = await db.getConnection();
  try {
    await connection.beginTransaction();
    const staged = await stageDepartedMembers(connection);
    const [teams] = await connection.execute<(RowDataPacket & { team_id: number })[]>(
      `SELECT DISTINCT r.team_id FROM bg_tournament_registrations r
         JOIN bg_tournaments t ON t.id = r.tournament_id
        WHERE ${SEEDED_TOURNAMENT_SQL}
        ORDER BY r.team_id`,
      [SEEDED_TOURNAMENT_PATTERN],
    );
    const ids = teams.map((row) => Number(row.team_id));
    if (ids.length === 0) throw new Error("Contrôle SQL des joueurs des engagées : aucune engagée dans le jeu de test");
    const [rewrittenRows] = await connection.execute<(RowDataPacket & TeamPlayerRow)[]>(teamPlayersSql(ids.length), ids);
    const [referenceRows] = await connection.execute<(RowDataPacket & { team_id: number; user_id: number })[]>(
      referenceTeamPlayersSql(ids.length),
      [...ids, ...ids],
    );
    const rewritten = playerPairs(groupTeamPlayers(rewrittenRows));
    const reference = [...new Set(referenceRows.map((row) => `${Number(row.team_id)}:${Number(row.user_id)}`))].sort(byText);
    if (rewritten.join(",") !== reference.join(",")) {
      const missing = reference.filter((pair) => !rewritten.includes(pair));
      const extra = rewritten.filter((pair) => !reference.includes(pair));
      throw new Error(
        `Contrôle SQL des joueurs des engagées : écart (manquants [${missing.join(",")}], en trop [${extra.join(",")}])`,
      );
    }
    if (staged) {
      const [match] = await connection.execute<(RowDataPacket & { team1_id: number; team2_id: number })[]>(
        "SELECT team1_id, team2_id FROM bg_matches WHERE id = ?",
        [staged.matchId],
      );
      const [[team1Rows], [team2Rows]] = await Promise.all([
        connection.execute<(RowDataPacket & TeamPlayerRow)[]>(teamPlayersSql(1), [match[0].team1_id]),
        connection.execute<(RowDataPacket & TeamPlayerRow)[]>(teamPlayersSql(1), [match[0].team2_id]),
      ]);
      const team1 = groupTeamPlayers(team1Rows).get(Number(match[0].team1_id)) ?? new Set<number>();
      const team2 = groupTeamPlayers(team2Rows).get(Number(match[0].team2_id)) ?? new Set<number>();
      if (team1.has(staged.departed) || team1.has(staged.rejoined) || !team2.has(staged.rejoined)) {
        throw new Error("Contrôle SQL des joueurs des engagées : un membre parti est compté, ou un membre entré ne l'est pas");
      }
    }
    const stagedNote = staged ? ", membres partis éprouvés" : ", aucun match lançable pour éprouver les membres partis";
    console.log(`🔎 Contrôle SQL des joueurs des engagées : ${ids.length} engagées, ${rewritten.length} paires, mêmes lignes${stagedNote}`);
    return { teams: ids.length, pairs: rewritten.length };
  } finally {
    try {
      await connection.rollback();
    } finally {
      connection.release();
    }
  }
}
