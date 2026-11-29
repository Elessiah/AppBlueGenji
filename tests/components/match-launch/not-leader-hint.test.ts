import { readFileSync } from "node:fs";
import { describe, expect, it } from "@jest/globals";
import { showsNotLeaderHint } from "@/components/match-launch/MatchLaunchCenter";
import enLaunch from "@/messages/en/launchModal.json";
import frLaunch from "@/messages/fr/launchModal.json";

/** Indice « le capitaine… déclare prête » de la modale de lancement (`MATCH_LAUNCH.md`). */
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

  it("caster sans « Prêt » (session sans `live`) : aucun indice, il n'a pas d'équipe", () => {
    expect(showsNotLeaderHint("LOBBY", { role: "CASTER", canDeclareReady: false })).toBe(false);
  });

  it("arbitre désigné sans « Prêt » : aucun indice, il n'a pas d'équipe", () => {
    expect(showsNotLeaderHint("LOBBY", { role: "MATCH_REFEREE", canDeclareReady: false })).toBe(false);
  });

  it("hors lancement : aucun indice", () => {
    expect(showsNotLeaderHint("SCHEDULED", { role: "TEAM1", canDeclareReady: false })).toBe(false);
    expect(showsNotLeaderHint("TO_PLAN", { role: "TEAM1", canDeclareReady: false })).toBe(false);
    expect(showsNotLeaderHint("LAUNCHED", { role: "TEAM2", canDeclareReady: false })).toBe(false);
    expect(showsNotLeaderHint("NONE", { role: "TEAM2", canDeclareReady: false })).toBe(false);
  });

  it("l'indice existe en français et en anglais", () => {
    expect(frLaunch.notLeader).toEqual(expect.any(String));
    expect(enLaunch.notLeader).toEqual(expect.any(String));
  });

  it("l'indice vit dans une région d'état toujours rendue, masquée quand elle est vide", () => {
    const source = readFileSync("components/match-launch/MatchLaunchCenter.tsx", "utf8");
    expect(source).toMatch(/<div [^>]*role="status" className=\{styles\.hintLive\}>\s*\{showsNotLeaderHint/);
    const css = readFileSync("components/match-launch/MatchLaunchCenter.module.css", "utf8");
    expect(css).toMatch(/\.hintLive:empty\s*\{\s*display: none;/);
  });
});
