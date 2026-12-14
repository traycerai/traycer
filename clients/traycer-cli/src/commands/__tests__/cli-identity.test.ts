import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CLI_CLIENT_IDENTITY } from "../../cli-version";
import { config } from "../../config";
import { makeMldsaKey } from "../../registry/__tests__/mldsa-test-helpers";
import { cliIdentityCommand } from "../cli-identity";
import { makeCtx } from "./command-test-helpers";

describe("traycer cli identity", () => {
  let originalMldsaPubkeys: readonly string[];

  beforeEach(() => {
    originalMldsaPubkeys = config.hostTrustedMldsaPubkeys;
  });

  afterEach(() => {
    config.hostTrustedMldsaPubkeys = originalMldsaPubkeys;
  });

  it.each([
    { build: "bakes an", keys: [makeMldsaKey().publicKeyText], required: true },
    { build: "bakes no", keys: [], required: false },
  ])(
    "returns the epoch-5 identity with hostUpdateRequiresMldsa65 $required when the build $build ML-DSA-65 key",
    async ({ keys, required }) => {
      config.hostTrustedMldsaPubkeys = keys;

      expect(await cliIdentityCommand(makeCtx())).toEqual({
        exitCode: 0,
        data: {
          kind: "cli",
          compatibilityEpoch: 5,
          appVersion: CLI_CLIENT_IDENTITY.appVersion,
          hostUpdateRequiresMldsa65: required,
        },
        human:
          "kind: cli\n" +
          "compatibility epoch: 5\n" +
          `version: ${CLI_CLIENT_IDENTITY.appVersion ?? "unknown"}`,
      });
    },
  );
});
