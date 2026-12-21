"use client";

import { useMemo } from "react";
import { ScrollArea } from "@/components/cyber";
import { InfoHint, InfoHintRow } from "@/components/ui/info-hint";
import { useTournamentViewText } from "@/components/i18n/tournament-page-text";
import { groupLetter } from "@/lib/shared/group-stage";
import type { MatchFormat } from "@/lib/shared/match-format";
import { phaseMatchFormat } from "@/lib/shared/match-format-resolution";
import { standingNameWeight } from "@/lib/shared/podium-tiers";
import { matchFormatText, participantText, type TournamentPageText } from "@/lib/shared/tournament-page-text";
import type { BracketMatch, TournamentPhase, TournamentPhaseStanding } from "@/lib/shared/types";
import { useActionsText } from "../_lib/actions-text";
import { useEntrantParticipantType } from "../_lib/entrant-link";
import { currentPoolRound, groupStageView, signedPoints, type PoolRow, type PoolView } from "../_lib/group-stage-view";
import { ENGLISH_VIEWS } from "../_lib/view-loaders";
import { FR_VIEWS_TEXT } from "../_lib/views-text";
import { EntrantName } from "./EntrantName";
import { ForfeitRowAction, FrozenForfeitLegend, type ForfeitRowActionProps } from "./ForfeitRowAction";
import { FORFEIT_BUTTON_STYLE, FORFEIT_CANCEL_BUTTON_STYLE, RoundColumns } from "./RoundColumns";
import styles from "./GroupStageView.module.css";

interface GroupStageViewProps {
  phase: TournamentPhase;
  standings: readonly TournamentPhaseStanding[];
  /** Matchs de la phase, barrages compris. */
  matches: BracketMatch[];
  allTournamentMatches: BracketMatch[];
  /** Format du tournoi, que la phase suit sans réglage propre. */
  tournamentFormat: MatchFormat | null;
  myTeamId: number | null;
  /** Phase en cours : l'abandon et son annulation n'y ont de sens que là. */
  isCurrent: boolean;
  adminResolvable: (m: BracketMatch) => boolean;
  onOpenAdminModal: (match: BracketMatch) => void;
  canForfeit: (teamId: number) => boolean;
  onForfeit: (teamId: number, teamName: string) => void;
  canCancelForfeit: boolean;
  onCancelForfeit: (teamId: number, teamName: string) => void;
  emptyLabel: string;
}

/** Statut affiché : avant le premier match, aucune place ne veut rien dire. */
function outcomeText(row: PoolRow, pool: PoolView, text: TournamentPageText): string {
  const provisional = row.outcome === "IN" || row.outcome === "OUT";
  return text.t(`groups.outcomes.${provisional && !pool.started ? "OUT" : row.outcome}`);
}

/**
 * Phase de poules, en cours comme close (`docs/features/GROUP_STAGE.md`) : une
 * section par poule — son classement, ses matchs par manche, ses barrages à
 * part. Le classement se rejoue des matchs affichés (`groupStageView`).
 */
export function GroupStageView(props: Readonly<GroupStageViewProps>) {
  const { phase, standings, matches, tournamentFormat, emptyLabel } = props;
  const text = useTournamentViewText(FR_VIEWS_TEXT, ENGLISH_VIEWS);
  const { t } = text;
  const pools = useMemo(
    () => groupStageView(phase, standings, matches, tournamentFormat),
    [phase, standings, matches, tournamentFormat],
  );
  if (pools.length === 0) return <p className={styles.summary}>{emptyLabel}</p>;

  return (
    <div className={styles.view}>
      <div className={styles.summary}>
        <InfoHintRow>
          <span className="mono">
            {t("groups.summary", {
              pools: pools.length,
              qualifiers: phase.groupQualifiers ?? 1,
              format: matchFormatText(text, phaseMatchFormat(phase, tournamentFormat)),
            })}
          </span>
          <InfoHint id="group-stage-rules" subject={t("groups.hintSubject")}>
            <p>{t("groups.hintPoints")}</p>
            <p>{t("groups.hintTies")}</p>
          </InfoHint>
        </InfoHintRow>
      </div>
      {pools.map((pool) => (
        <Pool key={pool.groupIndex} pool={pool} text={text} {...props} />
      ))}
    </div>
  );
}

function Pool({ pool, text, ...props }: Readonly<GroupStageViewProps & { pool: PoolView; text: TournamentPageText }>) {
  const { t } = text;
  const name = t("groups.pool", { letter: groupLetter(pool.groupIndex) });
  const titleId = `group-stage-pool-${pool.groupIndex}`;
  const columns = {
    allTournamentMatches: props.allTournamentMatches,
    format: "GROUPS" as const,
    roundNoun: t("groups.roundNoun"),
    roundMarks: () => [],
    adminResolvable: props.adminResolvable,
    onOpenAdminModal: props.onOpenAdminModal,
    emptyLabel: props.emptyLabel,
  };
  return (
    <section className={styles.pool} aria-labelledby={titleId}>
      <h3 id={titleId} className={styles.poolTitle}>
        {name}
      </h3>
      <div className={styles.body}>
        <div className={styles.ranking}>
          <PoolTable pool={pool} name={name} text={text} {...props} />
        </div>
        <div className={styles.rounds}>
          <RoundColumns
            {...columns}
            matches={pool.matches}
            currentRound={currentPoolRound(pool.matches)}
            ariaLabel={t("groups.roundsLabel", { pool: name })}
            roundNote={(round) => {
              const resting = pool.resting.get(round);
              return resting ? (
                <span className={styles.secondary}>
                  {t("groups.resting")} <EntrantName teamId={resting.teamId} name={resting.teamName} />
                </span>
              ) : null;
            }}
          />
          {pool.tiebreaks.length > 0 && (
            <>
              <h4 className={styles.subtitle}>{t("groups.tiebreaksTitle")}</h4>
              <RoundColumns
                {...columns}
                matches={pool.tiebreaks}
                currentRound={currentPoolRound(pool.tiebreaks)}
                ariaLabel={t("groups.tiebreaksLabel", { pool: name })}
              />
            </>
          )}
        </div>
      </div>
    </section>
  );
}

/** Geste d'une ligne : abandonner, annuler l'abandon, ou « Figé ». */
function useRowAction(props: GroupStageViewProps) {
  const { t: a } = useActionsText();
  const participantType = useEntrantParticipantType();
  return (row: PoolRow): ForfeitRowActionProps | null => {
    if (!props.isCurrent) return null;
    const { teamId, teamName } = row;
    if (row.outcome !== "FORFEIT") {
      if (!props.canForfeit(teamId)) return null;
      const isMine = teamId === props.myTeamId;
      return {
        kind: "button",
        teamId,
        label: a("forfeit.button.label"),
        title: isMine
          ? a(`forfeit.button.selfTitle.${participantType}`)
          : a("forfeit.button.otherTitle", { name: teamName }),
        ariaLabel: isMine
          ? a(`forfeit.button.selfAria.${participantType}`)
          : a("forfeit.button.otherAriaSwiss", { name: teamName }),
        style: FORFEIT_BUTTON_STYLE,
        onClick: () => props.onForfeit(teamId, teamName),
      };
    }
    if (!props.canCancelForfeit) return null;
    if (row.frozenForfeit) {
      return { kind: "locked", teamId, label: a("forfeitCancel.frozen"), note: a("forfeitCancel.groupsFrozenShort") };
    }
    return {
      kind: "button",
      teamId,
      label: a("forfeitCancel.button"),
      title: a("forfeitCancel.buttonTitle", { name: teamName }),
      ariaLabel: a("forfeitCancel.buttonAria", { name: teamName }),
      style: FORFEIT_CANCEL_BUTTON_STYLE,
      onClick: () => props.onCancelForfeit(teamId, teamName),
    };
  };
}

function PoolTable({
  pool,
  name,
  text,
  ...props
}: Readonly<GroupStageViewProps & { pool: PoolView; name: string; text: TournamentPageText }>) {
  const { t } = text;
  const { t: a } = useActionsText();
  const participantType = useEntrantParticipantType();
  const rowAction = useRowAction(props);
  const actions = new Map(pool.rows.map((row) => [row.teamId, rowAction(row)]));
  const withAction = [...actions.values()].some((action) => action !== null);
  const frozen = [...actions.values()].some((action) => action?.kind === "locked");
  const qualifiers = props.phase.groupQualifiers ?? 1;
  return (
    <>
      <ScrollArea ariaLabel={t("groups.scrollLabel", { pool: name })}>
        <div
          role="table"
          aria-label={t("groups.tableLabel", { pool: name })}
          className={styles.table}
          data-with-action={withAction ? "" : undefined}
        >
          <div role="rowgroup" className={styles.group}>
            <div role="row" className={`${styles.row} ${styles.head}`}>
              <span role="columnheader" aria-label={t("swiss.rank")}>
                #
              </span>
              <span role="columnheader">{participantText(text, participantType, "oneCapitalized")}</span>
              <span role="columnheader" className={styles.end} aria-label={t("groups.points")} title={t("groups.points")}>
                {t("swiss.pointsShort")}
              </span>
              <span role="columnheader" className={styles.end} aria-label={t("swiss.record")} title={t("swiss.record")}>
                {t("swiss.recordShort")}
              </span>
              <span role="columnheader" className={styles.end} aria-label={t("groups.maps")} title={t("groups.maps")}>
                {t("groups.mapsShort")}
              </span>
              <span role="columnheader" className={`${styles.end} ${styles.status}`}>
                {t("swiss.status")}
              </span>
              {withAction && (
                <span role="columnheader" className={styles.action}>
                  <span className="sr-only">{t("swiss.action")}</span>
                </span>
              )}
            </div>
          </div>
          <div role="rowgroup" className={`${styles.group} ${styles.rows}`}>
            {pool.rows.map((row) => {
              const action = actions.get(row.teamId);
              const isMine = row.teamId === props.myTeamId;
              return (
                <div
                  key={row.teamId}
                  role="row"
                  className={styles.row}
                  data-row-focus={row.teamId}
                  data-mine={isMine ? "" : undefined}
                  data-cut={row.place === qualifiers && row.place < pool.rows.length ? "" : undefined}
                >
                  <span role="cell" className={`num ${styles.place}`}>
                    {row.place}
                  </span>
                  <span role="cell" className={styles.name}>
                    <EntrantName
                      teamId={row.teamId}
                      name={row.teamName}
                      title={row.teamName}
                      truncate
                      textStyle={{ fontWeight: standingNameWeight(isMine, false, row.outcome === "FORFEIT") }}
                    />
                  </span>
                  <span role="cell" className={`num ${styles.end} ${styles.points}`}>
                    {signedPoints(row.points)}
                  </span>
                  <span role="cell" className={`mono ${styles.end} ${styles.secondary}`}>
                    {row.wins}-{row.draws}-<span className="result-loss">{row.losses}</span>
                  </span>
                  <span role="cell" className={`mono ${styles.end} ${styles.secondary}`}>
                    {row.mapsWon}-{row.mapsLost}
                  </span>
                  <span
                    role="cell"
                    className={`${styles.end} ${styles.status} ${styles.outcome}`}
                    data-outcome={row.outcome === "IN" && !pool.started ? "OUT" : row.outcome}
                  >
                    {outcomeText(row, pool, text)}
                  </span>
                  {withAction && (
                    <span role="cell" className={styles.action}>
                      {action && <ForfeitRowAction {...action} />}
                    </span>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      </ScrollArea>
      {frozen && (
        <FrozenForfeitLegend
          id={`group-forfeit-frozen-${pool.groupIndex}`}
          label={a("forfeitCancel.frozen")}
          reason={a("forfeitCancel.groupsFrozenTitle")}
        />
      )}
    </>
  );
}
