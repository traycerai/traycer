import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import {
  hostRpcRegistry,
  type HostRpcRegistry,
} from "@traycer/protocol/host/index";
import { ArchiveBotDialog } from "@/components/task-bots/archive-bot-dialog";
import { EpicViewTabContext } from "@/components/epic-canvas/view-tab-context";
import { chatProjection } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import {
  EpicSessionContext,
  EpicSessionHostClientContext,
} from "@/lib/registries/epic-session-registry";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { newEmptyEpicSession } from "@/stores/epics/open-epic/test-support/empty-epic-session";
import type { ChatProjection } from "@/stores/epics/open-epic/types";
import { __setAgentActivityStateForTests } from "@/stores/agent-activity-store";
import { fixtureTreeSlice } from "@/__tests__/browser/chat-tree-fixture-session";

/**
 * What the Archive bot confirm draws in its "Still working" list: each working
 * chat keeps its spinner and wears its own mark beside its name.
 */

const spineRef = vi.hoisted<{ value: HostClient<HostRpcRegistry> | null }>(
  () => ({ value: null }),
);

vi.mock("@/lib/host/runtime", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host/runtime")>()),
  useHostClient: () => {
    if (spineRef.value === null) throw new Error("no host client");
    return spineRef.value;
  },
  useHostBinding: () =>
    spineRef.value === null
      ? null
      : { hostClient: spineRef.value, hostId: null },
}));

vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostBinding: () =>
    spineRef.value === null
      ? null
      : { hostClient: spineRef.value, hostId: null },
}));

const TASK_ID = "archive-bot-task";
const BOT_ID = "archive-bot-bot";
const SIBLING_ID = "archive-bot-sibling";
const THREAD_ID = "archive-bot-thread";
const WORKER_ID = "archive-bot-worker";
const HOST_ID = mockLocalHostEntry.hostId;

const CHATS: ReadonlyArray<ChatProjection> = [
  chatProjection(BOT_ID, {
    title: "Release helper",
    hostId: HOST_ID,
    chatKind: "bot",
  }),
  chatProjection(SIBLING_ID, {
    title: "Docs helper",
    hostId: HOST_ID,
    chatKind: "bot",
  }),
  chatProjection(THREAD_ID, {
    title: "Changelog thread",
    hostId: HOST_ID,
    parentId: BOT_ID,
    threadOf: BOT_ID,
    chatKind: "thread",
  }),
  chatProjection(WORKER_ID, {
    title: "Notes worker",
    hostId: HOST_ID,
    parentId: THREAD_ID,
    parentKind: "chat",
  }),
];

afterEach(() => {
  cleanup();
  __setAgentActivityStateForTests({}, "local", null);
});

function mountDialog(working: ReadonlyArray<string>): void {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const spine = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    invalidator: createHostQueryInvalidator(queryClient),
    findHostById: (id) => (id === HOST_ID ? mockLocalHostEntry : null),
    messenger: new MockHostMessenger<HostRpcRegistry>({
      registry: hostRpcRegistry,
      requestId: () => "archive-bot-req",
      handlers: {},
    }),
  });
  spine.setRequestContext(
    createRequestContextFixture({
      origin: "renderer",
      bearerToken: "archive-bot-token",
    }),
  );
  spineRef.value = spine;
  const epic = newEmptyEpicSession(TASK_ID, HOST_ID);
  epic.store.setState({
    chats: {
      allIds: CHATS.map((chat) => chat.id),
      byId: Object.fromEntries(CHATS.map((chat) => [chat.id, chat])),
    },
    tree: fixtureTreeSlice(
      CHATS.map((chat) => ({
        id: chat.id,
        parentId: chat.parentId,
        title: chat.title,
        type: "chat",
        createdAt: 0,
        updatedAt: 0,
      })),
    ),
    chatRecordListAuthoritative: true,
  });
  const viewTabId = useEpicCanvasStore.getState().openEpicTab(TASK_ID, "Task");
  const bot = CHATS[0];
  render(
    <QueryClientProvider client={queryClient}>
      <EpicSessionContext value={epic}>
        <EpicSessionHostClientContext
          value={spine.createRequester(mockLocalHostEntry)}
        >
          <EpicViewTabContext value={viewTabId}>
            <ArchiveBotDialog
              epicId={TASK_ID}
              bot={bot}
              hostId={HOST_ID}
              last={false}
              onOpenChange={() => undefined}
              onArchived={() => undefined}
              returnFocusTo={null}
              onFocusReturnComplete={undefined}
              onPresent={undefined}
            />
          </EpicViewTabContext>
        </EpicSessionHostClientContext>
      </EpicSessionContext>
    </QueryClientProvider>,
  );
  act(() => {
    __setAgentActivityStateForTests(
      { [TASK_ID]: { working: [...working], turn: [] } },
      "local",
      null,
    );
  });
}

function workingRow(name: string): HTMLElement {
  const list = screen.getByTestId("archive-bot-working");
  const row = within(list).getByText(name).closest("li");
  if (row === null) throw new Error(`no working row for ${name}`);
  return row;
}

describe("<ArchiveBotDialog /> still-working rows", () => {
  it("keeps the spinner and draws the bot's mascot beside its name", () => {
    mountDialog([BOT_ID]);
    const row = workingRow("Release helper");
    expect(row.querySelector('[data-testid^="bot-mascot-"]')).not.toBeNull();
    expect(within(row).getByTestId(`bot-mascot-${BOT_ID}`)).not.toBeNull();
    expect(row.querySelector(".working-dots")).not.toBeNull();
  });

  it("draws a thread's mark and a worker's mark on their rows, each with its spinner", () => {
    mountDialog([BOT_ID, THREAD_ID, WORKER_ID]);
    const thread = workingRow("Changelog thread");
    expect(within(thread).getByTestId("thread-mark")).not.toBeNull();
    expect(thread.querySelector(".working-dots")).not.toBeNull();
    const worker = workingRow("Notes worker");
    expect(within(worker).getByTestId("worker-mark")).not.toBeNull();
    expect(worker.querySelector(".working-dots")).not.toBeNull();
    expect(
      within(workingRow("Release helper")).queryByTestId("thread-mark"),
    ).toBeNull();
  });
});
