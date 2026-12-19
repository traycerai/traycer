import {
  BOT_ID,
  EPIC_ID,
  HOST_ID,
  answer,
  messageMatch,
  panel,
  requests,
  searchInput,
} from "./task-panel-bots-search-fixture";
import { SearchPanel } from "./task-panel-bots-search-harness";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { recordNegotiatedHostManifest } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { coolAllEpics } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import {
  createLookupHost,
  LOOKUP_VIEWER,
  lookupRow,
  openLookupSessionFor,
  signInLookupViewer,
  type LookupHost,
  type LookupReply,
} from "@/lib/chats/__tests__/chat-lookup-fixture";
import { attachChatLookupTransport } from "@/lib/chats/ensure-chats-held";
import {
  __getOpenEpicRegistryForTests,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import { useAuthStore } from "@/stores/auth/auth-store";
import type { OpenedStoreForTest } from "@/stores/epics/open-epic/test-support/open-store-for-test";

const LONE_THREAD = "task-search-lone-thread";
const OTHER_CHATS = "Other bots and threads in this task";

let session: OpenedStoreForTest;
let host: LookupHost;
let detach: () => void;

/**
 * The task the search runs in is a session for the signed-in viewer that
 * holds only the bot, as a task listing only unarchived chats does, with its
 * chats read by id from `host`.
 */
beforeEach(() => {
  coolAllEpics();
  signInLookupViewer(LOOKUP_VIEWER);
  session = openLookupSessionFor(EPIC_ID);
  session.store.setState({ chatRecordListAuthoritative: true });
  session.store.getState().applyChatRecords(
    [
      lookupRow(BOT_ID, {
        chatKind: "bot",
        title: "Needle helper",
        originHostId: HOST_ID,
      }),
    ],
    null,
  );
  handleHostIds.set(session, HOST_ID);
  host = createLookupHost(13, LOOKUP_VIEWER);
  recordNegotiatedHostManifest(HOST_ID, {
    "chat.search": { major: 1, minor: 0 },
    "epic.listChatRecords": { major: 1, minor: 13 },
  });
  detach = attachChatLookupTransport(session.store, host.transport);
  act(() => {
    __getOpenEpicRegistryForTests().acquire(EPIC_ID, () => session);
  });
  host.answer = (ids): LookupReply => ({
    kind: "rows",
    chats: ids.map((id) =>
      lookupRow(id, {
        chatKind: "thread",
        threadOf: BOT_ID,
        title: "Lone thread",
        originHostId: HOST_ID,
        archived: true,
        archivedAt: 9,
      }),
    ),
    absent: [],
    notChat: [],
  });
  panel.searchHandler = () =>
    answer([
      {
        ...messageMatch(LONE_THREAD, "assistant", "the matching passage"),
        ownerUserId: LOOKUP_VIEWER,
        title: "Lone thread",
      },
    ]);
});

afterEach(() => {
  __getOpenEpicRegistryForTests().disposeAll();
  detach();
  session.dispose();
  host.queryClient.clear();
  useAuthStore.getState().setSignedOut();
});

describe("a message hit in a chat the task does not hold", () => {
  it("reads the chat by id, and lists it among the task's other chats once held", async () => {
    render(<SearchPanel />);

    await userEvent.setup().type(searchInput(), "passage");

    const region = await screen.findByRole("region", { name: OTHER_CHATS });
    expect(
      within(region).getByRole("button", { name: /Lone thread/ }),
    ).toBeDefined();
    expect(host.requests).toEqual([[LONE_THREAD]]);
  });

  it("reads nothing while the task lists every chat", async () => {
    session.store.setState({ chatListCoverage: "whole" });
    render(<SearchPanel />);

    await userEvent.setup().type(searchInput(), "passage");

    await waitFor(() => {
      expect(requests.length).toBeGreaterThan(0);
    });
    expect(host.requests).toEqual([]);
  });

  it("reads a hit whose chat id holds a NUL character as that one id", async () => {
    const nulId = "task-search\u0000lone-thread";
    panel.searchHandler = () =>
      answer([
        {
          ...messageMatch(nulId, "assistant", "the matching passage"),
          ownerUserId: LOOKUP_VIEWER,
          title: "Lone thread",
        },
      ]);
    render(<SearchPanel />);

    await userEvent.setup().type(searchInput(), "passage");

    await expect.poll(() => host.requests).toEqual([[nulId]]);
  });
});
