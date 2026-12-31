import { withDraftTestRequestMethods } from "@/lib/drafts/__tests__/draft-test-request-methods";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useAuthStore } from "@/stores/auth/auth-store";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { DraftDocument, DraftWrite } from "@traycer/protocol/host";
import type { DraftComposerPortable } from "@traycer/protocol/persistence/draft/schemas";
import { chatRunSettingsSchemaPreUltracode } from "@traycer/protocol/persistence/epic/foundation";
import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";

import { listDraftInventory } from "@/lib/drafts/draft-inventory";
import {
  acquireDraftMirrorSession,
  bindNewChatDraftHost,
  resetDraftMirrorCoordinatorForTests,
  unbindNewChatDraftHost,
} from "@/lib/drafts/draft-mirror-coordinator";
import { fakeDraftStreamClient } from "@/lib/drafts/__tests__/draft-mirror-test-stream";
import {
  NEW_CONVERSATION_DRAFTS_KEY,
  applyNewChatHostDocument,
  newChatDraftRememberSynced,
  useNewConversationModalStore,
} from "@/stores/epics/new-conversation-modal-store";

const HOST_ID = "host-new-chat";
const EPIC_ID = "epic-new-chat";

function typed(text: string): JsonContent {
  return {
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "text", text }] }],
  };
}

/** A host row for `draftId` in this epic, as a live apply would deliver it. */
function hostDocument(draftId: string, content: JsonContent): DraftDocument {
  return {
    draftId,
    kind: "new-chat",
    target: { epicId: EPIC_ID, chatId: null, blockId: null },
    revision: 7,
    lastTouchedAt: 99,
    workspace: null,
    ownerHostId: HOST_ID,
    origin: "own",
    adoption: { state: "adopted", hostId: HOST_ID },
    publication: {
      status: "unpublished",
      lastPublishedAt: null,
      publishedRevision: null,
      halted: null,
    },
    supersedes: null,
    portable: {
      content,
      selection: null,
      runSettings: null,
      composerMode: "chat",
      blobHashes: [],
      closed: false,
    },
  };
}

const LIVE_CLAUDE_SETTINGS: ChatRunSettings = {
  harnessId: "claude",
  model: "claude-opus-4-7",
  permissionMode: "supervised",
  reasoningEffort: "high",
  serviceTier: null,
  agentMode: "regular",
  profileId: null,
  ultracode: true,
};

const FROZEN_CLAUDE_SETTINGS = chatRunSettingsSchemaPreUltracode.parse({
  harnessId: "claude",
  model: "claude-opus-4-7",
  permissionMode: "supervised",
  reasoningEffort: "high",
  serviceTier: null,
  agentMode: "regular",
  profileId: null,
});

const FROZEN_CODEX_SETTINGS = chatRunSettingsSchemaPreUltracode.parse({
  harnessId: "codex",
  model: "gpt-5.5",
  permissionMode: "supervised",
  reasoningEffort: "high",
  serviceTier: null,
  agentMode: "regular",
  profileId: null,
});

const FROZEN_OTHER_PROFILE = chatRunSettingsSchemaPreUltracode.parse({
  harnessId: "claude",
  model: "claude-opus-4-7",
  permissionMode: "supervised",
  reasoningEffort: "high",
  serviceTier: null,
  agentMode: "regular",
  profileId: "other-profile",
});

function frozenHostDocument(
  draftId: string,
  revision: number,
  runSettings: DraftComposerPortable["runSettings"],
): DraftDocument {
  const document = hostDocument(draftId, typed("from the host"));
  if (document.kind !== "new-chat") throw new Error("expected a new-chat row");
  return {
    ...document,
    revision,
    portable: { ...document.portable, runSettings },
  };
}

interface HostLog {
  rows: DraftDocument[];
}

function mountSession(log: HostLog) {
  return acquireDraftMirrorSession({
    hostId: HOST_ID,
    client: withDraftTestRequestMethods({
      request: (method: string, params: unknown) => {
        if (method === "drafts.list") {
          return Promise.resolve({
            drafts: log.rows,
            tombstones: [],
            snapshotSeq: 0,
            scopeId: null,
          });
        }
        if (method === "drafts.upsert") {
          const write = (params as { draft: DraftWrite }).draft;
          const document = hostDocument(write.draftId, typed("from the host"));
          log.rows = [document];
          // The session does NOT apply this response as a document - it only
          // calls `rememberSynced` - which is why the owner host has to be
          // captured while the write is being collected.
          return Promise.resolve({ draft: document });
        }
        return Promise.reject(new Error(`unexpected ${String(method)}`));
      },
    }) as never,
    streamClient: fakeDraftStreamClient(),
    timing: { debounceMs: 0, maxWaitMs: 0 },
  });
}

function patchForEpic() {
  return useNewConversationModalStore.getState().draftPatchesByEpicId[EPIC_ID];
}

function patchSettings(): ChatRunSettings | null {
  return patchForEpic()?.settings ?? null;
}

function currentDraftId(): string {
  const draftId = patchForEpic()?.draftId ?? null;
  if (draftId === null) throw new Error("expected a draft id");
  return draftId;
}

beforeEach(() => {
  useAuthStore.setState({
    status: "signed-in",
    contextMetadata: { userId: "user-1", username: "user-1" },
    profile: {
      userId: "user-1",
      userName: "user-1",
      email: "user-1@example.test",
    },
  });
});

afterEach(() => {
  resetDraftMirrorCoordinatorForTests();
  useNewConversationModalStore.getState().resetForTests();
  window.localStorage.clear();
  useAuthStore.setState({
    status: "signed-out",
    contextMetadata: null,
    profile: null,
  });
});

describe("new-chat owner host capture", () => {
  it("records the host a normal upsert went to, so the row outlives the binding", async () => {
    const log: HostLog = { rows: [] };
    const session = mountSession(log);
    bindNewChatDraftHost(EPIC_ID, HOST_ID);

    useNewConversationModalStore.getState().setContent(EPIC_ID, typed("later"));
    const draftId = currentDraftId();
    await session.flush([draftId]);

    expect(patchForEpic()?.ownerHostId).toBe(HOST_ID);

    // The modal closes: the epic leaves `newChatHostByEpicId`, so
    // `newChatBoundHostId` - the inventory's only other source of an owner -
    // answers null from here on.
    unbindNewChatDraftHost(EPIC_ID, HOST_ID);

    const rows = listDraftInventory({
      scope: { surface: "landing", activeDraftId: null },
      filter: "all",
      landing: [],
      composer: {},
      newChat: useNewConversationModalStore.getState().draftPatchesByEpicId,
      openChatDraftKeys: new Set(),
      liveSessionHostIds: new Set([HOST_ID]),
    });
    expect(rows.map((row) => row.id)).toEqual([draftId]);
    expect(rows[0]?.ownerHostId).toBe(HOST_ID);
  });

  it("does not dirty the patch it labels", async () => {
    const log: HostLog = { rows: [] };
    const session = mountSession(log);
    bindNewChatDraftHost(EPIC_ID, HOST_ID);

    useNewConversationModalStore.getState().setContent(EPIC_ID, typed("later"));
    await session.flush([currentDraftId()]);

    const patch = patchForEpic();
    // A dirtying write here would re-dirty the row the collector is marking
    // clean, and the flush would never settle.
    expect(patch?.generation).toBe(patch?.syncedGeneration);
  });
});

describe("new-chat frozen settings echoes", () => {
  it("keeps Claude intent only on the acknowledged draft line", async () => {
    const log: HostLog = { rows: [] };
    const session = mountSession(log);
    bindNewChatDraftHost(EPIC_ID, HOST_ID);

    useNewConversationModalStore
      .getState()
      .setSettings(EPIC_ID, LIVE_CLAUDE_SETTINGS);
    const draftId = currentDraftId();
    await session.flush([draftId]);

    expect(patchForEpic()?.generation).toBe(patchForEpic()?.syncedGeneration);
    expect(
      applyNewChatHostDocument(
        frozenHostDocument(draftId, 8, FROZEN_CLAUDE_SETTINGS),
      ),
    ).toBe(true);
    expect(patchSettings()).toMatchObject({
      harnessId: "claude",
      ultracode: true,
    });

    expect(
      applyNewChatHostDocument(
        frozenHostDocument(draftId, 9, FROZEN_CODEX_SETTINGS),
      ),
    ).toBe(true);
    expect(patchSettings()).toMatchObject({
      harnessId: "codex",
      ultracode: false,
    });

    expect(
      applyNewChatHostDocument(
        frozenHostDocument(draftId, 10, FROZEN_CLAUDE_SETTINGS),
      ),
    ).toBe(true);
    expect(patchSettings()).toMatchObject({
      harnessId: "claude",
      ultracode: false,
    });

    expect(
      applyNewChatHostDocument(frozenHostDocument(draftId, 11, null)),
    ).toBe(true);
    expect(patchSettings()).toBeNull();

    useNewConversationModalStore
      .getState()
      .setSettings(EPIC_ID, LIVE_CLAUDE_SETTINGS);
    await session.flush([draftId]);
    expect(patchSettings()).toMatchObject({ ultracode: true });

    const nextDraftId = "new-chat-after-frozen-echo";
    // Only the draft that replaced the held one takes its place.
    expect(
      applyNewChatHostDocument({
        ...frozenHostDocument(nextDraftId, 1, FROZEN_CLAUDE_SETTINGS),
        supersedes: draftId,
      }),
    ).toBe(true);
    expect(patchForEpic()?.draftId).toBe(nextDraftId);
    expect(patchSettings()).toMatchObject({ ultracode: false });
  });
});

describe("new-chat retired-id fence", () => {
  it("ignores a late document for a deleted draft id", () => {
    useNewConversationModalStore.getState().setContent(EPIC_ID, typed("later"));
    const draftId = currentDraftId();

    useNewConversationModalStore.getState().clearDraft(EPIC_ID, null);
    // The apply that was awaiting blob reads finally lands.
    applyNewChatHostDocument(hostDocument(draftId, typed("from the host")));

    expect(patchForEpic()).toBeUndefined();
  });

  it("leaves the identity an Undo minted in place when the old id's document lands", () => {
    useNewConversationModalStore.getState().setContent(EPIC_ID, typed("later"));
    const deletedId = currentDraftId();
    useNewConversationModalStore.getState().clearDraft(EPIC_ID, null);

    // Undo restores the content, which mints a fresh identity - the old id is
    // being tombstoned on the host.
    useNewConversationModalStore
      .getState()
      .setContent(EPIC_ID, typed("restored"));
    const restoredId = currentDraftId();
    expect(restoredId).not.toBe(deletedId);

    applyNewChatHostDocument(hostDocument(deletedId, typed("from the host")));

    const patch = patchForEpic();
    expect(patch?.draftId).toBe(restoredId);
    expect(patch?.content).toEqual(typed("restored"));
    // Still dirty: nothing marked the restored content clean against a
    // revision that belongs to the deleted row.
    expect(patch?.generation).toBeGreaterThan(patch?.syncedGeneration ?? 0);
  });

  it("still applies a document for a live id", () => {
    useNewConversationModalStore.getState().setContent(EPIC_ID, typed("later"));
    const draftId = currentDraftId();

    applyNewChatHostDocument(hostDocument(draftId, typed("from the host")));

    // The local row is dirty, so the document supplies identity rather than
    // content - but it is applied, which is what the fence must not prevent.
    expect(patchForEpic()?.hostRevision).toBe(7);
    expect(patchForEpic()?.ownerHostId).toBe(HOST_ID);
  });
});

const ACK_REVISION = 4;

function acknowledgeNewChat(draftId: string, revision: number): void {
  const patch = patchForEpic();
  if (patch === undefined) throw new Error("expected a patch");
  newChatDraftRememberSynced(draftId, revision, patch.generation, undefined);
}

function acknowledgedTerminalPatch(): string {
  useNewConversationModalStore
    .getState()
    .setSettings(EPIC_ID, LIVE_CLAUDE_SETTINGS);
  const draftId = currentDraftId();
  useNewConversationModalStore
    .getState()
    .setAccountFollowsDefault(EPIC_ID, true);
  acknowledgeNewChat(draftId, ACK_REVISION);
  const patch = patchForEpic();
  if (patch === undefined) throw new Error("expected a patch");
  expect(patch.generation).toBe(patch.syncedGeneration);
  expect(patch.hostRevision).toBe(ACK_REVISION);
  expect(patch.settings?.profileId).toBeNull();
  expect(patch.accountFollowsDefault).toBe(true);
  return draftId;
}

describe("new-chat account provenance follows this window's own acknowledgement", () => {
  it("keeps the bit when the echo is the acknowledged revision", () => {
    const draftId = acknowledgedTerminalPatch();

    expect(
      applyNewChatHostDocument(
        frozenHostDocument(draftId, ACK_REVISION, FROZEN_CLAUDE_SETTINGS),
      ),
    ).toBe(true);

    const patch = patchForEpic();
    if (patch === undefined) throw new Error("expected a patch");
    expect(patch.accountFollowsDefault).toBe(true);
    expect(patch.draftId).toBe(draftId);
    expect(patch.hostRevision).toBe(ACK_REVISION);
    expect(patch.content).toEqual(typed("from the host"));
    expect(patch.settings).toMatchObject({
      harnessId: "claude",
      profileId: null,
    });
  });

  it("drops the bit when a later write keeps the same Terminal account", () => {
    const draftId = acknowledgedTerminalPatch();

    expect(
      applyNewChatHostDocument(
        frozenHostDocument(draftId, ACK_REVISION + 1, FROZEN_CLAUDE_SETTINGS),
      ),
    ).toBe(true);

    const patch = patchForEpic();
    if (patch === undefined) throw new Error("expected a patch");
    expect(Object.hasOwn(patch, "accountFollowsDefault")).toBe(false);
    expect(patch.draftId).toBe(draftId);
    expect(patch.hostRevision).toBe(ACK_REVISION + 1);
    expect(patch.content).toEqual(typed("from the host"));
    expect(patch.settings).toMatchObject({
      harnessId: "claude",
      profileId: null,
    });
  });

  it("drops the bit when the incoming account is a different profile", () => {
    const draftId = acknowledgedTerminalPatch();

    expect(
      applyNewChatHostDocument(
        frozenHostDocument(draftId, ACK_REVISION + 1, FROZEN_OTHER_PROFILE),
      ),
    ).toBe(true);

    const patch = patchForEpic();
    if (patch === undefined) throw new Error("expected a patch");
    expect(Object.hasOwn(patch, "accountFollowsDefault")).toBe(false);
    expect(patch.settings?.profileId).toBe("other-profile");
    expect(patch.settings?.harnessId).toBe("claude");
    expect(patch.content).toEqual(typed("from the host"));
  });

  it("drops the bit when the document is another draft line", () => {
    const draftId = acknowledgedTerminalPatch();
    expect(patchForEpic()?.draftId).toBe(draftId);
    const otherId = "new-chat-other-line";

    // Only the draft that replaced the held one takes its place.
    expect(
      applyNewChatHostDocument({
        ...frozenHostDocument(otherId, ACK_REVISION, FROZEN_CLAUDE_SETTINGS),
        supersedes: draftId,
      }),
    ).toBe(true);

    const patch = patchForEpic();
    if (patch === undefined) throw new Error("expected a patch");
    expect(patch.draftId).toBe(otherId);
    expect(Object.hasOwn(patch, "accountFollowsDefault")).toBe(false);
    expect(patch.content).toEqual(typed("from the host"));
    expect(patch.settings).toMatchObject({
      harnessId: "claude",
      profileId: null,
    });
  });

  it("keeps the bit when a dirty local patch receives another writer's document", () => {
    useNewConversationModalStore.getState().setContent(EPIC_ID, typed("local"));
    useNewConversationModalStore
      .getState()
      .setSettings(EPIC_ID, LIVE_CLAUDE_SETTINGS);
    const draftId = currentDraftId();
    useNewConversationModalStore
      .getState()
      .setAccountFollowsDefault(EPIC_ID, true);
    const before = patchForEpic();
    if (before === undefined) throw new Error("expected a patch");
    expect(before.generation).toBeGreaterThan(before.syncedGeneration);

    expect(
      applyNewChatHostDocument(
        frozenHostDocument(draftId, ACK_REVISION + 1, FROZEN_CLAUDE_SETTINGS),
      ),
    ).toBe(false);

    const patch = patchForEpic();
    if (patch === undefined) throw new Error("expected a patch");
    expect(patch.accountFollowsDefault).toBe(true);
    expect(patch.content).toEqual(typed("local"));
    expect(patch.settings?.profileId).toBeNull();
  });

  it("drops the bit when a foreign write is observed before this window's acknowledgement", () => {
    const ownRevision = 4;
    useNewConversationModalStore.getState().setContent(EPIC_ID, typed("local"));
    useNewConversationModalStore
      .getState()
      .setSettings(EPIC_ID, LIVE_CLAUDE_SETTINGS);
    const draftId = currentDraftId();
    useNewConversationModalStore
      .getState()
      .setAccountFollowsDefault(EPIC_ID, true);
    const dirty = patchForEpic();
    if (dirty === undefined) throw new Error("expected a patch");
    expect(dirty.generation).toBeGreaterThan(dirty.syncedGeneration);
    expect(dirty.accountFollowsDefault).toBe(true);
    expect(dirty.settings?.profileId).toBeNull();

    const foreign = frozenHostDocument(
      draftId,
      ownRevision + 1,
      FROZEN_CLAUDE_SETTINGS,
    );
    expect(applyNewChatHostDocument(foreign)).toBe(false);
    const held = patchForEpic();
    if (held === undefined) throw new Error("expected a patch");
    expect(held.content).toEqual(typed("local"));
    expect(held.accountFollowsDefault).toBe(true);
    expect(held.hostRevision).toBe(ownRevision + 1);

    newChatDraftRememberSynced(
      draftId,
      ownRevision,
      held.generation,
      undefined,
    );
    const acked = patchForEpic();
    if (acked === undefined) throw new Error("expected a patch");
    expect(acked.generation).toBe(acked.syncedGeneration);
    expect(acked.hostRevision).toBe(ownRevision + 1);

    expect(applyNewChatHostDocument(foreign)).toBe(true);
    const after = patchForEpic();
    if (after === undefined) throw new Error("expected a patch");
    expect(Object.hasOwn(after, "accountFollowsDefault")).toBe(false);
    expect(after.content).toEqual(typed("from the host"));
    expect(after.settings?.profileId).toBeNull();
  });

  it("refuses a document older than the acknowledged revision", () => {
    const draftId = acknowledgedTerminalPatch();

    expect(
      applyNewChatHostDocument(
        frozenHostDocument(draftId, ACK_REVISION - 1, FROZEN_OTHER_PROFILE),
      ),
    ).toBe(false);

    const patch = patchForEpic();
    if (patch === undefined) throw new Error("expected a patch");
    expect(patch.accountFollowsDefault).toBe(true);
    expect(patch.hostRevision).toBe(ACK_REVISION);
    expect(patch.content).toBeNull();
    expect(patch.settings?.profileId).toBeNull();
  });
});

describe("new-chat caret reconciliation", () => {
  it("applies revision-zero cloud provenance without losing the caret or known revision", () => {
    const content = typed("from the host");
    useNewConversationModalStore.getState().setContent(EPIC_ID, content);
    useNewConversationModalStore
      .getState()
      .setSettings(EPIC_ID, LIVE_CLAUDE_SETTINGS);
    const draftId = currentDraftId();
    applyNewChatHostDocument(
      frozenHostDocument(draftId, ACK_REVISION, FROZEN_CLAUDE_SETTINGS),
    );
    useNewConversationModalStore
      .getState()
      .setAccountFollowsDefault(EPIC_ID, true);
    const acknowledged = patchForEpic();
    if (acknowledged === undefined) throw new Error("expected a patch");
    newChatDraftRememberSynced(
      draftId,
      ACK_REVISION,
      acknowledged.generation,
      undefined,
    );
    useNewConversationModalStore
      .getState()
      .setSelection(EPIC_ID, { from: 3, to: 3 });

    const incoming = {
      ...frozenHostDocument(draftId, 0, FROZEN_CLAUDE_SETTINGS),
      lastTouchedAt: 200,
    };
    expect(applyNewChatHostDocument(incoming)).toBe(true);

    const patch = patchForEpic();
    if (patch === undefined) throw new Error("expected a patch");
    expect(patch.selection).toEqual({ from: 3, to: 3 });
    expect(Object.hasOwn(patch, "accountFollowsDefault")).toBe(false);
    expect(patch.hostRevision).toBe(ACK_REVISION);
  });

  it("does not persist an unchanged selection through the local storage consumer", () => {
    useNewConversationModalStore.getState().setContent(EPIC_ID, typed("body"));
    useNewConversationModalStore
      .getState()
      .setSelection(EPIC_ID, { from: 3, to: 3 });
    const setItem = vi.spyOn(Storage.prototype, "setItem");

    useNewConversationModalStore
      .getState()
      .setSelection(EPIC_ID, { from: 3, to: 3 });

    expect(
      setItem.mock.calls.filter(([key]) => key === NEW_CONVERSATION_DRAFTS_KEY),
    ).toHaveLength(0);
  });
});
