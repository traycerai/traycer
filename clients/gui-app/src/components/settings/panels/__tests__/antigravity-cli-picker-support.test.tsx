import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import type { SchemaVersion } from "@traycer/protocol/framework/index";
import { ANTIGRAVITY_CLI_PICKER_REQUIRED_HOST_VERSIONS } from "@traycer/protocol/host/registry";
import { useAntigravityCliPickerSupport } from "@/components/settings/panels/provider-cli-path-support";
import {
  ANTIGRAVITY_CLI_PICKER_FLOOR_LINES,
  ANTIGRAVITY_CLI_PICKER_RELEASE_LINES,
} from "@/components/settings/panels/__tests__/antigravity-cli-picker-test-support";

const HOST = "host-agy-picker";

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
    negotiate(ANTIGRAVITY_CLI_PICKER_RELEASE_LINES);

    expect(pickerSupport(HOST)).toBe(false);
  });

  it("is on for a host at every new-line floor", () => {
    negotiate(ANTIGRAVITY_CLI_PICKER_FLOOR_LINES);

    expect(pickerSupport(HOST)).toBe(true);
  });

  it.each(ANTIGRAVITY_CLI_PICKER_REQUIRED_HOST_VERSIONS.map((r) => r.method))(
    "is off when only %s stays at its old line",
    (method) => {
      negotiate({
        ...ANTIGRAVITY_CLI_PICKER_FLOOR_LINES,
        [method]: ANTIGRAVITY_CLI_PICKER_RELEASE_LINES[method],
      });

      expect(pickerSupport(HOST)).toBe(false);
    },
  );

  it("is off before a handshake and for no host", () => {
    expect(pickerSupport(HOST)).toBe(false);
    negotiate(ANTIGRAVITY_CLI_PICKER_FLOOR_LINES);
    expect(pickerSupport(null)).toBe(false);
  });

  it("follows a host upgraded in place without a remount", () => {
    negotiate(ANTIGRAVITY_CLI_PICKER_RELEASE_LINES);
    const view = renderHook(() => useAntigravityCliPickerSupport(HOST));
    expect(view.result.current).toBe(false);

    act(() => {
      negotiate(ANTIGRAVITY_CLI_PICKER_FLOOR_LINES);
    });

    expect(view.result.current).toBe(true);
  });
});
