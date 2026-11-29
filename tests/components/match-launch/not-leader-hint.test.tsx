import { describe, expect, it } from "@jest/globals";
import { renderToStaticMarkup } from "react-dom/server";
import { NotLeaderHintRegion } from "@/components/match-launch/NotLeaderHintRegion";
import {
  showsNotLeaderHint,
  showsReadyConfirmation,
  type MatchLaunchPhase,
  type MatchLaunchViewerRole,
} from "@/lib/shared/match-launch";
import enLaunch from "@/messages/en/launchModal.json";
import frLaunch from "@/messages/fr/launchModal.json";

/** Indice « le capitaine… déclare prête » de la modale de lancement (`MATCH_LAUNCH.md`). */
const HINT = "Indice de test";
const EMPTY_REGION = '<div role="status" class="hintLive"></div>';

const region = (phase: MatchLaunchPhase, role: MatchLaunchViewerRole, canDeclareReady: boolean) =>
  renderToStaticMarkup(<NotLeaderHintRegion phase={phase} viewer={{ role, canDeclareReady }} text={HINT} />);

describe("showsNotLeaderHint", () => {
  it("joueur d'une engagée sans droit de « Prêt », en lancement : l'indice", () => {
    expect(showsNotLeaderHint("LOBBY", { role: "TEAM1", canDeclareReady: false })).toBe(true);
    expect(showsNotLeaderHint("LOBBY", { role: "TEAM2", canDeclareReady: false })).toBe(true);
  });

  it("arbitre du staff non désigné : aucun indice, il n'a pas d'équipe", () => {
    expect(showsNotLeaderHint("LOBBY", { role: "REFEREE", canDeclareReady: false })).toBe(false);
  });

  it("lecteur qui déclare son « Prêt » : aucun indice", () => {
    expect(showsNotLeaderHint("LOBBY", { role: "TEAM1", canDeclareReady: true })).toBe(false);
    expect(showsNotLeaderHint("LOBBY", { role: "CASTER", canDeclareReady: true })).toBe(false);
    expect(showsNotLeaderHint("LOBBY", { role: "MATCH_REFEREE", canDeclareReady: true })).toBe(false);
  });

  it("caster ou arbitre désigné sans « Prêt » : aucun indice, ils n'ont pas d'équipe", () => {
    expect(showsNotLeaderHint("LOBBY", { role: "CASTER", canDeclareReady: false })).toBe(false);
    expect(showsNotLeaderHint("LOBBY", { role: "MATCH_REFEREE", canDeclareReady: false })).toBe(false);
  });

  it("hors lancement : aucun indice", () => {
    for (const phase of ["SCHEDULED", "TO_PLAN", "LAUNCHED", "NONE"] as MatchLaunchPhase[]) {
      expect(showsNotLeaderHint(phase, { role: "TEAM1", canDeclareReady: false })).toBe(false);
    }
  });

  it("l'indice existe en français et en anglais", () => {
    expect(frLaunch.notLeader).toEqual(expect.any(String));
    expect(enLaunch.notLeader).toEqual(expect.any(String));
  });
});

describe("NotLeaderHintRegion", () => {
  it("joueur sans « Prêt » en lancement : l'indice est dans la région d'état", () => {
    expect(region("LOBBY", "TEAM2", false)).toBe(`<div role="status" class="hintLive"><p class="hint">${HINT}</p></div>`);
  });

  it("arbitre du staff, caster, arbitre désigné : région d'état présente mais vide", () => {
    expect(region("LOBBY", "REFEREE", false)).toBe(EMPTY_REGION);
    expect(region("LOBBY", "CASTER", false)).toBe(EMPTY_REGION);
    expect(region("LOBBY", "MATCH_REFEREE", false)).toBe(EMPTY_REGION);
  });

  it("droit de « Prêt » ou hors lancement : région vide, toujours rendue", () => {
    expect(region("LOBBY", "TEAM1", true)).toBe(EMPTY_REGION);
    expect(region("LAUNCHED", "TEAM1", false)).toBe(EMPTY_REGION);
  });
});

describe("showsReadyConfirmation", () => {
  it("confirmation ouverte en lancement avec le droit de « Prêt » : affichée", () => {
    expect(showsReadyConfirmation(true, "LOBBY", { canDeclareReady: true })).toBe(true);
  });

  it("droit de « Prêt » retiré pendant la confirmation : refermée", () => {
    expect(showsReadyConfirmation(true, "LOBBY", { canDeclareReady: false })).toBe(false);
  });

  it("confirmation non demandée : rien", () => {
    expect(showsReadyConfirmation(false, "LOBBY", { canDeclareReady: true })).toBe(false);
  });

  it("hors lancement : refermée", () => {
    expect(showsReadyConfirmation(true, "LAUNCHED", { canDeclareReady: true })).toBe(false);
    expect(showsReadyConfirmation(true, "SCHEDULED", { canDeclareReady: true })).toBe(false);
    expect(showsReadyConfirmation(true, "TO_PLAN", { canDeclareReady: true })).toBe(false);
    expect(showsReadyConfirmation(true, "NONE", { canDeclareReady: true })).toBe(false);
  });
});
