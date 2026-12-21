"use client";

import { createContext, useContext, useMemo, type ReactNode } from "react";
import type { MatchFormat } from "@/lib/shared/match-format";
import { resolveMatchFormat, type MatchFormatSource } from "@/lib/shared/match-format-resolution";
import type { BracketMatch, TournamentGame } from "@/lib/shared/types";

/**
 * Formats de match du tournoi (BO5, FT3…), mis à disposition des composants de
 * saisie de score.
 *
 * Ils passent par un contexte plutôt que par des props : les cartes de match
 * sont rendues au fond de quatre arborescences différentes (arbre
 * d'élimination, poules, ronde suisse, endurance) qui n'ont, elles, rien à faire
 * du format.
 *
 * Le contexte porte **la source** (format du tournoi, de l'arbre final de
 * « Tournoi annuel », de chaque phase et de la finale), jamais un format déjà
 * résolu : c'est la place du match qui tranche. La règle elle-même n'est pas
 * réécrite ici : `resolveMatchFormat` est celle qu'applique le serveur à chaque
 * saisie (`docs/features/GROUP_STAGE.md` § Formats de match).
 */
type MatchFormatContextValue = {
  source: MatchFormatSource;
  /** Jeu du tournoi : il fixe le format des codes de replay (`MAP_SCORES.md`). */
  game: TournamentGame | null;
};

const MatchFormatContext = createContext<MatchFormatContextValue>({
  source: { format: "SINGLE", matchFormat: null, endurancePlayoffFormat: null, phases: null },
  game: null,
});

/** Ce que la résolution lit, et rien d'autre : la clé de stabilité du contexte. */
function formatSourceKey(source: MatchFormatSource): string {
  return JSON.stringify([
    source.format,
    source.matchFormat,
    source.endurancePlayoffFormat,
    source.phases?.map((phase) => [phase.id, phase.format, phase.matchFormat, phase.finalFormat, phase.entrants]),
  ]);
}

export function MatchFormatProvider({
  source,
  game = null,
  children,
}: Readonly<{
  /** `tournamentFormatSource` (`lib/shared/tournament-format-source.ts`) pour une fiche. */
  source: MatchFormatSource;
  game?: TournamentGame | null;
  children: ReactNode;
}>) {
  // Valeur stable tant que les formats ne changent pas **de contenu** : chaque
  // instantané du flux en apporte des objets neufs, et une valeur neuve à
  // chaque rendu redessinerait toutes les cartes de match, pourtant mémorisées.
  const key = `${game}|${formatSourceKey(source)}`;
  // eslint-disable-next-line react-hooks/exhaustive-deps -- la clé porte le contenu des deux.
  const value = useMemo(() => ({ source, game }), [key]);
  return (
    <MatchFormatContext.Provider value={value}>
      {children}
    </MatchFormatContext.Provider>
  );
}

/**
 * Format applicable à **un match** : sa phase, son tableau et son round.
 *
 * Sans match — un affichage qui parle du tournoi et non d'une rencontre — c'est
 * le format du tournoi qui est rendu, comme le fait le serveur quand il n'a pas
 * de round à opposer.
 */
export function useMatchFormat(
  match?: Pick<BracketMatch, "bracket" | "roundNumber" | "phaseId"> | null,
): MatchFormat | null {
  const { source } = useContext(MatchFormatContext);
  return resolveMatchFormat(source, match ? { ...match, phaseId: match.phaseId ?? 0 } : null);
}

/** Match d'une phase de poules, barrages compris : ses conséquences ne sont pas celles d'un tableau. */
export function useIsGroupStageMatch(match: Pick<BracketMatch, "phaseId">): boolean {
  const { source } = useContext(MatchFormatContext);
  return source.phases?.some((phase) => phase.id === match.phaseId && phase.format === "GROUPS") ?? false;
}

/** Ce qu'un match est dans sa phase de poules : match de poule, barrage, ou rien de tel. */
export function useGroupMatchKind(match: Pick<BracketMatch, "phaseId" | "bracket">): "POOL" | "TIEBREAK" | null {
  const inGroups = useIsGroupStageMatch(match);
  if (match.bracket === "GROUP_TIEBREAK") return "TIEBREAK";
  return inGroups ? "POOL" : null;
}

/** Jeu du tournoi, pour juger les codes de replay (`lib/shared/match-maps.ts`). */
export function useTournamentGame(): TournamentGame | null {
  return useContext(MatchFormatContext).game;
}
