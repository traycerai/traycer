import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useAuthStore } from "@/stores/auth/auth-store";
import type { DraftDocument } from "@traycer/protocol/host";
import {
  applyComposerHostDocument,
  collectComposerDirtyWrites,
  composerDraftRememberSynced,
  composerDraftRowIsForeign,
  composerSubmittedDraftDeleteIsPending,
  EMPTY_COMPOSER_DRAFT,
  useComposerDraftStore,
} from "@/stores/composer/composer-draft-store";
import {
  setDraftLocalDeleteListener,
  setDraftLocalEditListener,
} from "@/lib/drafts/draft-local-edits";
import { epic1Chat } from "@/lib/drafts/__tests__/epic-1-chat";
import { chatDraftKey } from "@/lib/drafts/chat-draft-address";
import {
  installComposerWebLocks,
  removeComposerWebLocks,
  type ComposerWebLocks,
} from "./composer-web-locks-fixture";

const DOC = {
  type: "doc" as const,
  content: [{ type: "paragraph", content: [{ type: "text", text: "hi" }] }],
};

let locks: ComposerWebLocks;

beforeEach(async () => {
  locks = installComposerWebLocks();
  window.localStorage.clear();
  useAuthStore.setState({
    status: "signed-in",
    contextMetadata: { userId: "user-1", username: "user-1" },
    profile: {
      userId: "user-1",
      userName: "user-1",
      email: "user-1@example.test",
    },
  });
  await useComposerDraftStore.persist.rehydrate();
});

afterEach(() => {
  useAuthStore.setState({
    status: "signed-out",
    contextMetadata: null,
    profile: null,
  });
  removeComposerWebLocks();
  window.localStorage.clear();
  useComposerDraftStore.setState({
    drafts: {},
    pendingSubmittedDraftDeletes: {},
  });
  setDraftLocalEditListener(null);
  setDraftLocalDeleteListener(null);
});

/** Seeds a row this host does not own: adopted elsewhere, as a replica. */
function seedReplicaRow(chatId: string): void {
  useComposerDraftStore
    .getState()
    .setSnapshot(epic1Chat(chatId), DOC, { from: 1, to: 3 });
  useComposerDraftStore.setState((state) => {
    const current = state.drafts[chatDraftKey(epic1Chat(chatId))];
    if (current === undefined) return state;
    return {
      drafts: {
        ...state.drafts,
        [chatDraftKey(epic1Chat(chatId))]: {
          ...current,
          hostRevision: 5,
          ownerHostId: "host-b",
          origin: "replica",
          publication: {
            status: "current",
            lastPublishedAt: 1,
            publishedRevision: 5,
            halted: null,
          },
        },
      },
    };
  });
}

describe("composer draft store: detachDraftIdentity (fork rule)", () => {
  it("mints a fresh draftId, keeps content, sets supersedes to the old id, bumps generation, clears owner/origin/publication, and notifies only the new id", () => {
    const chatId = "chat-detach";
    seedReplicaRow(chatId);
    const before =
      useComposerDraftStore.getState().drafts[chatDraftKey(epic1Chat(chatId))];
    if (before === undefined) throw new Error("expected a seeded row");
    const draftIdBefore = before.draftId;
    const generationBefore = before.generation;
    if (draftIdBefore === null) throw new Error("expected a draftId");

    const editNotifications: string[] = [];
    const deleteNotifications: string[] = [];
    setDraftLocalEditListener((draftId) => editNotifications.push(draftId));
    setDraftLocalDeleteListener((draftId) => deleteNotifications.push(draftId));

    useComposerDraftStore.getState().detachDraftIdentity(epic1Chat(chatId));

    const after =
      useComposerDraftStore.getState().drafts[chatDraftKey(epic1Chat(chatId))];
    if (after === undefined) throw new Error("expected the row to remain");
    expect(after.content).toEqual(DOC);
    expect(after.draftId).not.toBeNull();
    expect(after.draftId).not.toBe(draftIdBefore);
    expect(after.supersedes).toBe(draftIdBefore);
    expect(after.hostRevision).toBe(0);
    expect(after.ownerHostId).toBeNull();
    expect(after.origin).toBeNull();
    expect(after.publication).toBeNull();
    expect(after.generation).toBe(generationBefore + 1);

    // The fork is a pure re-key: only the new id is notified, and nothing
    // about the ancestor is deleted here (no pending delete, no delete
    // notification) - the host that takes the fork's upsert owns retracting
    // the ancestor's cloud row.
    expect(editNotifications).toEqual([after.draftId]);
    expect(deleteNotifications).toEqual([]);
    expect(composerSubmittedDraftDeleteIsPending(draftIdBefore)).toBe(false);
  });

  it("is a no-op for a chat with no draftId", () => {
    const chatId = "chat-never-typed";
    expect(
      useComposerDraftStore.getState().drafts[chatDraftKey(epic1Chat(chatId))],
    ).toBeUndefined();

    useComposerDraftStore.getState().detachDraftIdentity(epic1Chat(chatId));

    expect(
      useComposerDraftStore.getState().drafts[chatDraftKey(epic1Chat(chatId))],
    ).toBeUndefined();
  });
});

describe("composer draft store: composerDraftRememberSynced clears supersedes on ack", () => {
  it("clears supersedes once the fresh id's first write is acknowledged (hostRevision > 0)", () => {
    const chatId = "chat-remember-synced-ack";
    seedReplicaRow(chatId);
    useComposerDraftStore.getState().detachDraftIdentity(epic1Chat(chatId));
    const forked =
      useComposerDraftStore.getState().drafts[chatDraftKey(epic1Chat(chatId))];
    const newId = forked?.draftId ?? null;
    if (newId === null) throw new Error("expected a forked draftId");
    expect(forked?.supersedes).not.toBeNull();

    composerDraftRememberSynced(newId, 1, forked?.generation ?? 0, {
      ownerHostId: "host-b",
    });

    const after =
      useComposerDraftStore.getState().drafts[chatDraftKey(epic1Chat(chatId))];
    expect(after?.supersedes).toBeNull();
  });

  it("keeps supersedes while hostRevision is still 0", () => {
    const chatId = "chat-remember-synced-pending";
    seedReplicaRow(chatId);
    useComposerDraftStore.getState().detachDraftIdentity(epic1Chat(chatId));
    const forked =
      useComposerDraftStore.getState().drafts[chatDraftKey(epic1Chat(chatId))];
    const newId = forked?.draftId ?? null;
    const supersedesBefore = forked?.supersedes ?? null;
    if (newId === null) throw new Error("expected a forked draftId");
    expect(supersedesBefore).not.toBeNull();

    composerDraftRememberSynced(newId, 0, forked?.generation ?? 0, {
      ownerHostId: "host-b",
    });

    const after =
      useComposerDraftStore.getState().drafts[chatDraftKey(epic1Chat(chatId))];
    expect(after?.supersedes).toBe(supersedesBefore);
  });
});

describe("composer draft store: fenceAndDetachSubmittedDraft clears supersedes so the next identity does not inherit it", () => {
  it("clears supersedes on fence, and a later minted identity starts with none", () => {
    const chatId = "chat-fence-clears-supersedes";
    seedReplicaRow(chatId);
    useComposerDraftStore.getState().detachDraftIdentity(epic1Chat(chatId));
    const forked =
      useComposerDraftStore.getState().drafts[chatDraftKey(epic1Chat(chatId))];
    const freshId = forked?.draftId ?? null;
    if (freshId === null) throw new Error("expected a forked draftId");
    expect(forked?.supersedes).not.toBeNull();

    useComposerDraftStore
      .getState()
      .fenceAndDetachSubmittedDraft(epic1Chat(chatId), freshId, {
        hostId: "host-a",
        retract: false,
      });

    const fenced =
      useComposerDraftStore.getState().drafts[chatDraftKey(epic1Chat(chatId))];
    expect(fenced?.supersedes).toBeNull();
    expect(fenced?.draftId).toBeNull();

    useComposerDraftStore
      .getState()
      .setSnapshot(epic1Chat(chatId), DOC, { from: 1, to: 1 });

    const next =
      useComposerDraftStore.getState().drafts[chatDraftKey(epic1Chat(chatId))];
    expect(next?.supersedes).toBeNull();
    expect(next?.draftId).not.toBe(freshId);
  });
});

function chatComposerDocument(input: {
  readonly chatId: string;
  readonly draftId: string;
  readonly origin: "own" | "replica";
  readonly ownerHostId: string;
  readonly supersedes: string | null;
}): DraftDocument {
  const { chatId, draftId, origin, ownerHostId, supersedes } = input;
  return {
    draftId,
    kind: "chat-composer",
    target: { epicId: "epic-1", chatId, blockId: null },
    revision: 1,
    lastTouchedAt: Date.now(),
    workspace: null,
    ownerHostId,
    origin,
    adoption: { state: "adopted", hostId: ownerHostId },
    supersedes,
    publication: {
      status: "unpublished",
      lastPublishedAt: null,
      publishedRevision: null,
      halted: null,
    },
    portable: {
      content: DOC,
      selection: null,
      runSettings: null,
      composerMode: "chat",
      blobHashes: [],
      closed: false,
    },
  };
}

describe("composer draft store: applyComposerHostDocument re-mint echo", () => {
  it("admits an echo whose document.supersedes names the row's current draftId, re-keying the row to the document's id", () => {
    const chatId = "chat-remint-echo";
    useComposerDraftStore
      .getState()
      .setSnapshot(epic1Chat(chatId), DOC, { from: 1, to: 3 });
    useComposerDraftStore.setState((state) => {
      const current = state.drafts[chatDraftKey(epic1Chat(chatId))];
      if (current === undefined) return state;
      return {
        drafts: {
          ...state.drafts,
          [chatDraftKey(epic1Chat(chatId))]: { ...current, draftId: "d-old" },
        },
      };
    });

    const applied = applyComposerHostDocument(
      chatComposerDocument({
        chatId,
        draftId: "d-new",
        origin: "own",
        ownerHostId: "host-a",
        supersedes: "d-old",
      }),
    );

    expect(applied).toBe(true);
    const after =
      useComposerDraftStore.getState().drafts[chatDraftKey(epic1Chat(chatId))];
    expect(after?.draftId).toBe("d-new");
  });

  it("rejects an unrelated id mismatch that does not name the row's current id as its supersedes", () => {
    const chatId = "chat-unrelated-mismatch";
    useComposerDraftStore
      .getState()
      .setSnapshot(epic1Chat(chatId), DOC, { from: 1, to: 3 });
    useComposerDraftStore.setState((state) => {
      const current = state.drafts[chatDraftKey(epic1Chat(chatId))];
      if (current === undefined) return state;
      return {
        drafts: {
          ...state.drafts,
          [chatDraftKey(epic1Chat(chatId))]: {
            ...current,
            draftId: "d-current",
          },
        },
      };
    });

    const applied = applyComposerHostDocument(
      chatComposerDocument({
        chatId,
        draftId: "d-stranger",
        origin: "own",
        ownerHostId: "host-b",
        supersedes: null,
      }),
    );

    expect(applied).toBe(false);
    const after =
      useComposerDraftStore.getState().drafts[chatDraftKey(epic1Chat(chatId))];
    expect(after?.draftId).toBe("d-current");
  });
});

describe("composer draft store: setSelection on a replica row", () => {
  it("updates selection without bumping generation or notifying, and stays out of dirty writes until forked", async () => {
    const chatId = "chat-replica-selection";
    seedReplicaRow(chatId);

    const before =
      useComposerDraftStore.getState().drafts[chatDraftKey(epic1Chat(chatId))];
    expect(before?.origin).toBe("replica");
    const generationBefore = before?.generation ?? 0;
    expect(generationBefore).toBeGreaterThan(before?.syncedGeneration ?? 0);

    const notified: string[] = [];
    setDraftLocalEditListener((draftId) => notified.push(draftId));

    useComposerDraftStore
      .getState()
      .setSelection(epic1Chat(chatId), { from: 2, to: 4 }, "host-a");

    const afterSelection =
      useComposerDraftStore.getState().drafts[chatDraftKey(epic1Chat(chatId))];
    expect(afterSelection?.selection).toEqual({ from: 2, to: 4 });
    expect(afterSelection?.generation).toBe(generationBefore);
    expect(notified).toEqual([]);

    await locks.idle();
    const dirtyBeforeFork = collectComposerDirtyWrites().map(
      (entry) => entry.address.chatId,
    );
    expect(dirtyBeforeFork).not.toContain(chatId);

    useComposerDraftStore.getState().detachDraftIdentity(epic1Chat(chatId));

    await locks.idle();
    const dirtyAfterFork = collectComposerDirtyWrites().map(
      (entry) => entry.address.chatId,
    );
    expect(dirtyAfterFork).toContain(chatId);
  });
});

/** Seeds an OWN row (not a replica) adopted by another host, and clean. */
function seedOwnRowAdoptedElsewhere(chatId: string): void {
  useComposerDraftStore
    .getState()
    .setSnapshot(epic1Chat(chatId), DOC, { from: 1, to: 3 });
  useComposerDraftStore.setState((state) => {
    const current = state.drafts[chatDraftKey(epic1Chat(chatId))];
    if (current === undefined) return state;
    return {
      drafts: {
        ...state.drafts,
        [chatDraftKey(epic1Chat(chatId))]: {
          ...current,
          ownerHostId: "host-b",
          origin: null,
          syncedGeneration: current.generation,
          hostRevision: 5,
          publication: {
            status: "current",
            lastPublishedAt: 1,
            publishedRevision: 5,
            halted: null,
          },
        },
      },
    };
  });
}

describe("composer draft store: setSelection on an own row adopted by another host", () => {
  it("keeps the caret write local when the tab's host does not own the row", async () => {
    const chatId = "chat-own-adopted-elsewhere";
    seedOwnRowAdoptedElsewhere(chatId);

    const before =
      useComposerDraftStore.getState().drafts[chatDraftKey(epic1Chat(chatId))];
    if (before === undefined) throw new Error("expected a seeded row");
    expect(before.generation).toBe(before.syncedGeneration);
    const draftIdBefore = before.draftId;

    const notified: string[] = [];
    setDraftLocalEditListener((draftId) => notified.push(draftId));

    // A later clock, so a touch could not go unseen.
    const now = vi
      .spyOn(Date, "now")
      .mockReturnValue(before.lastTouchedAt + 1_000);

    useComposerDraftStore
      .getState()
      .setSelection(epic1Chat(chatId), { from: 2, to: 4 }, "host-a");
    now.mockRestore();

    const after =
      useComposerDraftStore.getState().drafts[chatDraftKey(epic1Chat(chatId))];
    if (after === undefined) throw new Error("expected the row to remain");
    expect(after.selection).toEqual({ from: 2, to: 4 });
    expect(after.lastTouchedAt).toBe(before.lastTouchedAt);
    expect(after.generation).toBe(before.generation);
    expect(notified).toEqual([]);
    await locks.idle();
    expect(
      collectComposerDirtyWrites().map((entry) => entry.address.chatId),
    ).not.toContain(chatId);
    expect(after.draftId).toBe(draftIdBefore);
  });

  it("counts the caret move as a touch, and never a local edit, when the tab's host is the row's own host", async () => {
    const chatId = "chat-own-adopted-elsewhere-own-host";
    seedOwnRowAdoptedElsewhere(chatId);

    const before =
      useComposerDraftStore.getState().drafts[chatDraftKey(epic1Chat(chatId))];
    if (before === undefined) throw new Error("expected a seeded row");

    const notified: string[] = [];
    setDraftLocalEditListener((draftId) => notified.push(draftId));
    const touchedAt = before.lastTouchedAt + 1_000;
    const now = vi.spyOn(Date, "now").mockReturnValue(touchedAt);

    useComposerDraftStore
      .getState()
      .setSelection(epic1Chat(chatId), { from: 2, to: 4 }, "host-b");
    now.mockRestore();

    const after =
      useComposerDraftStore.getState().drafts[chatDraftKey(epic1Chat(chatId))];
    if (after === undefined) throw new Error("expected the row to remain");
    expect(after.selection).toEqual({ from: 2, to: 4 });
    expect(after.lastTouchedAt).toBe(touchedAt);
    expect(after.generation).toBe(before.generation);
    expect(notified).toEqual([]);
    await locks.idle();
    expect(
      collectComposerDirtyWrites().map((entry) => entry.address.chatId),
    ).not.toContain(chatId);
  });
});

describe("composerDraftRowIsForeign", () => {
  it("is true for a replica row regardless of ownerHostId", () => {
    expect(
      composerDraftRowIsForeign(
        { ...EMPTY_COMPOSER_DRAFT, origin: "replica", ownerHostId: "host-a" },
        "host-a",
      ),
    ).toBe(true);
  });

  it("is true for an own row owned by a different host", () => {
    expect(
      composerDraftRowIsForeign(
        { ...EMPTY_COMPOSER_DRAFT, origin: null, ownerHostId: "host-b" },
        "host-a",
      ),
    ).toBe(true);
  });

  it("is false for an own row owned by the tab's own host", () => {
    expect(
      composerDraftRowIsForeign(
        { ...EMPTY_COMPOSER_DRAFT, origin: null, ownerHostId: "host-a" },
        "host-a",
      ),
    ).toBe(false);
  });

  it("is false when ownerHostId is null", () => {
    expect(
      composerDraftRowIsForeign(
        { ...EMPTY_COMPOSER_DRAFT, origin: null, ownerHostId: null },
        "host-a",
      ),
    ).toBe(false);
  });
});
