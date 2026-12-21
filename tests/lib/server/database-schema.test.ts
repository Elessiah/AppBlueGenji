import { describe, expect, it } from "@jest/globals";
import { declaredColumns } from "@/lib/server/database/declared-tables";
import { readDatabaseSource } from "../../helpers/read-source";

const sql = readDatabaseSource();

/**
 * Le schéma, **tel qu'il est** — et non l'histoire de la façon dont on y est
 * arrivé.
 *
 * Soixante-trois `ALTER TABLE` s'étaient empilés au fil des fonctionnalités,
 * chacun dans son `try {} catch {}` parce qu'il devait retomber en silence sur
 * une base qui l'avait déjà subi. Les replier dans les `CREATE TABLE` n'est sans
 * danger que parce que la production porte déjà le schéma complet : sur une base
 * existante, `CREATE TABLE IF NOT EXISTS` ne rattrape ni colonne ni index.
 *
 * Ce contrôle est au niveau source — les migrations tournent contre un vrai
 * MySQL, qu'aucun test unitaire n'exerce. Ce qu'il tient est ce qu'une relecture
 * laisserait passer : qu'une colonne repliée figure bien dans sa table, et
 * qu'aucune des deux familles d'instructions ne reparte à la dérive.
 */

/** La définition d'une table, du `CREATE` à son point-virgule de fin. */
function table(name: string): string {
  const start = sql.indexOf(`CREATE TABLE IF NOT EXISTS ${name} (`);
  expect(start).toBeGreaterThan(-1);
  // Fin du gabarit : « `); » pour un appel, « `, » pour une entrée de liste
  // (`SHOWCASE_TABLES`).
  const ends = ["`);", "`,"].map((end) => sql.indexOf(end, start)).filter((at) => at > -1);
  return sql.slice(start, Math.min(...ends));
}

describe("Schéma — les colonnes autrefois ajoutées par ALTER vivent dans leur table", () => {
  it.each([
    ["bg_users", ["discord_pseudo", "discord_verified_at", "blizzard_sub", "platform_roles_json", "open_to_recruitment", "is_deleted"]],
    ["bg_teams", ["tag", "description", "is_ghost", "solo_user_id", "deleted_at"]],
    ["bg_discord_login_challenges", ["handle"]],
    ["bg_matches", ["phase_id", "swiss_round", "is_bye", "team1_placeholder", "forfeit_team_id", "start_at", "live_trigger", "live_started_at"]],
    ["bg_swiss_standings", ["phase_id", "seed", "status", "forfeit_round"]],
    ["bg_endurance_standings", ["draws"]],
    ["bg_benevoles", ["category_order"]],
    ["bg_team_invitations", ["roles_json"]],
  ])("%s", (name, columns) => {
    const definition = table(name);
    for (const column of columns) {
      expect(definition).toContain(column);
    }
  });

  it("bg_tournaments porte les réglages de tous les moteurs", () => {
    const definition = table("bg_tournaments");
    for (const column of [
      "game",
      "participant_type",
      "has_third_place_match",
      "manual_seeding",
      "registration_discord_requirement",
      "registration_min_players",
      "match_format_type",
      "match_format_max_maps",
      "match_format_draws",
      "swiss_tiebreakers_json",
      "endurance_playoffs_started",
      "endurance_playoff_format_value",
      "current_phase_id",
      "live_url",
    ]) {
      expect(definition).toContain(column);
    }
  });
});

describe("Schéma — les ENUM sont à leur état final", () => {
  it("le format d'un tournoi connaît les cinq modes", () => {
    expect(table("bg_tournaments")).toContain(
      "ENUM('SINGLE', 'DOUBLE', 'SWISS', 'MULTI', 'BG_SURVIE')",
    );
  });

  it("le format d'une phase connaît les quatre modes qui s'enchaînent", () => {
    expect(table("bg_tournament_phases")).toContain("format ENUM('SINGLE', 'DOUBLE', 'SWISS', 'GROUPS') NOT NULL");
  });

  it("le jeu ne connaît plus « OW2 », renommé en « OW »", () => {
    // Sur le **SQL** et non sur le fichier entier : le filet de schéma explique
    // en commentaire pourquoi il surveille cette conversion, et nommer la
    // valeur périmée y est le propos.
    expect(table("bg_tournaments")).toContain("ENUM('OW', 'MR')");
    // Sur le **DDL** seul : le filet de schéma nomme la valeur périmée pour la
    // surveiller (`forbid`), et son commentaire l'explique — les deux sont le
    // propos, pas une survivance.
    const ddl = sql
      .slice(0, sql.indexOf("async function warnIfSchemaIsBehind"))
      .split("\n")
      .filter((line) => !/^\s*(\/\/|\*|\/\*)/.test(line))
      .join("\n");
    // Seule exception : la conversion unique d'une base restée en arrière
    // (`RECENT_SCHEMA_CHANGES`, groupe gardé par sa lecture `when`).
    expect(ddl.split("\n").filter((line) => line.includes("'OW2'")).map((line) => line.trim())).toEqual([
      `when: columnTypeContains("bg_tournaments", "game", "LIKE '%''OW2''%'"),`,
      "`ALTER TABLE bg_tournaments MODIFY COLUMN game ENUM('OW2', 'OW', 'MR') NOT NULL DEFAULT 'OW'`,",
      "`UPDATE bg_tournaments SET game = 'OW' WHERE game = 'OW2'`,",
    ]);
  });

  it("le tableau d'un match connaît la petite finale et les barrages de poule", () => {
    expect(table("bg_matches")).toContain("ENUM('UPPER', 'LOWER', 'GRAND', 'THIRD_PLACE', 'GROUP_TIEBREAK')");
  });

  it("le mode d'antenne connaît START_TIME", () => {
    expect(table("bg_matches")).toContain("ENUM('AUTO', 'START_TIME', 'MANUAL')");
  });

  it("le classement d'endurance connaît « hors course »", () => {
    expect(table("bg_endurance_standings")).toContain("'OUT_OF_CONTENTION'");
  });

  it("le canal de contact d'une annonce ne connaît plus l'e-mail", () => {
    expect(table("bg_recruitment_ads")).toContain("ENUM('AUTO', 'DISCORD', 'LINK')");
    expect(table("bg_recruitment_ads")).not.toContain("contact_email");
  });
});

describe("Schéma — les clés primaires portent la phase", () => {
  it("bg_swiss_standings", () => {
    expect(table("bg_swiss_standings")).toContain("PRIMARY KEY (tournament_id, phase_id, team_id)");
  });

  it("l'endurance n'a pas de phase — le mode ne se joue pas en multi-phases", () => {
    expect(table("bg_endurance_standings")).toContain("PRIMARY KEY (tournament_id, team_id)");
  });
});

describe("Schéma — les index repliés sont bien là", () => {
  it.each([
    ["bg_matches", "idx_bg_matches_phase_round (tournament_id, phase_id, round_number)"],
    ["bg_matches", "idx_bg_matches_live (live_trigger, status)"],
    ["bg_teams", "uniq_bg_teams_tag (tag)"],
    ["bg_teams", "uniq_bg_teams_solo_user (solo_user_id)"],
  ])("%s → %s", (name, index) => {
    expect(table(name)).toContain(index);
  });
});

describe("Schéma — l'adresse e-mail a disparu", () => {
  it("ne figure dans aucune table", () => {
    expect(table("bg_users")).not.toContain("email");
  });

  it("est retirée des bases existantes par un ALTER, que le fichier porte encore", () => {
    expect(sql).toContain("ALTER TABLE bg_users DROP COLUMN email");
  });
});

describe("Schéma — la règle des deux endroits", () => {
  /**
   * Une colonne **récente** — dont on ne peut pas affirmer que la production l'a
   * déjà jouée — s'écrit **deux fois** : dans le `CREATE TABLE` pour une base
   * neuve, et en `ALTER` pour celle qui tourne. Un `CREATE TABLE IF NOT EXISTS`
   * n'ajoute rien à une table présente, il ne fait rien du tout.
   *
   * Oublier la seconde moitié ne casse aucun test qui lirait la seule table : la
   * panne est au **redémarrage de la production**, sur une requête qui nomme la
   * colonne, et il est alors trop tard pour la reposer sans interruption.
   */
  // Bornée aux deux extrémités : après elle vivent les « rattrapages
  // permanents », qui gardent volontairement un `catch` muet.
  const migrations = sql.slice(
    sql.indexOf("const RECENT_SCHEMA_CHANGES"),
    sql.indexOf("async function applyPermanentCatchUps"),
  );

  /**
   * La liste est **lue dans la source**, jamais recopiée ici.
   *
   * Une copie à la main ne peut pas voir l'oubli qu'elle est censée empêcher :
   * ajouter une colonne au seul `CREATE TABLE` laisse la copie inchangée, donc
   * tous les tests verts, et la production tombe au redémarrage. Dériver de la
   * source ferme au moins le sens qui se vérifie — toute migration annoncée doit
   * exister dans sa table.
   *
   * L'autre sens ne se ferme pas au niveau de la source : rien dans le fichier
   * ne dit d'une colonne qu'elle est « récente ». C'est un jugement de
   * déploiement, et c'est pourquoi `docs/DATABASE_SCHEMA.md` en fait une règle
   * écrite plutôt qu'une assertion.
   */
  const RECENT = [...migrations.matchAll(/ALTER TABLE (\w+) ADD COLUMN\s+(\w+)/g)].map(
    (m) => [m[1], m[2]] as const,
  );

  it("lit une liste non vide — sinon les cas ci-dessous ne prouveraient rien", () => {
    expect(RECENT.length).toBeGreaterThanOrEqual(6);
  });

  it("toute colonne annoncée en migration existe dans sa table neuve", () => {
    const orphans = RECENT.filter(([tableName, column]) => !table(tableName).includes(column));
    expect(orphans).toEqual([]);
  });

  it("couvre bien les trois PR postérieures au dernier déploiement connu", () => {
    // Nommées ici parce que leur *absence* est le défaut à voir : une entrée
    // retirée par anticipation ne laisse aucune trace ailleurs.
    const names = RECENT.map(([t, c]) => `${t}.${c}`);
    expect(names).toEqual(
      expect.arrayContaining([
        "bg_discord_login_challenges.handle",
        "bg_users.discord_verified_at",
        "bg_users.blizzard_sub",
        "bg_tournaments.registration_discord_requirement",
        "bg_tournaments.registration_min_players",
        "bg_tournaments.registration_blizzard_requirement",
        "bg_team_invitations.roles_json",
      ]),
    );
  });

  // Le défaut 0 **est** la migration : il éteint l'option sur tout tournoi
  // existant, sans remplissage.
  it("ajoute la sortie anticipée du Tournoi annuel éteinte, aux deux endroits", () => {
    expect(table("bg_tournaments")).toMatch(/endurance_early_exit TINYINT\(1\) NOT NULL DEFAULT 0/);
    expect(migrations).toMatch(
      /ALTER TABLE bg_tournaments ADD COLUMN endurance_early_exit TINYINT\(1\) NOT NULL DEFAULT 0/,
    );
  });

  // Même règle : le défaut 0 éteint la phase de lancement sur tout tournoi
  // existant (décision du 2026-10-13), sans remplissage.
  it("ajoute la phase de lancement des matchs éteinte, aux deux endroits", () => {
    expect(table("bg_tournaments")).toMatch(/match_launch_phase TINYINT\(1\) NOT NULL DEFAULT 0/);
    expect(migrations).toMatch(
      /ALTER TABLE bg_tournaments ADD COLUMN match_launch_phase TINYINT\(1\) NOT NULL DEFAULT 0/,
    );
  });

  // Check-in des matchs (`MATCH_CHECK_IN_SETTING.md`) : allumé sur tout tournoi existant.
  it("schema_matchCheckIn_addedOnInBothPlacesWithPauseInstant", () => {
    expect(table("bg_tournaments")).toMatch(/match_check_in TINYINT\(1\) NOT NULL DEFAULT 1/);
    expect(table("bg_tournaments")).toMatch(/match_check_in_paused_at DATETIME NULL/);
    expect(table("bg_tournaments")).not.toMatch(/match_check_in_resumed_at/);
    expect(migrations).toMatch(/ALTER TABLE bg_tournaments ADD COLUMN match_check_in_paused_at DATETIME NULL/);
    expect(migrations).toMatch(/ALTER TABLE bg_tournaments ADD COLUMN match_check_in TINYINT\(1\) NOT NULL DEFAULT 1/);
    expect(migrations).not.toMatch(/match_check_in_resumed_at/);
  });

  // Salons vocaux d'équipe (`MATCH_VOICE.md`) : éteints sur tout tournoi existant.
  it("schema_teamVoiceChannels_addedOffInBothPlacesWithItsTable", () => {
    expect(table("bg_tournaments")).toMatch(/team_voice_channels TINYINT\(1\) NOT NULL DEFAULT 0/);
    expect(migrations).toMatch(
      /ALTER TABLE bg_tournaments ADD COLUMN team_voice_channels TINYINT\(1\) NOT NULL DEFAULT 0/,
    );
    expect(table("bg_match_voice_channels")).toMatch(/PRIMARY KEY \(match_id, team_id\)/);
    // EF-43 : le site ne compte plus personne — ni nombre ni date de comptage,
    // retirés aussi des bases existantes.
    expect(table("bg_match_voice_channels")).not.toMatch(/members|counted_at/);
    expect(migrations).toContain("ALTER TABLE bg_match_voice_channels DROP COLUMN members, DROP COLUMN counted_at, ALGORITHM=COPY");
  });

  // Facultative : `NULL` reprend la valeur française sous `/en`, rien à remplir.
  it("ajoute la valeur anglaise des chiffres de l'association, aux deux endroits", () => {
    expect(table("bg_about_stats")).toMatch(/value_en VARCHAR\(40\) NULL/);
    expect(migrations).toMatch(/ALTER TABLE bg_about_stats ADD COLUMN value_en VARCHAR\(40\) NULL AFTER value/);
  });

  it("recentSchemaChanges_challengePurpose_tightenedToNotNullAfterLegacyRowsConsumed", () => {
    // Comme une base neuve : une insertion sans usage échoue aussi en production.
    const added = migrations.indexOf("ADD COLUMN purpose ENUM('LOGIN', 'HANDLE') NULL");
    const consumed = migrations.indexOf("SET purpose = 'LOGIN', consumed_at = COALESCE(consumed_at, NOW())");
    const tightened = migrations.indexOf("MODIFY purpose ENUM('LOGIN', 'HANDLE') NOT NULL");
    expect(added).toBeGreaterThan(-1);
    expect(consumed).toBeGreaterThan(added);
    expect(tightened).toBeGreaterThan(consumed);
  });

  it("recentSchemaChanges_challengePurpose_legacyRowsKeptForCodeQuotas", () => {
    // Supprimées, elles remettraient à zéro les plafonds de codes au déploiement.
    expect(migrations).not.toContain("DELETE FROM bg_discord_login_challenges WHERE purpose IS NULL");
  });

  // Revue juridique #571 (D31) : une empreinte posée avant la version 10 ne
  // garde que son jour, idempotent (les lignes déjà au jour ne sont pas réécrites).
  it("recentSchemaChanges_blockedImageHashes_legacyTimestampsTruncatedToDay", () => {
    expect(migrations).toContain(
      "UPDATE bg_blocked_image_hashes SET created_at = DATE(created_at) WHERE created_at <> DATE(created_at)",
    );
  });

  // EF-72 / D17 : empreinte perceptuelle aux deux endroits, sans remplissage
  // (le fichier d'un avatar déjà bloqué est parti).
  it("recentSchemaChanges_blockedImagePhash_declaredInCreateTableAndMigration", () => {
    expect(table("bg_blocked_image_hashes")).toMatch(/phash BIGINT UNSIGNED NULL/);
    expect(table("bg_logo_quarantines")).toMatch(/image_phash BIGINT UNSIGNED NULL/);
    expect(migrations).toContain("ALTER TABLE bg_blocked_image_hashes ADD COLUMN phash BIGINT UNSIGNED NULL AFTER sha256");
    expect(migrations).toContain("ALTER TABLE bg_logo_quarantines ADD COLUMN image_phash BIGINT UNSIGNED NULL AFTER image_sha256");
    expect(migrations).not.toMatch(/UPDATE bg_blocked_image_hashes SET phash/);
  });

  it("porte des instructions entières, et non des triplets table/colonne/type", () => {
    // Un triplet ne sait dire qu'`ADD COLUMN` : la règle des deux endroits ne
    // s'appliquait alors ni à un `ENUM` élargi, ni à un index posé, ni à une clé
    // primaire recomposée. La prochaine valeur de `format` n'aurait existé que
    // dans le `CREATE TABLE`, et la base qui tourne aurait rendu « Data
    // truncated » sur le premier tournoi créé.
    expect(migrations).toContain("const RECENT_SCHEMA_CHANGES: readonly SchemaChange[]");
    expect(migrations).toContain("await db.execute(statement);");
  });

  it("ne pose lancés, au déploiement, que les matchs déjà jouables", () => {
    // Un match programmé plus tard doit passer par son lancement à l'heure
    // dite : le lancer d'office au déploiement ferait taire la modale et les
    // « Prêt » pour lui (`lib/shared/match-launch.ts`).
    const backfill = migrations.slice(migrations.indexOf("const launchedAtStatement"));
    const update = backfill.slice(backfill.indexOf("UPDATE bg_matches"), backfill.indexOf("} catch"));
    expect(update).toMatch(/status = 'READY' AND \(start_at IS NULL OR start_at <= NOW\(\)\)/);
    expect(update).toContain("launch_pairing = CONCAT(team1_id, ':', team2_id)");
    expect(update).not.toContain("status <> 'PENDING'");
  });

  describe("défaut de `open_to_recruitment` — un compte neuf n'est pas free agent", () => {
    const block = () => {
      const start = migrations.indexOf("const OPEN_TO_RECRUITMENT_DEFAULT");
      expect(start).toBeGreaterThan(-1);
      return migrations.slice(start, migrations.indexOf("// **Un retrait de colonne ne se replie pas.**"));
    };
    const backfill = () => {
      const code = block();
      return code.slice(
        code.indexOf("const OPEN_TO_RECRUITMENT_BACKFILL"),
        code.indexOf("let currentDefault"),
      );
    };

    it("crée la colonne fermée sur une base neuve", () => {
      expect(table("bg_users")).toContain("open_to_recruitment TINYINT(1) NOT NULL DEFAULT 0");
      expect(table("bg_users")).not.toContain("open_to_recruitment TINYINT(1) NOT NULL DEFAULT 1");
    });

    it("bascule le défaut d'une base qui tourne", () => {
      expect(block()).toContain(
        '"ALTER TABLE bg_users ALTER COLUMN open_to_recruitment SET DEFAULT 0"',
      );
      expect(block()).toContain("await db.execute(OPEN_TO_RECRUITMENT_DEFAULT);");
    });

    it("ne remplit qu'une fois, tant que le défaut n'a pas basculé", () => {
      // Rejoué à chaque démarrage, le remplissage refermerait la case de qui l'a
      // cochée depuis : il est gardé par le défaut encore à 1.
      const code = block();
      expect(code).toContain("COLUMN_DEFAULT");
      expect(code).toMatch(/if \(currentDefault !== null && currentDefault !== "0"\)/);
      expect(code.indexOf("await db.execute<ResultSetHeader>(OPEN_TO_RECRUITMENT_BACKFILL)")).toBeGreaterThan(
        code.indexOf("if (currentDefault"),
      );
    });

    it("bascule le défaut **avant** de remplir, et ne remplit que si la bascule a eu lieu", () => {
      // Dans l'ordre inverse, un compte né entre les deux gardait le défaut 1
      // pour toujours ; et un ALTER refusé rejouerait le remplissage à chaque
      // démarrage, refermant les cases cochées entre-temps.
      const code = block();
      const alter = code.indexOf("await db.execute(OPEN_TO_RECRUITMENT_DEFAULT);");
      const guard = code.indexOf("if (defaultSwitched)");
      const update = code.indexOf("await db.execute<ResultSetHeader>(OPEN_TO_RECRUITMENT_BACKFILL)");
      expect(alter).toBeGreaterThan(-1);
      expect(guard).toBeGreaterThan(alter);
      expect(update).toBeGreaterThan(guard);
      expect(code.slice(alter, guard)).toContain("defaultSwitched = true;");
    });

    it("remet le défaut à 1 quand le remplissage échoue, pour qu'il se retente", () => {
      const code = block();
      const failure = code.slice(code.indexOf("await db.execute<ResultSetHeader>(OPEN_TO_RECRUITMENT_BACKFILL)"));
      expect(failure).toContain("ALTER TABLE bg_users ALTER COLUMN open_to_recruitment SET DEFAULT 1");
      // Et le dit quand même cela échoue : le remplissage ne serait plus rejoué.
      expect(failure).toContain("il est à jouer à la main");
    });

    it("nomme l'étape qui a échoué, au lieu d'accuser toujours l'ALTER", () => {
      const code = block();
      expect(code).toContain('reportSchemaFailure(error, "lecture du défaut de bg_users.open_to_recruitment")');
      expect(code).toContain("reportSchemaFailure(error, OPEN_TO_RECRUITMENT_DEFAULT)");
      expect(code).toContain(
        'reportSchemaFailure(error, "UPDATE bg_users SET open_to_recruitment = 0 (joueurs sans équipe)")',
      );
    });

    it("ne ferme que les joueurs sans appartenance en cours", () => {
      const update = backfill();
      expect(update).toContain("SET u.open_to_recruitment = 0");
      expect(update).toContain("WHERE u.open_to_recruitment = 1");
      expect(update).toMatch(/NOT EXISTS \(\s*SELECT 1 FROM bg_team_members tm\s*WHERE tm\.user_id = u\.id AND tm\.left_at IS NULL/);
    });

    it("dit quand le bloc pourra partir", () => {
      const start = migrations.indexOf("// `open_to_recruitment` : un compte neuf");
      const comment = migrations.slice(start, migrations.indexOf("const OPEN_TO_RECRUITMENT_DEFAULT"));
      expect(comment).toContain("Ce bloc se retire une fois la bascule constatée en");
    });
  });

  it("ne laisse aucun échec de migration passer en silence", () => {
    // Un droit `ALTER` manquant ou un verrou de métadonnées laisserait le schéma
    // en arrière du code : la base démarre, et la panne se lit plus tard sur une
    // requête qui nomme la colonne. Les deux migrations passent donc par le même
    // rapporteur.
    //
    // Le contrôle porte sur la **section des migrations** seule : les
    // `CREATE TABLE` des tables de notification et les deux rattrapages
    // permanents gardent leur `catch` muet, et c'est voulu — un rappel perdu
    // vaut mieux qu'un report de score en erreur.
    // Dix-sept : la boucle des changements récents, les quatre retraits de colonne,
    // les deux reports qui précèdent un retrait (`user_id` → `authenticated`
    // des visites, `highlight` → `priority` des annonces de recrutement),
    // `launched_at`, dont le remplissage ne suit que l'ajout effectif, et les
    // trois étapes du défaut de `open_to_recruitment` (lecture, bascule,
    // remplissage), chacune sous son propre libellé, et la reprise unique des
    // empreintes de visiteurs dans `bg_site_visitors`, et les cinq signalements de
    // `cleanStoredNames` (connexion, délai de verrou, lecture d'une colonne,
    // écriture d'un nom, marqueur), `purgePreHostCookieSessions` (marqueur, purge).
    // La boucle en compte deux : l'instruction, et la lecture `when` d'un groupe.
    expect([...migrations.matchAll(/reportSchemaFailure\(error, /g)]).toHaveLength(20);
    expect(migrations).not.toMatch(/catch\s*\{\s*\}/);
    expect(migrations).not.toMatch(/catch\s*\{\s*\/\/[^\n]*\n\s*\}/);
  });

  it("ne fait pourtant pas tomber le démarrage avec elle", () => {
    // Relancer ferait 500 sur **toute** requête : `createOnceGate` n'a pas de
    // mémoire de l'échec, la passe entière se rejoue à chaque appel sans recul,
    // et les autres processus expirent sur le verrou nommé. Un dépassement de
    // délai de verrou sur `bg_users` suffit à y entrer, et il est transitoire.
    const reporter = sql.slice(
      sql.indexOf("function reportSchemaFailure"),
      sql.indexOf("async function runMigrations"),
    );
    expect(reporter).toContain("console.error");
    expect(reporter).not.toContain("throw");
  });

  it("ne relâche pas la garde sur le DROP, qui **est** l'effacement", () => {
    // Rien ne lit plus `email`, donc la base démarre parfaitement sans le DROP —
    // et `anonymizeOwnAccount` ne met plus l'adresse à NULL. Un ALTER refusé et
    // avalé garderait les adresses indéfiniment, y compris sur les comptes qui
    // ont demandé leur suppression.
    const drop = sql.slice(sql.indexOf("DROP COLUMN email"));
    expect(drop.slice(0, 200)).toContain("reportSchemaFailure");
  });

  it("ne journalise rien sur le cas nominal, qui se produit à chaque démarrage", () => {
    // Une ligne par entrée à chaque redémarrage noierait la seule qui compte.
    const reporter = sql.slice(sql.indexOf("function reportSchemaFailure"));
    expect(reporter.slice(0, 500)).toContain("if (isSchemaNoOpError(error, statement)) return;");
  });
});

describe("Schéma — ce qui reste à côté des CREATE", () => {
  it("ne garde que les migrations pas encore jouées en production", () => {
    // Le compte se fait sur les lignes de **code**, commentaires écartés : ils
    // parlent des soixante-trois ALTER repliés. Et il ne s'accroche pas à une
    // forme d'écriture — l'ancienne version cherchait `db.execute(\`ALTER`, si
    // bien qu'une migration posée sur plusieurs lignes ne comptait pas et que
    // l'assertion restait verte en ne voyant rien.
    const code = sql
      .split("\n")
      .filter((line) => !/^\s*(\/\/|\*|\/\*)/.test(line))
      .join("\n");
    // Trois seulement, et le test nomme lesquelles plutôt que de compter : la
    // boucle paramétrée des colonnes récentes, et les deux **retraits**, qui
    // n'ont aucune contrepartie dans un `CREATE TABLE` et ne pouvaient donc pas
    // être repliés. Les libellés passés au rapporteur d'échec citent la même
    // instruction sans l'exécuter — ils ne comptent pas.
    const drops = code
      .split("\n")
      .filter(
        (line) =>
          /\bALTER TABLE \w+ DROP COLUMN/.test(line) && !line.includes("reportSchemaFailure"),
      )
      .map((line) => line.trim());
    expect(drops).toEqual([
      // EF-43 : le nombre de présents des salons vocaux n'est plus gardé.
      "`ALTER TABLE bg_match_voice_channels DROP COLUMN members, DROP COLUMN counted_at, ALGORITHM=COPY`,",
      // DB-SCHEMA-LOT : les marques de rappel passent sur leur clé naturelle.
      "`ALTER TABLE bg_match_reminders DROP COLUMN id, DROP INDEX uniq_bg_match_reminders,",
      "await db.execute(`ALTER TABLE bg_recruitment_ads DROP COLUMN contact_email`);",
      'const DROP_EMAIL = "ALTER TABLE bg_users DROP COLUMN email";',
      // Les visites ne désignent plus de compte : seul `authenticated` reste.
      'const DROP_VISIT_USER = "ALTER TABLE bg_site_visits DROP COLUMN user_id";',
      // La mise en avant d'une annonce est devenue un statut d'importance.
      'const DROP_RECRUITMENT_HIGHLIGHT = "ALTER TABLE bg_recruitment_ads DROP COLUMN highlight";',
    ]);
    // Et la liste des changements récents, jouée par la boucle.
    expect(code).toContain("for (const change of RECENT_SCHEMA_CHANGES) await applySchemaChange(db, change);");
    expect(code).toContain("await db.execute(DROP_EMAIL);");
    expect(code).toContain("await db.execute(DROP_VISIT_USER);");
    expect(code).toContain("await db.execute(DROP_RECRUITMENT_HIGHLIGHT);");
  });

  it("reporte la mise en avant des annonces en statut avant de retirer la colonne", () => {
    const section = sql.slice(
      sql.indexOf("SET priority = CASE highlight"),
      sql.indexOf("await db.execute(DROP_RECRUITMENT_HIGHLIGHT);"),
    );
    // Modale → prioritaire, banderole → importante ; le reste garde le défaut.
    expect(section).toContain("WHEN 'MODAL' THEN 'PRIORITY' WHEN 'BANNER' THEN 'IMPORTANT' ELSE priority END");
    // Le report consomme sa source dans la même instruction, **après** l'avoir
    // lue : rejoué après un DROP refusé, il ne trouverait plus rien et ne
    // pourrait pas écraser un statut choisi depuis.
    expect(section.indexOf("SET priority =")).toBeLessThan(section.indexOf("highlight = 'NONE'"));
    expect(section).toContain("WHERE highlight <> 'NONE'");
    // Le retrait attend un report réussi, ou une source déjà partie : sinon il
    // emporterait la seule trace de ce qui était mis en avant.
    expect(section).toContain("if (highlightCarriedOver) {");
    // « Source partie » se départage par une lecture de `priority`, jamais par
    // le texte de l'erreur, dont la forme dépend de la langue du serveur.
    const migration = sql.slice(
      sql.indexOf("SET priority = CASE highlight"),
      sql.indexOf("const DROP_RECRUITMENT_HIGHLIGHT"),
    );
    expect(migration).toContain("SELECT priority FROM bg_recruitment_ads LIMIT 0");
    expect(migration).not.toContain(".message");
  });

  it("déclare le statut dans la table neuve et l'ajoute aux bases qui tournent", () => {
    expect(table("bg_recruitment_ads")).toContain(
      "priority ENUM('PRIORITY', 'IMPORTANT', 'OPTIONAL') NOT NULL DEFAULT 'OPTIONAL'",
    );
    expect(table("bg_recruitment_ads")).not.toContain("highlight");
    expect(sql).toMatch(/ALTER TABLE bg_recruitment_ads ADD COLUMN priority\s+ENUM\('PRIORITY', 'IMPORTANT', 'OPTIONAL'\)/);
  });

  it("garde les tables tolérantes, dont des chemins accessoires dépendent", () => {
    // `isMissingTableError` décrit ce contrat, et `deletion.ts` / `rollback.ts` /
    // les chemins de notification s'y appuient : un rappel, une alerte ou une
    // sanction perdus valent mieux qu'un démarrage qui tombe.
    for (const tableName of [
      "bg_match_reminders",
      "bg_referee_alerts",
      "bg_endurance_penalties",
      "bg_push_subscriptions",
      "bg_push_topic_optouts",
      "bg_match_start_notices",
      "bg_live_announcements",
    ]) {
      const before = sql.slice(0, sql.indexOf(`CREATE TABLE IF NOT EXISTS ${tableName}`));
      expect(before.slice(-60)).toContain("try {");
    }
  });

  it("garde les trois rattrapages permanents, dont la cause peut se reproduire", () => {
    // L'invitation Discord périmée en pied de page, le faux courriel du pied de
    // page, et le logo d'une entrée solo qui republierait un avatar masqué.
    expect(sql).toContain("SUPERSEDED_DISCORD_INVITE_URLS");
    expect(sql).toContain("SUPERSEDED_CONTACT_EMAILS");
    expect(sql).toContain("SET t.logo_url = NULL");
  });

  it("vide le faux courriel du pied de page, et lui seul", () => {
    const start = sql.indexOf("SUPERSEDED_CONTACT_EMAILS.map");
    const block = sql.slice(start, sql.indexOf("} catch", start));
    expect(block).toContain("SET setting_value = ''");
    expect(block).toContain("WHERE setting_key = ?");
    expect(block).toContain("AND setting_value IN (${placeholders})");
    expect(block).toContain("[CONTACT_EMAIL_KEY, ...SUPERSEDED_CONTACT_EMAILS]");
  });

  it("ne rejoue plus les rattrapages d'une conversion déjà faite", () => {
    for (const gone of [
      "SET tag = UPPER(tag)",
      "SET visible_pseudo = 1",
      "ROW_NUMBER() OVER",
      "CHANGE COLUMN game domain",
    ]) {
      expect(sql).not.toContain(gone);
    }
  });

  it("ne lit `information_schema` pour migrer qu'à l'endroit où rien d'autre ne peut répondre", () => {
    // L'ancien fichier l'interrogeait pour décider s'il devait jouer un
    // rattrapage — une lecture par démarrage et par cas. Le contrôle portait
    // donc « aucune lecture hors du filet », et c'est l'invariant qu'il tenait.
    //
    // Il en reste **une**, et elle ne ressemble pas aux anciennes : la règle de
    // `fk_bg_team_inv_creator` ne se déduit d'aucun `try` tolérant. Une clef
    // étrangère se remplace en trois instructions dont aucune n'est idempotente,
    // et « c'est déjà fait » ne se lit ni sur un code d'erreur ni sur la
    // nullabilité de la colonne (elle bascule à la deuxième des trois, donc une
    // passe interrompue se croirait terminée). `DELETE_RULE` est le seul endroit
    // qui dise la vérité : la clef existe **et** dit ce qu'il faut.
    //
    // Le contrôle garde donc son objet — on ne relit pas `information_schema`
    // pour décider d'un `ADD COLUMN` — en nommant l'exception plutôt qu'en
    // levant le compte, sans quoi il ne verrait plus rien revenir.
    // Seconde exception, de même nature : une conversion d'`ENUM` rattrapée
    // (`columnTypeContains`) ne se lit sur aucun code d'erreur, et la rejouer
    // à l'aveugle copierait la table à chaque démarrage.
    const reads = [...sql.matchAll(/FROM information_schema/gi)];
    // Quatrième et cinquième (`foreignKeyMissing` lit `TABLES` puis
    // `REFERENTIAL_CONSTRAINTS`), de même nature que la seconde : le rattrapage
    // de la clé `fk_bg_geti_alert_hits_post` commence par parcourir la table pour
    // retirer les traces orphelines — un balayage qu'on ne rejoue pas à chaque
    // démarrage (l'`ADD CONSTRAINT` rejoué, lui, serait toléré).
    // Sixième : `bg_survival_standings` ne s'efface que si elle existe encore et
    // qu'aucun tournoi ne la réclame (`survivalLeftoverUnused`).
    expect(reads).toHaveLength(10);

    const net = sql.slice(sql.indexOf("async function warnIfSchemaIsBehind"));
    expect([...net.matchAll(/FROM information_schema/gi)]).toHaveLength(4);
    expect(net).toContain("information_schema.STATISTICS");
    expect(net).toContain("information_schema.COLUMNS");
    expect(net).toContain("console.error");

    // Les deux exceptions, et le fait qu'elles soient **seules** hors du filet.
    // La seconde est de même nature : le passage « sans équipe » des joueurs
    // doit se jouer une fois et une seule, et le défaut de la colonne est la
    // seule trace durable de ce passage.
    const migrations = sql.slice(0, sql.indexOf("async function warnIfSchemaIsBehind"));
    const outside = [...migrations.matchAll(/FROM\s+information_schema\.(\w+)/gi)].map((m) => m[1]);
    // Dans l'ordre : clé des invitations, classement de l'ancien mode à coupes
    // (`TABLES`), conversions d'`ENUM` rattrapées une
    // fois (`columnTypeContains`), clé des traces d'alertes GETI (`TABLES` +
    // `REFERENTIAL_CONSTRAINTS`), défaut « sans équipe ».
    expect(outside).toEqual(["REFERENTIAL_CONSTRAINTS", "TABLES", "COLUMNS", "TABLES", "REFERENTIAL_CONSTRAINTS", "COLUMNS"]);
    expect(migrations).toContain("const foreignKeyMissing = (table: string, constraint: string)");
    expect(migrations).toContain("const columnTypeContains = (table: string, column: string, fragment: string)");
    expect(migrations).toContain("CONSTRAINT_NAME = 'fk_bg_team_inv_creator'");
    expect(migrations).toContain("COLUMN_NAME = 'open_to_recruitment'");
  });

  it("voit les trois classes de retard, et pas seulement la colonne absente", () => {
    // Une colonne **présente mais du mauvais type** est le cas qu'un simple
    // contrôle de présence ne peut pas voir : une base restée avant la
    // conversion du jeu porte bien `game`, et rend « Data truncated » au premier
    // tournoi écrit. Une colonne qui devait **partir** est la classe symétrique,
    // et c'est celle des adresses e-mail.
    const net = sql.slice(sql.indexOf("async function warnIfSchemaIsBehind"));
    expect(net).toContain("COLUMN_TYPE");
    expect(net).toContain('{ table: "bg_users", column: "email", absent: true }');
    expect(net).toContain('expect: "\'OW\'"');
  });

  it("surveille le retrait de l'adresse, que rien d'autre ne rattrape", () => {
    // Le `DROP` est best-effort et n'est jamais rejoué dans le processus, la
    // porte mémorisant une passe qui se résout toujours ; et
    // `anonymizeOwnAccount` a perdu son `email = NULL` dans la même version.
    const net = sql.slice(sql.indexOf("async function warnIfSchemaIsBehind"));
    expect(net).toContain("la colonne reste à retirer à la main");
    // Le filet ne lit qu'`information_schema` : il ne sait **pas** si des
    // adresses subsistent, et l'affirmer se contredisait avec le repli qui
    // venait de les vider, dans le même démarrage.
    expect(net).not.toContain("les adresses y sont encore");
  });

  it("surveille aussi les index, que `COLUMNS` ne montre pas", () => {
    // L'absence d'un index unique est la plus silencieuse de toutes : elle ne
    // fait rien tomber, elle cesse seulement de trancher la course qu'il existe
    // pour trancher — deux équipes créées au même instant prendraient le même
    // sigle, et `mapTeamTagConflict` traduirait un `ER_DUP_ENTRY` qui n'arrive
    // plus jamais.
    const net = sql.slice(sql.indexOf("async function warnIfSchemaIsBehind"));
    expect(net).toContain("uniq_bg_teams_tag");
    expect(net).toContain("uniq_bg_teams_solo_user");
  });

  it("surveille la largeur des clés primaires à phase, que rien ne fait tomber", () => {
    // `phase_id` présent mais la clé restée à `(tournament_id, team_id)` ne lève
    // nulle part : le classement de la phase 2 d'un tournoi `MULTI` **écrase**
    // la ligne de la phase 1 pour la même équipe. Un écrasement silencieux est
    // exactement ce qu'un filet doit rendre bruyant.
    const net = sql.slice(sql.indexOf("async function warnIfSchemaIsBehind"));
    expect(net).toContain("INDEX_NAME = 'PRIMARY'");
    expect(net).toContain("bg_swiss_standings");
    expect(net).toMatch(/n\s*<\s*3/);
  });

  it("vide la liste retenue au début de chaque passe", () => {
    // `createOnceGate` oublie ses échecs : une passe interrompue se rejoue dans
    // le même processus. Sans remise à zéro, `createTable` empilerait une
    // seconde copie de chaque DDL, et le filet annoncerait deux fois chaque
    // colonne manquante — avec un compte deux fois trop grand.
    const run = sql.slice(sql.indexOf("async function runMigrations"));
    const head = run.slice(0, run.indexOf("await createTable"));
    expect(head).toContain("DECLARED_TABLES.length = 0");
  });

  it("dérive les colonnes surveillées du fichier au lieu de les choisir", () => {
    // Cinq témoins écrits à la main sur ~70 `ALTER` repliés laissaient
    // soixante-cinq façons d'être en retard sans que rien ne le dise. La liste
    // vient désormais des `CREATE TABLE` que `createTable` retient.
    expect(sql).toContain("const DECLARED_TABLES");
    const net = sql.slice(sql.indexOf("async function warnIfSchemaIsBehind"));
    expect(net).toContain("DECLARED_TABLES.map(declaredColumns)");
    // Une table entièrement absente n'est pas un retard : trois d'entre elles
    // sont volontairement tolérées, et les `CREATE` viennent de passer.
    expect(net).toContain("tables.has(");
  });

  it("ne jette pas les constats d'une sonde quand l'autre échoue", () => {
    // Les deux sondes sont indépendantes ; partageant un `try`, l'échec de la
    // seconde emportait ce que la première venait d'établir — dont « les
    // adresses sont encore là », qui est la raison d'être du filet.
    const net = sql.slice(sql.indexOf("async function warnIfSchemaIsBehind"));
    expect([...net.matchAll(/\btry \{/g)].length).toBeGreaterThanOrEqual(2);
    // Le tableau des constats est déclaré **avant** les `try`, et le rapport
    // vient après : il doit dire ce qu'on sait, même partiellement.
    expect(net.indexOf("const gaps: string[] = []")).toBeLessThan(net.indexOf("try {"));
    expect(net.lastIndexOf("} catch {")).toBeLessThan(net.indexOf("if (gaps.length > 0)"));
  });

  it("distingue une base à demi convertie d'une base à jour", () => {
    // `enum('OW2','MR','OW')` contient bien `'OW'` : la présence de la valeur
    // neuve ne prouve rien, c'est l'**absence** de l'ancienne qui tranche.
    const net = sql.slice(sql.indexOf("async function warnIfSchemaIsBehind"));
    expect(net).toContain("forbid: \"'OW2'\"");
  });

  it("vide les adresses quand le retrait de la colonne échoue", () => {
    // Le `DROP` est le seul effaceur restant, `anonymizeOwnAccount` ayant perdu
    // son `email = NULL`. Un repli sans DDL n'obtient pas le même résultat — la
    // colonne survit — mais il obtient le seul qui soit urgent.
    const drop = sql.slice(sql.indexOf("const DROP_EMAIL"));
    expect(drop.slice(0, 900)).toContain("UPDATE bg_users SET email = NULL WHERE email IS NOT NULL");
  });

  it("le filet ne devient jamais la panne qu'il signale", () => {
    // Une base qui refuse `information_schema` doit rester servie comme avant,
    // et un retard de schéma ne s'éteint pas en interrompant le démarrage : cela
    // remplacerait un site dégradé par un site mort.
    const net = sql.slice(sql.indexOf("async function warnIfSchemaIsBehind"));
    expect(net.slice(0, net.indexOf("\n}"))).toMatch(/catch\s*\{/);
    expect(net.slice(0, net.indexOf("\n}"))).not.toContain("throw");
  });
});

describe("Schéma — la liste des colonnes se lit sur le CREATE, pas sur ses lignes", () => {
  /**
   * Le filet ne vaut que s'il se **tait sur une base saine**. Trois écritures
   * parfaitement ordinaires d'un `CREATE TABLE` fabriquaient chacune une colonne
   * qui n'existe pas, donc une alerte de retard sur un schéma à jour — et un
   * filet qui crie au loup est un filet qu'on éteint. Les trois cas ci-dessous
   * ont été observés, dans cet ordre, contre une vraie base.
   */

  it("nomme la table et ses colonnes ordinaires", () => {
    const parsed = declaredColumns(`CREATE TABLE IF NOT EXISTS bg_demo (
      id INT AUTO_INCREMENT PRIMARY KEY,
      name VARCHAR(80) NOT NULL,
      PRIMARY KEY (id),
      UNIQUE KEY uniq_demo_name (name),
      KEY idx_demo_name (name)
    )`);
    // Les clauses de clé ne sont pas des colonnes : leur premier mot suffit à les
    // écarter, et c'est pourquoi la liste des mots réservés existe.
    expect(parsed).toEqual({ table: "bg_demo", columns: ["id", "name"] });
  });

  it("ne prend pas la ligne de continuation d'une FOREIGN KEY pour une colonne", () => {
    // Le cas qui a produit trente fausses entrées au premier essai, toutes
    // nommées « REFERENCES » : lue ligne à ligne, la seconde ligne d'une clé
    // étrangère commence par un mot qui n'est dans aucune liste de mots
    // réservés, donc elle passait pour une définition de plus.
    const parsed = declaredColumns(`CREATE TABLE IF NOT EXISTS bg_demo (
      id INT NOT NULL,
      user_id INT NOT NULL,
      FOREIGN KEY (user_id)
        REFERENCES bg_users(id) ON DELETE CASCADE
    )`);
    expect(parsed?.columns).toEqual(["id", "user_id"]);
  });

  it("ignore un commentaire SQL glissé entre deux colonnes", () => {
    // Celui-là a survécu à la correction précédente et rendait
    // `bg_tournaments.la` : trois lignes de commentaire dans le corps de la
    // table, dont la première se lisait comme une définition.
    const parsed = declaredColumns(`CREATE TABLE IF NOT EXISTS bg_demo (
      id INT NOT NULL,
      -- la cible se règle en nombre fixe ou en pourcentage
      -- (voir lib/shared/tournament-phases.ts)
      target INT NULL
    )`);
    expect(parsed?.columns).toEqual(["id", "target"]);
  });

  it("ne découpe pas sur une virgule prise dans une valeur par défaut", () => {
    // Latent, et c'est bien le problème : aucun `CREATE` du fichier ne porte
    // aujourd'hui de virgule entre apostrophes, si bien que le jour où l'un en
    // porterait une, le filet crierait au loup sur une base parfaitement saine.
    const parsed = declaredColumns(`CREATE TABLE IF NOT EXISTS bg_demo (
      id INT NOT NULL,
      label VARCHAR(40) NOT NULL DEFAULT 'a, b et c',
      state VARCHAR(10) NOT NULL
    )`);
    expect(parsed?.columns).toEqual(["id", "label", "state"]);
  });

  it("s'arrête à la parenthèse fermante du corps, pas à la première venue", () => {
    // Un `DECIMAL(10, 2)` porte une virgule *à l'intérieur* d'une parenthèse,
    // et la clause `ENGINE=` qui suit le corps ne doit rien ajouter.
    const parsed = declaredColumns(`CREATE TABLE IF NOT EXISTS bg_demo (
      id INT NOT NULL,
      amount DECIMAL(10, 2) NOT NULL
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
    expect(parsed?.columns).toEqual(["id", "amount"]);
  });

  it("rend null sur ce qui n'est pas un CREATE TABLE nommé", () => {
    expect(declaredColumns("ALTER TABLE bg_demo ADD COLUMN x INT NULL")).toBeNull();
  });
});

describe("Schéma — index des comptes supprimés", () => {
  it("bg_users_isDeletedIndex_inCreateTableAndRecentChanges", () => {
    // Le rattrapage de démarrage et le passage horaire ne relèvent que les comptes
    // supprimés : sans cet index, chaque démarrage parcourait toute la table.
    expect(table("bg_users")).toContain("INDEX idx_bg_users_is_deleted (is_deleted)");
    expect(sql).toContain("ALTER TABLE bg_users ADD INDEX idx_bg_users_is_deleted (is_deleted)");
  });
});
