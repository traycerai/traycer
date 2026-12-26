import { describe, expect, it } from "vitest";
import { hostRpcRegistry } from "@traycer/protocol/host/registry";
import {
  agentGuiListHarnessesUpgradeV101ToV102,
  agentGuiListHarnessesV101,
  agentGuiListHarnessesV102,
} from "@traycer/protocol/host/agent/gui/contracts";
import {
  listGuiHarnessesResponseSchema,
  listGuiHarnessesResponseSchemaV101,
} from "@traycer/protocol/host/agent/gui/unary-schemas";

/**
 * `agent.gui.listHarnesses@10.2`: the row's `canJudge`. A new KEY, stripped by
 * the frozen 10.1 re-parse; absent means the harness can judge.
 */

const BASE_ROW = {
  id: "hermes",
  label: "Hermes",
  enabled: true,
  available: true,
  error: null,
  unavailableReason: null,
  modes: ["gui"],
  requiresApiKey: false,
  supportedPermissionModes: ["auto"],
  nativeAutoJudge: false,
  judgeDefaultModel: null,
  availabilityPending: false,
  authStatus: "authenticated",
  sandboxCredentialMode: null,
  sandboxCredentialNote: null,
};

describe("agent.gui.listHarnesses@10.2 registry binding", () => {
  it("declares 10.2 as the head on the live schema, with the frozen 10.1 below it", () => {
    expect(agentGuiListHarnessesV102.schemaVersion).toEqual({
      major: 10,
      minor: 2,
    });
    const head = hostRpcRegistry["agent.gui.listHarnesses"][10];
    expect(head.latestMinor).toBe(2);
    expect(head.versions[2].contract).toBe(agentGuiListHarnessesV102);
    expect(head.versions[2].contract.responseSchema).toBe(
      listGuiHarnessesResponseSchema,
    );
    expect(head.versions[1].contract).toBe(agentGuiListHarnessesV101);
    expect(head.versions[1].contract.responseSchema).toBe(
      listGuiHarnessesResponseSchemaV101,
    );
    expect(
      Object.hasOwn(head.versions[2], "responseGrowthProjectionGated"),
    ).toBe(false);
  });
});

describe("agent.gui.listHarnesses canJudge across the minors", () => {
  it("keeps canJudge: false on 10.2", () => {
    const parsed = agentGuiListHarnessesV102.responseSchema.parse({
      harnesses: [{ ...BASE_ROW, canJudge: false }],
    });
    expect(parsed.harnesses[0]?.canJudge).toBe(false);
  });

  it("strips canJudge for a 10.1 peer and keeps the rest of the row", () => {
    const v102 = agentGuiListHarnessesV102.responseSchema.parse({
      harnesses: [{ ...BASE_ROW, canJudge: false }],
    });

    const v101 = agentGuiListHarnessesV101.responseSchema.parse(v102);

    expect(v101.harnesses).toEqual([BASE_ROW]);
  });

  it("upgrades a 10.1 answer with canJudge absent", () => {
    const v101 = agentGuiListHarnessesV101.responseSchema.parse({
      harnesses: [BASE_ROW],
    });

    const upgraded =
      agentGuiListHarnessesUpgradeV101ToV102.upgradeResponse(v101);

    const row =
      agentGuiListHarnessesV102.responseSchema.parse(upgraded).harnesses[0];
    expect(row).toEqual(BASE_ROW);
    expect(Object.hasOwn(row ?? {}, "canJudge")).toBe(false);
    expect(Object.hasOwn(upgraded.harnesses[0] ?? {}, "canJudge")).toBe(false);
  });
});
