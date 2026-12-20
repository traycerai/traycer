import { act, fireEvent, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { isMainToWorkerFrame } from "@traycer-clients/shared/replica-runtime/worker/bridge-protocol";
import type { ChatRecordDelta } from "@traycer-clients/shared/host-transport/chat-records-stream-client";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import {
  attachChatLookupTransport,
  ensureChatsHeld,
} from "@/lib/chats/ensure-chats-held";
import {
  lookupRow,
  signInLookupViewer,
  type LookupReply,
} from "@/lib/chats/__tests__/chat-lookup-fixture";
import { agentSubtreeDeleteBlockedReason } from "@/lib/epics/agent-subtree-delete";
import { botDeletePlan } from "@/lib/task-bots/bot-delete-guard";
import type { OpenedStoreForTest } from "@/stores/epics/open-epic/test-support/open-store-for-test";
import {
  archivedBotIds,
  archivedWireRow,
  archivePage,
  cleanupArchiveScan,
  createArchiveHost,
  deferred,
  emptyNote,
  EPIC_ID,
  HOST,
  legacyArchivedWireRow,
  loadingMarkers,
  mountArchiveScan,
  restoreButtons,
  retryButton,
  type ArchiveHost,
  type ArchivePage,
  type ArchiveScanPanel,
} from "./task-panel-bots-archived-scan-fixture";
import {
  archived,
  bot,
  cleanupBotsListAfterEach,
  OWNER,
  resetBotsListBeforeEach,
  setShowArchived,
} from "./task-panel-bots-list-test-fixture";

vi.mock("@tanstack/react-virtual", async (importOriginal) =>
  (
    await import("@/components/task-bots/task-panel/__tests__/task-panel-virtual-layout")
  ).mockReactVirtual(importOriginal),
);
vi.mock("@/hooks/host/use-host-client-for-host-id", async (importOriginal) =>
  (
    await import("@/components/epic-canvas/sidebar/__tests__/chat-tree-host-mocks")
  ).hostClientForHostIdMock(importOriginal),
);
vi.mock(
  "@/hooks/epic/use-task-hosts-view",
  async () =>
    (
      await import("@/components/epic-canvas/sidebar/__tests__/chat-tree-host-mocks")
    ).taskHostsViewMock,
);
vi.mock(
  "@/hooks/pr/use-owner-pr-references",
  async () =>
    (
      await import("@/components/epic-canvas/sidebar/__tests__/chat-tree-host-mocks")
    ).ownerPrReferencesMock,
);
vi.mock(
  "@/hooks/notifications/use-fleet-notification-indicators",
  async (importOriginal) =>
    (
      await import("@/components/epic-canvas/sidebar/__tests__/chat-tree-host-mocks")
    ).notificationIndicatorsMock(importOriginal),
);
vi.mock("@/hooks/agent/use-host-reachability", async (importOriginal) =>
  (
    await import("@/components/epic-canvas/sidebar/__tests__/chat-tree-host-mocks")
  ).hostReachabilityMock(importOriginal),
);
vi.mock("@/hooks/chats/use-cloud-chat-queries", async (importOriginal) =>
  (
    await import("@/components/epic-canvas/sidebar/__tests__/chat-tree-host-mocks")
  ).cloudChatQueriesMock(importOriginal),
);
vi.mock("@/hooks/epic/use-epic-tile-navigation", () => ({
  useEpicTileNavigation: () => ({
    openTile: vi.fn<(intent: unknown) => void>(),
  }),
}));
vi.mock("@/hooks/ui/use-mobile-viewport", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/hooks/ui/use-mobile-viewport")>()),
  useIsMobileViewport: () => false,
}));
vi.mock("@/hooks/host/use-host-supports-method", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/host/use-host-supports-method")
  >()),
  useHostSupportsMethod: () => true,
}));
vi.mock(
  "@/hooks/epic/use-epic-record-mutation-client",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/hooks/epic/use-epic-record-mutation-client")
    >()),
    useRecordWriteServingHostId: (ownerHostId: string | null) => ownerHostId,
  }),
);
vi.mock("@/hooks/epics/use-collaborator-display-name", () => ({
  useCollaboratorDisplayName: () => "Dana",
}));

/**
 * Show archived through the real Bots panel and the real session worker, over
 * a task that holds only its unarchived rows. Every archived row reaches the
 * panel as `epic.listChatRecords` `archived` pages answered by a host client
 * negotiated at `@1.13`, applied by the worker's `chat-records/apply-archive-page`.
 */

const ARCHIVE_APPLY = "chat-records/apply-archive-page";

let host: ArchiveHost;
let panel: ArchiveScanPanel;

beforeEach(() => {
  vi.useFakeTimers();
  resetBotsListBeforeEach();
  host = createArchiveHost();
});

afterEach(() => {
  cleanupBotsListAfterEach();
  cleanupArchiveScan(host);
  vi.useRealTimers();
});

/** A fake-clock advance past every retry budget, for a negative assertion. */
async function quiet(): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(600_000);
  });
}

async function until(check: () => void): Promise<void> {
  await act(async () => {
    await vi.waitFor(check, { timeout: 5_000 });
  });
}

/** Holds the next `chat-records/apply-archive-page` call and everything after it. */
function holdArchiveApply(session: OpenedStoreForTest): {
  readonly release: () => void;
  readonly held: () => number;
} {
  let held = 0;
  const release = session.holdMainFramesFrom((message) => {
    const matches =
      isMainToWorkerFrame(message) &&
      message.frame === "call" &&
      message.call.kind === ARCHIVE_APPLY;
    if (matches) held += 1;
    return matches;
  });
  return { release: () => act(release), held: () => held };
}

/** A host that answers each cursor from `pages`, a page with no entry as empty. */
function answerFrom(pages: Readonly<Record<string, ArchivePage>>): void {
  host.answer = (after) => pages[after ?? "first"] ?? archivePage([], null);
}

function rpcFailure(): HostRpcError {
  return new HostRpcError({
    code: "RPC_ERROR",
    message: "the host failed the read",
    requestId: "request-1",
    method: "epic.listChatRecords",
    fatalDetails: null,
  });
}

function restoredDelta(chatId: string): ChatRecordDelta {
  return {
    kind: "upsert",
    epicId: EPIC_ID,
    record: {
      ...archivedWireRow(chatId, 1),
      archived: false,
      archivedAt: null,
      revision: 2,
    },
  };
}

function applyStreamDelta(
  session: OpenedStoreForTest,
  delta: ChatRecordDelta,
): void {
  act(() => {
    session.store.getState().applyChatRecordDelta(delta);
    session.store.getState().applyChatRecordRefDelta(delta, OWNER);
  });
}

describe("Show archived under unarchived coverage", () => {
  it("sends no archived read while it is off, nor for a task that holds every row", async () => {
    panel = mountArchiveScan(host, [bot("botA", 900), archived(bot("zz", 50))]);
    await quiet();
    expect(host.reads).toHaveLength(0);

    act(() => {
      panel.session.store.setState({ chatListCoverage: "whole" });
    });
    setShowArchived(true);
    await quiet();

    expect(archivedBotIds(panel.view)).toEqual(["zz"]);
    expect(host.reads).toHaveLength(0);
    expect(host.otherReads()).toBe(0);
  });

  it("serves two tabs with one read, drawing Loading in both until the page lands", async () => {
    const gate = deferred<ArchivePage>();
    host.answer = () => gate.promise;
    panel = mountArchiveScan(host, [bot("botA", 900)]);
    const second = panel.openTab();

    setShowArchived(true);
    await until(() => expect(host.reads).toHaveLength(1));
    await quiet();

    expect(host.reads).toHaveLength(1);
    expect(host.reads[0]).toMatchObject({ after: null, limit: 1000 });
    expect(loadingMarkers(panel.view).length).toBeGreaterThan(0);
    expect(loadingMarkers(second).length).toBeGreaterThan(0);

    await act(async () => {
      gate.resolve(archivePage(["a1", "a2"], null));
      await gate.promise;
    });

    await until(() => expect(archivedBotIds(panel.view)).toEqual(["a1", "a2"]));
    expect(archivedBotIds(second)).toEqual(["a1", "a2"]);
    expect(restoreButtons(panel.view)).toHaveLength(0);
    expect(restoreButtons(second)).toHaveLength(0);
    expect(host.reads).toHaveLength(1);
  });

  it("publishes a page's rows and its cursor only once the worker accepts it", async () => {
    answerFrom({
      first: archivePage(["a1", "a2"], "c1"),
      c1: archivePage(["a3"], null),
    });
    panel = mountArchiveScan(host, [bot("botA", 900)]);
    const hold = holdArchiveApply(panel.session);

    setShowArchived(true);
    await until(() => expect(hold.held()).toBe(1));
    await quiet();

    expect(host.reads).toHaveLength(1);
    expect(archivedBotIds(panel.view)).toEqual([]);
    expect(loadingMarkers(panel.view).length).toBeGreaterThan(0);

    hold.release();

    await until(() =>
      expect(archivedBotIds(panel.view)).toEqual(["a1", "a2", "a3"]),
    );
    expect(host.reads.map((read) => read.after)).toEqual([null, "c1"]);
  });

  it("aborts the pending read on the last release and resumes from the last accepted cursor", async () => {
    const stale = deferred<ArchivePage>();
    host.answer = (after) =>
      after === null ? archivePage(["a1", "a2"], "c1") : stale.promise;
    panel = mountArchiveScan(host, [bot("botA", 900)]);

    setShowArchived(true);
    await until(() => expect(host.reads).toHaveLength(2));
    await until(() => expect(archivedBotIds(panel.view)).toEqual(["a1", "a2"]));

    setShowArchived(false);
    await until(() => expect(host.reads[1]?.aborted()).toBe(true));
    expect(host.reads).toHaveLength(2);

    host.answer = () => archivePage(["a3"], null);
    setShowArchived(true);

    await until(() => expect(host.reads).toHaveLength(3));
    expect(host.reads[2]?.after).toBe("c1");
    await until(() =>
      expect(archivedBotIds(panel.view)).toEqual(["a1", "a2", "a3"]),
    );

    await act(async () => {
      stale.resolve(archivePage(["late"], null));
      await stale.promise;
    });
    await quiet();
    expect(archivedBotIds(panel.view)).toEqual(["a1", "a2", "a3"]);
    expect(host.reads).toHaveLength(3);
  });

  it("drops an answer that arrives after the viewer changed", async () => {
    const gate = deferred<ArchivePage>();
    host.answer = () => gate.promise;
    panel = mountArchiveScan(host, [bot("botA", 900)]);

    setShowArchived(true);
    await until(() => expect(host.reads).toHaveLength(1));
    act(() => {
      signInLookupViewer("someone-else");
    });
    await act(async () => {
      gate.resolve(archivePage(["a1"], null));
      await gate.promise;
    });
    await quiet();

    expect(archivedBotIds(panel.view)).not.toContain("a1");
  });
});

describe("a failing archived read", () => {
  it("is tried three times at the first page, then shows Retry and nothing more is sent", async () => {
    host.answer = () => Promise.reject(rpcFailure());
    panel = mountArchiveScan(host, [bot("botA", 900)]);

    setShowArchived(true);
    await until(() => expect(retryButton(panel.view)).not.toBeNull());
    await quiet();

    expect(host.reads.map((read) => read.after)).toEqual([null, null, null]);
    expect(loadingMarkers(panel.view)).toHaveLength(0);
    expect(emptyNote(panel.view)).toBeNull();

    host.answer = () => archivePage(["a1"], null);
    fireEvent.click(retryButton(panel.view) ?? panel.view.container);

    await until(() => expect(archivedBotIds(panel.view)).toEqual(["a1"]));
    expect(host.reads.map((read) => read.after)).toEqual([
      null,
      null,
      null,
      null,
    ]);
  });

  it("is tried three times at a later page, keeping the rows already accepted", async () => {
    host.answer = (after) =>
      after === null ? archivePage(["a1"], "c1") : Promise.reject(rpcFailure());
    panel = mountArchiveScan(host, [bot("botA", 900)]);

    setShowArchived(true);
    await until(() => expect(retryButton(panel.view)).not.toBeNull());
    await quiet();

    expect(host.reads.map((read) => read.after)).toEqual([
      null,
      "c1",
      "c1",
      "c1",
    ]);
    expect(archivedBotIds(panel.view)).toEqual(["a1"]);
  });
});

describe("a change to a bot while the scan is in flight", () => {
  it("restarts once from the first cursor, however many rows changed, an unseen restored bot included", async () => {
    const second = deferred<ArchivePage>();
    let firstRound = true;
    host.answer = (after) => {
      if (after === null) return archivePage(["a1", "a2"], "c1");
      if (firstRound) {
        firstRound = false;
        return second.promise;
      }
      return archivePage(["a3"], null);
    };
    panel = mountArchiveScan(host, [bot("botA", 900)]);

    setShowArchived(true);
    await until(() => expect(host.reads).toHaveLength(2));

    applyStreamDelta(panel.session, restoredDelta("unseen-1"));
    applyStreamDelta(panel.session, restoredDelta("unseen-2"));
    await act(async () => {
      second.resolve(archivePage(["a3"], null));
      await second.promise;
    });

    await until(() => expect(host.reads).toHaveLength(4));
    await quiet();
    expect(host.reads.map((read) => read.after)).toEqual([
      null,
      "c1",
      null,
      "c1",
    ]);
    await until(() =>
      expect(archivedBotIds(panel.view)).toEqual(["a1", "a2", "a3"]),
    );
  });

  it("holds an archived thread back until the page with its bot has arrived", async () => {
    const thread = {
      ...archivedWireRow("t1", 90),
      parentChatId: "pb",
      chatKind: "thread" as const,
      threadOf: "pb",
      title: "Thread t1",
    };
    const legacy = {
      ...legacyArchivedWireRow("legacy-child", 80),
      parentChatId: "pb",
      title: "Legacy child",
    };
    const second = deferred<ArchivePage>();
    host.answer = (after) =>
      after === null
        ? { kind: "page", chats: [thread, legacy], next: "c1" }
        : second.promise;
    panel = mountArchiveScan(host, [bot("botA", 900)]);

    setShowArchived(true);
    await until(() => expect(host.reads).toHaveLength(2));
    await quiet();

    expect(archivedBotIds(panel.view)).toEqual([]);
    expect(within(panel.view.container).queryByText("Thread t1")).toBeNull();
    expect(within(panel.view.container).queryByText("Legacy child")).toBeNull();

    // An independent read by id for the parent, asked through the task's real
    // reader (`ensureChatsHeld` over `attachChatLookupTransport`; the fixture
    // does not mount `TaskLookupOwners`) and held while the parent's page is.
    // `sentinel` rides in the same request, so its row landing says this very
    // answer was applied.
    const idGate = deferred<LookupReply>();
    host.idsAnswer = () => idGate.promise;
    const detach = attachChatLookupTransport(
      panel.session.store,
      host.transport,
    );
    ensureChatsHeld(panel.session.store, ["pb", "sentinel"]);
    await until(() => expect(host.idReads).toHaveLength(1));

    await act(async () => {
      second.resolve({
        kind: "page",
        chats: [
          { ...archivedWireRow("pb", 60), title: "Newest pb", revision: 3 },
        ],
        next: null,
      });
      await second.promise;
    });
    await until(() => expect(archivedBotIds(panel.view)).toEqual(["pb"]));

    await act(async () => {
      idGate.resolve({
        kind: "rows",
        chats: [
          lookupRow("pb", {
            ownerUserId: OWNER,
            originHostId: HOST,
            title: "Older pb",
            revision: 1,
            archived: true,
            archivedAt: 50,
          }),
          lookupRow("sentinel", { ownerUserId: OWNER, originHostId: HOST }),
        ],
        absent: [],
        notChat: [],
      });
      await idGate.promise;
    });
    await until(() =>
      expect(Object.keys(panel.session.store.getState().chats.byId)).toContain(
        "sentinel",
      ),
    );
    detach();

    expect(panel.session.store.getState().chats.byId.pb.title).toBe(
      "Newest pb",
    );
    const row = within(panel.view.container).getByTestId(
      "task-panel-archived-bot-row",
    );
    expect(row.textContent).toContain("Newest pb");
    expect(row.textContent).not.toContain("Older pb");
    expect(host.idReads).toEqual([["pb", "sentinel"]]);
    expect(row.textContent).toContain("1 thread");
    expect(archivedBotIds(panel.view)).not.toContain("legacy-child");
    expect(restoreButtons(panel.view)).toHaveLength(0);
    expect(host.reads).toHaveLength(2);
  });
});

describe("a scan that ends with no archived bot", () => {
  it("shows Retry rather than the empty note, with no Restore control", async () => {
    answerFrom({ first: archivePage([], null) });
    panel = mountArchiveScan(host, [bot("botA", 900)]);

    setShowArchived(true);
    await until(() => expect(host.reads).toHaveLength(1));
    await quiet();

    expect(retryButton(panel.view)).not.toBeNull();
    expect(emptyNote(panel.view)).toBeNull();
    expect(loadingMarkers(panel.view)).toHaveLength(0);
    expect(
      within(panel.view.container).getByText("Archived").parentElement
        ?.textContent,
    ).toBe("Archived");
    expect(restoreButtons(panel.view)).toHaveLength(0);
    expect(host.reads).toHaveLength(1);
  });

  it("is not read again by a toggle off and on after the same exhaustion, only by Retry", async () => {
    answerFrom({ first: archivePage(["a1"], null) });
    panel = mountArchiveScan(host, [bot("botA", 900)]);

    setShowArchived(true);
    await until(() => expect(archivedBotIds(panel.view)).toEqual(["a1"]));
    await until(() => expect(retryButton(panel.view)).not.toBeNull());
    setShowArchived(false);
    setShowArchived(true);
    await quiet();

    expect(host.reads).toHaveLength(1);
    expect(archivedBotIds(panel.view)).toEqual(["a1"]);

    fireEvent.click(retryButton(panel.view) ?? panel.view.container);
    await until(() => expect(host.reads).toHaveLength(2));
    expect(host.reads[1]?.after).toBeNull();
  });
});

describe("a delete planned from a partial list holding applied archive rows", () => {
  it("is refused as still loading, for the ids the archive pages loaded and for a live bot", async () => {
    answerFrom({ first: archivePage(["a1", "a2"], null) });
    panel = mountArchiveScan(host, [bot("botA", 900)]);

    setShowArchived(true);
    await until(() => expect(archivedBotIds(panel.view)).toEqual(["a1", "a2"]));

    const state = panel.session.store.getState();
    expect(state.chatListCoverage).toBe("unarchived");
    expect(state.chatRecordListAuthoritative).toBe(true);
    expect(Object.keys(state.chats.byId)).toEqual(
      expect.arrayContaining(["botA", "a1", "a2"]),
    );

    for (const botId of ["botA", "a1"]) {
      expect(botDeletePlan(state, botId)).toEqual({
        ids: [],
        threads: 0,
        workers: 0,
        blocked: "It is still loading.",
      });
    }
    expect(
      agentSubtreeDeleteBlockedReason(state, EPIC_ID, ["botA", "a1"], HOST),
    ).toBe("Nested agents are still loading.");
  });
});
