"use client";

import { useMemo, type CSSProperties, type ReactNode } from "react";
import type { BracketMatch, TournamentFormat, PhaseFormat } from "@/lib/shared/types";
import { MatchRow } from "./MatchRow";
import { RoundMatchSections } from "./RoundMatchSections";
import { isMatchScoreLocked } from "../_lib/score-lock";
import { ScrollArea } from "@/components/cyber";
import { EntrantName, useShownEntrantName } from "./EntrantName";
import { SCROLL_REVEAL_ATTRIBUTE } from "@/lib/shared/scroll-reveal";
import { useTournamentPageText } from "@/components/i18n/tournament-page-text";

/**
 * Pièces des vues à classement par manches (`SwissView`) : teintes, bandeau de
 * la championne, bouton d'abandon et colonnes de manches. La vue garde son
 * classement et ses marques de manche propres (dernière ronde).
 */

const COL_W = 276;
export const BORDER = "var(--border, #444)";
export const ACCENT = "var(--teal-400)";
export const AMBER = "var(--amber)";

/** Bouton « Abandonner » d'une ligne du classement. */
export const FORFEIT_BUTTON_STYLE: CSSProperties = {
  padding: "3px 8px",
  fontSize: 11,
  textTransform: "uppercase",
  letterSpacing: "0.04em",
  background: "rgba(var(--amber-rgb), 0.12)",
  borderColor: "rgba(var(--amber-rgb), 0.4)",
  color: AMBER,
};

/**
 * Bouton « Annuler l'abandon » d'une ligne forfait (administrateur strict).
 * Bleu glacier et non ambre : le geste remet une équipe en lice, il n'avertit
 * de rien (`--amber` = avertissement seulement).
 */
export const FORFEIT_CANCEL_BUTTON_STYLE: CSSProperties = {
  ...FORFEIT_BUTTON_STYLE,
  background: "rgba(var(--blue-rgb), 0.12)",
  borderColor: "rgba(var(--blue-rgb), 0.4)",
  color: "var(--blue-300)",
};

/**
 * Marque rose néon (rehaut, `--pink-400`) accolée à l'intitulé d'une manche
 * (dernière) : une information, pas un avertissement — l'ambre
 * reste à « Abandonner » et aux forfaits.
 */
function RoundBadge({ children }: Readonly<{ children: ReactNode }>) {
  return (
    <span
      style={{
        fontSize: 11,
        textTransform: "uppercase",
        letterSpacing: "0.05em",
        color: "var(--pink-400)",
        border: "1px solid rgba(var(--pink-400-rgb), 0.6)",
        borderRadius: 5,
        padding: "1px 6px",
      }}
    >
      {children}
    </span>
  );
}

/** Bandeau de la championne d'un tournoi clos, nommée par un lien. */
export function ChampionBanner({ champion }: Readonly<{ champion: { teamId: number; teamName: string } }>) {
  const { t } = useTournamentPageText();
  const championName = useShownEntrantName(champion.teamId, champion.teamName);
  return (
    <div
      style={{
        padding: "14px 18px",
        border: `1px solid ${ACCENT}`,
        borderRadius: 10,
        background: "rgba(79,224,162,0.08)",
        fontSize: 15,
      }}
    >
      {t("match.champion")}{" "}
      <EntrantName teamId={champion.teamId} name={champion.teamName} logoSize={20}>
        <strong>{championName}</strong>
      </EntrantName>
    </div>
  );
}

export interface RoundColumnsProps {
  matches: BracketMatch[];
  allTournamentMatches: BracketMatch[];
  /** Format qui règle le verrou des scores. */
  format: TournamentFormat | PhaseFormat;
  /** Nom de la zone défilante (« Manches du tournoi — … »). */
  ariaLabel: string;
  /** Nom d'une colonne, suivi de son numéro : « Manche », « Ronde ». */
  roundNoun: string;
  /** Marques accolées à l'intitulé d'une manche, propres au format (« Dernière »). */
  roundMarks: (roundNum: number) => string[];
  /** Ligne posée sous les matchs d'une manche (équipe au repos d'une poule impaire). */
  roundNote?: (roundNum: number) => ReactNode;
  adminResolvable: (m: BracketMatch) => boolean;
  onOpenAdminModal: (match: BracketMatch) => void;
  /** Manche sur laquelle la zone s'ouvre ; absente, la dernière (celle qui se joue en ronde suisse). */
  currentRound?: number | null;
  emptyLabel: string;
}

/**
 * Manches en colonnes (même esprit que les arbres d'élimination), une carte
 * par match et une carte « Victoire d'office » par exemption.
 *
 * La zone s'ouvre sur la manche qui se joue, hors champ à droite sur mobile :
 * la **dernière**, sauf `currentRound` (poules, dont toutes les manches
 * existent dès le lancement).
 */
export function RoundColumns({
  matches,
  allTournamentMatches,
  format,
  ariaLabel,
  roundNoun,
  roundMarks,
  roundNote,
  adminResolvable,
  onOpenAdminModal,
  currentRound,
  emptyLabel,
}: Readonly<RoundColumnsProps>) {
  const byeWin = useTournamentPageText().t("match.byeWin");
  // Matchs par manche, mémorisés sur la liste reçue : `RoundMatchSections`
  // trie et découpe sous `useMemo` sur l'identité de ce tableau.
  const matchesByRound = useMemo(() => {
    const byRound = new Map<number, BracketMatch[]>();
    for (const match of matches) {
      const round = byRound.get(match.roundNumber);
      if (round) round.push(match);
      else byRound.set(match.roundNumber, [match]);
    }
    for (const round of byRound.values()) round.sort((a, b) => a.matchNumber - b.matchNumber);
    return byRound;
  }, [matches]);
  const roundNums = [...matchesByRound.keys()].sort((a, b) => a - b);
  const shownRound = currentRound ?? roundNums.at(-1) ?? null;
  return (
    <ScrollArea
      ariaLabel={ariaLabel}
      style={{ flex: 1, minWidth: 0, paddingBottom: 12 }}
      revealKey={shownRound}
    >
      {roundNums.length === 0 ? (
        <p style={{ color: "var(--ink-quiet)", fontSize: 14 }}>{emptyLabel}</p>
      ) : (
        <div style={{ display: "flex", gap: 16 }}>
          {roundNums.map((roundNum) => {
            const roundMatches = matchesByRound.get(roundNum) ?? [];
            return (
              <div
                key={roundNum}
                style={{ flexShrink: 0, width: COL_W }}
                {...(roundNum === shownRound ? { [SCROLL_REVEAL_ATTRIBUTE]: "" } : {})}
              >
                <div
                  style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    height: 26,
                    marginBottom: 8,
                  }}
                >
                  <span
                    style={{
                      fontSize: 11,
                      textTransform: "uppercase",
                      letterSpacing: "0.08em",
                      color: "var(--ink-quiet)",
                      fontWeight: 600,
                    }}
                  >
                    {`${roundNoun} `}{roundNum}
                  </span>
                  {roundMarks(roundNum).map((mark) => (
                    <RoundBadge key={mark}>{mark}</RoundBadge>
                  ))}
                </div>
                <RoundMatchSections
                  matches={roundMatches}
                  style={{ display: "flex", flexDirection: "column", gap: 8 }}
                >
                  {(match) => {
                    // L'exempté est la seule équipe posée sur la manche ;
                    // le lier demande un identifiant non nul.
                    const byeTeamId = match.team2Id === null ? match.team1Id : null;
                    if (byeTeamId !== null) {
                      return (
                        <div
                          key={match.id}
                          style={{
                            border: `1px dashed ${BORDER}`,
                            borderRadius: 6,
                            padding: "8px 10px",
                            fontSize: 13,
                            background: "var(--surface-1)",
                          }}
                        >
                          <EntrantName
                            teamId={byeTeamId}
                            name={match.team1Name}
                            title={match.team1Name ?? undefined}
                            truncate
                            style={{ display: "flex" }}
                            textStyle={{ color: "var(--ink)", fontWeight: 600 }}
                          />
                          <span style={{ fontSize: 11, color: ACCENT }}>{byeWin}</span>
                        </div>
                      );
                    }
                    return (
                      <MatchRow
                        key={match.id}
                        match={match}
                        adminResolvable={adminResolvable(match)}
                        onOpenAdminModal={onOpenAdminModal}
                        scoreLocked={isMatchScoreLocked(match.id, allTournamentMatches, format)}
                        roundNumber={match.roundNumber}
                      />
                    );
                  }}
                </RoundMatchSections>
                {roundNote?.(roundNum)}
              </div>
            );
          })}
        </div>
      )}
    </ScrollArea>
  );
}
