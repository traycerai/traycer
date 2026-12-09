import { describe, expect, it } from "vitest";
import { validateVersionedRpcRegistry } from "@traycer/protocol/framework/index";
import {
  configAgentMemoriesSetUpgradeV10ToV11,
  configAgentMemoriesSetV10,
  configAgentMemoriesSetV11,
} from "../config/contracts";
import {
  environmentSetupPutUpgradeV10ToV11,
  environmentSetupPutV10,
  environmentSetupPutV11,
} from "../environment-contracts";
import {
  environmentLocalWriteOutcomeSchema,
  environmentWriteOutcomeSchema,
} from "../environment-schemas";
import { hostRpcRegistry } from "../registry";

const BOUND_OUTCOME = { outcome: "pending", uploadId: "upload-1" } as const;
const LOCAL_OUTCOME = { outcome: "local_only" } as const;
const LOCAL_MEMORY_OUTCOME = { state: "local_only", enabled: true } as const;

describe("saved-here-only setting RPC minors", () => {
  it("adds only the local memory response arm at @1.1 and keeps @1.0 frozen", () => {
    const request = { enabled: true };
    expect(configAgentMemoriesSetV10.requestSchema.parse(request)).toEqual(
      request,
    );
    expect(
      configAgentMemoriesSetUpgradeV10ToV11.upgradeRequest(request),
    ).toEqual(request);

    const bound = {
      enabled: true,
      state: "queued",
      revision: null,
      environmentId: "environment-a",
      uploadId: "upload-1",
    } as const;
    expect(configAgentMemoriesSetV10.responseSchema.parse(bound)).toEqual(
      bound,
    );
    expect(configAgentMemoriesSetV11.responseSchema.parse(bound)).toEqual(
      bound,
    );
    expect(
      configAgentMemoriesSetV10.responseSchema.safeParse(LOCAL_MEMORY_OUTCOME)
        .success,
    ).toBe(false);
    expect(
      configAgentMemoriesSetV11.responseSchema.parse(LOCAL_MEMORY_OUTCOME),
    ).toEqual(LOCAL_MEMORY_OUTCOME);
    expect(
      configAgentMemoriesSetUpgradeV10ToV11.upgradeResponse(bound),
    ).toEqual(bound);
  });

  it("adds the local outcome to setup put while preserving its @1.0 request and response", () => {
    const request = {
      os: "macos",
      text: "echo setup",
      expectedRevision: null,
      executableWriteGrant: null,
    } as const;
    expect(environmentSetupPutV10.requestSchema.parse(request)).toEqual(
      request,
    );
    expect(environmentSetupPutUpgradeV10ToV11.upgradeRequest(request)).toEqual(
      request,
    );
    expect(environmentSetupPutV10.responseSchema.parse(BOUND_OUTCOME)).toEqual(
      BOUND_OUTCOME,
    );
    expect(environmentSetupPutV11.responseSchema.parse(BOUND_OUTCOME)).toEqual(
      BOUND_OUTCOME,
    );
    expect(
      environmentSetupPutV10.responseSchema.safeParse(LOCAL_OUTCOME).success,
    ).toBe(false);
    expect(environmentSetupPutV11.responseSchema.parse(LOCAL_OUTCOME)).toEqual(
      LOCAL_OUTCOME,
    );
    expect(
      environmentSetupPutUpgradeV10ToV11.upgradeResponse(BOUND_OUTCOME),
    ).toEqual(BOUND_OUTCOME);
  });

  it("keeps the shared outcome unchanged and validates only the two additive registry lines", () => {
    expect(environmentWriteOutcomeSchema.safeParse(LOCAL_OUTCOME).success).toBe(
      false,
    );
    expect(environmentLocalWriteOutcomeSchema.parse(LOCAL_OUTCOME)).toEqual(
      LOCAL_OUTCOME,
    );

    const affected = {
      "config.agentMemories.set": hostRpcRegistry["config.agentMemories.set"],
      "environment.setup.put": hostRpcRegistry["environment.setup.put"],
    };
    expect(() => validateVersionedRpcRegistry(affected)).not.toThrow();

    expect(affected["config.agentMemories.set"][1].versions[0].contract).toBe(
      configAgentMemoriesSetV10,
    );
    expect(affected["config.agentMemories.set"][1].versions[1].contract).toBe(
      configAgentMemoriesSetV11,
    );
    expect(
      affected["config.agentMemories.set"][1].versions[1]
        .upgradeFromPreviousVersion,
    ).toBe(configAgentMemoriesSetUpgradeV10ToV11);

    const method = "environment.setup.put";
    expect(affected[method][1].versions[0].contract).toBe(
      environmentSetupPutV10,
    );
    expect(affected[method][1].versions[1].contract).toBe(
      environmentSetupPutV11,
    );
    expect(affected[method][1].versions[1].upgradeFromPreviousVersion).toBe(
      environmentSetupPutUpgradeV10ToV11,
    );
  });
});
