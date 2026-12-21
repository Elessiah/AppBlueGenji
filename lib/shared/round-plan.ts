/**
 * Tours d'un tournoi tels que la fenêtre « Cartes et bans » les propose
 * (`docs/features/ROUND_MAPS.md`) : ceux déjà générés **et** ceux que le format
 * annonce, pour régler les cartes d'un tour avant que ses matchs existent. Un
 * réglage posé sur un tour à venir s'applique dès que ses matchs sont créés
 * (la manche est une clé, pas une ligne de match).
 *
 * Module pur : aucune dépendance base de données.
 */
import { nextPowerOfTwo } from "./bracket-seeds";
import { PLAYOFF_ROUND_OFFSET } from "./bg-survie/rounds";
import { GROUP_TIEBREAK_BRACKET, groupPhaseRoundCount } from "./group-stage";
import { formatAllowsTiebreak, matchMaxMaps, parseMatchFormat } from "./match-format";
import { resolveMatchFormat, type MatchFormatSource, type PhaseFormatSource } from "./match-format-resolution";
import { ROUND_MAP_SLOTS_MAX, roundKeysOf, type RoundKey, type RoundTiebreak } from "./round-maps";
import { computeRecommendedRounds } from "./swiss";
import { resolvePhaseQualifiers, type PhaseConfig } from "./tournament-phases";
import type { PhaseFormat, TournamentFormat, TournamentPhase, TournamentState } from "./types";

/** Ce que le plan lit du tournoi (carte et métadonnées de l'instantané). */
export type RoundPlanInput = {
  format: TournamentFormat;
  state: TournamentState;
  maxTeams: number;
  registeredTeams: number;
  hasThirdPlaceMatch: boolean;
  /** Ronde suisse : rondes annoncées. */
  swissTotalRounds: number | null;
  /** BlueGenji Survie : plafond de manches qualificatives (`null` = aucun). */
  enduranceMaxRounds: number | null;
  /** BlueGenji Survie : effectif des play-offs. */
  endurancePlayoffSize: number | null;
  phases: readonly TournamentPhase[] | null;
};

/** Plafond de tours proposés par tableau : borne une saisie aberrante. */
const PLANNED_ROUNDS_MAX = 50;

function range(from: number, count: number): number[] {
  const safe = Math.max(0, Math.min(PLANNED_ROUNDS_MAX, Math.floor(count)));
  return Array.from({ length: safe }, (_, index) => from + index);
}

/** Tours d'une élimination simple ou double à `entrants` engagés. */
function eliminationRounds(
  phaseId: number,
  entrants: number,
  double: boolean,
  thirdPlace: boolean,
): RoundKey[] {
  if (entrants < 2) return [];
  const rounds = Math.round(Math.log2(nextPowerOfTwo(entrants)));
  const keys: RoundKey[] = range(1, rounds).map((roundNumber) => ({ phaseId, bracket: "UPPER", roundNumber }));
  if (double) {
    if (rounds >= 2) {
      for (const roundNumber of range(1, 2 * (rounds - 1))) keys.push({ phaseId, bracket: "LOWER", roundNumber });
    }
    keys.push({ phaseId, bracket: "GRAND", roundNumber: 1 });
  } else if (thirdPlace && rounds >= 2) {
    keys.push({ phaseId, bracket: "THIRD_PLACE", roundNumber: 1 });
  }
  return keys;
}

function upperRounds(phaseId: number, total: number | null): RoundKey[] {
  return range(1, total ?? 0).map((roundNumber) => ({ phaseId, bracket: "UPPER", roundNumber }));
}

/** Tours annoncés par le format d'une phase (ou du tournoi mono-mode, `phaseId = 0`). */
function formatRounds(
  phaseId: number,
  format: TournamentFormat | PhaseFormat,
  entrants: number,
  settings: {
    thirdPlace: boolean;
    swissTotalRounds: number | null;
    groupCount?: number | null;
    groupQualifiers?: number | null;
  },
): RoundKey[] {
  if (format === "GROUPS") {
    const rounds = groupPhaseRoundCount(entrants, settings.groupCount ?? 1, settings.groupQualifiers ?? 1);
    // Barrages : leur nombre dépend des égalités, un seul tour est annoncé. Les
    // suivants (égalité à trois ou plus) apparaissent dès qu'ils existent.
    return [...upperRounds(phaseId, rounds), { phaseId, bracket: GROUP_TIEBREAK_BRACKET, roundNumber: 1 }];
  }
  if (format === "SINGLE") return eliminationRounds(phaseId, entrants, false, settings.thirdPlace);
  if (format === "DOUBLE") return eliminationRounds(phaseId, entrants, true, false);
  if (format === "SWISS") {
    // Sans total fixé, le moteur retient ⌈log₂(N)⌉ + 1 au coup d'envoi (`swiss.ts`).
    const total = settings.swissTotalRounds ?? 0;
    return upperRounds(phaseId, total > 0 ? total : computeRecommendedRounds(entrants));
  }
  // Survie : le nombre de manches dépend des coupes et des forfaits — seuls les
  // tours générés et le suivant sont proposés (`nextRounds`).
  return [];
}

/** BlueGenji Survie : manches qualificatives (plafond) puis tours de play-offs. */
function enduranceRounds(input: RoundPlanInput): RoundKey[] {
  const keys = upperRounds(0, input.enduranceMaxRounds);
  const size = input.endurancePlayoffSize ?? 0;
  if (size >= 2) {
    const rounds = Math.round(Math.log2(nextPowerOfTwo(size)));
    for (const roundNumber of range(PLAYOFF_ROUND_OFFSET, rounds)) keys.push({ phaseId: 0, bracket: "UPPER", roundNumber });
    // La petite finale se joue au tour de la finale (`lib/shared/bg-survie/playoffs.ts`).
    if (rounds >= 2) keys.push({ phaseId: 0, bracket: "THIRD_PLACE", roundNumber: PLAYOFF_ROUND_OFFSET + rounds - 1 });
  }
  return keys;
}

/** Ce qu'il faut d'une phase pour prévoir son effectif. */
type ProjectablePhase = PhaseConfig & { entrants?: number | null; qualifiers?: number | null };

/**
 * Phases dans l'ordre, chacune avec son effectif : celui figé à son lancement,
 * sinon celui que lui laissera la précédente. C'est lui qui situe la finale d'un
 * arbre pas encore tiré, donc le format qu'elle jouera (`singleFinalRound`).
 */
export function phasesWithEntrants<T extends ProjectablePhase>(
  phases: readonly T[],
  entrants: number,
): (T & { entrants: number })[] {
  const ordered = [...phases].sort((a, b) => a.position - b.position);
  let current = entrants;
  return ordered.map((phase, index) => {
    const phaseEntrants = phase.entrants ?? current;
    current = phase.qualifiers ?? resolvePhaseQualifiers(phaseEntrants, phase, index === ordered.length - 1);
    return { ...phase, entrants: phaseEntrants };
  });
}

/** Effectif de départ retenu pour un plan : la capacité avant le coup d'envoi, les inscrites ensuite. */
export function plannedEntrants(input: Pick<RoundPlanInput, "state" | "maxTeams" | "registeredTeams">): number {
  const started = input.state === "RUNNING" || input.state === "FINISHED";
  return started ? input.registeredTeams : Math.max(input.registeredTeams, input.maxTeams);
}

/** Tours du multi-phases : chaque phase selon son format, effectif déduit de la précédente. */
function phaseRounds(input: RoundPlanInput, entrants: number): RoundKey[] {
  return phasesWithEntrants(input.phases ?? [], entrants).flatMap((phase) =>
    formatRounds(phase.id, phase.format, phase.entrants, {
      thirdPlace: phase.hasThirdPlaceMatch,
      swissTotalRounds: phase.swissTotalRounds,
      groupCount: phase.groupCount,
      groupQualifiers: phase.groupQualifiers,
    }),
  );
}

/**
 * Tour suivant le dernier généré, par phase et tableau principal, quand le
 * format ne dit pas d'avance combien il en jouera (survie, endurance sans
 * plafond) : régler le prochain tour reste possible.
 */
function nextRounds(input: RoundPlanInput, generated: readonly RoundKey[]): RoundKey[] {
  if (input.state === "FINISHED") return [];
  const open: RoundKey[] = [];
  const openEnded = (phaseId: number) => {
    if (phaseId === 0) {
      if (input.format === "SURVIVAL") return true;
      return input.format === "BG_SURVIE" && input.enduranceMaxRounds === null;
    }
    return input.phases?.find((phase) => phase.id === phaseId)?.format === "SURVIVAL";
  };
  const phaseIds = new Set<number>([0, ...(input.phases ?? []).map((phase) => phase.id)]);
  for (const phaseId of phaseIds) {
    if (!openEnded(phaseId)) continue;
    const last = generated
      .filter((key) => key.phaseId === phaseId && key.bracket === "UPPER" && key.roundNumber < PLAYOFF_ROUND_OFFSET)
      .reduce((max, key) => Math.max(max, key.roundNumber), 0);
    open.push({ phaseId, bracket: "UPPER", roundNumber: last + 1 });
  }
  return open;
}

/**
 * Tous les tours à proposer, dans l'ordre de jeu : générés, annoncés par le
 * format, le suivant d'un format sans fin connue, et ceux déjà réglés (un
 * réglage reste visible même hors du plan). Avant le coup d'envoi, l'effectif
 * retenu est la capacité du tournoi (au moins les inscrites) ; ensuite, les
 * inscrites.
 */
export function plannedRoundKeys(
  input: RoundPlanInput,
  generated: readonly RoundKey[],
  configured: readonly RoundKey[],
): RoundKey[] {
  const entrants = plannedEntrants(input);
  let planned: RoundKey[];
  if (input.format === "MULTI") planned = phaseRounds(input, entrants);
  else if (input.format === "BG_SURVIE") planned = enduranceRounds(input);
  else {
    planned = formatRounds(0, input.format, entrants, {
      thirdPlace: input.hasThirdPlaceMatch,
      swissTotalRounds: input.swissTotalRounds,
    });
  }
  const known = roundKeysOf([...generated, ...planned]);
  return roundKeysOf([...known, ...nextRounds(input, known), ...configured]);
}

/**
 * Maps au plus d'un match de ce tour selon **son** format (`resolveMatchFormat` :
 * phase, finale, barrage de poule, arbre final de BlueGenji Survie ; FT3 → 5,
 * plafond abaissé compris), `null` en score libre. Sert l'indication « 5 cartes
 * max » et borne l'ajout de cartes, sans dépasser {@link ROUND_MAP_SLOTS_MAX}.
 */
export function roundMaxMaps(tournament: MatchFormatSource, round: RoundKey): number | null {
  const format = resolveMatchFormat(tournament, round);
  return format ? Math.min(ROUND_MAP_SLOTS_MAX, matchMaxMaps(format)) : null;
}

/** Ce que l'éligibilité d'une map de départage lit du tournoi (carte de l'instantané). */
export type TiebreakTournament = MatchFormatSource & { phases: readonly PhaseFormatSource[] | null };

/** Colonnes de `bg_tournaments` d'où se lit un {@link TiebreakTournament}. */
export type TiebreakTournamentColumns = {
  format: TournamentFormat;
  match_format_type?: unknown;
  match_format_value?: unknown;
  match_format_max_maps?: unknown;
  match_format_draws?: unknown;
  endurance_playoff_format_type?: unknown;
  endurance_playoff_format_value?: unknown;
};

/**
 * Ligne SQL → {@link TiebreakTournament} : **une** conversion, partagée par le
 * serveur (pose, sous verrou) et le brief, pour qu'aucun des deux n'annonce
 * un départage que l'autre refuse.
 */
export function tiebreakTournamentFromRow(
  row: TiebreakTournamentColumns,
  phases: TiebreakTournament["phases"],
): TiebreakTournament {
  return {
    format: row.format,
    matchFormat: parseMatchFormat(
      row.match_format_type ?? null,
      row.match_format_value ?? null,
      row.match_format_max_maps ?? null,
      row.match_format_draws ?? null,
    ),
    endurancePlayoffFormat: parseMatchFormat(
      row.endurance_playoff_format_type ?? null,
      row.endurance_playoff_format_value ?? null,
    ),
    phases,
  };
}

/** Ce que {@link tournamentFormatSource} lit d'une carte de tournoi. */
type FormatSourceCard = Omit<MatchFormatSource, "phases"> &
  Pick<RoundPlanInput, "state" | "maxTeams" | "registeredTeams">;

/**
 * Source de la résolution du format pour un tournoi servi (instantané, fiche) :
 * la carte et ses phases, effectif prévu compris. Sans lui, la finale d'une
 * phase pas encore lancée s'annoncerait au format des demi-finales.
 */
export function tournamentFormatSource<T extends ProjectablePhase & { id: number }>(
  card: FormatSourceCard,
  phases: readonly T[] | null,
): TiebreakTournament {
  return {
    format: card.format,
    matchFormat: card.matchFormat,
    endurancePlayoffFormat: card.endurancePlayoffFormat,
    phases: phases === null ? null : phasesWithEntrants(phases, plannedEntrants(card)),
  };
}

const ELIMINATION_FORMATS: ReadonlySet<TournamentFormat | PhaseFormat> = new Set(["SINGLE", "DOUBLE"]);

/**
 * Tour de **play-offs** : un tour d'élimination (simple ou double, petite
 * finale comprise), l'arbre final de BlueGenji Survie (`PLAYOFF_ROUND_OFFSET`),
 * ou une phase à élimination d'un multi-phases. Jamais une ronde suisse, une
 * manche de survie ni une manche qualificative.
 */
export function isPlayoffRound(
  tournament: Pick<TiebreakTournament, "format" | "phases">,
  round: RoundKey,
): boolean {
  if (tournament.format === "MULTI") {
    const phase = tournament.phases?.find((item) => item.id === round.phaseId);
    return phase !== undefined && ELIMINATION_FORMATS.has(phase.format);
  }
  if (round.phaseId !== 0) return false;
  if (tournament.format === "BG_SURVIE") return round.roundNumber >= PLAYOFF_ROUND_OFFSET;
  return ELIMINATION_FORMATS.has(tournament.format);
}

/**
 * Une map de départage se règle-t-elle sur ce tour ? Tour de play-offs **et**
 * format de match défini, quelle que soit sa taille (BO 1 à BO 15, FT) —
 * décision du 2026-11-09, `docs/features/ROUND_MAPS.md`. Ni score libre (aucune
 * map régulière à compter), ni égalités ouvertes (un play-off les ferme
 * toujours, `resolveMatchFormat` ; le test reste un filet pour une ligne
 * écrite à la main). Le serveur et l'écran lisent cette règle.
 */
export function roundAllowsTiebreak(tournament: TiebreakTournament, round: RoundKey): boolean {
  if (!isPlayoffRound(tournament, round)) return false;
  return formatAllowsTiebreak(resolveMatchFormat(tournament, round));
}

/**
 * Les maps de départage qui s'appliquent : celles des tours éligibles. Un
 * réglage resté d'un format changé depuis (FT 3, phase devenue suisse) est
 * gardé en base mais n'est ni montré ni joué.
 */
export function applicableTiebreaks(
  tiebreaks: readonly RoundTiebreak[],
  tournament: TiebreakTournament,
): RoundTiebreak[] {
  return tiebreaks.filter((round) => roundAllowsTiebreak(tournament, round));
}


/**
 * Format dont l'arbre entier est créé d'un coup (au lancement, ou à
 * l'ouverture de la phase) : élimination simple ou double. Ses tours sont
 * alors tous connus ; en ronde suisse, survie ou BlueGenji Survie, ils se
 * créent au fil de l'eau.
 */
export function isWholeBracketFormat(format: TournamentFormat | PhaseFormat | null | undefined): boolean {
  return format != null && ELIMINATION_FORMATS.has(format);
}

/** Clé d'un tableau (`phaseId:bracket`) dans un {@link BuiltRoundIndex}. */
export function builtBracketKey(phaseId: number, bracket: string): string {
  return `${phaseId}:${bracket}`;
}

/**
 * Tours créés : plus haut tour de chaque tableau (clé {@link builtBracketKey})
 * et phases dont l'arbre existe (au moins un match).
 */
export type BuiltRoundIndex = {
  readonly brackets: ReadonlyMap<string, number>;
  readonly phases: ReadonlySet<number>;
};

/** Index des tours créés, à bâtir **une** fois par lecture des matchs. */
export function indexBuiltRounds(built: readonly RoundKey[]): BuiltRoundIndex {
  const brackets = new Map<string, number>();
  const phases = new Set<number>();
  for (const round of built) {
    const key = builtBracketKey(round.phaseId, round.bracket);
    brackets.set(key, Math.max(brackets.get(key) ?? 0, round.roundNumber));
    phases.add(round.phaseId);
  }
  return { brackets, phases };
}

/**
 * Règle **unique** du « tour jamais créé », partagée par le serveur (pose d'un
 * réglage, `roundsFittingTournament`), l'instantané (`withoutUnbuiltRounds`) et
 * la purge à la création de l'arbre (`purgeUnbuiltRoundSettings`) : en
 * élimination (`isWholeBracketFormat`), l'arbre d'une phase se crée **d'un
 * coup**, tous tableaux compris — une fois la phase créée, un tour au-delà du
 * plus haut tour de son tableau, ou d'un tableau sans aucun match (petite
 * finale retirée, repêchage d'un arbre à deux), n'existera pas. Phase sans
 * aucun match (arbre pas encore créé) : tous ses tours comptent. Hors
 * élimination, tout tour compte.
 */
export function roundWithinBuiltBracket(
  round: RoundKey,
  format: TournamentFormat | PhaseFormat | null | undefined,
  index: BuiltRoundIndex,
): boolean {
  if (!isWholeBracketFormat(format) || !index.phases.has(round.phaseId)) return true;
  const maxRound = index.brackets.get(builtBracketKey(round.phaseId, round.bracket));
  return maxRound !== undefined && round.roundNumber <= maxRound;
}

/**
 * Réglages par tour (cartes, maps de départage, points) sans ceux des tours
 * que le tournoi ne jouera jamais ({@link roundWithinBuiltBracket}) : le plan,
 * dimensionné avant le départ sur la capacité, a pu en régler au-delà des
 * inscrites. Ils ne grossissent plus chaque instantané ; la création de
 * l'arbre les retire de la base (`purgeUnbuiltRoundSettings`). Phase inconnue
 * d'un multi-phases : gardé. `index` : {@link indexBuiltRounds}, bâti une fois.
 */
export function withoutUnbuiltRounds<T extends RoundKey>(
  items: readonly T[],
  tournament: { format: TournamentFormat; phases: ReadonlyArray<Pick<TournamentPhase, "id" | "format">> | null },
  index: BuiltRoundIndex,
): T[] {
  const formatOf = (phaseId: number) =>
    tournament.format === "MULTI" ? tournament.phases?.find((phase) => phase.id === phaseId)?.format : tournament.format;
  return items.filter((item) => roundWithinBuiltBracket(item, formatOf(item.phaseId), index));
}
