"use client";

import { CSSProperties, Fragment, useEffect, useRef, useState } from "react";
import type { BracketMatch, BracketType, TournamentFormat, PhaseFormat } from "@/lib/shared/types";
import { ScrollArea } from "@/components/cyber";
import { useSlotHeight } from "../_hooks/useSlotHeight";
import { PROJECTED_BYE, type ProjectedGhostEntrants, type ProjectedSide } from "@/lib/shared/bg-survie/playoffs";
import type { ThirdPlaceSlot } from "../_lib/endurance-sections";
import { MatchRow } from "./MatchRow";
import { GhostMatchCard } from "./GhostMatchCard";
import { isMatchScoreLocked } from "../_lib/score-lock";
import { stageKey, type BracketSlotRef } from "../_lib/bracket-sections";
import { useTournamentPageText } from "@/components/i18n/tournament-page-text";
import { stageMatchLabel, stageRoundLabel } from "@/lib/shared/bracket-stage-text";


const CARD_W = 260;
const CONN_W = 40;
const BADGE_W = 190;
const BORDER = "var(--border, #444)";
// Hauteur du libellé de match (lignes 11px) + le gap de 2px qui le sépare de la
// carte : la carte est donc décalée de la moitié vers le bas dans son créneau.
// On recadre les traits/badges sur le centre réel de la carte, pas du créneau.
const LABEL_OFFSET = 6.5;
/** Écart entre la finale et la petite finale posée dessous. */
const THIRD_PLACE_GAP = 16;

/** Props de `GhostMatchCard` pour un côté projeté : des primitives, pour sa mémorisation. */
function ghostSide(side: ProjectedSide | undefined) {
  if (side === PROJECTED_BYE) return { teamId: null, name: null, bye: true };
  return { teamId: side?.teamId ?? null, name: side?.name ?? null, bye: false };
}

/** Requête de défilement vers un match (le nonce force le re-déclenchement à chaque clic). */
export type ScrollRequest = { matchId: number; nonce: number };

/** Durée du halo posé sur la case atteinte par un badge « Qualifié en X ». */
export const ARRIVAL_HALO_MS = 2_400;

/**
 * Nom accessible du badge « Qualifié en X » : une case **à pourvoir**
 * (identifiant négatif) n'a pas encore de match à rejoindre.
 */
export function qualifyBadgeLabelKey(destId: number): "bracket.goToMatchLabel" | "bracket.goToSlotLabel" {
  return destId < 0 ? "bracket.goToSlotLabel" : "bracket.goToMatchLabel";
}

/**
 * Un créneau de l'arbre : une rencontre posée, ou la **place** d'une rencontre
 * à venir (`match: null`). Les deux occupent une case et portent un trait ; la
 * seule différence est ce qu'on y dessine.
 */
type TreeSlot = BracketSlotRef & { match: BracketMatch | null };

interface BracketTreeProps {
  /** Matches de la section uniquement (un ou plusieurs rounds consécutifs). */
  matches: BracketMatch[];
  /**
   * Créneaux des tours **prévus mais pas encore posés**, de cette section
   * seulement — dessinés vides (`GhostMatchCard`).
   *
   * Un tableau à élimination naît entier et n'en a aucun. L'arbre final de
   * BlueGenji Survie, lui, pousse un tour à la fois : sans eux, il se réduit à
   * sa première colonne et rien ne montre où mène un quart de finale.
   */
  ghostSlots?: readonly BracketSlotRef[];
  /** Vainqueurs déjà connus des créneaux à pourvoir (`projectPlayoffGhostEntrants`), par id de créneau. */
  ghostEntrants?: ReadonlyMap<number, ProjectedGhostEntrants>;
  /**
   * Petite finale à dessiner **sous la finale**, dans sa colonne
   * (`endurancePlayoffThirdPlaceSlot`) — passée au seul volet qui porte la
   * finale. Rencontre posée ou case à pourvoir : même carte que les autres.
   * Elle ne porte aucun trait (rien n'y mène dans l'arbre).
   */
  thirdPlace?: ThirdPlaceSlot | null;
  /**
   * Sous-titre la finale « Grande Finale » au lieu de « Finale 1 » — l'arbre
   * final de BlueGenji Survie, dont la petite finale se joue juste dessous. Un
   * réglage du **tableau**, pas de la présence de la petite finale : la finale
   * ne change pas de nom en cours de tournoi quand celle-ci s'annule.
   */
  grandFinalLabel?: boolean;
  allTournamentMatches: BracketMatch[];
  bracketType: BracketType;
  /** Nombre total de rounds du tableau complet (pour nommer les stades). */
  totalRoundsGlobal: number;
  /** Index global du premier round de la section (0 = round le plus précoce du tableau). */
  roundIdxBase: number;
  /** Libellé du badge terminal « Qualifié en X » (null = dernière section, pas de badge). */
  qualifyLabel: string | null;
  /** Couleur d'accent du tableau (distingue principal / perdants / finale). */
  accentColor: string;
  /** Match du joueur à mettre en évidence et vers lequel défiler à l'ouverture (null = aucun). */
  scrollTargetMatchId: number | null;
  /** Défilement à la demande (clic sur un badge de qualification) ; null = aucun. */
  scrollRequest: ScrollRequest | null;
  /** Clic sur le badge « Qualifié en X » : ouvre/défile vers le match de destination. */
  onQualifyClick?: (sourceMatch: BracketMatch) => void;
  adminResolvable: (m: BracketMatch) => boolean;
  onOpenAdminModal: (match: BracketMatch) => void;
  format: TournamentFormat | PhaseFormat;
  /**
   * Match d'arrivée du vainqueur, quand il ne se lit pas sur la ligne du match.
   *
   * L'élimination porte ses liens en base (`next_winner_match_id`), et c'est le
   * repli par défaut. L'arbre final de BlueGenji Survie, lui, n'en a aucun : le
   * moteur crée chaque tour une fois le précédent complet, en appariant les
   * vainqueurs deux à deux. La règle est connue et rejouée côté interface
   * (`_lib/endurance-sections.ts`) — sans quoi cet arbre se dessinerait sans un
   * seul trait.
   *
   * Il reçoit un **créneau**, pas une rencontre : un tour à venir n'en porte
   * pas encore, et son trait doit pourtant descendre jusqu'au suivant.
   */
  resolveNextMatchId?: (slot: BracketSlotRef) => number | null;
}

export function BracketTree({
  matches,
  ghostSlots,
  ghostEntrants,
  thirdPlace = null,
  grandFinalLabel = false,
  allTournamentMatches,
  bracketType,
  totalRoundsGlobal,
  roundIdxBase,
  qualifyLabel,
  accentColor,
  scrollTargetMatchId,
  scrollRequest,
  onQualifyClick,
  adminResolvable,
  onOpenAdminModal,
  format,
  resolveNextMatchId,
}: Readonly<BracketTreeProps>) {
  // La hauteur d'un créneau se **mesure** : une carte grandit d'une rangée par
  // action offerte au lecteur, et une hauteur figée la laissait déborder sur le
  // libellé du match voisin. Voir `_lib/bracket-layout.ts`.
  const { slotHeight, measureSlot } = useSlotHeight();
  const text = useTournamentPageText();
  const { t } = text;
  const matchRefs = useRef<Map<number, HTMLDivElement>>(new Map());
  const didScrollRef = useRef(false);
  const setMatchRef = (id: number) => (el: HTMLDivElement | null) => {
    if (el) matchRefs.current.set(id, el);
    else matchRefs.current.delete(id);
  };
  const scrollToMatch = (id: number) => {
    const node = matchRefs.current.get(id);
    if (!node) return undefined;
    const raf = window.requestAnimationFrame(() => {
      node.scrollIntoView({ behavior: "smooth", block: "center", inline: "center" });
    });
    return () => window.cancelAnimationFrame(raf);
  };

  // Au montage, centre la vue sur le match du joueur (scroll page + scroll horizontal du bracket).
  useEffect(() => {
    if (scrollTargetMatchId === null || didScrollRef.current) return;
    if (!matchRefs.current.has(scrollTargetMatchId)) return;
    didScrollRef.current = true;
    return scrollToMatch(scrollTargetMatchId);
  }, [scrollTargetMatchId]);

  // Défilement à la demande (clic sur un badge) : se déclenche à chaque nouveau nonce
  // si le match de destination est rendu dans cette section.
  // La case atteinte porte un halo un court instant : arrivée sur une case à
  // pourvoir, parmi d'autres cartes vides identiques, le geste paraissait sans effet.
  const [arrivedId, setArrivedId] = useState<number | null>(null);
  useEffect(() => {
    if (!scrollRequest) return;
    const cancelScroll = scrollToMatch(scrollRequest.matchId);
    if (!cancelScroll) return;
    setArrivedId(scrollRequest.matchId);
    const timer = window.setTimeout(() => setArrivedId(null), ARRIVAL_HALO_MS);
    return () => {
      cancelScroll();
      window.clearTimeout(timer);
      setArrivedId(null);
    };
  }, [scrollRequest]);

  /** Cible du trait sortant d'un créneau : lien de bracket, ou règle du mode. */
  const nextSlotId = (slot: TreeSlot): number | null => {
    if (resolveNextMatchId) return resolveNextMatchId(slot);
    // Un créneau à pourvoir n'a pas de lien en base : sans règle de mode, le
    // trait s'arrête — le repli d'origine, inchangé pour les tableaux à
    // élimination, qui n'en ont de toute façon aucun.
    return slot.match ? (slot.match.nextWinnerMatchId ?? slot.match.nextLoserMatchId) : null;
  };

  const slots: TreeSlot[] = [
    ...matches.map((match) => ({
      id: match.id,
      roundNumber: match.roundNumber,
      matchNumber: match.matchNumber,
      match,
    })),
    ...(ghostSlots ?? []).map((slot) => ({ ...slot, match: null })),
  ];

  const roundNums = [...new Set(slots.map((s) => s.roundNumber))].sort((a, b) => a - b);
  const totalRounds = roundNums.length;

  const slotsByRound = new Map(
    roundNums.map((rn) => [
      rn,
      slots.filter((s) => s.roundNumber === rn).sort((a, b) => a.matchNumber - b.matchNumber),
    ]),
  );

  const maxMatchCount = Math.max(...[...slotsByRound.values()].map((ss) => ss.length));
  const totalH = maxMatchCount * slotHeight;

  const slotHByRound = new Map(
    roundNums.map((rn) => [rn, totalH / slotsByRound.get(rn)!.length]),
  );

  // Badges « Qualifié en X » : seulement si le dernier tour du volet porte au
  // moins une rencontre. Un volet qui se termine sur des cases à pourvoir
  // (plateau de plus de huit, dont un volet peut naître entièrement à pourvoir)
  // n'a aucun badge à poser, et réservait pourtant leur colonne — deux cent
  // trente pixels de défilement horizontal parfaitement vides.
  const hasQualifyBadges =
    qualifyLabel !== null && (slotsByRound.get(roundNums.at(-1)!) ?? []).some((s) => s.match !== null);

  // Stade nommé à partir de la fin du tableau complet (index global).
  // Même règle que les volets (`stageKey`), libellés dans la langue de la page.
  const roundLabel = (globalIdx: number) => {
    return stageRoundLabel(text, stageKey(globalIdx, totalRoundsGlobal, bracketType), globalIdx);
  };

  const matchLabel = (matchNum: number, globalIdx: number) => {
    const key = stageKey(globalIdx, totalRoundsGlobal, bracketType);
    const number = String(matchNum);
    if (key === "grandFinal" || key === "thirdPlace") return null;
    if (key === "final" && grandFinalLabel) return t("bracket.stage.grandFinal");
    if (key === "early") return t("bracket.matchN", { number });
    return stageMatchLabel(text, key, matchNum);
  };

  /** Carte d'un créneau : la rencontre posée, ou sa case à pourvoir. */
  const slotCard = (slot: TreeSlot, entrants: ProjectedGhostEntrants | null | undefined) => {
    if (slot.match) {
      return (
        <MatchRow
          match={slot.match}
          adminResolvable={adminResolvable(slot.match)}
          onOpenAdminModal={onOpenAdminModal}
          scoreLocked={isMatchScoreLocked(slot.id, allTournamentMatches, format)}
          roundNumber={slot.roundNumber}
        />
      );
    }
    const top = ghostSide(entrants?.[0]);
    const bottom = ghostSide(entrants?.[1]);
    return (
      <GhostMatchCard
        topTeamId={top.teamId}
        topTeamName={top.name}
        topBye={top.bye}
        bottomTeamId={bottom.teamId}
        bottomTeamName={bottom.name}
        bottomBye={bottom.bye}
      />
    );
  };

  /** Sous-titre et carte d'un créneau, avec la marque « ★ Votre match ». */
  const labelledCard = (
    slot: TreeSlot,
    label: string | null,
    entrants: ProjectedGhostEntrants | null | undefined,
  ) => {
    // La marque « ★ Votre match » ne vise qu'une rencontre, et un créneau à
    // pourvoir porte un identifiant négatif : il ne peut donc jamais la porter.
    const isTarget = slot.id === scrollTargetMatchId;
    const arrived = slot.id === arrivedId;
    return (
      <div
        // Le sous-titre nomme la carte pour un lecteur d'écran : sans groupe, la
        // « Petite finale » n'est qu'une ligne de texte devant deux rangées.
        role={label ? "group" : undefined}
        aria-label={label ?? undefined}
        style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: label || isTarget ? 2 : 0 }}
      >
        {(label || isTarget) && (
          <div style={{ fontSize: 11, color: isTarget ? accentColor : "var(--ink-quiet)", fontWeight: 600, textTransform: "uppercase", letterSpacing: "0.05em", lineHeight: 1 }}>
            {isTarget ? `★ ${label ?? t("bracket.yourMatch")}` : label}
          </div>
        )}
        <div
          style={{
            display: "flex",
            alignItems: "center",
            borderRadius: 8,
            ...(isTarget ? { boxShadow: `0 0 0 2px ${accentColor}, 0 0 14px ${accentColor}` } : {}),
            ...(arrived ? { outline: `2px solid ${accentColor}`, outlineOffset: 3 } : {}),
          }}
          data-arrived={arrived ? "true" : undefined}
        >
          {slotCard(slot, entrants)}
        </div>
      </div>
    );
  };

  // Décalage vertical pour aligner traits/badges sur le centre de la carte (et non
  // du créneau) : non nul uniquement quand le round affiche un libellé au-dessus.
  const roundOffset = (globalIdx: number) => (matchLabel(1, globalIdx) !== null ? LABEL_OFFSET : 0);

  return (
    <ScrollArea
      ariaLabel={t("bracket.treeLabel")}
      style={{
        display: "flex",
        paddingBottom: 16,
        marginBottom: 8,
        scrollBehavior: "smooth",
        minHeight: "fit-content",
      }}
    >
      {roundNums.map((roundNum, roundIdx) => {
        const roundSlots = slotsByRound.get(roundNum)!;
        const slotH = slotHByRound.get(roundNum)!;
        const globalIdx = roundIdxBase + roundIdx;
        const isLast = roundIdx === totalRounds - 1;
        const nextRoundNum = roundNums[roundIdx + 1];
        const nextSlotH = nextRoundNum !== undefined ? slotHByRound.get(nextRoundNum)! : 0;
        const nextRoundSlots = nextRoundNum !== undefined ? (slotsByRound.get(nextRoundNum) ?? []) : [];

        return (
          <div key={roundNum} style={{ display: "flex", flexDirection: "column", flexShrink: 0 }}>
            <div
              style={{
                height: 26,
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                width: CARD_W + (isLast ? 0 : CONN_W),
                fontSize: 11,
                color: "var(--ink-quiet)",
                letterSpacing: "0.08em",
                textTransform: "uppercase",
                fontWeight: 600,
              }}
            >
              {roundLabel(globalIdx)}
            </div>

            <div style={{ display: "flex" }}>
              <div style={{ width: CARD_W, flexShrink: 0 }}>
                {roundSlots.map((slot) => {
                  // La petite finale se pose sous la finale : le seul créneau
                  // de son tour.
                  const below = roundSlots.length === 1 && thirdPlace?.roundNumber === roundNum ? thirdPlace : null;
                  const label = matchLabel(slot.matchNumber, globalIdx);
                  const card = labelledCard(slot, label, ghostEntrants?.get(slot.id));
                  // Un **défilement** peut atteindre un créneau à pourvoir —
                  // c'est ce que fait le badge « Qualifié en X » vers un tour
                  // pas encore posé —, d'où le `ref` enregistré pour tous.
                  return (
                    <div
                      key={slot.id}
                      ref={setMatchRef(slot.id)}
                      style={{ height: slotH, display: "flex", alignItems: "center", justifyContent: "center", scrollMarginInline: 80 }}
                    >
                      {below ? (
                        // Trois rangées, la première vide et de la hauteur de
                        // la troisième (`1fr` l'une et l'autre) : la finale
                        // reste au **centre** du créneau, là où arrivent les
                        // traits, et le tout est mesuré d'un bloc — le créneau
                        // grandit donc seul s'il le faut.
                        <div
                          ref={measureSlot(roundNum, slot.id)}
                          style={{ display: "grid", gridTemplateRows: "1fr auto 1fr", justifyItems: "center" }}
                        >
                          <div aria-hidden />
                          {card}
                          <div
                            ref={setMatchRef(below.id)}
                            style={{ paddingTop: THIRD_PLACE_GAP, scrollMarginInline: 80 }}
                          >
                            {labelledCard(below, t("bracket.stage.thirdPlace"), below.entrants)}
                          </div>
                        </div>
                      ) : (
                        <div ref={measureSlot(roundNum, slot.id)}>{card}</div>
                      )}
                    </div>
                  );
                })}
              </div>

              {!isLast && (
                <div style={{ width: CONN_W, height: totalH, flexShrink: 0, position: "relative" }}>
                  {roundSlots.map((slot, matchIdx) => {
                    const sourceCenterY = (matchIdx + 0.5) * slotH + roundOffset(globalIdx);

                    const leftStub: CSSProperties = {
                      position: "absolute",
                      top: Math.round(sourceCenterY) - 1,
                      left: 0,
                      width: "50%",
                      height: 2,
                      background: BORDER,
                    };

                    const targetId = nextSlotId(slot);
                    if (!targetId) {
                      return <div key={slot.id} style={leftStub} />;
                    }

                    const targetMatchIdx = nextRoundSlots.findIndex((s) => s.id === targetId);
                    if (targetMatchIdx < 0) {
                      return <div key={slot.id} style={leftStub} />;
                    }

                    const targetCenterY = (targetMatchIdx + 0.5) * nextSlotH + roundOffset(globalIdx + 1);

                    const vertTop = Math.round(Math.min(sourceCenterY, targetCenterY));
                    const vertBottom = Math.round(Math.max(sourceCenterY, targetCenterY));
                    const hasVertical = vertBottom > vertTop;

                    return (
                      <Fragment key={slot.id}>
                        <div style={leftStub} />
                        {hasVertical && (
                          <div
                            style={{
                              position: "absolute",
                              left: "calc(50% - 1px)",
                              width: 2,
                              top: vertTop,
                              height: vertBottom - vertTop,
                              background: BORDER,
                            }}
                          />
                        )}
                        <div
                          style={{
                            position: "absolute",
                            top: Math.round(targetCenterY) - 1,
                            left: "50%",
                            right: 0,
                            height: 2,
                            background: BORDER,
                          }}
                        />
                      </Fragment>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        );
      })}

      {hasQualifyBadges && (
        <div style={{ display: "flex", flexDirection: "column", flexShrink: 0 }}>
          <div style={{ height: 26 }} />
          <div style={{ width: CONN_W + BADGE_W, height: totalH, flexShrink: 0, position: "relative" }}>
            {(() => {
              const lastRoundNum = roundNums.at(-1)!;
              const lastSlots = slotsByRound.get(lastRoundNum)!;
              const lastSlotH = slotHByRound.get(lastRoundNum)!;
              const lastGlobalIdx = roundIdxBase + roundNums.length - 1;
              return lastSlots.map((slot, matchIdx) => {
                // Rien ne se qualifie depuis un créneau à pourvoir : la
                // rencontre qui l'occupera n'est pas encore posée, et le badge
                // annoncerait une suite à une case vide.
                if (slot.match === null) return null;
                const centerY = (matchIdx + 0.5) * lastSlotH + roundOffset(lastGlobalIdx);
                const dest = nextSlotId(slot);
                const clickable = onQualifyClick != null && dest != null;
                const badgeStyle: CSSProperties = {
                  position: "absolute",
                  top: Math.round(centerY) - 13,
                  left: CONN_W,
                  width: BADGE_W,
                  height: 26,
                  display: "flex",
                  alignItems: "center",
                  gap: 6,
                  padding: "0 10px",
                  margin: 0,
                  boxSizing: "border-box",
                  border: `1px solid ${accentColor}`,
                  borderRadius: 6,
                  background: "var(--surface-1)",
                  fontSize: 11,
                  fontWeight: 600,
                  letterSpacing: "0.03em",
                  textTransform: "uppercase",
                  color: accentColor,
                  whiteSpace: "nowrap",
                  overflow: "hidden",
                  cursor: clickable ? "pointer" : "default",
                  textAlign: "left",
                  fontFamily: "inherit",
                };
                const badgeInner = (
                  <>
                    <span aria-hidden style={{ fontSize: 12 }}>↳</span>
                    <span style={{ overflow: "hidden", textOverflow: "ellipsis" }}>{qualifyLabel}</span>
                  </>
                );
                const sourceMatch = slot.match;
                // Infobulle et nom accessible disent la même chose : une case
                // d'arrivée encore vide n'est pas annoncée comme un match.
                const badgeName = dest == null ? "" : t(qualifyBadgeLabelKey(dest), { label: qualifyLabel ?? "" });
                return (
                  <Fragment key={slot.id}>
                    <div
                      style={{
                        position: "absolute",
                        top: Math.round(centerY) - 1,
                        left: 0,
                        width: CONN_W,
                        height: 2,
                        background: accentColor,
                        opacity: 0.5,
                      }}
                    />
                    {clickable ? (
                      <button
                        type="button"
                        onClick={() => onQualifyClick!(sourceMatch)}
                        title={badgeName}
                        aria-label={badgeName}
                        onMouseEnter={(e) => (e.currentTarget.style.background = "rgba(255,255,255,0.08)")}
                        onMouseLeave={(e) => (e.currentTarget.style.background = "var(--surface-1)")}
                        style={badgeStyle}
                      >
                        {badgeInner}
                      </button>
                    ) : (
                      <div style={badgeStyle} title={qualifyLabel ?? undefined}>
                        {badgeInner}
                      </div>
                    )}
                  </Fragment>
                );
              });
            })()}
          </div>
        </div>
      )}
    </ScrollArea>
  );
}
