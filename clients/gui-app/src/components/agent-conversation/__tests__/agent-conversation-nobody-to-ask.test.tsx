import {
  act,
  fireEvent,
  render,
  screen,
  type RenderResult,
} from "@testing-library/react";
import { describe, expect, it } from "vitest";
import {
  PROFILE,
  AUTH_CONTEXT,
  CHAT_A,
  CHAT_B,
  chatMessagesFixture,
  feedConfiguration,
  openerCalls,
  type PairReadPageFixture,
  pairReadFixture,
  configureFeed,
  tile,
  openTask,
  setup,
  sent,
  pageAt,
  holdInSharedFeed,
  claimSharedFeed,
  reads,
  openedFeed,
  publish,
  endStreams,
  onlyPage,
  rowTop,
  readUpFrom,
  expectUnavailable,
  NODE,
} from "./agent-conversation-tab-test-support";
import { useAgentConversationFocus } from "../agent-conversation-focus";
import { useAuthStore } from "@/stores/auth/auth-store";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";
import { settleLegendList } from "@/components/chat/__tests__/legend-list-test-environment";
import { deferred, pairCursor } from "./pair-read-fixtures";

describe("a conversation with nobody to ask", () => {
  it("lets End retire a waiting link while the shared rows are drawn", async () => {
    await holdInSharedFeed([sent(50, "Shared row")]);
    configureFeed([], [], "host-a", false);
    act(() =>
      useAgentConversationFocus.getState().focus(NODE.id, {
        kind: "receipt",
        messageId: "receipt-32",
        senderAgentId: CHAT_A,
        receiverAgentId: CHAT_B,
      }),
    );
    setup(true, true);
    await settleLegendList();
    expect(useAgentConversationFocus.getState().targets[NODE.id]).toBeDefined();
    expect(chatMessagesFixture.viewport?.requestNewest).toBeTypeOf("function");
    fireEvent.keyDown(screen.getByText("Shared row"), { key: "End" });
    expect(
      useAgentConversationFocus.getState().targets[NODE.id],
    ).toBeUndefined();
    expect(pairReadFixture.requests).toHaveLength(0);
  });

  describe.each([
    {
      loss: "the session loses its verdict",
      lose: () =>
        act(() =>
          useAuthStore.getState().setUnverifiedSession(PROFILE, AUTH_CONTEXT),
        ),
      restore: () =>
        act(() =>
          useAuthStore.getState().setSignedIn(PROFILE, AUTH_CONTEXT, []),
        ),
    },
    {
      loss: "the last computer is offline, still listed",
      lose: (handle: OpenEpicStoreHandle, view: RenderResult) => {
        configureFeed([], ["host-a"], "host-a", false);
        feedConfiguration.offlineHostIds = ["host-a"];
        view.rerender(tile(handle));
        endStreams();
      },
      restore: (handle: OpenEpicStoreHandle, view: RenderResult) => {
        configureFeed(["host-a"], ["host-a"], "host-a", false);
        view.rerender(tile(handle));
      },
    },
    {
      loss: "the last computer is removed",
      lose: (handle: OpenEpicStoreHandle, view: RenderResult) => {
        configureFeed([], [], "host-a", false);
        view.rerender(tile(handle));
        endStreams();
      },
      restore: (handle: OpenEpicStoreHandle, view: RenderResult) => {
        configureFeed(["host-a"], ["host-a"], "host-a", false);
        view.rerender(tile(handle));
      },
    },
  ])("once $loss", ({ lose, restore }) => {
    it("draws what the task's shared feed holds in a tab opened then", async () => {
      await holdInSharedFeed([sent(50, "Shared row")]);
      const handle = openTask(true);
      const view = render(<div />);
      lose(handle, view);

      view.rerender(tile(handle));
      await settleLegendList();

      expect(screen.getByText("Shared row")).toBeTruthy();
      expect(pairReadFixture.requests).toHaveLength(0);
    });

    it("draws its page row and nothing of the shared feed once it has read", async () => {
      await holdInSharedFeed([sent(50, "Shared row")]);
      pairReadFixture.pages = [onlyPage("Page row")];
      const { handle, view } = setup(true, true);
      await reads(1);

      lose(handle, view);
      await settleLegendList();

      expect(screen.getByText("Page row")).toBeTruthy();
      expect(screen.queryByText("Shared row")).toBeNull();
    });

    it("reads the pages once it returns, over a shared feed that is reconnecting", async () => {
      const shared = await claimSharedFeed([sent(50, "Shared row")]);
      act(() => shared.request.handlers.onStatus("reconnecting"));
      await publish();
      const handle = openTask(true);
      const view = render(<div />);
      lose(handle, view);
      view.rerender(tile(handle));
      await settleLegendList();
      expectUnavailable();
      expect(screen.getByText("Shared row")).toBeTruthy();
      expect(pairReadFixture.requests).toHaveLength(0);
      expect(openerCalls.calls).toHaveLength(0);

      pairReadFixture.pages = [onlyPage("Newer row")];
      restore(handle, view);
      await reads(1);
      const feed = await openedFeed(0);

      expect(screen.getByText("Newer row")).toBeTruthy();
      expect(feed.readSinceCursor()).toEqual(pairCursor(101));
      expect(openerCalls.calls).toHaveLength(1);
    });

    it("draws the messages of a shared feed made after the tab was drawn", async () => {
      const handle = openTask(true);
      const view = render(<div />);
      lose(handle, view);
      view.rerender(tile(handle));
      await settleLegendList();
      expect(screen.queryByText("Shared row")).toBeNull();

      await holdInSharedFeed([sent(50, "Shared row")]);
      await settleLegendList();

      expect(screen.getByText("Shared row")).toBeTruthy();
    });

    it("keeps the reader's row in place while nobody can be asked and once one can", async () => {
      const rows = Array.from({ length: 40 }, (_, index) =>
        sent(60 + index, `Row ${String(60 + index)}`),
      );
      pairReadFixture.pages = [pageAt(rows, 99)];
      const { handle, view } = setup(true, true);
      await reads(1);
      await openedFeed(0);
      readUpFrom("Row 99", 900);
      await settleLegendList();
      const top = rowTop("Row 89");

      lose(handle, view);
      await settleLegendList();
      expect(rowTop("Row 89")).toBe(top);

      restore(handle, view);
      const back = await openedFeed(1);
      await settleLegendList();

      expect(rowTop("Row 89")).toBe(top);
      expect(back.readSinceCursor()).toEqual(pairCursor(99));
      expect(pairReadFixture.requests).toHaveLength(1);
    });
  });

  it("draws nothing the shared feed brings after it has read", async () => {
    pairReadFixture.pages = [onlyPage("Page row")];
    const { handle, view } = setup(true, true);
    await reads(1);
    act(() =>
      useAuthStore.getState().setUnverifiedSession(PROFILE, AUTH_CONTEXT),
    );
    await settleLegendList();

    await holdInSharedFeed([sent(150, "Later row")]);
    await settleLegendList();

    expect(screen.queryByText("Later row")).toBeNull();
    // A tab that has read nothing draws it: the shared feed does hold the row.
    view.unmount();
    render(tile(handle));
    await settleLegendList();
    expect(screen.getByText("Later row")).toBeTruthy();
  });

  it("draws nothing the shared feed holds after a denial, also once the verdict is lost", async () => {
    await holdInSharedFeed([sent(50, "Shared row")]);
    pairReadFixture.pages = ["denied"];
    setup(true, true);
    await reads(1);

    act(() =>
      useAuthStore.getState().setUnverifiedSession(PROFILE, AUTH_CONTEXT),
    );
    await settleLegendList();

    expect(screen.queryByText("Shared row")).toBeNull();
    expectUnavailable();
    expect(openerCalls.calls).toHaveLength(0);
  });

  it("drops a first page still out when the session is lost, and asks again once it is back", async () => {
    const first = deferred<PairReadPageFixture>();
    pairReadFixture.pages = [first.promise, onlyPage("Page row")];
    setup(true, true);
    await reads(1);

    act(() =>
      useAuthStore.getState().setUnverifiedSession(PROFILE, AUTH_CONTEXT),
    );
    await act(async () => {
      first.resolve(pageAt([sent(60, "Late row")], 60));
      await first.promise;
    });
    await settleLegendList();
    expect(screen.queryByText("Late row")).toBeNull();
    act(() => useAuthStore.getState().setSignedIn(PROFILE, AUTH_CONTEXT, []));
    await reads(2);

    expect(screen.getByText("Page row")).toBeTruthy();
    expect(screen.queryByText("Late row")).toBeNull();
  });
});
