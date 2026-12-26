import { describe, expect, it } from "vitest";
import type { EpicArtifactRef } from "@/stores/epics/canvas/types";
import { surfaceOwnerFor } from "@/components/epic-canvas/surface-host/surface-owner";

const CHAT_REF: EpicArtifactRef = {
  id: "chat-1",
  instanceId: "instance-1",
  type: "chat",
  name: "Chat",
  hostId: "host-1",
};

const SPEC_REF: EpicArtifactRef = {
  ...CHAT_REF,
  id: "spec-1",
  instanceId: "instance-2",
  type: "spec",
};

describe("surfaceOwnerFor", () => {
  it("hosts a live chat", () => {
    expect(surfaceOwnerFor({ node: CHAT_REF, isRemoteDeleted: false })).toBe(
      "hosted",
    );
  });

  it("keeps a remote-deleted chat inline", () => {
    expect(surfaceOwnerFor({ node: CHAT_REF, isRemoteDeleted: true })).toBe(
      "inline",
    );
  });

  it("keeps a non-chat node inline", () => {
    expect(surfaceOwnerFor({ node: SPEC_REF, isRemoteDeleted: false })).toBe(
      "inline",
    );
  });
});
