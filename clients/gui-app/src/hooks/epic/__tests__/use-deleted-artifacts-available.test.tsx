import { renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { useDeletedArtifactKindSupport } from "../use-deleted-artifact-kind-support";
import { useDeletedArtifactsAvailable } from "../use-deleted-artifacts-available";

/*
 * The hooks read the host's real negotiated manifest; nothing here mocks the capability lookup.
 */
const HOST = "host-a";
const V2 = { major: 2, minor: 0 };
const V1 = { major: 1, minor: 0 };

function negotiate(manifest: Record<string, { major: number; minor: number }>) {
  recordNegotiatedHostManifest(HOST, manifest);
}

afterEach(() => {
  resetNegotiatedManifests();
});

describe("useDeletedArtifactsAvailable on a negotiated manifest", () => {
  it("is available with list, read and revive at 2.0 and no getBlob", () => {
    negotiate({
      "epic.deletedArtifacts.list": V2,
      "epic.deletedArtifacts.read": V2,
      "epic.deletedArtifacts.revive": V2,
    });

    const { result } = renderHook(() => useDeletedArtifactsAvailable(HOST));

    expect(result.current).toBe(true);
  });

  it.each([
    "epic.deletedArtifacts.list",
    "epic.deletedArtifacts.read",
    "epic.deletedArtifacts.revive",
  ])("is not available without %s", (missing) => {
    negotiate(
      Object.fromEntries(
        [
          "epic.deletedArtifacts.list",
          "epic.deletedArtifacts.read",
          "epic.deletedArtifacts.revive",
        ]
          .filter((method) => method !== missing)
          .map((method) => [method, V2]),
      ),
    );

    const { result } = renderHook(() => useDeletedArtifactsAvailable(HOST));

    expect(result.current).toBe(false);
  });

  it("is not available before any handshake, or with no host", () => {
    expect(
      renderHook(() => useDeletedArtifactsAvailable(HOST)).result.current,
    ).toBe(false);
    negotiate({
      "epic.deletedArtifacts.list": V2,
      "epic.deletedArtifacts.read": V2,
      "epic.deletedArtifacts.revive": V2,
    });
    expect(
      renderHook(() => useDeletedArtifactsAvailable(null)).result.current,
    ).toBe(false);
  });

  it("is not available from a host that advertises list and revive at 1.x, even with getBlob", () => {
    negotiate({
      "epic.deletedArtifacts.list": V1,
      "epic.deletedArtifacts.revive": V1,
      "epic.artifactVersions.getBlob": V1,
    });

    expect(
      renderHook(() => useDeletedArtifactsAvailable(HOST)).result.current,
    ).toBe(false);
  });

  it.each([
    "epic.deletedArtifacts.list",
    "epic.deletedArtifacts.read",
    "epic.deletedArtifacts.revive",
  ])("needs %s itself at major 2", (method) => {
    negotiate({
      "epic.deletedArtifacts.list": V2,
      "epic.deletedArtifacts.read": V2,
      "epic.deletedArtifacts.revive": V2,
      "epic.artifactVersions.getBlob": V1,
      [method]: V1,
    });

    expect(
      renderHook(() => useDeletedArtifactsAvailable(HOST)).result.current,
    ).toBe(false);
  });
});

describe("useDeletedArtifactKindSupport on a negotiated manifest", () => {
  it("names HTML, canvas and file kinds on a 2.0 list, with the read it serves", () => {
    negotiate({
      "epic.deletedArtifacts.list": V2,
      "epic.deletedArtifacts.read": V2,
      "epic.deletedArtifacts.revive": V2,
    });

    expect(
      renderHook(() => useDeletedArtifactKindSupport(HOST)).result.current,
    ).toEqual({ namesKinds: true, listMinor: null, readsContent: true });
  });

  it("names no kinds before a handshake", () => {
    expect(
      renderHook(() => useDeletedArtifactKindSupport(HOST)).result.current,
    ).toEqual({ namesKinds: false, listMinor: null, readsContent: false });
  });
});
