import { describe, expect, it } from "vitest";
import type { ProviderId } from "@traycer/protocol/host/provider-schemas";
import {
  antigravityCliCustomPathHeldReason,
  isBelowAntigravityCliMinVersion,
  providerCustomCliPathHeldReason,
  providerSupportsCustomCliPath,
} from "@/components/settings/panels/provider-cli-path-support";

describe("providerSupportsCustomCliPath", () => {
  const SUPPORTED_PROVIDERS: readonly ProviderId[] = [
    "antigravity",
    "codex",
    "claude-code",
    "opencode",
  ];
  for (const providerId of SUPPORTED_PROVIDERS) {
    it(`is true for ${providerId}`, () => {
      expect(providerSupportsCustomCliPath(providerId)).toBe(true);
    });
  }
});

describe("providerCustomCliPathHeldReason", () => {
  const SUPPORTED_PROVIDERS: readonly ProviderId[] = [
    "antigravity",
    "codex",
    "claude-code",
    "opencode",
  ];
  for (const providerId of SUPPORTED_PROVIDERS) {
    it(`is null for ${providerId} - the static provider check never holds`, () => {
      expect(providerCustomCliPathHeldReason(providerId)).toBeNull();
    });
  }
});

describe("antigravityCliCustomPathHeldReason", () => {
  it("returns the legacy agy_acp_server refusal when the host does not meet the CLI picker floors", () => {
    const reason = antigravityCliCustomPathHeldReason({
      hostSupportsCliPicker: false,
      isServerPackTable: false,
    });
    expect(reason).toBe(
      "Antigravity runs only its own ACP server (`agy_acp_server`), not the `agy` CLI, so a custom CLI path isn't supported.",
    );
    expect(reason).not.toMatch(/download/iu);
  });

  it("returns the team-computer refusal when the host serves the legacy server pack table", () => {
    expect(
      antigravityCliCustomPathHeldReason({
        hostSupportsCliPicker: true,
        isServerPackTable: true,
      }),
    ).toBe("Custom CLI paths aren't available on a team computer.");
  });

  it("returns null on an active personal CLI host", () => {
    expect(
      antigravityCliCustomPathHeldReason({
        hostSupportsCliPicker: true,
        isServerPackTable: false,
      }),
    ).toBeNull();
  });
});

describe("isBelowAntigravityCliMinVersion", () => {
  it.each([
    ["1.5.31", true],
    ["1.6.1", true],
    ["1.6.2-beta.1", true],
    ["1.6.2", false],
    ["1.6.2+build.1", false],
    ["1.7.0", false],
    [null, false],
    ["invalid", false],
  ] as const)("%s -> %s", (version, below) => {
    expect(isBelowAntigravityCliMinVersion(version)).toBe(below);
  });
});
