import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { createEpicRequestSchemaV15 } from "@traycer/protocol/host/epic/unary-schemas";
import { persistKey, STORE_KEYS } from "@/lib/persist";
import { recordMapStorageKey } from "@/lib/persist/keys";
import { landingLiveImageRootHashes } from "@/lib/composer/landing-image-budget";
import { resetUndeliveredSendsForTests } from "@/lib/persist/undelivered-sends-port";
import {
  clearNewTaskOpenings,
  closeSentDraft,
  initialChatHandoffKey,
  migrateInitialChatHandoffState,
  openSentDraft,
  registerInitialChatHandoff,
  selectInitialChatHandoff,
  selectNewTaskHandoff,
  selectOpeningHandoff,
  useInitialChatHandoffStore,
  withdrawInitialChatHandoff,
  type InitialChatHandoffScope,
  type RegisterInitialChatHandoffInput,
} from "../initial-chat-handoff-store";

const HOST_ID = "host-1";
const SCOPE: InitialChatHandoffScope = {
  hostId: HOST_ID,
  userId: "user-1",
  epicId: "epic-1",
};
const CHAT_ID = "chat-1";
const CONTENT: JsonContent = { type: "doc", content: [] };
const SETTINGS: ChatRunSettings = {
  ultracode: false,
  harnessId: "codex",
  model: "gpt-5-codex",
  permissionMode: "supervised",
  reasoningEffort: null,
  serviceTier: null,
  agentMode: "regular",
  profileId: null,
};

function registration(
  overrides: Partial<RegisterInitialChatHandoffInput>,
): RegisterInitialChatHandoffInput {
  return {
    ...SCOPE,
    chatId: CHAT_ID,
    content: CONTENT,
    settings: SETTINGS,
    worktreeIntent: null,
    placement: null,
    opensNewTask: false,
    messageId: "msg-1",
    clientActionId: "cai-1",
    createdAt: 1,
    ...overrides,
  };
}

/** Where the browser keeps one task's record. */
function recordKeyOf(scope: InitialChatHandoffScope): string {
  return recordMapStorageKey(
    persistKey(STORE_KEYS.initialChatHandoff),
    initialChatHandoffKey(scope),
  );
}

function register(): void {
  useInitialChatHandoffStore.getState().register(registration({}));
}

function statusOf(): string | null {
  return (
    selectInitialChatHandoff(useInitialChatHandoffStore.getState(), SCOPE)
      ?.status ?? null
  );
}

describe("handoff identity is the epic, not the host", () => {
  beforeEach(() => {
    resetUndeliveredSendsForTests();
    useInitialChatHandoffStore.getState().resetForTests();
  });

  it("finds a handoff registered under the PLACEMENT host when the canvas reads a different one", () => {
    // A landing composer pinned to host B creates the epic there, so
    // `useLandingComposerActions` registers under B. The canvas that consumes
    // the handoff reads the app-wide pointer, which is still host A. Keyed on
    // the host, that lookup missed entirely: the seeded chat was never
    // eager-opened and its pending-create mark was never cleared.
    register();

    const fromAnotherHost = selectInitialChatHandoff(
      useInitialChatHandoffStore.getState(),
      { hostId: "host-2", userId: SCOPE.userId, epicId: SCOPE.epicId },
    );

    expect(fromAnotherHost).not.toBeNull();
    expect(fromAnotherHost?.chatId).toBe(CHAT_ID);
    // The creating host is still carried as DATA - only the identity dropped it.
    expect(fromAnotherHost?.hostId).toBe("host-1");
  });

  it("still separates two users' handoffs for the same epic id", () => {
    register();

    const otherUser = selectInitialChatHandoff(
      useInitialChatHandoffStore.getState(),
      { hostId: SCOPE.hostId, userId: "user-2", epicId: SCOPE.epicId },
    );

    expect(otherUser).toBeNull();
  });

  it("preserves the accepted handoff in memory and Local Storage when a replacement registration throws", () => {
    const accepted = registration({
      chatId: "accepted-chat",
      messageId: "accepted-message",
      clientActionId: "accepted-action",
    });
    expect(registerInitialChatHandoff(accepted)).toBe(true);
    const key = initialChatHandoffKey(SCOPE);
    const saved = useInitialChatHandoffStore.getState().handoffs[key];
    expect(saved).toBeDefined();
    const durableBefore = localStorage.getItem(recordKeyOf(SCOPE));
    expect(durableBefore).not.toBeNull();

    const stop = useInitialChatHandoffStore.subscribe(() => {
      throw new Error("the replacement write failed");
    });
    try {
      expect(() =>
        registerInitialChatHandoff(
          registration({
            chatId: "replacement-chat",
            messageId: "replacement-message",
            clientActionId: "replacement-action",
            createdAt: 2,
          }),
        ),
      ).toThrow("the replacement write failed");

      expect(useInitialChatHandoffStore.getState().handoffs[key]).toEqual(
        saved,
      );
      expect(localStorage.getItem(recordKeyOf(SCOPE))).toBe(durableBefore);
    } finally {
      stop();
    }
  });
});

describe("v1 -> v2 persisted-key migration", () => {
  // The v1 key carried the creating host as its first segment.
  const V1_KEY = ["host-1", "user-1", "epic-1"].join("\x1f");
  const V1_RECORD = {
    key: V1_KEY,
    hostId: "host-1",
    userId: "user-1",
    epicId: "epic-1",
    chatId: CHAT_ID,
    status: "waitingChat",
    content: CONTENT,
    settings: SETTINGS,
    worktreeIntent: null,
    placement: null,
    clientActionId: "cai-1",
    messageId: "msg-1",
    failureReason: null,
    createdAt: 1,
    updatedAt: 1,
  };

  it("re-keys a v1 record onto the host-free key and rewrites its own key field", () => {
    const migrated = migrateInitialChatHandoffState({
      handoffs: { [V1_KEY]: V1_RECORD },
    });

    const v2Key = initialChatHandoffKey(SCOPE);
    expect(Object.keys(migrated.handoffs)).toEqual([v2Key]);
    const record = migrated.handoffs[v2Key];
    // The record's own `key` field is redundant with its map key; leaving the
    // v1 string there would make the two disagree for the record's whole life.
    expect(record.key).toBe(v2Key);
    // Re-keyed, not rebuilt: the payload the user actually typed rides through.
    expect(record.chatId).toBe(CHAT_ID);
    expect(record.hostId).toBe("host-1");
    expect(record.status).toBe("waitingChat");
  });

  it("drops a retired placement shape instead of handing it to the resolver", () => {
    const migrated = migrateInitialChatHandoffState({
      handoffs: {
        [V1_KEY]: {
          ...V1_RECORD,
          // The pre-refactor `ConversationTilePlacement` - no pane id, and a
          // `kind` the explicit-placement resolver does not know.
          placement: { kind: "target-group" },
        },
      },
    });

    const record = migrated.handoffs[initialChatHandoffKey(SCOPE)];
    expect(record.placement).toBeNull();
    // The message itself still rides through - only the placement is dropped.
    expect(record.chatId).toBe(CHAT_ID);
  });

  it("keeps an explicit placement that is already in the current shape", () => {
    const migrated = migrateInitialChatHandoffState({
      handoffs: {
        [V1_KEY]: {
          ...V1_RECORD,
          placement: { kind: "tab", paneId: "pane-1", index: null },
        },
      },
    });

    expect(migrated.handoffs[initialChatHandoffKey(SCOPE)].placement).toEqual({
      kind: "tab",
      paneId: "pane-1",
      index: null,
    });
  });

  it("keeps a persisted beside placement for the side-chat category intact", () => {
    const migrated = migrateInitialChatHandoffState({
      handoffs: {
        [V1_KEY]: {
          ...V1_RECORD,
          placement: {
            kind: "beside",
            paneId: "pane-1",
            category: "side-chat",
          },
        },
      },
    });

    expect(migrated.handoffs[initialChatHandoffKey(SCOPE)].placement).toEqual({
      kind: "beside",
      paneId: "pane-1",
      category: "side-chat",
    });
  });

  it("drops a beside placement carrying a foreign category", () => {
    const migrated = migrateInitialChatHandoffState({
      handoffs: {
        [V1_KEY]: {
          ...V1_RECORD,
          placement: { kind: "beside", paneId: "pane-1", category: "browser" },
        },
      },
    });

    expect(
      migrated.handoffs[initialChatHandoffKey(SCOPE)].placement,
    ).toBeNull();
  });

  it("drops a record whose status is outside the union rather than stranding it", () => {
    const migrated = migrateInitialChatHandoffState({
      handoffs: {
        [V1_KEY]: { ...V1_RECORD, status: "someRetiredStatus" },
        bad: { ...V1_RECORD, epicId: 42 },
      },
    });

    expect(migrated.handoffs).toEqual({});
  });

  it("survives a blob that is not shaped like this store at all", () => {
    expect(migrateInitialChatHandoffState(null).handoffs).toEqual({});
    expect(migrateInitialChatHandoffState({}).handoffs).toEqual({});
    expect(
      migrateInitialChatHandoffState({ handoffs: "nope" }).handoffs,
    ).toEqual({});
  });

  it("rehydrates a v1 blob from localStorage at IMPORT time, findable under the v2 scope", async () => {
    // The real path, not just the pure function: `persist` calls `hydrate()`
    // inside `create()` and `toThenable` keeps that synchronous for a sync
    // storage, so `migrate` runs during MODULE EVALUATION. Anything it touches
    // that is declared after the `create()` call is still in its temporal dead
    // zone for precisely the installs that hold a v1 blob.
    //
    // Calling the migrate function directly cannot see that - only a fresh
    // import can. And the symptom is silent: zustand catches what `migrate`
    // throws, so moving the declaration makes this fail as `expected null not
    // to be null`, never as a ReferenceError.
    localStorage.setItem(
      persistKey(STORE_KEYS.initialChatHandoff),
      JSON.stringify({
        state: { handoffs: { [V1_KEY]: V1_RECORD } },
        version: 1,
      }),
    );
    vi.resetModules();

    const fresh = await import("../initial-chat-handoff-store");

    const found = fresh.selectInitialChatHandoff(
      fresh.useInitialChatHandoffStore.getState(),
      // The canvas reads a DIFFERENT host than the one v1 keyed under, which
      // is the whole reason the key changed.
      { hostId: "host-2", userId: "user-1", epicId: "epic-1" },
    );

    expect(found).not.toBeNull();
    expect(found?.chatId).toBe(CHAT_ID);
    localStorage.clear();
  });
});

describe("initial-chat-handoff-store markInitialTurnStarted", () => {
  beforeEach(() => {
    useInitialChatHandoffStore.getState().resetForTests();
  });

  it("transitions pending → sending using the pre-minted ids", () => {
    register();
    // `epic.create` resolves with initialTurnStarted while the handoff is still
    // `pending` (the projection-driven advance may not have run yet).
    expect(
      useInitialChatHandoffStore
        .getState()
        .markInitialTurnStarted(SCOPE, CHAT_ID),
    ).toBe(true);
    expect(statusOf()).toBe("sending");
    // The pre-minted ids are preserved so the `sending` policy can match the
    // persisted user message / accepted action.
    const handoff = selectInitialChatHandoff(
      useInitialChatHandoffStore.getState(),
      SCOPE,
    );
    expect(handoff?.messageId).toBe("msg-1");
    expect(handoff?.clientActionId).toBe("cai-1");
  });

  it("is a no-op once already sending", () => {
    register();
    useInitialChatHandoffStore
      .getState()
      .markInitialTurnStarted(SCOPE, CHAT_ID);
    expect(statusOf()).toBe("sending");
    expect(
      useInitialChatHandoffStore
        .getState()
        .markInitialTurnStarted(SCOPE, CHAT_ID),
    ).toBe(false);
    expect(statusOf()).toBe("sending");
  });

  it("is a no-op when the chatId does not match", () => {
    register();
    expect(
      useInitialChatHandoffStore
        .getState()
        .markInitialTurnStarted(SCOPE, "other-chat"),
    ).toBe(false);
    expect(statusOf()).toBe("pending");
  });

  it("is a no-op after the handoff failed", () => {
    register();
    useInitialChatHandoffStore.getState().markFailed(SCOPE, "boom");
    expect(
      useInitialChatHandoffStore
        .getState()
        .markInitialTurnStarted(SCOPE, CHAT_ID),
    ).toBe(false);
    expect(statusOf()).toBe("failed");
  });
});

describe("a registered handoff's content is a GC root for its images", () => {
  beforeEach(() => {
    useInitialChatHandoffStore.getState().resetForTests();
  });

  const IMAGE_HASH = "a".repeat(64);
  const CONTENT_WITH_IMAGE: JsonContent = {
    type: "doc",
    content: [
      {
        type: "imageAttachment",
        attrs: {
          id: "img-1",
          fileName: "screenshot.png",
          mimeType: "image/png",
          size: 128,
          hash: IMAGE_HASH,
        },
      },
    ],
  };

  it("keeps the initial prompt's image hash live until consumed", () => {
    useInitialChatHandoffStore.getState().register({
      ...SCOPE,
      chatId: CHAT_ID,
      content: CONTENT_WITH_IMAGE,
      settings: SETTINGS,
      worktreeIntent: null,
      placement: null,
      opensNewTask: false,
      messageId: "msg-1",
      clientActionId: "cai-1",
      createdAt: 1,
    });

    expect(landingLiveImageRootHashes().has(IMAGE_HASH)).toBe(true);

    useInitialChatHandoffStore.getState().consume(SCOPE);

    expect(landingLiveImageRootHashes().has(IMAGE_HASH)).toBe(false);
  });
});

describe("selectOpeningHandoff", () => {
  const CHAT = {
    userId: SCOPE.userId,
    hostId: HOST_ID,
    epicId: SCOPE.epicId,
    chatId: CHAT_ID,
  };

  function openingOf(chat: {
    readonly userId: string | null;
    readonly hostId: string;
    readonly epicId: string;
    readonly chatId: string;
  }) {
    return selectOpeningHandoff(useInitialChatHandoffStore.getState(), chat);
  }

  beforeEach(() => {
    useInitialChatHandoffStore.getState().resetForTests();
  });

  it("returns the handoff of a new task for the chat it was sent to", () => {
    registerInitialChatHandoff(registration({ opensNewTask: true }));

    expect(openingOf(CHAT)?.messageId).toBe("msg-1");
  });

  it("is null for a handoff that opens no new task", () => {
    register();

    expect(openingOf(CHAT)).toBeNull();
  });

  it("is null once the handoff failed", () => {
    registerInitialChatHandoff(registration({ opensNewTask: true }));
    useInitialChatHandoffStore.getState().markFailed(SCOPE, "boom");

    expect(openingOf(CHAT)).toBeNull();
  });

  it("is null for another host, chat, or account, and for a signed-out one", () => {
    registerInitialChatHandoff(registration({ opensNewTask: true }));

    expect(openingOf({ ...CHAT, hostId: "host-2" })).toBeNull();
    expect(openingOf({ ...CHAT, chatId: "chat-2" })).toBeNull();
    expect(openingOf({ ...CHAT, userId: "user-2" })).toBeNull();
    expect(openingOf({ ...CHAT, userId: null })).toBeNull();
  });

  it("is null for a new task's saved first message that this window did not send, after a restart", () => {
    // A record the store holds without this window's mark, as a restart leaves it.
    useInitialChatHandoffStore
      .getState()
      .register(registration({ opensNewTask: true }));
    expect(
      selectInitialChatHandoff(useInitialChatHandoffStore.getState(), SCOPE)
        ?.opensNewTask,
    ).toBe(true);

    expect(openingOf(CHAT)).toBeNull();

    // The same record, sent from this window, is drawn.
    useInitialChatHandoffStore.getState().resetForTests();
    registerInitialChatHandoff(registration({ opensNewTask: true }));

    expect(openingOf(CHAT)?.messageId).toBe("msg-1");
  });
});

describe("a new task's first message registered at its press and again at its create", () => {
  beforeEach(() => {
    resetUndeliveredSendsForTests();
    useInitialChatHandoffStore.getState().resetForTests();
  });

  function handoff() {
    return selectInitialChatHandoff(
      useInitialChatHandoffStore.getState(),
      SCOPE,
    );
  }

  it("keeps the follow-ups queued meanwhile and the first date when the same message is registered again", () => {
    useInitialChatHandoffStore.getState().register(registration({}));
    const queued = [
      { text: "queued", messageId: "follow-1", clientActionId: "follow-cai-1" },
    ];
    useInitialChatHandoffStore
      .getState()
      .attachFollowUps(SCOPE, CHAT_ID, "msg-1", queued);

    useInitialChatHandoffStore
      .getState()
      .register(registration({ createdAt: 99 }));

    expect(handoff()?.followUps).toEqual(queued);
    expect(handoff()?.createdAt).toBe(1);
  });

  it("starts clean when the registration is another message", () => {
    useInitialChatHandoffStore.getState().register(registration({}));
    useInitialChatHandoffStore
      .getState()
      .attachFollowUps(SCOPE, CHAT_ID, "msg-1", [
        { text: "queued", messageId: "f", clientActionId: "fc" },
      ]);

    useInitialChatHandoffStore
      .getState()
      .register(registration({ messageId: "msg-2", createdAt: 99 }));

    expect(handoff()?.followUps).toBeUndefined();
    expect(handoff()?.createdAt).toBe(99);
  });

  it("withdraws only the exact pending record of the host", () => {
    useInitialChatHandoffStore.getState().register(registration({}));

    withdrawInitialChatHandoff(SCOPE, CHAT_ID, "other-action");
    withdrawInitialChatHandoff(SCOPE, "other-chat", "cai-1");
    withdrawInitialChatHandoff(
      { ...SCOPE, hostId: "host-2" },
      CHAT_ID,
      "cai-1",
    );
    expect(handoff()).not.toBeNull();

    useInitialChatHandoffStore
      .getState()
      .markInitialTurnStarted(SCOPE, CHAT_ID);
    withdrawInitialChatHandoff(SCOPE, CHAT_ID, "cai-1");
    expect(handoff()?.status).toBe("sending");

    useInitialChatHandoffStore.getState().resetForTests();
    useInitialChatHandoffStore.getState().register(registration({}));
    withdrawInitialChatHandoff(SCOPE, CHAT_ID, "cai-1");
    expect(handoff()).toBeNull();
  });

  it("withdraws the record of a create the host refused, once it is marked failed", () => {
    useInitialChatHandoffStore.getState().register(registration({}));
    useInitialChatHandoffStore.getState().markFailed(SCOPE, "refused");
    expect(handoff()?.status).toBe("failed");

    withdrawInitialChatHandoff(SCOPE, CHAT_ID, "cai-1");

    expect(handoff()).toBeNull();
  });
});

describe("the record a Send saves at its press, before its create goes out", () => {
  beforeEach(() => {
    resetUndeliveredSendsForTests();
    useInitialChatHandoffStore.getState().resetForTests();
  });

  function persistedHandoffs(): Readonly<Record<string, unknown>> {
    const { partialize } = useInitialChatHandoffStore.persist.getOptions();
    const persisted = partialize?.(useInitialChatHandoffStore.getState());
    return persisted?.handoffs ?? {};
  }

  const KEY = initialChatHandoffKey(SCOPE);

  it("is in the store but left out of what is persisted, until the dispatch registers the same message with its follow-ups", () => {
    useInitialChatHandoffStore
      .getState()
      .register(registration({ unsent: true }));
    const queued = [
      { text: "queued", messageId: "follow-1", clientActionId: "follow-cai-1" },
    ];
    expect(
      useInitialChatHandoffStore
        .getState()
        .attachFollowUps(SCOPE, CHAT_ID, "msg-1", queued),
    ).toBe(true);

    expect(
      selectInitialChatHandoff(useInitialChatHandoffStore.getState(), SCOPE)
        ?.followUps,
    ).toEqual(queued);
    expect(persistedHandoffs()).not.toHaveProperty(KEY);

    useInitialChatHandoffStore.getState().register(registration({}));

    expect(persistedHandoffs()).toHaveProperty(KEY);
    expect(persistedHandoffs()[KEY]).toMatchObject({ followUps: queued });
  });

  it("is never marked unsent when the key already has a stored record", () => {
    useInitialChatHandoffStore.getState().register(registration({}));

    useInitialChatHandoffStore
      .getState()
      .register(registration({ unsent: true }));

    expect(
      selectInitialChatHandoff(useInitialChatHandoffStore.getState(), SCOPE)
        ?.unsent,
    ).toBeUndefined();
    expect(persistedHandoffs()).toHaveProperty(KEY);
  });
});

describe("a rehydrate in a window holding the record of a Send that has not gone out", () => {
  const OTHER_SCOPE: InitialChatHandoffScope = {
    hostId: "host-1",
    userId: "user-1",
    epicId: "epic-other",
  };

  beforeEach(() => {
    localStorage.clear();
    resetUndeliveredSendsForTests();
    useInitialChatHandoffStore.getState().resetForTests();
  });

  function stateOf(key: string) {
    return useInitialChatHandoffStore.getState().handoffs[key];
  }

  /** The unsent press, with a follow-up queued behind it, and another writer's stored record. */
  async function unsentPressBesideAnotherWriter() {
    expect(
      registerInitialChatHandoff(
        registration({ unsent: true, opensNewTask: true }),
      ),
    ).toBe(true);
    useInitialChatHandoffStore
      .getState()
      .attachFollowUps(SCOPE, CHAT_ID, "msg-1", [
        { text: "queued", messageId: "f-1", clientActionId: "f-cai-1" },
      ]);
    expect(
      registerInitialChatHandoff(
        registration({
          ...OTHER_SCOPE,
          chatId: "chat-other",
          messageId: "msg-other",
          clientActionId: "cai-other",
        }),
      ),
    ).toBe(true);
    await useInitialChatHandoffStore.persist.rehydrate();
  }

  it("keeps the unsent record with its follow-ups, and the stored record of the other writer", async () => {
    await unsentPressBesideAnotherWriter();

    expect(stateOf(initialChatHandoffKey(SCOPE))).toMatchObject({
      unsent: true,
      followUps: [{ text: "queued" }],
    });
    expect(stateOf(initialChatHandoffKey(OTHER_SCOPE))).toMatchObject({
      clientActionId: "cai-other",
    });
  });

  it("keeps the mark that the task was just sent", async () => {
    await unsentPressBesideAnotherWriter();

    expect(
      selectNewTaskHandoff(
        useInitialChatHandoffStore.getState(),
        SCOPE.epicId,
        SCOPE.userId,
      )?.clientActionId,
    ).toBe("cai-1");
  });

  it("lets the stored row of the same key win over the held unsent one", async () => {
    registerInitialChatHandoff(registration({ unsent: true }));
    registerInitialChatHandoff(
      registration({
        ...OTHER_SCOPE,
        chatId: "chat-other",
        messageId: "msg-other",
        clientActionId: "cai-other",
      }),
    );
    const raw = localStorage.getItem(recordKeyOf(OTHER_SCOPE));
    if (raw === null) throw new Error("expected a stored record");
    const key = initialChatHandoffKey(SCOPE);
    // Another writer's record for the same task, saved over the unsent press.
    const other: unknown = JSON.parse(raw);
    if (!other || typeof other !== "object")
      throw new Error("expected a handoff");
    localStorage.setItem(
      recordKeyOf(SCOPE),
      JSON.stringify({
        ...other,
        key,
        epicId: SCOPE.epicId,
        chatId: "stored-chat",
        clientActionId: "stored-action",
      }),
    );

    await useInitialChatHandoffStore.persist.rehydrate();

    expect(stateOf(key)).toMatchObject({
      chatId: "stored-chat",
      clientActionId: "stored-action",
    });
    expect(stateOf(key).unsent).toBeUndefined();
  });
});

describe("two tabs sharing one stored handoff list", () => {
  const X = SCOPE;
  const Y: InitialChatHandoffScope = { ...SCOPE, epicId: "epic-y" };
  const Z: InitialChatHandoffScope = { ...SCOPE, epicId: "epic-z" };
  const QUEUED = {
    text: "queued in tab A",
    messageId: "f-1",
    clientActionId: "f-cai-1",
  };

  /** A tab: its own copy of the store module, hydrated from the shared Local Storage. */
  async function openTab() {
    vi.resetModules();
    return import("../initial-chat-handoff-store");
  }

  function opening(scope: InitialChatHandoffScope) {
    return registration({
      ...scope,
      opensNewTask: true,
      opening: {
        draftId: "draft-x",
        request: createEpicRequestSchemaV15.parse({
          epic: {
            id: scope.epicId,
            title: "Task",
            initialUserPrompt: "hello",
            ticketCount: 0,
            specCount: 0,
            storyCount: 0,
            reviewCount: 0,
            status: "todo",
            createdAt: 1,
            updatedAt: 1,
            createdBy: scope.userId,
            version: "2.0.0",
          },
          repoIdentifiers: [],
          workspaces: [],
        }),
        intent: null,
        committed: true,
      },
    });
  }

  beforeEach(() => {
    localStorage.clear();
    resetUndeliveredSendsForTests();
  });

  it("reuses a consumed slot across an unrelated save while the old tab stays fenced", async () => {
    const early = await openTab();
    const a = await openTab();
    expect(a.registerInitialChatHandoff(opening(X))).toBe(true);
    const b = await openTab();
    a.useInitialChatHandoffStore.getState().consume(X);
    expect(b.refreshInitialHandoff(X, false)).toBeUndefined();
    expect(a.registerInitialChatHandoff(opening(Y))).toBe(true);
    expect(
      a.registerInitialChatHandoff({
        ...opening(X),
        clientActionId: "cai-reused",
      }),
    ).toBe(true);
    expect(b.registerInitialChatHandoff(opening(X))).toBe(false);
    expect(localStorage.getItem(recordKeyOf(X))).toContain("cai-reused");
    a.useInitialChatHandoffStore.getState().consume(X);
    expect(
      early.registerInitialChatHandoff({
        ...opening(X),
        clientActionId: "fresh",
      }),
    ).toBe(true);
  });

  it("keeps a queue saved in one tab, and another tab's deletion, when a stale tab registers an unrelated opening; a frozen opening takes no other", async () => {
    const a = await openTab();
    for (const scope of [X, Z]) {
      expect(a.registerInitialChatHandoff(opening(scope))).toBe(true);
    }
    a.useInitialChatHandoffStore.getState().markChatCreated(X, CHAT_ID);
    a.useInitialChatHandoffStore.getState().markWaitingChat(X);
    a.useInitialChatHandoffStore
      .getState()
      .markSending(X, CHAT_ID, "cai-1", "msg-1");

    // Tab B opens while X holds no queue, and keeps that view.
    const b = await openTab();
    expect(
      a.useInitialChatHandoffStore
        .getState()
        .attachFollowUps(X, CHAT_ID, "msg-1", [QUEUED]),
    ).toBe(true);

    expect(b.registerInitialChatHandoff(opening(Y))).toBe(true);
    b.withdrawInitialChatHandoff(Z, CHAT_ID, "cai-1");

    await a.useInitialChatHandoffStore.persist.rehydrate();
    const state = a.useInitialChatHandoffStore.getState();
    expect(a.selectInitialChatHandoff(state, X)?.followUps).toEqual([QUEUED]);
    expect(a.selectInitialChatHandoff(state, Y)).not.toBeNull();
    expect(a.selectInitialChatHandoff(state, Z)).toBeNull();

    // A shorter sibling record cannot authorize a partial restore, even twice.
    const key = recordKeyOf(X);
    const durable = localStorage.getItem(key);
    if (durable === null) throw new Error("expected the queued opening");
    localStorage.setItem(
      key,
      JSON.stringify({
        ...a.selectInitialChatHandoff(state, X),
        followUps: [],
      }),
    );
    expect(a.freezeWithdrawnOpening(X, CHAT_ID, "msg-1")).toBeUndefined();
    expect(a.refreshInitialHandoff(X, false)).toBeUndefined();
    localStorage.setItem(key, durable);

    const frozen = a.freezeWithdrawnOpening(X, CHAT_ID, "msg-1");
    expect(frozen?.opening?.withdrawn).toBe(true);
    expect(
      a.registerInitialChatHandoff(
        registration({
          ...X,
          chatId: "chat-other",
          messageId: "msg-other",
          clientActionId: "cai-other",
        }),
      ),
    ).toBe(false);
    expect(
      a.useInitialChatHandoffStore
        .getState()
        .attachFollowUps(X, CHAT_ID, "msg-1", [
          QUEUED,
          { ...QUEUED, messageId: "f-2" },
        ]),
    ).toBe(false);
    expect(
      a.selectInitialChatHandoff(a.useInitialChatHandoffStore.getState(), X),
    ).toBe(frozen);
    a.useInitialChatHandoffStore.getState().consume(X);
    expect(b.refreshInitialHandoff(X, true)).toBeNull();
    expect(
      b.registerInitialChatHandoff({ ...opening(X), clientActionId: "fresh" }),
    ).toBe(true);
  });
});

describe("a sent draft's first message", () => {
  const OPENED = {
    userId: "user-1",
    hostId: HOST_ID,
    epicId: "epic-1",
    chatId: CHAT_ID,
  };

  function send(): void {
    openSentDraft({
      ...OPENED,
      draftId: "draft-1",
      messageId: "msg-1",
      clientActionId: "cai-1",
      content: CONTENT,
      browserAnnotations: [],
      settings: SETTINGS,
      worktreeIntent: null,
      createdAt: 1,
    });
  }

  function opening(chatId: string) {
    return selectOpeningHandoff(useInitialChatHandoffStore.getState(), {
      ...OPENED,
      chatId,
    });
  }

  beforeEach(() => {
    resetUndeliveredSendsForTests();
    useInitialChatHandoffStore.getState().resetForTests();
  });

  it("opens its chat and no other until it is closed", () => {
    send();

    expect(opening(CHAT_ID)).toMatchObject({
      messageId: "msg-1",
      content: CONTENT,
      status: "pending",
    });
    expect(opening("chat-2")).toBeNull();

    closeSentDraft("draft-1");

    expect(opening(CHAT_ID)).toBeNull();
  });

  it("is kept in memory only, not in Local Storage", () => {
    send();

    const stored = Object.keys(localStorage).map(
      (key) => `${key}=${localStorage.getItem(key)}`,
    );
    expect(stored.join("\n")).not.toContain("msg-1");
  });

  it("is dropped with the new-task openings at a sign-in change", () => {
    send();

    clearNewTaskOpenings();

    expect(opening(CHAT_ID)).toBeNull();
  });
});
