import "./chat-tile-evicted-send-stubs";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { toast } from "sonner";
import { isValidElement } from "react";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { settleLegendList } from "@/components/chat/__tests__/legend-list-test-environment";
import { composerDraftIsEmpty } from "@/hooks/chats/use-initial-chat-handoff-driver";
import type { ChatServing } from "@traycer/protocol/host/chat-serving/index";
import type { SentChatMessage } from "@/components/share-on-x/sent-messages";
import { useWokenSandboxStore } from "@/stores/sandboxes/woken-sandbox-store";
import { useComposerDraftStore } from "@/stores/composer/composer-draft-store";
import { installFreshIndexedDb } from "@/lib/composer/__tests__/fake-idb";
import { deviceFile } from "@/lib/composer/__tests__/file-computer-fixtures";
import { withFileOnDevice } from "@/lib/composer/landing-image-store";
import { messageFiles } from "@/lib/composer/message-files";
import {
  installHostDirectoryRows,
  resetHostDirectoryRows,
  sandboxHostEntry,
} from "@/lib/sandboxes/__tests__/sandbox-host-directory-fixture";
import {
  findFilesTestState,
  HOST_ID,
  MOCK_HOST_CLIENT,
  SAVED_CREATOR_USER_ID,
  TEAM_ENVIRONMENT_OWNER_ID,
  environmentListTestState,
  hostDirectoryTestState,
} from "./chat-tile-evicted-send-mock-state";
import {
  ADMITTED_SAVED_CREATOR_ACCESS,
  CHAT_ARTIFACT,
  CHAT_ADDRESS,
  EPIC_ID,
  FIRST_TEXT,
  HASH,
  POOL_VIEWER_ACCESS,
  SECOND_TEXT,
  TEAM_CREATOR_CHAT_SOURCE,
  TEAM_ENVIRONMENT_LIST_RESPONSE,
  acceptMessage,
  answerHydrate,
  armReconnectBetweenGrantingRenderAndEffects,
  clickSend,
  closeForGood,
  draftOf,
  expectRetainedDraftToast,
  failHydrate,
  hydrates,
  mountOnThePool,
  mountOnItsHost,
  mountOnThePoolUnanswered,
  mountTaggedOnThePool,
  observeSentMessages,
  openStream,
  openStreamInTurn,
  pendingRows,
  putInComposer,
  reconnectBetweenRenderAndEffectsHappened,
  resetEvictedSendFixture,
  retainedToasts,
  rowsWithText,
  sendFramesOf,
  serverSays,
  sessionPeers,
  settleEvictedSendHostTier,
  snapshotMessages,
  streams,
  teardownEvictedSendFixture,
  textInContent,
  textOnlyDraftOf,
} from "./chat-tile-evicted-send-support";
import type {
  Mounted,
  SnapshotMessage,
} from "./chat-tile-evicted-send-support";
import { chatDraftKey } from "@/lib/drafts/chat-draft-address";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { setEvictedTilePaneVisible } from "./chat-tile-evicted-send-pane-visibility-state";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";

/**
 * A message to a chat its host dropped the records of, through the real tile:
 * the pool serves the transcript (a copy that cannot act), the message is
 * parked and drawn as a pending send, the host is asked for the chat
 * (`epic.hydrateChat`), and once the host answers the session moves there and
 * sends the message by the ordinary road. Faked: the chat streams, the
 * serving witness's stream and the `epic.hydrateChat` RPC. Everything between
 * the composer and the transcript is the real code.
 */

type SnapshotFrame = Parameters<
  (typeof streams)[number]["callbacks"]["onSnapshot"]
>[0];

const HOST_HAS_IT: ChatServing = {
  ownerHostId: HOST_ID,
  state: "live",
  catchingUp: null,
};
const HOST_ONLY_TEXT = "Only the host has this";
const SEND_FAILED = "Couldn't send this message.";
const HOST_ONLY_MESSAGE: SnapshotMessage = {
  role: "user",
  messageId: "message-host-only",
  sender: { type: "user", userId: SAVED_CREATOR_USER_ID },
  message: {
    kind: "user",
    content: textOnlyDraftOf(HOST_ONLY_TEXT),
    browserAnnotations: [],
  },
  timestamp: 2,
  sessionAnchor: null,
};

/** `openStream` whose snapshot differs from the fixture's by `differs`. */
function openStreamWith(
  stream: (typeof streams)[number],
  differs: Partial<SnapshotFrame["snapshot"]>,
  access: Parameters<typeof openStream>[1],
  ownerUserId: string,
): void {
  const { callbacks } = stream;
  openStream(
    {
      ...stream,
      callbacks: {
        ...callbacks,
        onSnapshot: (frame) => {
          callbacks.onSnapshot({
            ...frame,
            snapshot: { ...frame.snapshot, ...differs },
          });
        },
      },
    },
    access,
    undefined,
    ownerUserId,
  );
}

beforeAll(settleEvictedSendHostTier);

beforeEach(resetEvictedSendFixture);

afterEach(teardownEvictedSendFixture);

const COMPUTER = {
  host: "computer",
  sandbox: null,
  source: TEAM_CREATOR_CHAT_SOURCE,
} as const;
const PERSONAL_SANDBOX = {
  host: "personal sandbox",
  sandbox: "personal",
  source: {
    ownerUserId: SAVED_CREATOR_USER_ID,
    starterUserId: SAVED_CREATOR_USER_ID,
  },
} as const;
const TEAM_SANDBOX = {
  host: "team sandbox",
  sandbox: "team",
  source: TEAM_CREATOR_CHAT_SOURCE,
} as const;

type DroppingHost =
  | typeof COMPUTER
  | typeof PERSONAL_SANDBOX
  | typeof TEAM_SANDBOX;

/**
 * A message held over the copy, and the host's session for it just opened:
 * the host has brought the chat's records back and has sent no snapshot.
 */
async function holdUntilTheHostsSessionOpens(
  host: DroppingHost,
  mount: typeof mountOnThePoolUnanswered,
): Promise<Mounted> {
  hostDirectoryTestState.runningSandbox = host.sandbox;
  const mounted = await mount(POOL_VIEWER_ACCESS, host.source);
  putInComposer(FIRST_TEXT);
  clickSend();
  await waitFor(() => {
    expect(pendingRows()).toHaveLength(1);
  });
  await answerHydrate(0);
  await waitFor(() => {
    expect(streams).toHaveLength(2);
  });
  return mounted;
}

/** The host's list catches up: it no longer says the chat was dropped. */
async function listNoLongerSaysDropped(): Promise<void> {
  const task = __getOpenEpicRegistryForTests().peek(EPIC_ID);
  if (task === null) throw new Error("expected the open task");
  act(() => {
    task.store
      .getState()
      .applyChatRecordEvictions([{ chatId: CHAT_ARTIFACT.id, evicted: false }]);
  });
  await settleLegendList();
  expect(task.store.getState().evictedChatIds.has(CHAT_ARTIFACT.id)).toBe(
    false,
  );
}

/** The message is back in the draft, said once, and never went out. */
async function expectHandedBack(): Promise<void> {
  await waitFor(() => {
    expect(pendingRows()).toHaveLength(0);
    expect(toast.getToasts().length).toBeGreaterThan(0);
  });
  await settleLegendList();
  expect(
    toast.getToasts().map((shown) => ("title" in shown ? shown.title : null)),
  ).toEqual([SEND_FAILED]);
  expect(
    useComposerDraftStore.getState().drafts[chatDraftKey(CHAT_ADDRESS)]
      ?.content,
  ).toEqual(draftOf(FIRST_TEXT));
  expect(streams.flatMap(sendFramesOf)).toEqual([]);
}

function expectOpenBox(): void {
  expect(screen.getAllByTestId("composer-editor")).toHaveLength(1);
  expect(screen.getByRole("button", { name: "Send" })).not.toBeNull();
}

describe("a message held for a chat its running host dropped, which the host then refuses to open", () => {
  it.each([
    { ...COMPUTER, code: "CHAT_OPEN_FAILED" },
    { ...COMPUTER, code: "FORBIDDEN" },
    { ...PERSONAL_SANDBOX, code: "CHAT_OPEN_FAILED" },
    { ...TEAM_SANDBOX, code: "FORBIDDEN" },
  ] as const)(
    "goes back to the box when a $host closes its session for good with $code before a snapshot",
    async (row) => {
      await holdUntilTheHostsSessionOpens(row, mountOnThePoolUnanswered);
      expect(pendingRows()).toHaveLength(1);

      closeForGood(row.code);

      await expectHandedBack();
      expectOpenBox();
    },
  );

  it("goes back to the draft when the list catches up before the host closes its session for good", async () => {
    await holdUntilTheHostsSessionOpens(COMPUTER, mountOnThePoolUnanswered);
    await listNoLongerSaysDropped();

    closeForGood("CHAT_OPEN_FAILED");

    await expectHandedBack();
  });

  it.each([COMPUTER, PERSONAL_SANDBOX])(
    "goes back to the box when a $host's first snapshot says the chat is now another person's",
    async (host) => {
      await holdUntilTheHostsSessionOpens(host, mountTaggedOnThePool);
      expect(pendingRows()).toHaveLength(1);

      openStream(
        streams[1],
        { ...POOL_VIEWER_ACCESS, ownerUserId: "another-person" },
        undefined,
        "another-person",
      );

      await expectHandedBack();
      expectOpenBox();
    },
  );

  it.each([
    { ...COMPUTER, list: "no longer says it was dropped", dropped: false },
    { ...TEAM_SANDBOX, list: "no longer says it was dropped", dropped: false },
    { ...COMPUTER, list: "still says it was dropped", dropped: true },
    { ...TEAM_SANDBOX, list: "still says it was dropped", dropped: true },
  ] as const)(
    "asks a $host for the chat again on the next Send and sends once, when the list $list",
    async (row) => {
      await holdUntilTheHostsSessionOpens(row, mountTaggedOnThePool);
      closeForGood("CHAT_OPEN_FAILED");
      await expectHandedBack();
      expectOpenBox();
      if (!row.dropped) await listNoLongerSaysDropped();
      expectOpenBox();

      clickSend();

      await waitFor(() => {
        expect(hydrates).toHaveLength(2);
      });
      expect(streams).toHaveLength(2);
      await answerHydrate(1);
      await waitFor(() => {
        expect(streams).toHaveLength(3);
      });
      expect(sessionPeers()).toContain(HOST_ID);
      openStream(
        streams[2],
        { role: "owner", ownerUserId: row.source.ownerUserId, canAct: true },
        undefined,
        row.source.ownerUserId,
      );
      await waitFor(() => {
        expect(sendFramesOf(streams[2])).toHaveLength(1);
      });
      await settleLegendList();
      expect(textInContent(sendFramesOf(streams[2])[0].content)).toBe(
        FIRST_TEXT,
      );
      expect(streams.flatMap(sendFramesOf)).toHaveLength(1);
      expect(hydrates).toHaveLength(2);
      expect(toast.getToasts()).toHaveLength(1);
    },
  );

  it.each(["read-only-pool", "updating"] as const)(
    "goes on waiting when the host's first snapshot answers %s",
    async (code) => {
      await holdUntilTheHostsSessionOpens(COMPUTER, mountOnThePoolUnanswered);

      openStreamWith(
        streams[1],
        { accessVerdict: { kind: "refused", code } },
        { ...POOL_VIEWER_ACCESS, ownerUserId: COMPUTER.source.ownerUserId },
        COMPUTER.source.ownerUserId,
      );
      await settleLegendList();

      expect(pendingRows()).toHaveLength(1);
      expect(composerDraftIsEmpty(CHAT_ADDRESS)).toBe(true);
      expect(toast.getToasts()).toHaveLength(0);
      expect(streams.flatMap(sendFramesOf)).toEqual([]);
      expect(streams).toHaveLength(2);
    },
  );
});

describe("a message sent to a chat the pool serves because its host dropped the records", () => {
  it.each([
    {
      cause: "a team the viewer is not in",
      source: {
        ownerUserId: "env-team-not-listed",
        starterUserId: SAVED_CREATOR_USER_ID,
      },
      environmentList: TEAM_ENVIRONMENT_LIST_RESPONSE,
    },
    {
      cause: "another person's own chat",
      source: {
        ownerUserId: "another-person",
        starterUserId: "another-person",
      },
      environmentList: TEAM_ENVIRONMENT_LIST_RESPONSE,
    },
    {
      cause: "an unanswered team list",
      source: TEAM_CREATOR_CHAT_SOURCE,
      environmentList: undefined,
    },
  ] as const)(
    "does not park a message for $cause",
    async ({ source, environmentList }) => {
      environmentListTestState.data = environmentList;
      await mountOnThePool(POOL_VIEWER_ACCESS, source);

      expect(screen.getByText("Read-only viewer.")).not.toBeNull();
      expect(screen.getByRole("button", { name: "Clone" })).not.toBeNull();
      expect(screen.queryByRole("button", { name: "Send" })).toBeNull();
      putInComposer(FIRST_TEXT);
      expect(screen.queryByRole("button", { name: "Send" })).toBeNull();
      expect(
        useComposerDraftStore.getState().drafts[chatDraftKey(CHAT_ADDRESS)]
          ?.content,
      ).toEqual(draftOf(FIRST_TEXT));
      expect(streams.flatMap(sendFramesOf)).toEqual([]);
      expect(hydrates).toEqual([]);
    },
  );

  it("has Send on for a computer's dropped chat that has no folder, and sends once", async () => {
    const answer = MOCK_HOST_CLIENT.requestWithSignal;
    const listing = vi
      .spyOn(MOCK_HOST_CLIENT, "requestWithSignal")
      .mockImplementation((method) =>
        method === "worktree.listBindingsForEpic"
          ? Promise.resolve({ rows: [] })
          : answer(method),
      );
    onTestFinished(() => {
      listing.mockRestore();
    });
    await mountOnThePool(POOL_VIEWER_ACCESS, TEAM_CREATOR_CHAT_SOURCE);
    openStreamWith(
      streams[0],
      { worktreeBinding: null },
      {
        ...POOL_VIEWER_ACCESS,
        ownerUserId: TEAM_CREATOR_CHAT_SOURCE.ownerUserId,
      },
      TEAM_CREATOR_CHAT_SOURCE.ownerUserId,
    );
    putInComposer(FIRST_TEXT);
    await settleLegendList();

    expect(
      screen
        .getByRole("button", { name: "Send" })
        .getAttribute("aria-disabled"),
    ).not.toBe("true");
    clickSend();
    await waitFor(() => {
      expect(hydrates).toHaveLength(1);
    });
    await answerHydrate(0);
    await waitFor(() => {
      expect(streams).toHaveLength(2);
    });
    openStreamWith(
      streams[1],
      { worktreeBinding: null },
      ADMITTED_SAVED_CREATOR_ACCESS,
      TEAM_ENVIRONMENT_OWNER_ID,
    );
    await waitFor(() => {
      expect(sendFramesOf(streams[1])).toHaveLength(1);
    });
    await settleLegendList();
    expect(textInContent(sendFramesOf(streams[1])[0].content)).toBe(FIRST_TEXT);
    expect(streams.flatMap(sendFramesOf)).toHaveLength(1);
    expect(hydrates).toHaveLength(1);
  });

  it("parks for a team member who did not start the chat, and sends the message once", async () => {
    await mountOnThePool(POOL_VIEWER_ACCESS, {
      ownerUserId: TEAM_ENVIRONMENT_OWNER_ID,
      starterUserId: "creator-elsewhere",
    });
    putInComposer(FIRST_TEXT);
    clickSend();
    await waitFor(() => {
      expect(pendingRows()).toHaveLength(1);
    });
    await answerHydrate(0);
    await waitFor(() => {
      expect(streams).toHaveLength(2);
    });
    openStream(
      streams[1],
      ADMITTED_SAVED_CREATOR_ACCESS,
      undefined,
      TEAM_ENVIRONMENT_OWNER_ID,
    );
    await waitFor(() => {
      expect(sendFramesOf(streams[1])).toHaveLength(1);
    });
    await settleLegendList();

    expect(sendFramesOf(streams[1])).toHaveLength(1);
    expect(sendFramesOf(streams[0])).toEqual([]);
  });

  it("has no box for a team member on an agent's chat its host dropped", async () => {
    await mountOnThePool(POOL_VIEWER_ACCESS, {
      ownerUserId: TEAM_ENVIRONMENT_OWNER_ID,
      starterUserId: "creator-elsewhere",
    });
    putInComposer(FIRST_TEXT);
    openStreamWith(
      streams[0],
      {
        chatRole: { kind: "agent" },
        accessVerdict: { kind: "refused", code: "not-owner" },
      },
      { ...POOL_VIEWER_ACCESS, ownerUserId: TEAM_ENVIRONMENT_OWNER_ID },
      TEAM_ENVIRONMENT_OWNER_ID,
    );
    await settleLegendList();

    expect(screen.getByText("An earlier message")).not.toBeNull();
    expect(screen.queryByTestId("composer-editor")).toBeNull();
    expect(screen.queryByRole("button", { name: "Send" })).toBeNull();
    expect(hydrates).toEqual([]);
    expect(streams.flatMap(sendFramesOf)).toEqual([]);
  });

  it("gives the box when the list of teams answers, without a new open", async () => {
    environmentListTestState.data = undefined;
    await mountOnThePool(POOL_VIEWER_ACCESS, TEAM_CREATOR_CHAT_SOURCE);
    expect(screen.queryByTestId("composer-editor")).toBeNull();

    act(() => {
      environmentListTestState.data = TEAM_ENVIRONMENT_LIST_RESPONSE;
      for (const listener of environmentListTestState.listeners) listener();
    });

    expect(await screen.findByTestId("composer-editor")).not.toBeNull();
    expect(streams).toHaveLength(1);
  });

  it("is drawn as pending, sent once by the host after it answers, and read back as sent", async () => {
    const reported: SentChatMessage[] = [];
    observeSentMessages(reported);
    await mountOnThePool(POOL_VIEWER_ACCESS, TEAM_CREATOR_CHAT_SOURCE);
    putInComposer(FIRST_TEXT);

    clickSend();

    // Cleared like any send, pending, nothing sent, nothing toasted.
    expect(composerDraftIsEmpty(CHAT_ADDRESS)).toBe(true);
    await waitFor(() => {
      expect(pendingRows()).toHaveLength(1);
    });
    expect(rowsWithText(FIRST_TEXT)).toHaveLength(1);
    expect(streams[0].sent).toEqual([]);
    expect(toast.getToasts()).toHaveLength(0);
    expect(reported).toEqual([]);
    await waitFor(() => {
      expect(hydrates).toHaveLength(1);
    });
    expect(hydrates[0]?.params).toEqual({
      epicId: EPIC_ID,
      chatId: CHAT_ARTIFACT.id,
    });

    // The host answers, the session moves there, and one send goes out.
    await answerHydrate(0);
    await waitFor(() => {
      expect(streams).toHaveLength(2);
    });
    openStream(
      streams[1],
      ADMITTED_SAVED_CREATOR_ACCESS,
      undefined,
      TEAM_ENVIRONMENT_OWNER_ID,
    );
    await waitFor(() => {
      expect(sendFramesOf(streams[1])).toHaveLength(1);
    });
    expect(sendFramesOf(streams[0])).toEqual([]);
    const frame = sendFramesOf(streams[1])[0];
    expect(textInContent(frame.content)).toBe(FIRST_TEXT);
    expect(JSON.stringify(frame.content)).toContain(HASH);

    // The parked row was swapped for the store's own.
    expect(pendingRows()).toHaveLength(1);
    expect(rowsWithText(FIRST_TEXT)).toHaveLength(1);

    // The host accepted it: the row is the sent message.
    acceptMessage(streams[1], frame);
    await waitFor(() => {
      expect(pendingRows()).toHaveLength(0);
    });
    expect(rowsWithText(FIRST_TEXT)).toHaveLength(1);
    expect(composerDraftIsEmpty(CHAT_ADDRESS)).toBe(true);
    expect(toast.getToasts()).toHaveLength(0);
    expect(streams).toHaveLength(2);
    expect(sendFramesOf(streams[1])).toHaveLength(1);
    expect(reported).toEqual([
      { text: FIRST_TEXT, epicId: EPIC_ID, hostId: HOST_ID },
    ]);
  });

  it.each([
    { host: "computer", sandbox: null, source: TEAM_CREATOR_CHAT_SOURCE },
    {
      host: "personal sandbox",
      sandbox: "personal",
      source: {
        ownerUserId: SAVED_CREATOR_USER_ID,
        starterUserId: SAVED_CREATOR_USER_ID,
      },
    },
    {
      host: "team sandbox",
      sandbox: "team",
      source: TEAM_CREATOR_CHAT_SOURCE,
    },
  ] as const)(
    "opens on the copy at once with its box ready, though the server never answers, and asks a running $host for the chat only to send",
    async ({ sandbox, source }) => {
      hostDirectoryTestState.runningSandbox = sandbox;
      await mountOnThePoolUnanswered(POOL_VIEWER_ACCESS, source);

      expect(screen.getAllByTestId("composer-editor")).toHaveLength(1);
      expect(sessionPeers()).toEqual([POOL_HOST_ID]);
      expect(hydrates).toEqual([]);

      putInComposer(FIRST_TEXT);
      clickSend();
      await waitFor(() => {
        expect(pendingRows()).toHaveLength(1);
        expect(hydrates).toHaveLength(1);
      });
      expect(sessionPeers()).toEqual([POOL_HOST_ID]);

      const editor = screen.getByTestId("composer-editor");
      putInComposer(SECOND_TEXT);
      await answerHydrate(0);
      await waitFor(() => {
        expect(streams).toHaveLength(2);
      });
      expect(sessionPeers()).toContain(HOST_ID);
      // The cloud's copy and its box stay until the host's copy is here.
      expect(screen.getByText("An earlier message")).not.toBeNull();
      expect(screen.getByTestId("composer-editor")).toBe(editor);
      openStream(
        streams[1],
        { role: "owner", ownerUserId: source.ownerUserId, canAct: true },
        undefined,
        source.ownerUserId,
      );
      await waitFor(() => {
        expect(sendFramesOf(streams[1])).toHaveLength(1);
      });
      await settleLegendList();
      expect(textInContent(sendFramesOf(streams[1])[0].content)).toBe(
        FIRST_TEXT,
      );
      expect(sendFramesOf(streams[1])).toHaveLength(1);
      expect(sendFramesOf(streams[0])).toEqual([]);
      expect(hydrates).toHaveLength(1);
      expect(screen.getByTestId("composer-editor")).toBe(editor);
      expect(
        useComposerDraftStore.getState().drafts[chatDraftKey(CHAT_ADDRESS)]
          ?.content,
      ).toEqual(draftOf(SECOND_TEXT));
    },
  );

  it.each([
    { when: "with its sandbox long awake", woke: false },
    { when: "just after its sandbox woke", woke: true },
  ])(
    "has Send on and no line under a chat its running team sandbox dropped, $when",
    async ({ woke }) => {
      hostDirectoryTestState.teamSandboxForCurrentChat = true;
      hostDirectoryTestState.runningSandbox = "team";
      if (woke) {
        useWokenSandboxStore.setState({
          byHostId: { [HOST_ID]: { awakeAt: Date.now(), reached: true } },
        });
        onTestFinished(() => {
          useWokenSandboxStore.setState({ byHostId: {} });
        });
      }
      await mountOnThePool(POOL_VIEWER_ACCESS, TEAM_CREATOR_CHAT_SOURCE);
      putInComposer(FIRST_TEXT);
      await settleLegendList();

      expect(
        screen
          .getByRole("button", { name: "Send" })
          .getAttribute("aria-disabled"),
      ).not.toBe("true");
      expect(screen.queryByText(/Connecting to |can’t connect/)).toBeNull();
      clickSend();
      await waitFor(() => {
        expect(hydrates).toHaveLength(1);
      });
    },
  );

  it.each([
    { box: "empty", newer: null, kept: FIRST_TEXT },
    { box: "holding a newer draft", newer: SECOND_TEXT, kept: SECOND_TEXT },
  ])(
    "gives the message back when the host refuses to bring the chat back, with the box $box",
    async ({ newer, kept }) => {
      await mountOnThePool(POOL_VIEWER_ACCESS, TEAM_CREATOR_CHAT_SOURCE);
      putInComposer(FIRST_TEXT);
      clickSend();
      await waitFor(() => {
        expect(hydrates).toHaveLength(1);
      });
      if (newer !== null) putInComposer(newer);

      await failHydrate(0);

      await waitFor(() => {
        expect(pendingRows()).toHaveLength(0);
        expect(toast.getToasts().length).toBeGreaterThan(0);
      });
      expect(
        useComposerDraftStore.getState().drafts[chatDraftKey(CHAT_ADDRESS)]
          ?.content,
      ).toEqual(draftOf(kept));
      if (newer === null) expect(retainedToasts()).toHaveLength(0);
      else expectRetainedDraftToast(FIRST_TEXT);
      expect(streams).toHaveLength(1);
    },
  );

  it("keeps the copy and its box on screen after the host answers, and has one box with the host's copy", async () => {
    await mountOnThePool(POOL_VIEWER_ACCESS, TEAM_CREATOR_CHAT_SOURCE);
    putInComposer(FIRST_TEXT);
    clickSend();
    await answerHydrate(0);
    await waitFor(() => {
      expect(streams).toHaveLength(2);
    });

    expect(screen.getByText("An earlier message")).not.toBeNull();
    expect(screen.getAllByTestId("composer-editor")).toHaveLength(1);

    snapshotMessages.push(HOST_ONLY_MESSAGE);
    openStream(
      streams[1],
      ADMITTED_SAVED_CREATOR_ACCESS,
      undefined,
      TEAM_ENVIRONMENT_OWNER_ID,
    );

    expect(await screen.findByText(HOST_ONLY_TEXT)).not.toBeNull();
    expect(screen.getAllByTestId("composer-editor")).toHaveLength(1);
  });

  it("moves to the host with no message sent once the server says the host has the chat", async () => {
    const mounted = await mountOnThePool(
      POOL_VIEWER_ACCESS,
      TEAM_CREATOR_CHAT_SOURCE,
    );

    serverSays(mounted, HOST_HAS_IT);

    await waitFor(() => {
      expect(streams).toHaveLength(2);
    });
    expect(sessionPeers()).toContain(HOST_ID);
    expect(hydrates).toEqual([]);
  });

  it("stays on the copy while the host is away, whatever the server says of the chat, and moves once the host is back", async () => {
    // The task is served by the chat's host here, so losing it replaces the
    // task's list: only the tile's own node still names the chat's owner.
    const mounted = await mountTaggedOnThePool(
      POOL_VIEWER_ACCESS,
      TEAM_CREATOR_CHAT_SOURCE,
    );
    act(() => {
      mounted.authority.goCold(HOST_ID);
    });
    serverSays(mounted, HOST_HAS_IT);
    await settleLegendList();

    expect(sessionPeers()).toEqual([POOL_HOST_ID]);
    expect(screen.getByText("An earlier message")).not.toBeNull();

    act(() => {
      mounted.authority.connectComputer(HOST_ID);
    });

    await waitFor(() => {
      expect(sessionPeers()).toContain(HOST_ID);
    });
  });

  it("holds a second message behind the first and sends both once, in order", async () => {
    await mountOnThePool(POOL_VIEWER_ACCESS, TEAM_CREATOR_CHAT_SOURCE);
    putInComposer(FIRST_TEXT);
    clickSend();
    await waitFor(() => {
      expect(hydrates).toHaveLength(1);
    });
    putInComposer(SECOND_TEXT);

    clickSend();

    await waitFor(() => {
      expect(pendingRows()).toHaveLength(2);
    });
    expect(composerDraftIsEmpty(CHAT_ADDRESS)).toBe(true);
    expect(streams[0].sent).toEqual([]);
    expect(hydrates).toHaveLength(1);

    await answerHydrate(0);
    await waitFor(() => {
      expect(streams).toHaveLength(2);
    });
    openStream(
      streams[1],
      ADMITTED_SAVED_CREATOR_ACCESS,
      undefined,
      TEAM_ENVIRONMENT_OWNER_ID,
    );
    await waitFor(() => {
      expect(sendFramesOf(streams[1])).toHaveLength(2);
    });
    await settleLegendList();
    const texts = sendFramesOf(streams[1]).map((frame) =>
      textInContent(frame.content),
    );
    expect(texts).toEqual([FIRST_TEXT, SECOND_TEXT]);
    expect(sendFramesOf(streams[0])).toEqual([]);
    expect(hydrates).toHaveLength(1);
    // In jsdom the queue panel measures a whole viewport tall, which scrolls
    // the transcript's rows out of what the list draws.
    const transcript = screen.getByTestId("chat-messages-scroll");
    transcript.scrollTop = 0;
    fireEvent.scroll(transcript);
    await settleLegendList();
    // The first send started the turn, so the second is the host's queued
    // message: each text is on screen once, the second in the queue.
    await waitFor(() => {
      expect(pendingRows()).toHaveLength(1);
      expect(rowsWithText(FIRST_TEXT)).toHaveLength(1);
      expect(rowsWithText(SECOND_TEXT)).toHaveLength(1);
      expect(
        within(screen.getByTestId("queued-message-rows")).getByText(
          SECOND_TEXT,
        ),
      ).not.toBeNull();
    });
    expect(toast.getToasts()).toHaveLength(0);
  });

  it("sends nothing when a reconnect lands between the render that saw access and its effect, and sends both once the new snapshot grants it", async () => {
    await mountOnThePool(POOL_VIEWER_ACCESS, TEAM_CREATOR_CHAT_SOURCE);
    putInComposer(FIRST_TEXT);
    clickSend();
    await waitFor(() => {
      expect(hydrates).toHaveLength(1);
    });
    putInComposer(SECOND_TEXT);
    clickSend();
    await waitFor(() => {
      expect(pendingRows()).toHaveLength(2);
    });
    await answerHydrate(0);
    await waitFor(() => {
      expect(streams).toHaveLength(2);
    });

    armReconnectBetweenGrantingRenderAndEffects();
    openStream(
      streams[1],
      ADMITTED_SAVED_CREATOR_ACCESS,
      undefined,
      TEAM_ENVIRONMENT_OWNER_ID,
    );
    await settleLegendList();

    expect(reconnectBetweenRenderAndEffectsHappened()).toBe(true);
    expect(sendFramesOf(streams[1])).toEqual([]);
    expect(pendingRows()).toHaveLength(2);

    openStream(
      streams[1],
      ADMITTED_SAVED_CREATOR_ACCESS,
      undefined,
      TEAM_ENVIRONMENT_OWNER_ID,
    );
    await waitFor(() => {
      expect(sendFramesOf(streams[1])).toHaveLength(2);
    });
    await settleLegendList();
    expect(
      sendFramesOf(streams[1]).map((frame) => textInContent(frame.content)),
    ).toEqual([FIRST_TEXT, SECOND_TEXT]);
    expect(sendFramesOf(streams[0])).toEqual([]);
    expect(toast.getToasts()).toHaveLength(0);
  });

  it("hands the parked message to the host's session while the tile is hidden and its turn streams", async () => {
    await mountOnThePool(POOL_VIEWER_ACCESS, TEAM_CREATOR_CHAT_SOURCE);
    putInComposer(FIRST_TEXT);
    clickSend();
    await waitFor(() => {
      expect(hydrates).toHaveLength(1);
    });
    setEvictedTilePaneVisible(false);

    await answerHydrate(0);
    await waitFor(() => {
      expect(streams).toHaveLength(2);
    });
    openStreamInTurn(streams[1], ADMITTED_SAVED_CREATOR_ACCESS, {
      managedCommands: undefined,
      ownerUserId: TEAM_ENVIRONMENT_OWNER_ID,
      turn: "streaming",
    });

    await waitFor(() => {
      expect(sendFramesOf(streams[1])).toHaveLength(1);
    });
    expect(textInContent(sendFramesOf(streams[1])[0].content)).toBe(FIRST_TEXT);
  });

  async function parkQueuedSendBeforeHydration(): Promise<void> {
    await mountOnItsHost(
      ADMITTED_SAVED_CREATOR_ACCESS,
      TEAM_CREATOR_CHAT_SOURCE,
    );
    putInComposer(FIRST_TEXT);
    clickSend();
    await waitFor(() => {
      expect(sendFramesOf(streams[0])).toHaveLength(1);
    });
    const failedFrame = sendFramesOf(streams[0])[0];
    act(() => {
      streams[0].callbacks.onActionAck({
        kind: "actionAck",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ARTIFACT.id,
        clientActionId: failedFrame.clientActionId,
        action: "send",
        status: "rejected",
        reason: "Chat was evicted",
        code: "CHAT_EVICTED_UNREACHABLE",
        backgroundStopTaskIds: [],
        token: null,
      });
    });

    putInComposer(SECOND_TEXT);
    clickSend();
    await waitFor(() => {
      expect(pendingRows()).toHaveLength(1);
      expect(hydrates).toHaveLength(1);
    });

    act(() => {
      streams[0].callbacks.onConnectionStatus("reconnecting", null, null, null);
      streams[0].callbacks.onConnectionStatus("open", null, null, null);
    });
  }

  async function parkOnReconnectedLiveHost(): Promise<void> {
    await parkQueuedSendBeforeHydration();
    await answerHydrate(0);
    await settleLegendList();

    expect(pendingRows()).toHaveLength(1);
    expect(rowsWithText(SECOND_TEXT)).toHaveLength(1);
    expect(sendFramesOf(streams[0])).toHaveLength(1);
  }

  it("holds a parked send across a reconnect until a snapshot confirms access, and hands it back immediately on a pre-snapshot refusal", async () => {
    await parkOnReconnectedLiveHost();

    act(() => {
      streams[0].callbacks.onAccessPublicationChanged({
        kind: "accessPublicationChanged",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ARTIFACT.id,
        chatRole: { kind: "bot" },
        accessVerdict: { kind: "refused", code: "not-owner" },
        publication: { kind: "published" },
      });
    });

    await waitFor(() => {
      expect(pendingRows()).toHaveLength(0);
    });
    expect(
      useComposerDraftStore.getState().drafts[chatDraftKey(CHAT_ADDRESS)]
        ?.content,
    ).toEqual(draftOf(SECOND_TEXT));
    expect(sendFramesOf(streams[0])).toHaveLength(1);
  });

  it("dispatches a parked send held across a reconnect once the new connection's allowed snapshot arrives", async () => {
    await parkOnReconnectedLiveHost();

    openStream(
      streams[0],
      ADMITTED_SAVED_CREATOR_ACCESS,
      undefined,
      TEAM_ENVIRONMENT_OWNER_ID,
    );

    await waitFor(() => {
      expect(sendFramesOf(streams[0])).toHaveLength(2);
    });
    const dispatched = sendFramesOf(streams[0])[1];
    expect(textInContent(dispatched.content)).toBe(SECOND_TEXT);

    acceptMessage(streams[0], dispatched);
    await waitFor(() => {
      expect(pendingRows()).toHaveLength(0);
    });
  });
  it("restores a send queued before hydration once, and never replays it, when a reconnect's refusal and allowed snapshot land in one commit", async () => {
    await parkQueuedSendBeforeHydration();

    act(() => {
      streams[0].callbacks.onAccessPublicationChanged({
        kind: "accessPublicationChanged",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ARTIFACT.id,
        chatRole: { kind: "bot" },
        accessVerdict: { kind: "refused", code: "not-owner" },
        publication: { kind: "published" },
      });
      expect(
        useComposerDraftStore.getState().drafts[chatDraftKey(CHAT_ADDRESS)]
          ?.content,
      ).toEqual(draftOf(SECOND_TEXT));
      openStream(
        streams[0],
        ADMITTED_SAVED_CREATOR_ACCESS,
        undefined,
        TEAM_ENVIRONMENT_OWNER_ID,
      );
    });
    await answerHydrate(0);
    await settleLegendList();

    expect(sendFramesOf(streams[0])).toHaveLength(1);
    await waitFor(() => {
      expect(pendingRows()).toHaveLength(0);
    });
    expect(
      useComposerDraftStore.getState().drafts[chatDraftKey(CHAT_ADDRESS)]
        ?.content,
    ).toEqual(draftOf(SECOND_TEXT));
    expect(retainedToasts()).toHaveLength(0);
  });

  describe("a hydration that finishes after its batch was handed back", () => {
    let mounted: Mounted;

    async function parkNewerBatchBehindStaleHydration(): Promise<void> {
      mounted = await mountOnThePool(
        POOL_VIEWER_ACCESS,
        TEAM_CREATOR_CHAT_SOURCE,
      );
      putInComposer(FIRST_TEXT);
      clickSend();
      await waitFor(() => {
        expect(hydrates).toHaveLength(1);
      });
      // The page going away hands the first batch back to the draft.
      act(() => {
        window.dispatchEvent(new Event("pagehide"));
      });
      await waitFor(() => {
        expect(pendingRows()).toHaveLength(0);
      });
      expect(
        useComposerDraftStore.getState().drafts[chatDraftKey(CHAT_ADDRESS)]
          ?.content,
      ).toEqual(draftOf(FIRST_TEXT));
      putInComposer(SECOND_TEXT);
      clickSend();
      // The host client sends the newer request once the older one is done, so
      // its mutation, not its RPC, is what is pending now.
      await waitFor(() => {
        expect(mutationsWithStatus("pending")).toBe(2);
      });
      expect(pendingRows()).toHaveLength(1);
    }

    function mutationsWithStatus(
      status: "pending" | "success" | "error",
    ): number {
      return mounted.queryClient
        .getMutationCache()
        .getAll()
        .filter((mutation) => mutation.state.status === status).length;
    }

    async function newerHydrationCompletes(): Promise<void> {
      await answerHydrate(1);
      await waitFor(() => {
        expect(streams).toHaveLength(2);
      });
      openStream(
        streams[1],
        ADMITTED_SAVED_CREATOR_ACCESS,
        undefined,
        TEAM_ENVIRONMENT_OWNER_ID,
      );
      await waitFor(() => {
        expect(sendFramesOf(streams[1])).toHaveLength(1);
      });
      expect(textInContent(sendFramesOf(streams[1])[0].content)).toBe(
        SECOND_TEXT,
      );
      expect(sendFramesOf(streams[0])).toEqual([]);
    }

    it("does not release the newer batch when the old hydration succeeds, and the newer one still must complete", async () => {
      await parkNewerBatchBehindStaleHydration();

      await answerHydrate(0);
      await waitFor(() => {
        expect(mutationsWithStatus("success")).toBe(1);
      });
      await settleLegendList();

      expect(streams).toHaveLength(1);
      expect(pendingRows()).toHaveLength(1);
      expect(sendFramesOf(streams[0])).toEqual([]);

      await newerHydrationCompletes();
    });

    it("neither hands back the newer batch nor adds a warning when the old hydration fails, and the newer one still must complete", async () => {
      await parkNewerBatchBehindStaleHydration();
      const toastsBefore = toast.getToasts().length;

      await failHydrate(0);
      await waitFor(() => {
        expect(mutationsWithStatus("error")).toBe(1);
      });
      await settleLegendList();

      expect(pendingRows()).toHaveLength(1);
      expect(composerDraftIsEmpty(CHAT_ADDRESS)).toBe(true);
      expect(toast.getToasts()).toHaveLength(toastsBefore);
      expect(streams).toHaveLength(1);

      await newerHydrationCompletes();
    });
  });

  describe("when a parked message names a file", () => {
    const FILE_HASH = "b".repeat(64);

    function draftWithFile(text: string, hash: string): JsonContent {
      const base = textOnlyDraftOf(text);
      return {
        ...base,
        content: [
          ...(base.content ?? []),
          {
            type: "paragraph",
            content: [
              {
                type: "fileAttachment",
                attrs: {
                  id: "file-1",
                  hash,
                  fileName: "report.pdf",
                  mediaType: "application/pdf",
                  size: 4,
                  uploadState: null,
                },
              },
            ],
          },
        ],
      };
    }

    function retainedNoticeTexts(): string[] {
      return retainedToasts().map((entry) => {
        const title: unknown = "title" in entry ? entry.title : null;
        if (
          isValidElement<{ children: unknown }>(title) &&
          typeof title.props.children === "string"
        ) {
          return title.props.children;
        }
        throw new Error("expected retained draft notice content");
      });
    }

    function nonRetainedToastTitles(): unknown[] {
      const retained = new Set(retainedToasts());
      return toast
        .getToasts()
        .filter((entry) => !retained.has(entry))
        .map((entry) => ("title" in entry ? entry.title : null));
    }

    async function parkFirstWithFileAndSecond(): Promise<JsonContent> {
      const firstDraft = draftWithFile(FIRST_TEXT, FILE_HASH);
      await mountOnThePool(POOL_VIEWER_ACCESS, TEAM_CREATOR_CHAT_SOURCE);
      act(() => {
        useComposerDraftStore
          .getState()
          .replaceDraft(CHAT_ADDRESS, firstDraft, null);
      });
      clickSend();
      await waitFor(() => {
        expect(hydrates).toHaveLength(1);
      });
      act(() => {
        useComposerDraftStore
          .getState()
          .replaceDraft(CHAT_ADDRESS, textOnlyDraftOf(SECOND_TEXT), null);
      });
      clickSend();
      await waitFor(() => {
        expect(pendingRows()).toHaveLength(2);
      });
      return firstDraft;
    }

    async function finishOnReturnedHost(): Promise<void> {
      findFilesTestState.answer = () =>
        Promise.reject(new Error("find files failed"));
      onTestFinished(() => {
        findFilesTestState.answer = null;
      });
      await answerHydrate(0);
      await waitFor(() => {
        expect(streams).toHaveLength(2);
      });
      openStream(
        streams[1],
        ADMITTED_SAVED_CREATOR_ACCESS,
        undefined,
        TEAM_ENVIRONMENT_OWNER_ID,
      );
      await waitFor(() => {
        expect(toast.getToasts().length).toBeGreaterThan(0);
        expect(pendingRows().length).toBeLessThan(2);
      });
      await settleLegendList();
    }

    it("brings the chat back, gives its team's computer the file it lacks, and then sends once", async () => {
      installFreshIndexedDb();
      installHostDirectoryRows([
        sandboxHostEntry(HOST_ID, { id: "team-1", name: "Team" }),
      ]);
      hostDirectoryTestState.runningSandbox = "team";
      const file = await deviceFile("report.pdf");
      await withFileOnDevice(file.hash, file.bytes, () => Promise.resolve());
      const steps: string[] = [];
      let stored = false;
      const computer = vi
        .spyOn(MOCK_HOST_CLIENT, "requestWithOptions")
        .mockImplementation((method) => {
          if (method.startsWith("drafts.")) steps.push(method);
          if (method === "drafts.putBlob") {
            stored = true;
            return Promise.resolve({ ok: true });
          }
          return method === "drafts.findFiles"
            ? Promise.resolve({
                missing: stored ? [] : [file.hash],
                unread: [],
              })
            : new Promise(() => {});
        });
      onTestFinished(() => {
        computer.mockRestore();
        resetHostDirectoryRows();
      });
      await mountOnThePool(POOL_VIEWER_ACCESS, TEAM_CREATOR_CHAT_SOURCE);
      act(() => {
        useComposerDraftStore
          .getState()
          .replaceDraft(
            CHAT_ADDRESS,
            draftWithFile(FIRST_TEXT, file.hash),
            null,
          );
      });
      clickSend();
      await waitFor(() => {
        expect(hydrates).toHaveLength(1);
      });
      await settleLegendList();
      expect(steps).toEqual([]);

      await answerHydrate(0);
      await waitFor(() => {
        expect(streams).toHaveLength(2);
      });
      openStream(
        streams[1],
        ADMITTED_SAVED_CREATOR_ACCESS,
        undefined,
        TEAM_ENVIRONMENT_OWNER_ID,
      );
      await waitFor(() => {
        expect(streams.flatMap(sendFramesOf)).toHaveLength(1);
      });
      await settleLegendList();

      expect(steps).toEqual([
        "drafts.findFiles",
        "drafts.putBlob",
        "drafts.findFiles",
      ]);
      const sent = streams.flatMap(sendFramesOf);
      expect(sent).toEqual(sendFramesOf(streams[1]));
      expect(sent).toHaveLength(1);
      expect(messageFiles(sent[0].content).map(({ hash }) => hash)).toEqual([
        file.hash,
      ]);
      expect(hydrates).toHaveLength(1);
      expect(composerDraftIsEmpty(CHAT_ADDRESS)).toBe(true);
      expect(toast.getToasts()).toEqual([]);
    });

    it("returns both parked messages with one file toast when the first cannot supply its file", async () => {
      const firstDraft = await parkFirstWithFileAndSecond();

      await finishOnReturnedHost();

      expect(streams.flatMap(sendFramesOf)).toEqual([]);
      expect(pendingRows()).toHaveLength(0);
      expect(
        useComposerDraftStore.getState().drafts[chatDraftKey(CHAT_ADDRESS)]
          ?.content,
      ).toEqual(firstDraft);
      expect(nonRetainedToastTitles()).toEqual([
        "Couldn't send the attached files.",
      ]);
      const notices = retainedNoticeTexts();
      expect(notices).toHaveLength(1);
      expect(notices.at(0)).toContain(SECOND_TEXT);
    });

    it("puts the file reason on the first message's notice when a newer draft holds the box", async () => {
      await parkFirstWithFileAndSecond();
      const newer = textOnlyDraftOf("a newer draft");
      act(() => {
        useComposerDraftStore
          .getState()
          .replaceDraft(CHAT_ADDRESS, newer, null);
      });

      await finishOnReturnedHost();

      expect(streams.flatMap(sendFramesOf)).toEqual([]);
      expect(pendingRows()).toHaveLength(0);
      expect(
        useComposerDraftStore.getState().drafts[chatDraftKey(CHAT_ADDRESS)]
          ?.content,
      ).toEqual(newer);
      expect(nonRetainedToastTitles()).toEqual([]);
      const notices = retainedNoticeTexts();
      expect(notices).toHaveLength(2);
      expect(notices.at(0)).toContain(FIRST_TEXT);
      expect(notices.at(0)).toContain("Couldn't send the attached files.");
      expect(notices.at(1)).toContain(SECOND_TEXT);
    });
  });
});
