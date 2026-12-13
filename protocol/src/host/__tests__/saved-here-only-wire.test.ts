import { describe, expect, it } from "vitest";
import { validateVersionedRpcRegistry } from "@traycer/protocol/framework/index";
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

describe("saved-here-only setting RPC minors", () => {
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

  it("keeps the shared outcome unchanged and validates only the additive registry line", () => {
    expect(environmentWriteOutcomeSchema.safeParse(LOCAL_OUTCOME).success).toBe(
      false,
    );
    expect(environmentLocalWriteOutcomeSchema.parse(LOCAL_OUTCOME)).toEqual(
      LOCAL_OUTCOME,
    );

    const affected = {
      "environment.setup.put": hostRpcRegistry["environment.setup.put"],
    };
    expect(() => validateVersionedRpcRegistry(affected)).not.toThrow();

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
