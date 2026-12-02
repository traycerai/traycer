import { describe, expect, it } from "vitest";
import { z } from "zod";
import { upgradeResponseToVersion } from "../../framework/versioned-rpc";
import { hostRpcRegistry } from "../index";
import { environmentSetupAttemptsResponseSchema as releasedResponseSchema } from "./__fixtures__/desktop-v1.5.4-setup-attempt-schema";

const legacyAttempt = {
  attemptId: "attempt-1",
  scriptHash: "sha256:abc123",
  itemRevision: 5,
  trigger: "resume",
  startedAt: 1_700_000_000_000,
  endedAt: 1_700_000_004_100,
  exitStatus: 2,
  stageReached: "install",
  result: "failed",
};

describe("sandbox setup attempt metadata compatibility", () => {
  const method = hostRpcRegistry["environment.setup.attempts"];
  const versions = method[1].versions;

  it("keeps the registered 1.0 response schema identical to the released response", () => {
    expect(z.toJSONSchema(versions[0].contract.responseSchema)).toEqual(
      z.toJSONSchema(releasedResponseSchema),
    );
  });

  it("retains metadata on 1.1 and drops it at the host's 1.0 wire projection", () => {
    const latest = {
      attempts: [
        {
          ...legacyAttempt,
          sandboxSetup: { trigger: "approval", startNumber: 8 },
        },
      ],
    };
    const canonical = versions[1].contract.responseSchema.parse(latest);

    expect(canonical).toEqual(latest);
    expect(versions[0].contract.responseSchema.parse(canonical)).toEqual({
      attempts: [legacyAttempt],
    });
  });

  it("upgrades an older host's 1.0 response without inventing metadata", () => {
    const released = releasedResponseSchema.parse({
      attempts: [legacyAttempt],
    });
    const upgraded = upgradeResponseToVersion(
      method,
      { major: 1, minor: 0 },
      { major: 1, minor: 1 },
      released,
    );
    expect(versions[1].contract.responseSchema.parse(upgraded)).toEqual(
      released,
    );
  });

  it("retains scriptRetired on 1.2 and drops it at the host's 1.1 wire projection", () => {
    const attempts = [
      {
        ...legacyAttempt,
        sandboxSetup: { trigger: "approval", startNumber: 8 },
      },
    ];
    for (const scriptRetired of [true, false]) {
      const latest = { attempts, scriptRetired };
      const canonical = versions[2].contract.responseSchema.parse(latest);

      expect(canonical).toEqual(latest);
      expect(versions[1].contract.responseSchema.parse(canonical)).toEqual({
        attempts,
      });
    }
  });

  it("upgrades an older host's 1.1 response with scriptRetired absent", () => {
    const older = versions[1].contract.responseSchema.parse({ attempts: [] });
    const upgraded = versions[2].contract.responseSchema.parse(
      upgradeResponseToVersion(
        method,
        { major: 1, minor: 1 },
        { major: 1, minor: 2 },
        older,
      ),
    );

    expect(upgraded).toEqual({ attempts: [] });
    expect("scriptRetired" in upgraded).toBe(false);
  });
});
