import { describe, expect, it, vi } from "vitest";

// The build constant decides the keyless case; each case sets it explicitly.
const floor = vi.hoisted(() => ({ value: true }));
vi.mock(
  "@traycer/protocol/host/minimum-host-version",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@traycer/protocol/host/minimum-host-version")
      >();
    return {
      ...actual,
      get APP_BUILD_PQ_FLOOR(): boolean {
        return floor.value;
      },
    };
  },
);
import type { HostDirectoryEntry } from "../host-directory";
import type { RemoteHostDirectoryEntry } from "../remote-fetcher";
import { localEntry, remoteEntry } from "./routing-entry-fixtures";
import {
  hostDirectoryEntryNeedsUpdate,
  hostVersionNeedsUpdate,
} from "../minimum-host-version";

// Each case passes its own floor, so the exported sentinel cannot decide them.

const FLOOR = "2.0.0";

function localAt(version: string): HostDirectoryEntry {
  return { ...localEntry, version };
}

function remoteAt(
  appVersion: string | null,
  version: string,
): RemoteHostDirectoryEntry {
  const base = remoteEntry("host-remote", null);
  return {
    ...base,
    version,
    pqPublicKey: "pq-k",
    remoteStatus: { ...base.remoteStatus, appVersion },
  };
}

describe("hostVersionNeedsUpdate", () => {
  it("asks for an update when the host is below the caller's floor", () => {
    expect(hostVersionNeedsUpdate("1.5.4", FLOOR)).toBe(true);
  });

  it("admits a host equal to or newer than the caller's floor", () => {
    expect(hostVersionNeedsUpdate("2.0.0", FLOOR)).toBe(false);
    expect(hostVersionNeedsUpdate("2.1.0", FLOOR)).toBe(false);
    expect(hostVersionNeedsUpdate("2.0.0-rc.1", FLOOR)).toBe(false);
  });

  it("compares release lines and ignores local or non-release stamps", () => {
    expect(hostVersionNeedsUpdate("1.5.5-staging.355.g1b9637f", FLOOR)).toBe(
      true,
    );
    for (const version of [
      "0.0.0-local",
      "0.0.0-dev",
      "0.0.0",
      "staging.1700000000000.abcdef0",
    ]) {
      expect(hostVersionNeedsUpdate(version, FLOOR)).toBe(false);
    }
  });

  it("admits an unknown host version", () => {
    expect(hostVersionNeedsUpdate(null, FLOOR)).toBe(false);
    expect(hostVersionNeedsUpdate(undefined, FLOOR)).toBe(false);
  });

  it("admits every host when the caller passes the initial floor", () => {
    expect(hostVersionNeedsUpdate("1.5.4", "0.0.0")).toBe(false);
  });
});

describe("hostDirectoryEntryNeedsUpdate", () => {
  it("reads a remote row's app version, not the entry version", () => {
    expect(
      hostDirectoryEntryNeedsUpdate(remoteAt("1.5.4", "9.9.9"), FLOOR),
    ).toBe(true);
    expect(
      hostDirectoryEntryNeedsUpdate(remoteAt("2.0.0", "1.0.0"), FLOOR),
    ).toBe(false);
    expect(hostDirectoryEntryNeedsUpdate(remoteAt(null, "1.0.0"), FLOOR)).toBe(
      false,
    );
  });

  it("reads a local row's own version", () => {
    expect(hostDirectoryEntryNeedsUpdate(localAt("1.5.4"), FLOOR)).toBe(true);
    expect(hostDirectoryEntryNeedsUpdate(localAt("2.0.0"), FLOOR)).toBe(false);
  });
});

describe("hostDirectoryEntryNeedsUpdate and the post-quantum key floor", () => {
  const keyless = (appVersion: string | null): RemoteHostDirectoryEntry => ({
    ...remoteAt(appVersion, "2.0.0"),
    pqPublicKey: null,
  });

  it("with the floor on, asks a remote computer with no key to update, whatever its version", () => {
    floor.value = true;
    expect(hostDirectoryEntryNeedsUpdate(keyless("2.0.0"), FLOOR)).toBe(true);
    expect(hostDirectoryEntryNeedsUpdate(keyless(null), FLOOR)).toBe(true);
    expect(hostDirectoryEntryNeedsUpdate(keyless("9.9.9"), "0.0.0")).toBe(true);
  });

  it("with the floor on, admits a remote computer that has a key unless it is below the version floor", () => {
    floor.value = true;
    expect(
      hostDirectoryEntryNeedsUpdate(remoteAt("2.0.0", "2.0.0"), FLOOR),
    ).toBe(false);
    expect(
      hostDirectoryEntryNeedsUpdate(remoteAt("1.5.4", "2.0.0"), FLOOR),
    ).toBe(true);
  });

  it("with the floor on, never asks a local computer for a key", () => {
    floor.value = true;
    expect(hostDirectoryEntryNeedsUpdate(localAt("2.0.0"), FLOOR)).toBe(false);
  });

  it("with the floor off, a remote computer with no key is judged by its version alone, as before", () => {
    floor.value = false;
    expect(hostDirectoryEntryNeedsUpdate(keyless("2.0.0"), FLOOR)).toBe(false);
    expect(hostDirectoryEntryNeedsUpdate(keyless(null), FLOOR)).toBe(false);
    expect(hostDirectoryEntryNeedsUpdate(keyless("1.5.4"), FLOOR)).toBe(true);
  });
});
