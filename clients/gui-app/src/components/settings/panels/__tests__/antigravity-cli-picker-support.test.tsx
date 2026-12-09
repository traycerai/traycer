import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import type { SchemaVersion } from "@traycer/protocol/framework/index";
import { ANTIGRAVITY_CLI_PICKER_REQUIRED_HOST_VERSIONS } from "@traycer/protocol/host/registry";
import { useAntigravityCliPickerSupport } from "@/components/settings/panels/provider-cli-path-support";

const HOST = "host-agy-picker";

/** The release host 1.5.5: every picker method negotiated below its floor. */
const OLD_LINES: Readonly<Record<string, SchemaVersion>> = {
  "providers.list": { major: 10, minor: 7 },
  "providers.setSelection": { major: 2, minor: 3 },
  "providers.addCustomPath": { major: 2, minor: 1 },
  "providers.removeCustomPath": { major: 2, minor: 1 },
  "providers.ensurePack": { major: 1, minor: 0 },
};

const NEW_LINES: Readonly<Record<string, SchemaVersion>> = Object.fromEntries(
  ANTIGRAVITY_CLI_PICKER_REQUIRED_HOST_VERSIONS.map((req) => [
    req.method,
    req.version,
  ]),
);

function negotiate(versions: Readonly<Record<string, SchemaVersion>>): void {
  recordNegotiatedHostManifest(HOST, { ...versions });
}

function pickerSupport(hostId: string | null): boolean {
  return renderHook(() => useAntigravityCliPickerSupport(hostId)).result
    .current;
}

afterEach(() => {
  cleanup();
  resetNegotiatedManifests();
});

describe("useAntigravityCliPickerSupport", () => {
  it("is off for a host at the old lines", () => {
    negotiate(OLD_LINES);

    expect(pickerSupport(HOST)).toBe(false);
  });

  it("is on for a host at every new-line floor", () => {
    negotiate(NEW_LINES);

    expect(pickerSupport(HOST)).toBe(true);
  });

  it.each(ANTIGRAVITY_CLI_PICKER_REQUIRED_HOST_VERSIONS.map((r) => r.method))(
    "is off when only %s stays at its old line",
    (method) => {
      negotiate({ ...NEW_LINES, [method]: OLD_LINES[method] });

      expect(pickerSupport(HOST)).toBe(false);
    },
  );

  it("is off before a handshake and for no host", () => {
    expect(pickerSupport(HOST)).toBe(false);
    negotiate(NEW_LINES);
    expect(pickerSupport(null)).toBe(false);
  });

  it("follows a host upgraded in place without a remount", () => {
    negotiate(OLD_LINES);
    const view = renderHook(() => useAntigravityCliPickerSupport(HOST));
    expect(view.result.current).toBe(false);

    act(() => {
      negotiate(NEW_LINES);
    });

    expect(view.result.current).toBe(true);
  });
});
