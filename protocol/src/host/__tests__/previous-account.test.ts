import { describe, expect, it } from "vitest";
import {
  downgradeRequestAcrossMajors,
  upgradeRequestToVersion,
} from "@traycer/protocol/framework/versioned-rpc";
import { HostRpcError } from "@traycer/protocol/host-transport/remote/rpc-types";
import { readEnvironmentSlotHeld } from "@traycer/protocol/host/previous-account";
import { hostRpcRegistry } from "@traycer/protocol/host/registry";

const VARIABLE = { key: "OPENAI_API_KEY", value: "made-up-value" };
const PROVIDER_VARIABLE = { providerId: "claude-code" as const, ...VARIABLE };
const PROVIDER_KEY = {
  providerId: "claude-code" as const,
  key: "OPENAI_API_KEY",
};

describe("`replace` on a variable write", () => {
  it("is false for a caller that predates it, on all four writes", () => {
    expect(
      upgradeRequestToVersion(
        hostRpcRegistry["config.env.set"],
        { major: 1, minor: 1 },
        { major: 1, minor: 2 },
        { ...VARIABLE, executableWriteGrant: null },
      ),
    ).toEqual({ ...VARIABLE, executableWriteGrant: null, replace: false });
    expect(
      upgradeRequestToVersion(
        hostRpcRegistry["config.env.delete"],
        { major: 1, minor: 0 },
        { major: 1, minor: 1 },
        { key: "OPENAI_API_KEY" },
      ),
    ).toEqual({ key: "OPENAI_API_KEY", replace: false });
    expect(
      upgradeRequestToVersion(
        hostRpcRegistry["providers.setEnvOverride"],
        { major: 2, minor: 2 },
        { major: 2, minor: 3 },
        { ...PROVIDER_VARIABLE, executableWriteGrant: null },
      ),
    ).toEqual({
      ...PROVIDER_VARIABLE,
      executableWriteGrant: null,
      replace: false,
    });
    expect(
      upgradeRequestToVersion(
        hostRpcRegistry["providers.deleteEnvOverride"],
        { major: 2, minor: 1 },
        { major: 2, minor: 2 },
        PROVIDER_KEY,
      ),
    ).toEqual({ ...PROVIDER_KEY, replace: false });
  });

  it("is dropped on the way to the strict 1.0 provider writes", () => {
    expect(
      downgradeRequestAcrossMajors(
        hostRpcRegistry["providers.setEnvOverride"],
        2,
        1,
        { ...PROVIDER_VARIABLE, executableWriteGrant: null, replace: true },
      ),
    ).toEqual({ ok: true, value: PROVIDER_VARIABLE });
    expect(
      downgradeRequestAcrossMajors(
        hostRpcRegistry["providers.deleteEnvOverride"],
        2,
        1,
        { ...PROVIDER_KEY, replace: true },
      ),
    ).toEqual({ ok: true, value: PROVIDER_KEY });
  });
});

describe("readEnvironmentSlotHeld", () => {
  function refusal(code: string, secret: string | undefined): HostRpcError {
    return HostRpcError.fromWireEnvelope(
      { code, message: "refused", secret },
      "req-1",
      "config.env.set",
    );
  }

  it("reads the secret's name off a held refusal, and null where the host names none", () => {
    expect(
      readEnvironmentSlotHeld(refusal("ENVIRONMENT_SLOT_HELD", "DB_SECRET")),
    ).toEqual({ secret: "DB_SECRET" });
    expect(
      readEnvironmentSlotHeld(refusal("ENVIRONMENT_SLOT_HELD", undefined)),
    ).toEqual({ secret: null });
  });

  it("reads nothing off any other code, even one sent with a secret", () => {
    expect(
      readEnvironmentSlotHeld(refusal("ENVIRONMENT_WRITE_STALE", "DB_SECRET")),
    ).toBeNull();
    expect(
      readEnvironmentSlotHeld(refusal("RPC_ERROR", "DB_SECRET")),
    ).toBeNull();
  });
});
