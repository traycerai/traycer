/**
 * Worker rows and their harnesses above the message box, from the host's chat list.
 * The list rows go into a real open-epic store, and the row is the real
 * `CourierWorkingLine` over the lists the provider reads from it.
 */
import { type ReactNode } from "react";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CompatibleChatRecordSummary } from "@traycer/protocol/host/epic/chat-records";
import { CourierWorkersProvider } from "@/components/courier/courier-workers";
import { useCourierWorkerLists } from "@/components/courier/courier-worker-lists";
import { CourierWorkingLine } from "@/components/courier/courier-working-line";
import {
  CourierLineContext,
  CourierSkinContext,
} from "@/components/courier/courier-skin-context";
import { TabHostProvider } from "@/components/epic-canvas/tab-host-provider";
import { HarnessIcon } from "@/components/home/pickers/harness-icon";
import {
  coolAllEpics,
  warmEpic,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import {
  createNotificationIndicatorsStore,
  NotificationIndicatorsContext,
} from "@/components/notifications/notification-indicator-context";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  __getOpenEpicRegistryForTests,
  EpicSessionContext,
} from "@/lib/registries/epic-session-registry";
import { chatListRow } from "@/lib/registries/test-support/record-list-rows";
import { __setAgentActivityStateForTests } from "@/stores/agent-activity-store";
import { setWorkerListOpen } from "@/stores/task-bots/working-agents-open-store";

vi.mock("@/components/courier/worker-models", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/components/courier/worker-models")
  >()),
  WorkerModelsReader: () => null,
}));

vi.mock("@/hooks/notifications/use-fleet-notification-indicators", () => ({
  useFleetNotificationIndicators: () => [],
}));

// Opening and stopping are the host's calls; the rows only name their worker.
vi.mock("@/components/task-bots/task-panel/task-panel-open", () => ({
  openTaskChat: vi.fn(),
}));
vi.mock("@/components/chat/agent-stop-button", () => ({
  AgentStopButton: () => null,
}));

const EPIC_ID = "epic-worker-harness";
const BOT = "bot";
const WORKER = "worker";
const HOST = "host-a";

const indicators = createNotificationIndicatorsStore({ epics: {}, chats: {} });

function listedRows(workerHarness: string): CompatibleChatRecordSummary[] {
  return [
    {
      ...chatListRow(BOT, "Bot", 1),
      originHostId: HOST,
      chatKind: "bot",
    },
    {
      ...chatListRow(WORKER, "Builder", 1),
      originHostId: HOST,
      chatKind: "agent",
      parentChatId: BOT,
      runSettingsSummary: workerHarness,
    },
  ];
}

function listedChat(
  chatId: string,
  title: string,
  parentChatId: string | null,
  overrides: Partial<CompatibleChatRecordSummary>,
): CompatibleChatRecordSummary {
  return {
    ...chatListRow(chatId, title, 2),
    originHostId: HOST,
    chatKind: "agent",
    parentChatId,
    ...overrides,
  };
}

function handle() {
  const held = __getOpenEpicRegistryForTests().peek(EPIC_ID);
  if (held === null) throw new Error("the task is not warm");
  return held;
}

function WorkerRows(props: { readonly chatId: string }): ReactNode {
  const lists = useCourierWorkerLists();
  return (
    <TabHostProvider hostId={HOST}>
      <TooltipProvider>
        <CourierWorkingLine
          epicId={EPIC_ID}
          chatId={props.chatId}
          self={{
            id: props.chatId,
            title: "Bot",
            activity: false,
            hostId: HOST,
          }}
          workers={lists}
          stopTargets={[]}
          working={false}
          stepShown
        />
      </TooltipProvider>
    </TabHostProvider>
  );
}

function showRows(chatId: string): void {
  render(
    <NotificationIndicatorsContext.Provider value={indicators}>
      <EpicSessionContext value={handle()}>
        <CourierLineContext value>
          <CourierSkinContext value>
            <CourierWorkersProvider epicId={EPIC_ID} chatId={chatId}>
              <WorkerRows chatId={chatId} />
            </CourierWorkersProvider>
          </CourierSkinContext>
        </CourierLineContext>
      </EpicSessionContext>
    </NotificationIndicatorsContext.Provider>,
  );
}

/** The mark `HarnessIcon` draws for `harnessId` at the row's size, as markup. */
function harnessMark(harnessId: string): string {
  const { container } = render(
    <HarnessIcon harnessId={harnessId} className="size-4 shrink-0" />,
  );
  const markup = container.innerHTML;
  cleanup();
  return markup;
}

function setActivity(
  turn: ReadonlyArray<string>,
  background: ReadonlyArray<string>,
): void {
  act(() => {
    __setAgentActivityStateForTests(
      { [EPIC_ID]: { working: [...turn, ...background], turn: [...turn] } },
      "local",
      "connected",
    );
  });
}

function rowMark(): string | null {
  const row = screen.getByTestId("courier-worker-row");
  return row.querySelector("svg.size-4")?.outerHTML ?? null;
}

beforeEach(() => {
  warmEpic(EPIC_ID, []);
});

afterEach(() => {
  cleanup();
  coolAllEpics();
  setWorkerListOpen(EPIC_ID, BOT, null);
  setWorkerListOpen(EPIC_ID, "thread", null);
});

describe("a worker's row in the courier's working list", () => {
  it("wears the harness its list row names", async () => {
    act(() => {
      handle().store.getState().applyChatRecords(listedRows("codex"), null);
    });
    const expected = harnessMark("codex");

    setActivity([WORKER], []);
    setWorkerListOpen(EPIC_ID, BOT, "working");
    showRows(BOT);

    await waitFor(() => {
      expect(rowMark()).toBe(expected);
    });
  });

  it("follows its list row renaming it while it is drawn", async () => {
    act(() => {
      handle().store.getState().applyChatRecords(listedRows("codex"), null);
    });
    setActivity([WORKER], []);
    setWorkerListOpen(EPIC_ID, BOT, "working");
    showRows(BOT);
    const row = await screen.findByTestId("courier-worker-row");
    expect(row.textContent).toContain("Builder");

    act(() => {
      handle()
        .store.getState()
        .applyChatRecords(
          listedRows("codex").map((listed) =>
            listed.chatId === WORKER
              ? { ...listed, title: "Renamed", revision: 2 }
              : listed,
          ),
          null,
        );
    });

    expect(screen.getByTestId("courier-worker-row").textContent).toContain(
      "Renamed",
    );
  });

  const archived = { archived: true, archivedAt: 2 };

  it("shows a worker that starts after both its starters were archived", () => {
    const records = [
      listedChat(BOT, "Bot", null, { chatKind: "bot" }),
      listedChat("a", "A", BOT, archived),
      listedChat("b", "B", "a", archived),
      listedChat("c", "Child", "b", {}),
      listedChat("sibling", "Sibling", BOT, {}),
    ];
    act(() => handle().store.getState().applyChatRecords(records, null));
    setActivity([], []);
    setWorkerListOpen(EPIC_ID, BOT, null);
    showRows(BOT);

    expect(screen.queryByRole("button", { name: /Workers,/ })).toBeNull();
    expect(screen.queryByText("Waiting on workers")).toBeNull();

    setActivity(["c"], []);
    fireEvent.click(screen.getByRole("button", { name: "Workers, 1 working" }));
    expect(screen.getByText("Waiting on workers")).toBeTruthy();
    const child = screen.getByTestId("courier-worker-row");
    expect(child.textContent).toContain("Child");
    expect(child.textContent).toContain("Working");

    setActivity(["c", "sibling"], []);
    expect(
      screen.getByRole("button", { name: "Workers, 2 working" }),
    ).toBeTruthy();
    setActivity(["sibling"], []);
    expect(
      screen.getByRole("button", { name: "Workers, 1 working" }),
    ).toBeTruthy();
    expect(screen.getByTestId("courier-worker-row").textContent).toContain(
      "Sibling",
    );
    setActivity(["a", "b", "sibling"], []);
    expect(
      screen.getByRole("button", { name: "Workers, 1 working" }),
    ).toBeTruthy();
    act(() => {
      handle()
        .store.getState()
        .applyChatRecords(
          records.map((row) =>
            row.chatId === "a" || row.chatId === "b"
              ? { ...row, revision: 3, archived: false, archivedAt: null }
              : row,
          ),
          null,
        );
    });
    expect(
      screen.getByRole("button", { name: "Workers, 3 working" }),
    ).toBeTruthy();
  });

  it("shows a background worker below an archived starter and ignores stale activity on an archived worker", () => {
    const rows = [
      listedChat(BOT, "Bot", null, { chatKind: "bot" }),
      listedChat("a", "A", BOT, archived),
      listedChat("c", "Child", "a", {}),
      listedChat("gone", "Gone", "a", archived),
    ];
    act(() => handle().store.getState().applyChatRecords(rows, null));
    setWorkerListOpen(EPIC_ID, BOT, "working");
    setActivity([], ["c", "gone"]);
    showRows(BOT);
    expect(
      screen.getByRole("button", { name: "Workers, 1 working" }),
    ).toBeTruthy();
    expect(screen.getByTestId("courier-worker-row").textContent).toContain(
      "Waiting",
    );
    expect(screen.getByTestId("courier-worker-row").textContent).toContain(
      "Child",
    );
  });

  it("shows a worker under an archived bot", () => {
    act(() =>
      handle()
        .store.getState()
        .applyChatRecords(
          [
            listedChat(BOT, "Bot", null, { chatKind: "bot", ...archived }),
            listedChat("c", "Child", BOT, {}),
          ],
          null,
        ),
    );
    setWorkerListOpen(EPIC_ID, BOT, "working");
    setActivity(["c"], []);
    showRows(BOT);
    expect(
      screen.getByRole("button", { name: "Workers, 1 working" }),
    ).toBeTruthy();
    expect(screen.getByTestId("courier-worker-row").textContent).toContain(
      "Child",
    );
  });

  it.each([BOT, "thread"])(
    "shows a worker under an archived thread in the %s chat",
    (chatId) => {
      act(() =>
        handle()
          .store.getState()
          .applyChatRecords(
            [
              listedChat(BOT, "Bot", null, { chatKind: "bot" }),
              listedChat("thread", "Thread", BOT, {
                chatKind: "thread",
                ...archived,
                threadOf: BOT,
              }),
              listedChat("c", "Child", "thread", {}),
            ],
            null,
          ),
      );
      setActivity(["c"], []);
      setWorkerListOpen(EPIC_ID, chatId, "working");
      showRows(chatId);
      expect(
        screen.getByRole("button", { name: "Workers, 1 working" }),
      ).toBeTruthy();
      expect(screen.getByTestId("courier-worker-row").textContent).toContain(
        "Child",
      );
    },
  );
});
