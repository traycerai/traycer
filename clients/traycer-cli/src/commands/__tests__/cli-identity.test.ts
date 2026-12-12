import { describe, expect, it } from "vitest";
import { CLI_CLIENT_IDENTITY } from "../../cli-version";
import { cliIdentityCommand } from "../cli-identity";
import { makeCtx } from "./command-test-helpers";

describe("traycer cli identity", () => {
  it("returns the epoch-5 identity the CLI declares on its connections", async () => {
    const result = await cliIdentityCommand(makeCtx());
    expect(result).toMatchObject({
      exitCode: 0,
      data: {
        kind: "cli",
        compatibilityEpoch: 5,
        appVersion: CLI_CLIENT_IDENTITY.appVersion,
      },
    });
  });
});
