import { matchesToPlan } from "@/lib/shared/match-planning";
import { roundKeyId, roundKeysOf, type RoundKey } from "@/lib/shared/round-maps";
import { fallbackRoundLabel, type TournamentPageText } from "@/lib/shared/tournament-page-text";
import type { BracketMatch, TournamentPhase } from "@/lib/shared/types";

/** Un tour qui attend encore des horaires, tel que le propose la date butoir commune. */
export type DeadlineRound = { key: RoundKey; label: string; count: number };

/** « Poules · Manche 2 », « Phase 2 · Petite finale · Manche 1 ». */
export function deadlineRoundLabel(
  text: TournamentPageText,
  phases: readonly Pick<TournamentPhase, "id" | "name" | "position">[] | null,
  round: RoundKey,
): string {
  const phase = phases?.find((item) => item.id === round.phaseId);
  return [
    phase ? (phase.name ?? text.t("page.phaseContext", { position: String(phase.position) })) : null,
    round.bracket === "UPPER" ? null : text.t(`page.bracketLabels.${round.bracket as BracketMatch["bracket"]}`),
    fallbackRoundLabel(text, round.roundNumber),
  ]
    .filter(Boolean)
    .join(" · ");
}

/**
 * Tours portant des matchs à planifier (`docs/features/SCHEDULE_DEADLINE.md`).
 * Les poules les ouvrent tous d'un coup : une même date butoir pour toutes les
 * semaines n'aurait pas de sens, l'arbitrage la pose tour par tour.
 */
export function deadlineRounds(
  text: TournamentPageText,
  matches: readonly BracketMatch[],
  phases: readonly TournamentPhase[] | null,
): DeadlineRound[] {
  const keys = matchesToPlan(matches, true).map((match) => ({
    phaseId: match.phaseId ?? 0,
    bracket: match.bracket,
    roundNumber: match.roundNumber,
  }));
  const counts = new Map<string, number>();
  for (const key of keys) counts.set(roundKeyId(key), (counts.get(roundKeyId(key)) ?? 0) + 1);
  return roundKeysOf(keys).map((key) => ({
    key,
    label: deadlineRoundLabel(text, phases, key),
    count: counts.get(roundKeyId(key)) ?? 0,
  }));
}
