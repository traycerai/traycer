import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  cleanup,
  render,
  renderHook,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { CourierChatScope } from "@/components/courier/courier-chat-scope";
import { CourierThreadChip } from "@/components/courier/courier-thread-chips";
import {
  chatProjection,
  coolAllEpics,
  rowAhead,
  warmEpic,
  warmEpicAhead,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { useMentionNamesInText } from "@/hooks/composer/use-mention-names-in-text";
import { PersonMembersContext } from "@/hooks/identity/use-person-identity";
import {
  __getOpenEpicRegistryForTests,
  EpicSessionContext,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import { useAuthStore } from "@/stores/auth/auth-store";
import { publishCourierThreadSummary } from "@/stores/courier/courier-thread-summary-store";
import { chatRecordKey } from "@/stores/epics/open-epic/chat-record-head";
import type { ChatProjection } from "@/stores/epics/open-epic/types";

const EPIC_ID = "epic-thread-preview";
const HOST_ID = "host-1";
const BOT_ID = "bot-1";
const ANCHOR_ID = "anchor-1";
const THREAD_ID = "thread-1";
const HELPER_ID = "helper-1";

const SCOPE: CourierChatScope = {
  taskId: EPIC_ID,
  chatId: BOT_ID,
  hostId: HOST_ID,
  botChatId: BOT_ID,
  botName: "Bot",
  botTitle: null,
  canCreateThread: false,
};
const VIEWER_ID = "owner-1";

function renderChips(
  botUserId: string | null,
  threads: ReadonlyArray<ChatProjection>,
): void {
  warmEpic(EPIC_ID, [
    chatProjection(BOT_ID, {
      title: "Bot",
      hostId: HOST_ID,
      userId: botUserId,
      chatKind: "bot",
    }),
    ...threads,
  ]);
  const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
  if (handle === null) throw new Error(`${EPIC_ID} is not warm`);
  handleHostIds.set(handle, HOST_ID);
  render(
    <EpicSessionContext value={handle}>
      <CourierThreadChip scope={SCOPE} anchorId={ANCHOR_ID} align="start" />
    </EpicSessionContext>,
  );
}

function admittedTeamThread(): ChatProjection {
  return chatProjection("thread-env-team", {
    title: "Team thread",
    hostId: HOST_ID,
    userId: "env_team",
    ownedByViewer: true,
    chatKind: "thread",
    threadOf: BOT_ID,
    anchorMessageId: ANCHOR_ID,
  });
}

afterEach(() => {
  cleanup();
  coolAllEpics();
  useAuthStore.setState({ profile: null });
});

it("names a mentioned chat that came ahead of the task's list as that will name it", () => {
  const { listed } = warmEpicAhead(EPIC_ID, [
    rowAhead(HELPER_ID, { title: "Release helper" }),
  ]);
  const text = `ask @chat:${EPIC_ID}/${HELPER_ID} please`;
  const { result } = renderHook(() => useMentionNamesInText(text, "dropped"));
  const before = result.current;
  expect(before).toContain("Release helper");

  listed();
  expect(result.current).toBe(before);
});

describe("a thread chip's newest-message preview", () => {
  it("keeps the underscore in the name of a mentioned agent and still drops marks around it", () => {
    warmEpic(EPIC_ID, [
      chatProjection(BOT_ID, {
        title: "Bot",
        hostId: HOST_ID,
        chatKind: "bot",
      }),
      chatProjection(THREAD_ID, {
        title: "Thread",
        hostId: HOST_ID,
        chatKind: "thread",
        threadOf: BOT_ID,
        anchorMessageId: ANCHOR_ID,
      }),
      chatProjection(HELPER_ID, { title: "release_helper", hostId: HOST_ID }),
    ]);
    const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
    if (handle === null) throw new Error(`${EPIC_ID} is not warm`);
    handleHostIds.set(handle, HOST_ID);
    publishCourierThreadSummary(
      { hostId: HOST_ID, chatId: THREAD_ID },
      {
        count: 1,
        hasHistory: true,
        newest: {
          author: "bot",
          sender: null,
          text: `**ask** @chat:${EPIC_ID}/${HELPER_ID} please`,
          at: null,
        },
      },
    );

    render(
      <EpicSessionContext value={handle}>
        <CourierThreadChip scope={SCOPE} anchorId={ANCHOR_ID} align="start" />
      </EpicSessionContext>,
    );

    expect(screen.getByTestId("courier-thread-chip").textContent).toContain(
      "ask @release_helper please",
    );
  });

  it("draws one chip per live thread of the viewer at the message, an empty title as New thread", () => {
    renderChips(null, [
      chatProjection("thread-a", {
        title: "Caching",
        hostId: HOST_ID,
        chatKind: "thread",
        threadOf: BOT_ID,
        anchorMessageId: ANCHOR_ID,
        ownedByViewer: true,
      }),
      chatProjection("thread-b", {
        title: "",
        hostId: HOST_ID,
        chatKind: "thread",
        threadOf: BOT_ID,
        anchorMessageId: ANCHOR_ID,
        ownedByViewer: true,
      }),
      chatProjection("thread-archived", {
        title: "Gone",
        hostId: HOST_ID,
        chatKind: "thread",
        threadOf: BOT_ID,
        anchorMessageId: ANCHOR_ID,
        ownedByViewer: true,
        archivedAt: 5,
      }),
    ]);

    expect(screen.getByText("Caching")).toBeTruthy();
    expect(screen.getByText("New thread")).toBeTruthy();
    expect(screen.getAllByTestId("courier-thread-chip")).toHaveLength(2);
    expect(screen.queryByText("Gone")).toBeNull();
  });

  it("does not render a chip for an admitted team thread under a viewer-owned bot when no viewer thread exists", () => {
    renderChips(VIEWER_ID, [admittedTeamThread()]);

    expect(screen.queryAllByTestId("courier-thread-chip")).toHaveLength(0);
  });

  it("renders only the viewer's own thread chip when both an admitted team thread and a viewer thread exist at the anchor", () => {
    renderChips(VIEWER_ID, [
      admittedTeamThread(),
      chatProjection("thread-viewer", {
        title: "Viewer thread",
        hostId: HOST_ID,
        userId: VIEWER_ID,
        ownedByViewer: true,
        chatKind: "thread",
        threadOf: BOT_ID,
        anchorMessageId: ANCHOR_ID,
      }),
    ]);

    expect(screen.getAllByTestId("courier-thread-chip")).toHaveLength(1);
    expect(screen.getByText("Viewer thread")).toBeTruthy();
    expect(screen.queryByText("Team thread")).toBeNull();
  });
});

describe("a thread chip nobody has written under yet", () => {
  it.each([
    ["the reader", VIEWER_ID, false, "Started by you. No replies yet."],
    [
      "a colleague",
      "user-dana",
      false,
      "Started by Dana Okafor. No replies yet.",
    ],
    ["the system", "system", false, "No replies yet."],
    [
      "a person nobody here can name",
      "user-unlisted",
      false,
      "No replies yet.",
    ],
    [
      "no one its record names, and the reader's own",
      null,
      false,
      "Started by you. No replies yet.",
    ],
    ["an outside conversation", VIEWER_ID, true, "No replies yet."],
  ])("started by %s", (_starter, starterUserId, external, words) => {
    useAuthStore.setState({
      profile: {
        userId: VIEWER_ID,
        userName: "Robin Reader",
        email: "robin@example.test",
        avatarUrl: null,
      },
    });
    warmEpic(EPIC_ID, [
      chatProjection(BOT_ID, {
        title: "Bot",
        hostId: HOST_ID,
        userId: VIEWER_ID,
        chatKind: "bot",
      }),
      chatProjection(THREAD_ID, {
        title: "Caching",
        hostId: HOST_ID,
        userId: VIEWER_ID,
        chatKind: "thread",
        threadOf: BOT_ID,
        anchorMessageId: ANCHOR_ID,
        ...(external
          ? {
              external: {
                provider: "slack",
                conversationId: "C-eng",
                title: "#eng",
                url: null,
              },
            }
          : {}),
      }),
    ]);
    const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
    if (handle === null) throw new Error(`${EPIC_ID} is not warm`);
    handleHostIds.set(handle, HOST_ID);
    handle.store.setState({
      chatRecordStarters:
        starterUserId === null
          ? {}
          : { [chatRecordKey(VIEWER_ID, HOST_ID, THREAD_ID)]: starterUserId },
    });
    publishCourierThreadSummary(
      { hostId: HOST_ID, chatId: THREAD_ID },
      { count: 0, hasHistory: false, newest: null },
    );

    render(
      <QueryClientProvider client={new QueryClient()}>
        <PersonMembersContext
          value={(userId) =>
            userId === "user-dana"
              ? { displayName: "Dana Okafor", avatarUrl: null }
              : null
          }
        >
          <EpicSessionContext value={handle}>
            <CourierThreadChip
              scope={SCOPE}
              anchorId={ANCHOR_ID}
              align="start"
            />
          </EpicSessionContext>
        </PersonMembersContext>
      </QueryClientProvider>,
    );

    expect(
      within(screen.getByTestId("courier-thread-chip")).getByText(
        /No replies yet/,
      ).textContent,
    ).toBe(words);
  });
});
