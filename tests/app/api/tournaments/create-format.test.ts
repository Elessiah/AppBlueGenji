import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";

jest.mock("@/lib/server/auth");
jest.mock("@/lib/server/tournaments-service");

import { POST } from "@/app/api/tournaments/route";
import { getCurrentUser } from "@/lib/server/auth";
import * as service from "@/lib/server/tournaments-service";
import { authUser } from "../../../helpers/auth-user";

const referee = authUser({ id: 1, isAdmin: true });

function jsonReq(body: unknown) {
  return new Request("http://localhost/api/tournaments", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

const base = {
  name: "Tournoi OW",
  game: "OW",
  maxTeams: 16,
  startVisibilityAt: new Date().toISOString(),
  registrationOpenAt: new Date().toISOString(),
  registrationCloseAt: new Date().toISOString(),
  startAt: new Date().toISOString(),
};

describe("POST /api/tournaments — format", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.mocked(getCurrentUser).mockResolvedValue(referee);
    jest.mocked(service.createTournament).mockResolvedValue(42);
  });
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it("crée un tournoi simple", async () => {
    const res = await POST(jsonReq({ ...base, format: "SINGLE" }));
    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({ id: 42 });
    expect(service.createTournament).toHaveBeenCalledWith(1, expect.objectContaining({ format: "SINGLE" }));
  });

  // `SURVIVAL` : format retiré du site, refusé même avec ses anciens réglages.
  it.each<[string, Record<string, unknown>]>([
    ["inconnu", { format: "BATTLE_ROYALE" }],
    ["retiré (SURVIVAL)", { format: "SURVIVAL" }],
    ["retiré (SURVIVAL), avec ses anciens réglages", { format: "SURVIVAL", survivalRoundsPerCut: 3 }],
    ["absent", {}],
  ])("refuse un format %s", async (_label, fields) => {
    const res = await POST(jsonReq({ ...base, ...fields }));
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "INVALID_FORMAT" });
    expect(service.createTournament).not.toHaveBeenCalled();
  });

  it("Tournoi annuel : transmet la sortie anticipée, refuse une valeur qui n'est pas un booléen", async () => {
    const ok = await POST(jsonReq({ ...base, format: "BG_SURVIE", enduranceMaxRounds: 5, enduranceEarlyExit: true }));
    expect(ok.status).toBe(201);
    expect(service.createTournament).toHaveBeenCalledWith(
      1,
      expect.objectContaining({ format: "BG_SURVIE", enduranceEarlyExit: true }),
    );

    jest.mocked(service.createTournament).mockClear();
    const bad = await POST(jsonReq({ ...base, format: "BG_SURVIE", enduranceEarlyExit: "true" }));
    expect(bad.status).toBe(400);
    expect(await bad.json()).toEqual({ error: "INVALID_ENDURANCE_EARLY_EXIT" });
    expect(service.createTournament).not.toHaveBeenCalled();
  });
});
