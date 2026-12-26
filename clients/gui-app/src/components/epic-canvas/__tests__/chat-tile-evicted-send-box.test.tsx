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
import { act, screen, waitFor } from "@testing-library/react";
import { settleLegendList } from "@/components/chat/__tests__/legend-list-test-environment";
import { useComposerDraftStore } from "@/stores/composer/composer-draft-store";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import {
  MOCK_HOST_CLIENT,
  SAVED_CREATOR_USER_ID,
  TEAM_ENVIRONMENT_OWNER_ID,
  environmentListTestState,
} from "./chat-tile-evicted-send-mock-state";
import {
  ADMITTED_SAVED_CREATOR_ACCESS,
  CHAT_ADDRESS,
  FIRST_TEXT,
  POOL_VIEWER_ACCESS,
  TEAM_CREATOR_CHAT_SOURCE,
  TEAM_ENVIRONMENT_LIST_RESPONSE,
  CHAT_ARTIFACT,
  EPIC_ID,
  applyRestoredOwnChatRecord,
  answerHydrate,
  chatArchivedAt,
  clickSend,
  draftOf,
  hydrates,
  mountOnThePool,
  openStream,
  openStreamWith,
  pendingRows,
  putInComposer,
  resetEvictedSendFixture,
  sendFramesOf,
  settleEvictedSendHostTier,
  streams,
  teardownEvictedSendFixture,
  textInContent,
  TEAM_SANDBOX,
  justWoke,
  runsOn,
} from "./chat-tile-evicted-send-support";
import { chatDraftKey } from "@/lib/drafts/chat-draft-address";

beforeAll(settleEvictedSendHostTier);

beforeEach(resetEvictedSendFixture);

afterEach(teardownEvictedSendFixture);

/** The person's own chat, archived until its host dropped it, then restored. */
async function restoreOwnDroppedChat(
  kind: "bot" | "agent",
  refusal: "read-only-pool" | "agent",
): Promise<void> {
  const access = {
    ...POOL_VIEWER_ACCESS,
    ownerUserId: SAVED_CREATOR_USER_ID,
    refusal,
  };
  const copyAnswers = (): void => {
    openStreamWith(
      streams[0],
      { chatRole: { kind } },
      access,
      SAVED_CREATOR_USER_ID,
    );
  };
  chatArchivedAt.current = 100;
  await mountOnThePool(access, {
    ownerUserId: SAVED_CREATOR_USER_ID,
    starterUserId: SAVED_CREATOR_USER_ID,
  });
  copyAnswers();
  const task = __getOpenEpicRegistryForTests().peek(EPIC_ID);
  if (task === null) throw new Error("expected the open task");
  const listedArchivedAt = () =>
    task.store.getState().chats.byId[CHAT_ARTIFACT.id].archivedAt;
  expect(listedArchivedAt()).toBe(100);

  chatArchivedAt.current = null;
  copyAnswers();
  await applyRestoredOwnChatRecord();
  expect(listedArchivedAt()).toBeNull();
}

describe("a message sent to a chat the pool serves because its host dropped the records", () => {
  it("has Send on for the person's own dropped bot once it is restored, and sends once", async () => {
    await restoreOwnDroppedChat("bot", "read-only-pool");
    putInComposer(FIRST_TEXT);
    await settleLegendList();

    expect(screen.queryByTestId("composer-editor")).not.toBeNull();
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
    openStream(
      streams[1],
      { role: "owner", ownerUserId: SAVED_CREATOR_USER_ID, canAct: true },
      undefined,
      SAVED_CREATOR_USER_ID,
    );
    await waitFor(() => {
      expect(sendFramesOf(streams[1])).toHaveLength(1);
    });
    await settleLegendList();
    expect(textInContent(sendFramesOf(streams[1])[0].content)).toBe(FIRST_TEXT);
    expect(streams.flatMap(sendFramesOf)).toHaveLength(1);
    expect(hydrates).toHaveLength(1);
  });

  it("has no box for the person's own dropped agent chat once it is restored", async () => {
    await restoreOwnDroppedChat("agent", "agent");
    putInComposer(FIRST_TEXT);
    await settleLegendList();

    expect(screen.getByText("An earlier message")).not.toBeNull();
    expect(screen.queryByTestId("composer-editor")).toBeNull();
    expect(screen.queryByRole("button", { name: "Send" })).toBeNull();
    expect(hydrates).toEqual([]);
    expect(streams.flatMap(sendFramesOf)).toEqual([]);
  });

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

  it.each([
    { when: "with its sandbox long awake", woke: false },
    { when: "just after its sandbox woke", woke: true },
  ])(
    "has Send on and no line under a chat its running team sandbox dropped, $when",
    async ({ woke }) => {
      runsOn(TEAM_SANDBOX);
      if (woke) justWoke();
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
});
