import { describe, expect, it } from "vitest";
import { hostRpcRegistry } from "@traycer/protocol/host/index";
import { prepareRequestPayload } from "../ws-rpc-client";
import { HostRpcError } from "@traycer/protocol/host-transport/remote/rpc-types";

const PORTABLE = {
  content: { type: "doc", content: [{ type: "paragraph" }] },
  selection: { from: 1, to: 1 },
  runSettings: {
    harnessId: "claude",
    model: "claude-sonnet-4",
    permissionMode: "supervised",
    reasoningEffort: null,
    serviceTier: null,
    agentMode: "regular",
    profileId: null,
  },
  composerMode: "chat",
  blobHashes: [],
  closed: false,
};

function write(opening: object | null) {
  return {
    draft: {
      draftId: "chat-draft:chat-1",
      kind: "chat-composer",
      target: { epicId: "epic-1", chatId: "chat-1", blockId: null },
      revision: 0,
      lastTouchedAt: 1_753_000_000_000,
      workspace: null,
      supersedes: null,
      portable: PORTABLE,
      opening,
    },
  };
}

function prepare(params: object) {
  return prepareRequestPayload(
    hostRpcRegistry["drafts.upsert"],
    { major: 2, minor: 1 },
    { major: 2, minor: 0 },
    params,
    "req-1",
    "drafts.upsert",
  );
}

describe("ws-rpc-client prepareRequestPayload and an opening write", () => {
  it("refuses a write carrying an opening before the same-major strip", () => {
    let thrown: unknown = null;
    try {
      prepare(
        write({
          messageId: "m",
          clientActionId: "a",
          thread: null,
          fork: null,
        }),
      );
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(HostRpcError);
    if (thrown instanceof HostRpcError) {
      expect(thrown.code).toBe("DOWNGRADE_UNSUPPORTED");
    }
  });

  it("lets a write with no opening through to the 2.0 host", () => {
    expect(prepare(write(null)).onWireVersion).toEqual({ major: 2, minor: 0 });
  });
});
