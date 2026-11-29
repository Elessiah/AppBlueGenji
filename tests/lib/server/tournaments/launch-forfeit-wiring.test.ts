import { describe, expect, it } from "@jest/globals";
import { readSource } from "../../../helpers/read-source";

/**
 * Forfait à l'échéance du lancement (`LAUNCH_FORFEIT.md`) : le forfait suit la
 * chaîne d'un forfait d'arbitrage (`runPlayerMatchWrite`, réconciliations et
 * clôture testées ailleurs) ; ce qui se vérifie ici, c'est que le chemin y
 * mène, et que l'entretien des lancements ne lance plus d'office une engagée
 * absente.
 */

const index = readSource("lib/server/tournaments/index.ts");
const launch = readSource("lib/server/tournaments/match-launch.ts");
const logs = readSource("lib/server/tournaments/bot-logs.ts");
const instrumentation = readSource("instrumentation.ts");

function body(source: string, signature: string): string {
  const start = source.indexOf(signature);
  expect(start).toBeGreaterThanOrEqual(0);
  const next = source.indexOf("\nexport ", start + signature.length);
  return source.slice(start, next === -1 ? undefined : next);
}

describe("forfeitUnreadyLaunchesPublic", () => {
  it("passe par la chaîne d'un forfait d'arbitrage, rejouée sur interblocage", () => {
    const wrapper = body(index, "export async function forfeitUnreadyLaunchesPublic(");
    expect(wrapper).toContain("retryOnDeadlock(");
    expect(wrapper).toContain("runPlayerMatchWrite(");
    // Tous les forfaits du lot dans la même écriture : une réconciliation pour la manche entière.
    expect(wrapper).toContain("for (const matchId of due) {");
    expect(wrapper).toContain("forfeitUnreadyLaunch(connection, tournamentId, matchId, now)");
    expect(wrapper).toContain('"resolved"');
  });

  it("contrôle sans verrou avant la chaîne : rien de dû, ni réconciliations ni clôture", () => {
    const wrapper = body(index, "export async function forfeitUnreadyLaunchesPublic(");
    expect(wrapper).toContain("if (await launchForfeitDue(tournamentId, matchId, now)) due.push(matchId);");
    expect(wrapper).toContain("if (due.length === 0) return new Map();");
    expect(wrapper.indexOf("launchForfeitDue(")).toBeLessThan(wrapper.indexOf("runPlayerMatchWrite("));
  });
});

describe("runPlayerMatchWrite — lot vide", () => {
  it("un lot rejugé « pas dû » sous verrou se valide sans réconciliations ni publication", () => {
    const write = body(index, "async function runPlayerMatchWrite(");
    expect(write).toContain("if ((await write(connection)) === NOTHING_WRITTEN) {");
    expect(write.indexOf("NOTHING_WRITTEN")).toBeLessThan(write.indexOf("resolveExpiredScoreReports"));
    const wrapper = body(index, "export async function forfeitUnreadyLaunchesPublic(");
    expect(wrapper).toContain("return forfeits.size === 0 ? NOTHING_WRITTEN : undefined;");
  });
});

describe("maintainMatchLaunches — échéance", () => {
  it("ne lance à l'échéance que si les deux engagées sont prêtes", () => {
    const helper = body(launch, "function launchesNow(");
    expect(helper).toContain("isAutoLaunchDue(toIso(row.lobby_opened_at), now) && unreadyTeamsAtDeadline(readiness) === null");
    const maintain = body(launch, "export async function maintainMatchLaunches(");
    expect(maintain).toContain("if (launchesNow(row, now)) {");
    // Aucun forfait prononcé dans la synchronisation elle-même.
    expect(maintain).not.toContain("adminResolveMatch");
  });
});

describe("journal et horloge", () => {
  it("la ligne « Match terminé » porte la raison du forfait de lancement", () => {
    expect(logs).toContain("launchForfeitMatches.discard(connection);");
    expect(logs).toContain("if (launchForfeits?.has(entry.matchId)) marked = { ...marked, launchForfeit: true };");
    expect(logs).toContain("launchForfeit: entry.launchForfeit === true,");
  });

  it("le balayage démarre avec le serveur", () => {
    expect(instrumentation).toContain('await import("@/lib/server/tournaments/launch-forfeit")');
    expect(instrumentation).toContain("startLaunchForfeitClock();");
  });
});
