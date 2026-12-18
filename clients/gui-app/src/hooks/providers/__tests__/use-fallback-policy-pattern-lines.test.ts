import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, renderHook } from "@testing-library/react";
import { providersFallbackPolicyPreviewTierGroupsV11 } from "@traycer/protocol/host/fallback-policy";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";

const hostIdMock = vi.hoisted((): { value: string | null } => ({
  value: "host-a",
}));

vi.mock("@/hooks/host/use-addressable-host-id", () => ({
  useAddressableHostId: () => hostIdMock.value,
}));

import { useFallbackPolicyPatternLines } from "@/hooks/providers/use-fallback-policy-pattern-lines";

const HOST_ID = "host-a";
const PREVIEW_METHOD = providersFallbackPolicyPreviewTierGroupsV11.method;

function renderLines() {
  return renderHook(() => useFallbackPolicyPatternLines());
}

beforeEach(() => {
  hostIdMock.value = HOST_ID;
});

afterEach(() => {
  cleanup();
  resetNegotiatedManifests();
});

describe("useFallbackPolicyPatternLines", () => {
  it("reads blankPreviewRows:false when previewTierGroups negotiated at 1.0", () => {
    recordNegotiatedHostManifest(HOST_ID, {
      [PREVIEW_METHOD]: { major: 1, minor: 0 },
    });
    const { result } = renderLines();
    expect(result.current).toEqual({ blankPreviewRows: false });
  });

  it("reads blankPreviewRows:true when previewTierGroups negotiated at exactly 1.1", () => {
    recordNegotiatedHostManifest(HOST_ID, {
      [PREVIEW_METHOD]: { major: 1, minor: 1 },
    });
    const { result } = renderLines();
    expect(result.current).toEqual({ blankPreviewRows: true });
  });

  it("reads blankPreviewRows:true when previewTierGroups negotiated at 1.2", () => {
    recordNegotiatedHostManifest(HOST_ID, {
      [PREVIEW_METHOD]: { major: 1, minor: 2 },
    });
    const { result } = renderLines();
    expect(result.current).toEqual({ blankPreviewRows: true });
  });

  it("reads blankPreviewRows:true when previewTierGroups negotiated at 2.0 (the 1.1 line over a wider harness id set)", () => {
    recordNegotiatedHostManifest(HOST_ID, {
      [PREVIEW_METHOD]: { major: 2, minor: 0 },
    });
    const { result } = renderLines();
    expect(result.current).toEqual({ blankPreviewRows: true });
  });

  it("reads blankPreviewRows:false when previewTierGroups negotiated at 3.0", () => {
    recordNegotiatedHostManifest(HOST_ID, {
      [PREVIEW_METHOD]: { major: 3, minor: 0 },
    });
    const { result } = renderLines();
    expect(result.current).toEqual({ blankPreviewRows: false });
  });

  it("reads blankPreviewRows:false at major 3 even with a minor that would reach 1.1 if the major check were dropped", () => {
    recordNegotiatedHostManifest(HOST_ID, {
      [PREVIEW_METHOD]: { major: 3, minor: 5 },
    });
    const { result } = renderLines();
    expect(result.current).toEqual({ blankPreviewRows: false });
  });

  it("reads blankPreviewRows:false when no handshake has been recorded for the host", () => {
    const { result } = renderLines();
    expect(result.current).toEqual({ blankPreviewRows: false });
  });

  it("reads blankPreviewRows:false when useAddressableHostId answers null, even with another host negotiated", () => {
    recordNegotiatedHostManifest(HOST_ID, {
      [PREVIEW_METHOD]: { major: 1, minor: 1 },
    });
    hostIdMock.value = null;
    const { result } = renderLines();
    expect(result.current).toEqual({ blankPreviewRows: false });
  });
});
