import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { act, cleanup } from "@testing-library/react";
import type { StreamRuntimeBinding } from "@/lib/host/stream-runtime-context";
import {
  clearPrestartHosts,
  installPrestartHost,
  prestartHosts,
} from "@/lib/epics/__tests__/new-chat-prestart-host-mocks";
import { mountPrestartComposer as mountComposer } from "@/lib/epics/__tests__/new-chat-prestart-composer";
import {
  FakePrestartClient,
  PRESTART_METHOD,
  PRESTART_SETTINGS,
  prestartLaunch,
  type FakePrestartSession,
} from "@/lib/epics/__tests__/new-chat-prestart-fixtures";

import type {
  ChatDraftPrestartReason,
  ChatDraftPrestartState,
} from "@traycer/protocol/host/agent/gui/draft-prestart";
import type { StreamCloseReason } from "@traycer-clients/shared/host-transport/i-stream-session";
import {
  closeAllNewChatPrestarts,
  newChatPrestartKeepsChatId,
  takeNewChatLaunchIds,
  takeNewChatPrestart,
  type NewChatLaunch,
  type NewChatPrestartDraft,
} from "@/lib/epics/new-chat-prestart";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const pins = { held: 0 };
const clients = {
  a: new FakePrestartClient("client-a"),
  b: new FakePrestartClient("client-b"),
};

function installHost(
  hostId: string,
  client: FakePrestartClient,
): StreamRuntimeBinding {
  return installPrestartHost(hostId, client, pins);
}

function draftOf(overrides: Partial<NewChatPrestartDraft>) {
  const draft: NewChatPrestartDraft = {
    draftKey: "draft-1",
    hostId: "host-a",
    eligible: true,
    launch: prestartLaunch({}),
    ...overrides,
  };
  return draft;
}

function onlyLive(client: FakePrestartClient): FakePrestartSession {
  const live = client.live;
  if (live.length !== 1) {
    throw new Error(`expected exactly one live stream, got ${live.length}`);
  }
  return live[0];
}

beforeEach(() => {
  pins.held = 0;
  clients.a = new FakePrestartClient("client-a");
  clients.b = new FakePrestartClient("client-b");
  installHost("host-a", clients.a);
  installHost("host-b", clients.b);
});

afterEach(() => {
  cleanup();
  closeAllNewChatPrestarts();
  clearPrestartHosts();
});

describe("opening", () => {
  it("opens nothing until an authored edit, even with a launch and a restored draft", () => {
    const composer = mountComposer(draftOf({}));
    expect(clients.a.sessions).toHaveLength(0);

    composer.edit();

    const session = onlyLive(clients.a);
    expect(session.method).toBe(PRESTART_METHOD);
    expect(session.params).toMatchObject({
      target: { kind: "new_task" },
      settings: PRESTART_SETTINGS,
      workspaceMode: "inherit",
      worktreeIntent: {
        entries: [
          {
            kind: "local",
            workspacePath: "/work/app",
            repoIdentifier: null,
            isPrimary: true,
          },
        ],
      },
    });
    expect(session.params.epicId).toMatch(UUID);
    expect(session.params.chatId).toMatch(UUID);
    expect(pins.held).toBe(1);
  });

  it("names the task as the epic for a chat inside it", () => {
    const composer = mountComposer(
      draftOf({
        launch: prestartLaunch({
          target: {
            kind: "task_chat",
            epicId: "5d6c1e0a-7d52-4a53-9b0e-6a6d0a1d9a11",
          },
        }),
      }),
    );
    composer.edit();

    expect(onlyLive(clients.a).params).toMatchObject({
      epicId: "5d6c1e0a-7d52-4a53-9b0e-6a6d0a1d9a11",
      target: { kind: "task_chat" },
    });
  });

  const importIntent: NewChatLaunch["worktreeIntent"] = {
    entries: [
      {
        kind: "import",
        workspacePath: "/work/app",
        worktreePath: "/work/app-worktree",
        repoIdentifier: null,
        isPrimary: true,
      },
    ],
  };

  it.each<[string, Partial<NewChatLaunch>, NewChatLaunch["worktreeIntent"]]>([
    [
      "a draft that carries a worktree intent",
      { worktreeIntent: importIntent },
      importIntent,
    ],
    [
      "a folderless draft",
      { workspaceMode: "folderless", workspaceFolders: [] },
      null,
    ],
    [
      "a chat inside a task",
      {
        target: {
          kind: "task_chat",
          epicId: "5d6c1e0a-7d52-4a53-9b0e-6a6d0a1d9a11",
        },
      },
      null,
    ],
  ])("sends the launch's own intent for %s", (_name, change, sent) => {
    const composer = mountComposer(draftOf({ launch: prestartLaunch(change) }));

    composer.edit();

    expect(onlyLive(clients.a).params.worktreeIntent).toEqual(sent);
  });

  it("closes when the draft is cleared and opens a new stream, with new ids, on the next edit", () => {
    const composer = mountComposer(draftOf({}));
    composer.edit();
    const first = onlyLive(clients.a);

    composer.update(draftOf({ eligible: false }));
    expect(first.closed).toBe(true);
    expect(pins.held).toBe(0);
    expect(composer.isEdited()).toBe(false);

    composer.update(draftOf({}));
    expect(clients.a.live).toHaveLength(0);

    composer.edit();
    const second = onlyLive(clients.a);
    expect(second.params.chatId).not.toBe(first.params.chatId);
    expect(second.params.epicId).not.toBe(first.params.epicId);
  });

  it("closes when the composer unmounts", () => {
    const composer = mountComposer(draftOf({}));
    composer.edit();
    const session = onlyLive(clients.a);

    composer.unmount();

    expect(session.closed).toBe(true);
    expect(pins.held).toBe(0);
  });
});

describe("launch changes", () => {
  const variants: ReadonlyArray<[string, Partial<NewChatLaunch>]> = [
    ["model", { settings: { ...PRESTART_SETTINGS, model: "opus" } }],
    [
      "reasoning effort",
      { settings: { ...PRESTART_SETTINGS, reasoningEffort: "high" } },
    ],
    [
      "service tier",
      { settings: { ...PRESTART_SETTINGS, serviceTier: "fast" } },
    ],
    ["profile", { settings: { ...PRESTART_SETTINGS, profileId: "profile-2" } }],
    ["folder", { workspaceFolders: ["/work/other"] }],
    ["folder order", { workspaceFolders: ["/work/b", "/work/app"] }],
    ["workspace mode", { workspaceMode: "folderless", workspaceFolders: [] }],
    [
      "worktree intent",
      {
        worktreeIntent: {
          entries: [
            {
              kind: "local",
              workspacePath: "/work/app",
              repoIdentifier: null,
              isPrimary: true,
            },
          ],
        },
      },
    ],
  ];

  it.each(variants)(
    "a %s change replaces the stream with one with new ids",
    (_name, change) => {
      const composer = mountComposer(draftOf({}));
      composer.edit();
      const first = onlyLive(clients.a);

      composer.update(draftOf({ launch: prestartLaunch(change) }));

      expect(first.closed).toBe(true);
      const second = onlyLive(clients.a);
      expect(second.params.chatId).not.toBe(first.params.chatId);
      expect(second.params.epicId).not.toBe(first.params.epicId);
      expect(pins.held).toBe(1);
    },
  );

  it("a permission or ultracode change keeps the stream", () => {
    const composer = mountComposer(draftOf({}));
    composer.edit();
    const first = onlyLive(clients.a);

    composer.update(
      draftOf({
        launch: prestartLaunch({
          settings: {
            ...PRESTART_SETTINGS,
            permissionMode: "auto",
            ultracode: true,
          },
        }),
      }),
    );

    expect(onlyLive(clients.a)).toBe(first);
    expect(clients.a.sessions).toHaveLength(1);
  });

  it("a launch of null leaves the stream as it is, and the same launch returning keeps it", () => {
    const codexPending = prestartLaunch({
      settings: { ...PRESTART_SETTINGS, harnessId: "codex", model: "gpt-5" },
    });
    const composer = mountComposer(draftOf({ launch: codexPending }));
    composer.edit();
    const first = onlyLive(clients.a);

    composer.update(draftOf({ launch: null }));
    expect(onlyLive(clients.a)).toBe(first);

    composer.update(draftOf({ launch: prestartLaunch(codexPending) }));
    expect(onlyLive(clients.a)).toBe(first);
    expect(clients.a.sessions).toHaveLength(1);
  });

  it("a launch of null opens nothing before a stream exists", () => {
    const composer = mountComposer(draftOf({ launch: null }));
    composer.edit();

    expect(clients.a.sessions).toHaveLength(0);

    composer.update(draftOf({}));
    expect(onlyLive(clients.a).params.epicId).toMatch(UUID);
  });
});

describe("a stream surviving client churn", () => {
  it("is kept when the method support flaps between supported and unknown", () => {
    const composer = mountComposer(draftOf({}));
    composer.edit();
    const first = onlyLive(clients.a);

    act(() => {
      clients.a.setSupport("unknown");
    });
    act(() => {
      clients.a.setSupport("supported");
    });

    expect(onlyLive(clients.a)).toBe(first);
    expect(clients.a.sessions).toHaveLength(1);
  });

  it("is kept when the host's client object is rebuilt", () => {
    const composer = mountComposer(draftOf({}));
    composer.edit();
    const first = onlyLive(clients.a);

    const rebuilt = new FakePrestartClient("client-a-rebuilt");
    installHost("host-a", rebuilt);
    composer.update(draftOf({ launch: prestartLaunch({}) }));

    expect(first.closed).toBe(false);
    expect(rebuilt.sessions).toHaveLength(0);
  });

  it("opens nothing while the host's method is unsupported", () => {
    clients.a.setSupport("unsupported");
    const composer = mountComposer(draftOf({}));
    composer.edit();

    expect(clients.a.sessions).toHaveLength(0);
  });
});

describe("a stream the host ended", () => {
  const stops: ReadonlyArray<[string, (session: FakePrestartSession) => void]> =
    [
      ["failed", (session) => session.emitState("failed", "start_failed")],
      ["unsupported", (session) => session.emitState("unsupported", "harness")],
      ["already_sent", (session) => session.emitState("already_sent", null)],
      ["a non-idle end", (session) => session.emitState("ended", "evicted")],
      [
        "a fatal close",
        (session) =>
          session.status(
            "closed",
            {
              kind: "fatalError",
              signInVerdict: null,
              details: {
                code: "UNAUTHORIZED",
                reason: "gave up",
                incompatibleMethods: null,
                upgradeGuidance: null,
              },
            },
            null,
          ),
      ],
    ];

  describe.each(stops)("%s", (_name, stop) => {
    function stopped() {
      const composer = mountComposer(draftOf({}));
      composer.edit();
      const session = onlyLive(clients.a);
      act(() => {
        stop(session);
      });
      expect(session.closed).toBe(true);
      expect(pins.held).toBe(0);
      return composer;
    }

    it("does not reopen on an edit or a re-render of the same launch", () => {
      const composer = stopped();

      composer.edit();
      composer.update(draftOf({ launch: prestartLaunch({}) }));

      expect(clients.a.live).toHaveLength(0);
      expect(clients.a.sessions).toHaveLength(1);
    });

    it("reopens after a launch change", () => {
      const composer = stopped();

      composer.update(
        draftOf({
          launch: prestartLaunch({
            settings: { ...PRESTART_SETTINGS, model: "opus" },
          }),
        }),
      );

      expect(clients.a.live).toHaveLength(1);
    });

    it("reopens after the draft is cleared and typed again", () => {
      const composer = stopped();

      composer.update(draftOf({ eligible: false }));
      composer.update(draftOf({}));
      composer.edit();

      expect(clients.a.live).toHaveLength(1);
    });

    it("reopens on the first edit of a remounted composer", () => {
      stopped().unmount();

      const remounted = mountComposer(draftOf({}));
      expect(clients.a.live).toHaveLength(0);
      remounted.edit();

      expect(clients.a.live).toHaveLength(1);
    });
  });

  it("an idle end lets the next edit open a stream with new ids", () => {
    const composer = mountComposer(draftOf({}));
    composer.edit();
    const first = onlyLive(clients.a);

    act(() => {
      first.emitState("ended", "idle");
    });
    expect(first.closed).toBe(true);
    expect(composer.isEdited()).toBe(false);
    expect(clients.a.live).toHaveLength(0);

    composer.edit();
    const second = onlyLive(clients.a);
    expect(second.params.chatId).not.toBe(first.params.chatId);
  });
});

describe("a stream its own client closed", () => {
  const closes: ReadonlyArray<[string, StreamCloseReason | null]> = [
    ["a caller close", { kind: "caller" }],
    [
      "a CLIENT_CLOSED fatal error",
      {
        kind: "fatalError",
        signInVerdict: null,
        details: {
          code: "CLIENT_CLOSED",
          reason: "the client was closed",
          incompatibleMethods: null,
          upgradeGuidance: null,
        },
      },
    ],
  ];

  it.each(closes)(
    "after %s, the next live client for the host opens the same launch again with no new edit",
    (_name, reason) => {
      const composer = mountComposer(draftOf({}));
      composer.edit();
      const first = onlyLive(clients.a);

      act(() => {
        first.status("closed", reason, null);
        clients.a.close();
      });
      expect(first.closed).toBe(true);
      expect(pins.held).toBe(0);
      // Nothing reopens on the dead client, and no edit is asked for.
      expect(clients.a.sessions).toHaveLength(1);
      expect(composer.isEdited()).toBe(true);

      const rebuilt = new FakePrestartClient("client-a-rebuilt");
      installHost("host-a", rebuilt);
      composer.update(draftOf({}));

      const second = onlyLive(rebuilt);
      expect(second.params.settings).toEqual(first.params.settings);
      expect(second.params.workspaceMode).toBe(first.params.workspaceMode);
      expect(second.params.chatId).not.toBe(first.params.chatId);
      expect(rebuilt.sessions).toHaveLength(1);
      expect(pins.held).toBe(1);
    },
  );
});

describe("taking a stream's ids", () => {
  const launch = prestartLaunch({});

  function openStream(state: "starting" | "ready" | null) {
    const composer = mountComposer(draftOf({}));
    composer.edit();
    const session = onlyLive(clients.a);
    if (state !== null) {
      act(() => {
        session.emitState(state, null);
      });
    }
    return { composer, session };
  }

  it.each([
    ["the host has not answered", null],
    ["reported starting", "starting"],
    ["reported ready", "ready"],
  ] as const)(
    "hands over the ids of a stream %s, and keeps it open until close runs",
    (_name, state) => {
      const { session } = openStream(state);

      const ids = takeNewChatLaunchIds("draft-1", "host-a", launch);

      expect(ids.epicId).toBe(session.params.epicId);
      expect(ids.chatId).toBe(session.params.chatId);
      expect(session.closed).toBe(false);

      ids.close();
      expect(session.closed).toBe(true);
      expect(pins.held).toBe(0);
    },
  );

  it("is single-use, and nothing reopens until the next edit", () => {
    const { composer, session } = openStream("ready");
    const first = takeNewChatLaunchIds("draft-1", "host-a", launch);

    const second = takeNewChatLaunchIds("draft-1", "host-a", launch);
    expect(second.chatId).not.toBe(first.chatId);
    expect(second.epicId).toMatch(UUID);

    composer.update(draftOf({ launch: prestartLaunch({}) }));
    expect(clients.a.sessions).toHaveLength(1);
    expect(composer.isEdited()).toBe(false);

    composer.edit();
    expect(clients.a.sessions).toHaveLength(2);
    expect(clients.a.sessions[1]?.params.chatId).not.toBe(
      session.params.chatId,
    );
    expect(session.closed).toBe(false);
  });

  it("gives fresh ids and closes a stream opened for a different launch", () => {
    const { session } = openStream("ready");

    const ids = takeNewChatLaunchIds(
      "draft-1",
      "host-a",
      prestartLaunch({ settings: { ...PRESTART_SETTINGS, model: "opus" } }),
    );

    expect(session.closed).toBe(true);
    expect(ids.chatId).not.toBe(session.params.chatId);
  });

  it("gives fresh ids and closes a stream opened for a different host", () => {
    const { session } = openStream("ready");

    const ids = takeNewChatLaunchIds("draft-1", "host-b", launch);

    expect(session.closed).toBe(true);
    expect(ids.chatId).not.toBe(session.params.chatId);
  });

  it("gives a chat in a task its task's id, fresh or not", () => {
    const taskId = "5d6c1e0a-7d52-4a53-9b0e-6a6d0a1d9a11";

    const ids = takeNewChatLaunchIds(
      "no-such-draft",
      "host-a",
      prestartLaunch({ target: { kind: "task_chat", epicId: taskId } }),
    );

    expect(ids.epicId).toBe(taskId);
    expect(ids.chatId).toMatch(UUID);
    expect(() => {
      ids.close();
    }).not.toThrow();
  });

  it("gives fresh ids for a draft with no composer", () => {
    const first = takeNewChatLaunchIds("no-such-draft", "host-a", launch);
    const second = takeNewChatLaunchIds("no-such-draft", "host-a", launch);

    expect(first.epicId).toMatch(UUID);
    expect(second.chatId).not.toBe(first.chatId);
  });
});

describe("a reconnecting stream", () => {
  it("still hands over its ids after a reconnect that drops the subscription", () => {
    const composer = mountComposer(draftOf({}));
    composer.edit();
    const session = onlyLive(clients.a);
    act(() => {
      session.emitState("ready", null);
      session.status("reconnecting", null, null);
    });

    const ids = takeNewChatLaunchIds("draft-1", "host-a", prestartLaunch({}));

    expect(ids.epicId).toBe(session.params.epicId);
    expect(ids.chatId).toBe(session.params.chatId);
    expect(session.closed).toBe(false);
  });
});

describe("a stream handed to a create", () => {
  it("stays open across the composer's unmount and closes when its close runs", () => {
    const composer = mountComposer(draftOf({}));
    composer.edit();
    const session = onlyLive(clients.a);
    act(() => {
      session.emitState("ready", null);
    });
    const ids = takeNewChatLaunchIds("draft-1", "host-a", prestartLaunch({}));

    composer.unmount();
    expect(session.closed).toBe(false);
    expect(pins.held).toBe(1);

    ids.close();
    expect(session.closed).toBe(true);
    expect(pins.held).toBe(0);
  });

  it("closeAllNewChatPrestarts closes composers' streams and handed streams", () => {
    const sending = mountComposer(draftOf({ draftKey: "draft-sent" }));
    sending.edit();
    const handed = onlyLive(clients.a);
    act(() => {
      handed.emitState("ready", null);
    });
    takeNewChatLaunchIds("draft-sent", "host-a", prestartLaunch({}));

    const typing = mountComposer(draftOf({ draftKey: "draft-typing" }));
    typing.edit();
    const held = clients.a.live.find((session) => session !== handed);
    if (held === undefined) throw new Error("the second composer opened none");

    closeAllNewChatPrestarts();

    expect(handed.closed).toBe(true);
    expect(held.closed).toBe(true);
    expect(typing.isEdited()).toBe(false);
    expect(pins.held).toBe(0);
  });
});

describe("switching host", () => {
  it("closes the old host's stream and opens one on the new host's client", () => {
    const composer = mountComposer(draftOf({}));
    composer.edit();
    const first = onlyLive(clients.a);

    composer.update(draftOf({ hostId: "host-b" }));

    expect(first.closed).toBe(true);
    expect(clients.a.sessions).toHaveLength(1);
    expect(onlyLive(clients.b).params.chatId).not.toBe(first.params.chatId);
  });

  it("opens nothing on the new host until that host has a client", () => {
    prestartHosts.bindings.delete("host-b");
    const composer = mountComposer(draftOf({}));
    composer.edit();
    const first = onlyLive(clients.a);

    composer.update(draftOf({ hostId: "host-b" }));
    expect(first.closed).toBe(true);
    expect(clients.a.live).toHaveLength(0);
    expect(clients.b.sessions).toHaveLength(0);

    installHost("host-b", clients.b);
    composer.update(draftOf({ hostId: "host-b" }));

    expect(onlyLive(clients.b).params.epicId).toMatch(UUID);
    expect(clients.a.sessions).toHaveLength(1);
  });
});

describe("a draft that already shows a chat id", () => {
  /** Whether a Send now would leave the draft its id, asked before it is made. */
  const keepsId = (launch: NewChatLaunch): boolean =>
    newChatPrestartKeepsChatId("draft-1", "host-a", launch);

  // An id is used by one launch per window, so each case shows its own.
  it("starts its first stream under that id, and a Send takes it", () => {
    const chatId = "0b7f4a52-3c51-4f0d-9a1c-1a2b3c4d5e61";
    const composer = mountComposer(draftOf({ chatId }));
    composer.edit();

    expect(onlyLive(clients.a).params.chatId).toBe(chatId);
    expect(keepsId(prestartLaunch({}))).toBe(true);
    expect(
      takeNewChatPrestart("draft-1", "host-a", prestartLaunch({}))?.chatId,
    ).toBe(chatId);
  });

  it("uses a new id for the stream after a settings change", () => {
    const chatId = "0b7f4a52-3c51-4f0d-9a1c-1a2b3c4d5e62";
    const composer = mountComposer(draftOf({ chatId }));
    composer.edit();

    const launch = prestartLaunch({
      settings: { ...PRESTART_SETTINGS, model: "opus" },
    });
    composer.update(draftOf({ chatId, launch }));

    const next = onlyLive(clients.a).params.chatId;
    expect(next).toMatch(UUID);
    expect(next).not.toBe(chatId);
    expect(keepsId(launch)).toBe(false);
  });

  it.each<
    [string, string, ChatDraftPrestartState, ChatDraftPrestartReason | null]
  >([
    [
      "already has that chat",
      "0b7f4a52-3c51-4f0d-9a1c-1a2b3c4d5e65",
      "already_sent",
      null,
    ],
    [
      "starts no such agent early",
      "0b7f4a52-3c51-4f0d-9a1c-1a2b3c4d5e66",
      "unsupported",
      "harness",
    ],
  ])(
    "leaves the draft its id when the computer %s, also after a launch change",
    (_name, chatId, state, reason) => {
      const composer = mountComposer(draftOf({ chatId }));
      const launches = [
        prestartLaunch({}),
        prestartLaunch({ settings: { ...PRESTART_SETTINGS, model: "opus" } }),
      ];
      composer.edit();
      for (const launch of launches) {
        composer.update(draftOf({ chatId, launch }));
        const session = onlyLive(clients.a);
        expect(session.params.chatId).toBe(chatId);

        act(() => {
          session.emitState(state, reason);
        });

        expect(keepsId(launch)).toBe(true);
      }
      expect(takeNewChatPrestart("draft-1", "host-a", launches[1])).toBeNull();
    },
  );

  it("takes nothing when no agent was started, leaving the draft its id", () => {
    mountComposer(draftOf({ chatId: "0b7f4a52-3c51-4f0d-9a1c-1a2b3c4d5e63" }));

    expect(keepsId(prestartLaunch({}))).toBe(true);
    expect(
      takeNewChatPrestart("draft-1", "host-a", prestartLaunch({})),
    ).toBeNull();
  });

  it("takes a fresh id once its own has started an agent that is gone", () => {
    const chatId = "0b7f4a52-3c51-4f0d-9a1c-1a2b3c4d5e64";
    const composer = mountComposer(draftOf({ chatId }));
    composer.edit();
    composer.update(draftOf({ chatId, eligible: false }));

    expect(keepsId(prestartLaunch({}))).toBe(false);
    const ids = takeNewChatPrestart("draft-1", "host-a", prestartLaunch({}));

    expect(ids?.chatId).toMatch(UUID);
    expect(ids?.chatId).not.toBe(chatId);
  });
});
