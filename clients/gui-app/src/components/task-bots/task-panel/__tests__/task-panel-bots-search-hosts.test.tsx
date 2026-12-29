import { postedJumpForChat } from "@/__tests__/posted-transcript-jump";
import {
  HOST_ID,
  EPIC_ID,
  OWNER_ID,
  OTHER_HOST_ID,
  BOT_ID,
  THREAD_ID,
  secondSearch,
  remoteHandshake,
  changeLocalOwner,
  changeRemoteOwner,
  remoteClient,
  answer,
  panel,
  queryClient,
  requests,
  messageMatch,
  enterQuery,
  tabId,
  deferredSearch,
  debouncedSearch,
  searchInput,
} from "./task-panel-bots-search-fixture";
import { BotListStatusContext } from "../task-rail-context";
import { QueryClientProvider } from "@tanstack/react-query";
import { createAuthServiceTestFixture } from "@/lib/auth/__tests__/auth-service-test-support";
import { createAppQueryClient } from "@/lib/query-client";
import type { HostRpcRegistry } from "@/lib/host";
import { HostRuntimeContext } from "@/lib/host/runtime";
import type { HostRuntimeBinding } from "@/providers/host-runtime-provider";
import { TaskMessageReader, type SourceProps } from "../task-message-reader";
import { Providers, SearchPanel } from "./task-panel-bots-search-harness";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { recordNegotiatedHostManifest } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { userEvent } from "@testing-library/user-event";
import { expect, it, onTestFinished, vi } from "vitest";
import { chatProjection } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { authQueryKeys } from "@/lib/query-keys";
import { useAuthStore } from "@/stores/auth/auth-store";
import { TILE_CONTENT_BUDGET_MS } from "@/lib/host/bounded-load-budgets";
import { TaskSearchCloudChatsContext } from "../use-teammate-task-bots";
import type { CloudChatSummaryV14 } from "@traycer/protocol/host/epic/cloud-chat-kind";
import { teammateTaskBots } from "../teammate-task-chats";
import { applyChatRecordRefUpsert } from "@/stores/epics/open-epic/chat-record-refs";
import { useChatTranscriptJumpStore } from "@/stores/chats/chat-transcript-jump-store";

const remoteId = "remote-bot";
const local = messageMatch(BOT_ID, "user", "beacon nearby");
const far = messageMatch(remoteId, "user", "beacon far away");

const teamBot: CloudChatSummaryV14 = {
  identity: {
    taskId: EPIC_ID,
    chatId: BOT_ID,
    ownerUserId: "env_shared",
  },
  ownerHostId: OTHER_HOST_ID,
  createdAt: 100,
  visibility: "task",
  title: "Team bot",
  isTitleEditedByUser: false,
  parentChatId: null,
  isArchived: false,
  runSettingsSummary: null,
  metadataUpdatedAt: 200,
  headSha256: null,
  publishedAt: null,
  throughRecordSeq: null,
  isOwnedByViewer: false,
  chatKind: "bot",
};

function addRemoteBots() {
  const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
  if (!handle) throw new Error("Expected a warm task");
  const { chats } = handle.store.getState();
  const byId = { ...chats.byId };
  const ids = [remoteId, "also-remote"];
  for (const id of ids)
    byId[id] = chatProjection(id, {
      title: id,
      userId: OWNER_ID,
      hostId: OTHER_HOST_ID,
      chatKind: "bot",
    });
  handle.store.setState({ chats: { byId, allIds: [...chats.allIds, ...ids] } });
}

async function search() {
  render(<SearchPanel />);
  await enterQuery(userEvent.setup(), "beacon");
}

it("searches the open computer and opens its hit when the ownership read fails offline", async () => {
  const queryKey = authQueryKeys.hostOwnership(null, OWNER_ID, HOST_ID);
  queryClient.removeQueries({ queryKey });
  await expect(
    queryClient.fetchQuery({
      queryKey,
      queryFn: () => Promise.reject(new Error("offline")),
    }),
  ).rejects.toThrow("offline");
  panel.searchHandler = () => answer([local]);
  render(
    <BotListStatusContext value="pending">
      <SearchPanel />
    </BotListStatusContext>,
  );
  await enterQuery(userEvent.setup(), "beacon");
  fireEvent.click(await screen.findByText(local.best.snippet.text));
  expect(requests).toHaveLength(1);
  expect(postedJumpForChat(BOT_ID, HOST_ID)?.target).toEqual({
    kind: "message",
    messageId: local.best.messageId,
  });
});

it("keeps the open computer's answer when its owner is confirmed, and drops it when the computer changes hands", async () => {
  const queryKey = authQueryKeys.hostOwnership(null, OWNER_ID, HOST_ID);
  queryClient.removeQueries({ queryKey });
  panel.searchHandler = () => answer([{ ...local, matchCount: 2 }]);
  await search();
  const expand = await screen.findByRole("button", {
    expanded: false,
    name: /2/,
  });
  const ownedBy = (id: string) =>
    act(() => {
      queryClient.setQueryData(queryKey, {
        hostId: HOST_ID,
        owner: { kind: "user", id },
      });
    });
  ownedBy(OWNER_ID);
  expect(expand.isConnected).toBe(true);
  expect(requests).toHaveLength(1);
  ownedBy("other-owner");
  expect(expand.isConnected).toBe(false);
  await screen.findByText("Message search isn't available right now.");
  expect(requests).toHaveLength(1);
});

it("clears and aborts the reader when the open computer changes hands in the app cache", async () => {
  const cache = createAppQueryClient();
  const { service } = createAuthServiceTestFixture();
  onTestFinished(() => {
    cache.clear();
    service.dispose();
  });
  const binding = {
    auth: service,
    hostClient: panel.sessionClient,
  } as HostRuntimeBinding<HostRpcRegistry>;
  const queryKey = authQueryKeys.hostOwnership(service, OWNER_ID, HOST_ID);
  const ownedBy = (id: string) => {
    cache.setQueryData(queryKey, {
      hostId: HOST_ID,
      owner: { kind: "user", id },
    });
  };
  ownedBy(OWNER_ID);
  panel.searchHandler = () => answer([local]);
  const publish = vi.fn<SourceProps["publish"]>();
  render(
    <Providers>
      <QueryClientProvider client={cache}>
        <HostRuntimeContext.Provider value={binding}>
          <TaskMessageReader
            epicId={EPIC_ID}
            hostId={HOST_ID}
            viewer={OWNER_ID}
            personal
            team={false}
            query="beacon"
            publish={publish}
          />
        </HostRuntimeContext.Provider>
      </QueryClientProvider>
    </Providers>,
  );
  await waitFor(() =>
    expect(publish.mock.lastCall?.[1]?.page?.matches).toHaveLength(1),
  );
  const peer = publish.mock.lastCall?.[1]?.peer;
  expect(peer?.current()).toBe(true);
  act(() => ownedBy("other-owner"));
  expect(peer?.current()).toBe(false);
  expect({
    clears: publish.mock.calls.filter(([, value]) => value === null).length,
    aborted: peer?.signal.aborted,
  }).toEqual({ clears: 1, aborted: true });
  expect(requests).toHaveLength(1);
});

it("drops the local result when the directory owner changes to a team with no cached ownership read", async () => {
  const queryKey = authQueryKeys.hostOwnership(null, OWNER_ID, HOST_ID);
  queryClient.removeQueries({ queryKey });
  changeLocalOwner({ kind: "user", id: OWNER_ID });
  panel.searchHandler = () => answer([{ ...local, matchCount: 2 }]);
  await search();
  const expand = await screen.findByRole("button", {
    expanded: false,
    name: /2/,
  });
  expect(queryClient.getQueryData(queryKey)).toBeUndefined();
  expect(requests).toHaveLength(1);

  act(() =>
    changeLocalOwner({ kind: "team", id: "other-team", name: "Other team" }),
  );
  expect(expand.isConnected).toBe(false);
  fireEvent.click(await screen.findByRole("button", { name: "Retry" }));
  expect(requests).toHaveLength(1);
  expect(screen.queryByText(local.best.snippet.text)).toBeNull();
});

it("does not search a remote host without ownership evidence", async () => {
  addRemoteBots();
  changeRemoteOwner(null);
  panel.searchHandler = () => answer([local]);

  await search();

  await screen.findByText(local.best.snippet.text);
  expect(secondSearch).not.toHaveBeenCalled();
  expect(screen.queryByText(far.best.snippet.text)).toBeNull();
});

it("sends nothing through the previous viewer's session when another person signs in", async () => {
  const userId = "next-viewer";
  useAuthStore.setState({ contextMetadata: { userId, username: userId } });
  const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
  if (!handle) throw new Error("Expected a warm task");
  const bot = chatProjection(BOT_ID, {
    hostId: HOST_ID,
    userId,
    chatKind: "bot",
  });
  handle.store.setState({
    chats: { byId: { [BOT_ID]: bot }, allIds: [BOT_ID] },
  });
  await search();
  await screen.findByText("Message search isn't available right now.");
  expect(requests).toEqual([]);
});

it("shows the fast answer immediately, and retries just the failed computer once for both of its bots", async () => {
  addRemoteBots();
  panel.searchHandler = () => answer([local]);
  let fail: () => void = () => {
    throw new Error("remote search did not start");
  };
  secondSearch
    .mockImplementationOnce(
      () =>
        new Promise((_, reject) => {
          fail = () => reject(new Error("offline"));
        }),
    )
    .mockReturnValue(answer([far]));
  await search();
  await screen.findByText(local.best.snippet.text);
  expect(secondSearch).toHaveBeenCalledTimes(1);
  act(fail);
  await screen.findByText("Some hosts could not be searched.");
  fireEvent.click(screen.getByRole("button", { name: "Retry" }));
  await screen.findByText(far.best.snippet.text);
  expect(screen.getByText(local.best.snippet.text)).toBeTruthy();
  expect(requests).toHaveLength(1);
  expect(secondSearch).toHaveBeenCalledTimes(2);
});

it("keeps the first page through a failed second page, ignores a double click and retries the opaque cursor", async () => {
  let attempts = 0;
  panel.searchHandler = ({ messageCursor }) => {
    if (messageCursor === null)
      return { ...answer([local]), messageNextCursor: "next/not-a-number" };
    if (++attempts === 1) throw new Error("lost connection");
    return answer([messageMatch(THREAD_ID, "user", "another beacon")]);
  };
  await search();
  const more = await screen.findByRole("button", { name: "Show more matches" });
  act(() => {
    more.click();
    more.click();
  });
  await screen.findByRole("alert");
  expect(screen.getByText(local.best.snippet.text)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Retry" }));
  await screen.findByText("another beacon");
  expect(requests.map((row) => row.cursor)).toEqual([
    null,
    "next/not-a-number",
    "next/not-a-number",
  ]);
});

it("follows a 1.0 title cursor even when only page two names the message, and the local title differs", async () => {
  recordNegotiatedHostManifest(HOST_ID, {
    "chat.search": { major: 1, minor: 0 },
  });
  panel.searchHandler = ({ scope, chatCursor }) => {
    if (scope.kind === "chat") return answer([local]);
    return chatCursor === null
      ? { ...answer([]), chatNextCursor: "titles-2" }
      : {
          ...answer([]),
          chatMatches: [
            {
              ...local,
              title: "beacon from the index",
              titleHighlights: [],
              messageMatchCount: 1,
            },
          ],
        };
  };
  await search();
  await screen.findByText(local.best.snippet.text);
  expect(requests).toHaveLength(3);
  expect(
    requests.every((row) => row.tiers?.includes("assistant") !== true),
  ).toBe(true);
});

it.each(["owner", "team", "sign-out", "query"])(
  "cancels before transport dispatch on a change of %s",
  async (change) => {
    addRemoteBots();
    let release: () => void = () => undefined;
    remoteHandshake.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          release = resolve;
        }),
    );
    await search();
    await waitFor(() => expect(remoteHandshake).toHaveBeenCalledTimes(1));
    const old = remoteHandshake.mock.calls[0][0];
    act(() => {
      if (change === "team")
        changeRemoteOwner({ kind: "team", id: "new-team", name: "New" });
      if (change === "owner")
        changeRemoteOwner({ kind: "user", id: "someone-else" });
      if (change === "sign-out") {
        const saved = useAuthStore.getState();
        useAuthStore.setState({ status: "signed-out", contextMetadata: null });
        useAuthStore.setState(saved);
      }
      if (change === "query")
        fireEvent.change(searchInput(), { target: { value: "x" } });
    });
    expect(old.aborted).toBe(true);
    await act(async () => {
      release();
      await Promise.resolve();
    });
    if (change === "owner" || change === "team") {
      fireEvent.click(await screen.findByRole("button", { name: "Retry" }));
      expect(remoteHandshake).toHaveBeenCalledTimes(1);
    }
    expect(secondSearch).toHaveBeenCalledTimes(change === "sign-out" ? 1 : 0);
  },
);

it("keeps a good answer after a 15 second handshake timeout", async () => {
  addRemoteBots();
  remoteHandshake.mockImplementationOnce(
    () => new Promise<void>(() => undefined),
  );
  panel.searchHandler = () => answer([local]);
  const timer = vi.spyOn(window, "setTimeout");
  try {
    await search();
    await screen.findByText(local.best.snippet.text);
    const deadline = timer.mock.calls.findLast(
      ([, ms]) => ms === TILE_CONTENT_BUDGET_MS,
    )?.[0];
    if (typeof deadline !== "function")
      throw new Error("missing search deadline");
    act(() => {
      deadline();
    });
    await screen.findByText("Some hosts could not be searched.");
    expect(screen.getByText(local.best.snippet.text)).toBeTruthy();
    expect(remoteHandshake.mock.calls[0][0].aborted).toBe(true);
  } finally {
    timer.mockRestore();
  }
});

it("opens the team result on its own computer when the personal bot has the same id", async () => {
  changeRemoteOwner({ kind: "team", id: "team", name: "Design" });
  panel.teammates = teammateTaskBots([teamBot], new Set());
  const held = __getOpenEpicRegistryForTests().peek(EPIC_ID);
  if (held === null) throw new Error("expected a warm task");
  const publicId = "agt-team-bot";
  held.store.setState(({ chatRecordRefs }) => ({
    chatRecordRefs: applyChatRecordRefUpsert(
      chatRecordRefs,
      {
        chatId: BOT_ID,
        ownerUserId: teamBot.identity.ownerUserId,
        originHostId: OTHER_HOST_ID,
        ownerEpoch: 1,
        publicId,
        title: teamBot.title ?? "",
        pendingMove: false,
        runSettingsSummary: null,
      },
      true,
    ),
  }));
  secondSearch.mockReturnValue(
    answer([
      {
        ...messageMatch(BOT_ID, "user", "team beacon"),
        ownerUserId: "env_shared",
      },
    ]),
  );
  const canvas = useEpicCanvasStore.getState();
  const viewId = canvas.resolveTargetTabForEpic(EPIC_ID, undefined);
  canvas.openTileInTab(viewId, {
    type: "chat",
    id: BOT_ID,
    instanceId: "personal-bot",
    name: "Personal bot",
    hostId: HOST_ID,
  });
  await search();
  fireEvent.click(await screen.findByText("team beacon"));
  const tiles = Object.values(
    useEpicCanvasStore.getState().canvasByTabId[viewId]?.tilesByInstanceId ??
      {},
  );
  const receiver = tiles.find((tile) => tile?.hostId === OTHER_HOST_ID);
  if (receiver === undefined) throw new Error("expected the team bot tab");
  const jumps = useChatTranscriptJumpStore.getState().requestsByTileId;
  expect(Object.keys(jumps)).toEqual([receiver.instanceId]);
  expect(jumps[receiver.instanceId]).toMatchObject({
    publicId,
    target: { kind: "message", messageId: BOT_ID + "-message" },
  });
});

it("does not announce a complete empty search from a prompt-only host", async () => {
  recordNegotiatedHostManifest(HOST_ID, {
    "chat.search": { major: 1, minor: 0 },
  });
  await search();
  await screen.findByText("No bots or threads match your search.");
  expect(screen.queryByText("…and no messages match.")).toBeNull();
  expect(
    screen
      .getAllByRole("status")
      .every((el) => !el.textContent.includes("match")),
  ).toBe(true);
});

it("stops at a repeated cursor and keeps the first answer through a retry of that step", async () => {
  let repeat = true;
  panel.searchHandler = ({ messageCursor }) =>
    messageCursor === null
      ? { ...answer([local]), messageNextCursor: "opaque" }
      : { ...answer([]), messageNextCursor: repeat ? "opaque" : null };
  await search();
  fireEvent.click(
    await screen.findByRole("button", { name: "Show more matches" }),
  );
  await screen.findByRole("alert");
  expect(requests).toHaveLength(2);
  repeat = false;
  fireEvent.click(screen.getByRole("button", { name: "Retry" }));
  await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
  expect(requests.map((row) => row.cursor)).toEqual([null, "opaque", "opaque"]);
  expect(screen.getByText(local.best.snippet.text)).toBeTruthy();
});

it("refuses a second owner's expansion with the same task and chat ids", async () => {
  addRemoteBots();
  secondSearch.mockImplementation(({ scope }) =>
    scope.kind === "chat"
      ? answer([
          {
            ...far,
            ownerUserId: "env_different",
            messages: [messageMatch(remoteId, "user", "wrong owner").best],
          },
        ])
      : answer([{ ...far, matchCount: 2 }]),
  );
  await search();
  fireEvent.click(
    await screen.findByRole("button", { expanded: false, name: /2/ }),
  );
  await screen.findByText("Message search isn't available right now.");
  expect(screen.queryByText("wrong owner")).toBeNull();
  expect(secondSearch).toHaveBeenCalledTimes(2);
  expect(requests).toHaveLength(1);
});

it("does not move a focused result to a late answer on a different computer", async () => {
  addRemoteBots();
  let release: () => void = () => {
    throw new Error("local computer was never asked");
  };
  panel.searchHandler = () =>
    new Promise((resolve) => {
      release = () => {
        resolve(answer([local]));
      };
    });
  secondSearch.mockReturnValue(answer([far]));
  await search();
  const remoteRow = await screen.findByTestId("task-panel-bots-search-message");
  remoteRow.focus();
  await act(async () => {
    release();
    await Promise.resolve();
  });
  await screen.findByText(local.best.snippet.text);
  expect(document.activeElement).toBe(remoteRow);
  await userEvent.setup().keyboard("{Enter}");
  expect(postedJumpForChat(remoteId, OTHER_HOST_ID)?.target).toEqual({
    kind: "message",
    messageId: far.best.messageId,
  });
});

it("drops a queued title click on sign-out even if its viewer signs straight back in", async () => {
  const user = userEvent.setup();
  panel.searchHandler = ({ query }) => answer(query === "fresh" ? [local] : []);
  render(<SearchPanel />);
  try {
    await enterQuery(user, "Needle");
    act(() => {
      deferredSearch.setHeldQuery("Needle");
      debouncedSearch.setHeldQuery("Needle");
    });
    fireEvent.change(searchInput(), { target: { value: "fresh" } });
    await user.click(screen.getByRole("button", { name: /Needle helper/ }));
    act(() => {
      const saved = useAuthStore.getState();
      useAuthStore.setState({ status: "signed-out", contextMetadata: null });
      useAuthStore.setState(saved);
      deferredSearch.setHeldQuery("fresh");
      debouncedSearch.setHeldQuery("fresh");
    });
    await screen.findByText(local.best.snippet.text);
    expect(
      Object.values(
        useEpicCanvasStore.getState().canvasByTabId[tabId]?.tilesByInstanceId ??
          {},
      ).some((tile) => tile?.id === BOT_ID),
    ).toBe(false);
    expect(useChatTranscriptJumpStore.getState().requestsByTileId).toEqual({});
  } finally {
    act(() => {
      deferredSearch.setHeldQuery(null);
      debouncedSearch.setHeldQuery(null);
    });
  }
});

it.each(["another computer", "the open task's own computer"])(
  "drops an expandable result on loss of access to %s and keeps Retry off it",
  async (computer) => {
    addRemoteBots();
    if (computer !== "another computer") {
      panel.sessionHostId = OTHER_HOST_ID;
      panel.sessionClient = remoteClient;
    }
    secondSearch.mockReturnValue(answer([{ ...far, matchCount: 2 }]));
    await search();
    const expand = await screen.findByRole("button", {
      expanded: false,
      name: /2/,
    });
    const handshakes = remoteHandshake.mock.calls.length;
    act(() => changeRemoteOwner({ kind: "user", id: "other-owner" }));
    expect(expand.isConnected).toBe(false);
    fireEvent.click(expand);
    fireEvent.click(await screen.findByRole("button", { name: "Retry" }));
    expect(secondSearch).toHaveBeenCalledTimes(1);
    expect(remoteHandshake).toHaveBeenCalledTimes(handshakes);
    expect(screen.queryByText(far.best.snippet.text)).toBeNull();
  },
);

it("waits for discovery before announcing no messages", async () => {
  const { rerender } = render(
    <BotListStatusContext value="pending">
      <SearchPanel />
    </BotListStatusContext>,
  );
  await enterQuery(userEvent.setup(), "beacon");
  await waitFor(() => expect(requests).toHaveLength(1));
  expect(screen.queryByText("…and no messages match.")).toBeNull();
  rerender(
    <BotListStatusContext value="complete">
      <SearchPanel />
    </BotListStatusContext>,
  );
  await screen.findByText("…and no messages match.");
});

it("starts a partial index over without discarding earlier hits or retrying the healthy computer", async () => {
  addRemoteBots();
  panel.searchHandler = () => answer([local]);
  secondSearch
    .mockReturnValueOnce({
      ...answer([far]),
      indexState: "partial",
      messageNextCursor: "obsolete",
    })
    .mockReturnValueOnce({ ...answer([]), indexState: "partial" })
    .mockReturnValue(answer([far]));
  await search();
  await screen.findByText(far.best.snippet.text);
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: "Retry" }));
  await screen.findByText("Some hosts could not be searched.");
  expect(screen.getByText(far.best.snippet.text)).toBeTruthy();
  await user.click(screen.getByRole("button", { name: "Retry" }));
  await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
  expect(screen.getAllByText(far.best.snippet.text)).toHaveLength(1);
  expect(
    secondSearch.mock.calls.map(([params]) => params.messageCursor),
  ).toEqual([null, null, null]);
  expect(requests).toHaveLength(1);
});

it.each(["bot", "thread"] as const)(
  "finds a computer recorded only by an archived team %s and jumps to the matched message",
  async (chatKind) => {
    changeRemoteOwner({ kind: "team", id: "team", name: "Design" });
    const archived = {
      ...teamBot,
      identity: { ...teamBot.identity, chatId: remoteId },
      isArchived: true,
      chatKind,
      ...(chatKind === "thread" ? { threadOf: "archived-parent" } : {}),
    };
    panel.teammates = teammateTaskBots([archived], new Set());
    expect(panel.teammates).toHaveLength(0);
    secondSearch.mockReturnValue(
      answer([{ ...far, ownerUserId: "env_shared" }]),
    );
    render(
      <TaskSearchCloudChatsContext value={[archived]}>
        <SearchPanel />
      </TaskSearchCloudChatsContext>,
    );
    await enterQuery(userEvent.setup(), "beacon");
    const hit = await screen.findByText(far.best.snippet.text);
    expect(
      screen
        .getByRole("region", { name: "Other bots and threads in this task" })
        .contains(hit),
    ).toBe(true);
    expect(secondSearch).toHaveBeenCalledTimes(1);
    expect(screen.queryByText("…and no messages match.")).toBeNull();
    fireEvent.click(hit);
    expect(postedJumpForChat(remoteId, OTHER_HOST_ID)?.target).toEqual({
      kind: "message",
      messageId: far.best.messageId,
    });
  },
);

it("keeps reading past a stale title count and retries from fresh titles on 1.0", async () => {
  recordNegotiatedHostManifest(HOST_ID, {
    "chat.search": { major: 1, minor: 0 },
  });
  const later = messageMatch(THREAD_ID, "user", "beacon later");
  const steps: string[] = [];
  panel.searchHandler = ({ scope }) => {
    if (scope.kind === "chat") {
      steps.push(scope.chatId);
      return scope.chatId === THREAD_ID ? answer([later]) : answer([]);
    }
    steps.push("titles");
    return {
      ...answer([]),
      chatMatches: (steps.length === 1 ? [local, later] : [later]).map((m) => ({
        ...m,
        titleHighlights: [],
        messageMatchCount: 1,
      })),
    };
  };
  await search();
  await screen.findByText(later.best.snippet.text);
  expect(steps).toEqual(["titles", BOT_ID, THREAD_ID]);
  await screen.findByText("Some hosts could not be searched.");
  fireEvent.click(screen.getByRole("button", { name: "Retry" }));
  await waitFor(() =>
    expect(steps).toEqual(["titles", BOT_ID, THREAD_ID, "titles", THREAD_ID]),
  );
  expect(screen.getAllByText(later.best.snippet.text)).toHaveLength(1);
  expect(screen.queryByRole("alert")).toBeNull();
});

it("keeps coverage incomplete for an unlisted archive with no stated kind", async () => {
  changeRemoteOwner({ kind: "team", id: "team", name: "Design" });
  const archived = {
    ...teamBot,
    identity: { ...teamBot.identity, chatId: remoteId },
    chatKind: undefined,
    isArchived: true,
  };
  render(
    <TaskSearchCloudChatsContext value={[archived]}>
      <SearchPanel />
    </TaskSearchCloudChatsContext>,
  );
  await enterQuery(userEvent.setup(), "beacon");
  await screen.findByText("Some hosts could not be searched.");
  fireEvent.click(screen.getByRole("button", { name: "Retry" }));
  expect(secondSearch).not.toHaveBeenCalled();
  expect(screen.queryByText("…and no messages match.")).toBeNull();
});

it("retries a failed legacy detail without starting the title list over", async () => {
  recordNegotiatedHostManifest(HOST_ID, {
    "chat.search": { major: 1, minor: 1 },
  });
  const steps: string[] = [];
  panel.searchHandler = ({ scope }) => {
    if (scope.kind === "chat") {
      steps.push(scope.chatId);
      if (steps.length === 2) throw new Error("offline");
      return answer([local]);
    }
    steps.push("titles");
    return {
      ...answer([]),
      chatMatches: [{ ...local, titleHighlights: [], messageMatchCount: 1 }],
    };
  };
  await search();
  await screen.findByText("Some hosts could not be searched.");
  expect(steps).toEqual(["titles", BOT_ID]);
  fireEvent.click(screen.getByRole("button", { name: "Retry" }));
  await screen.findByText(local.best.snippet.text);
  expect(steps).toEqual(["titles", BOT_ID, BOT_ID]);
  expect(screen.queryByRole("alert")).toBeNull();
});
