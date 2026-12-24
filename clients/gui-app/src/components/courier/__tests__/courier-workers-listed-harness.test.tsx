/**
 * The harness a worker's row wears when only the host's chat list names it:
 * the list rows go into a real open-epic store, and the row is the real
 * `CourierWorkingLine` over the lists the provider reads from it.
 */
import { type ReactNode } from "react";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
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
      ownerUserId: "user-a",
      originHostId: HOST,
      chatKind: "bot",
    },
    {
      ...chatListRow(WORKER, "Builder", 1),
      ownerUserId: "user-a",
      originHostId: HOST,
      chatKind: "agent",
      parentChatId: BOT,
      runSettingsSummary: workerHarness,
    },
  ];
}

function handle() {
  const held = __getOpenEpicRegistryForTests().peek(EPIC_ID);
  if (held === null) throw new Error("the task is not warm");
  return held;
}

function WorkerRows(): ReactNode {
  const lists = useCourierWorkerLists();
  return (
    <TabHostProvider hostId={HOST}>
      <TooltipProvider>
        <CourierWorkingLine
          epicId={EPIC_ID}
          chatId={BOT}
          self={{ id: BOT, title: "Bot", activity: "turn", hostId: HOST }}
          workers={lists}
          stopTargets={[]}
          working
          stepShown
        />
      </TooltipProvider>
    </TabHostProvider>
  );
}

function showRows(): void {
  render(
    <NotificationIndicatorsContext.Provider value={indicators}>
      <EpicSessionContext value={handle()}>
        <CourierLineContext value>
          <CourierSkinContext value>
            <CourierWorkersProvider epicId={EPIC_ID} chatId={BOT}>
              <WorkerRows />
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

function rowMark(): string | null {
  const row = screen.getByTestId("courier-worker-row");
  return row.querySelector("svg.size-4")?.outerHTML ?? null;
}

beforeEach(() => {
  warmEpic(EPIC_ID, []);
  act(() => {
    __setAgentActivityStateForTests(
      { [EPIC_ID]: { working: [WORKER], turn: [WORKER] } },
      "local",
      "connected",
    );
  });
  act(() => {
    setWorkerListOpen(EPIC_ID, BOT, "working");
  });
});

afterEach(() => {
  cleanup();
  coolAllEpics();
  setWorkerListOpen(EPIC_ID, BOT, null);
});

describe("a worker's row in the courier's working list", () => {
  it("wears the harness its list row names", async () => {
    act(() => {
      handle().store.getState().applyChatRecords(listedRows("codex"), null);
    });
    const expected = harnessMark("codex");

    showRows();

    await waitFor(() => {
      expect(rowMark()).toBe(expected);
    });
  });

  it("follows its list row renaming it while it is drawn", async () => {
    act(() => {
      handle().store.getState().applyChatRecords(listedRows("codex"), null);
    });
    showRows();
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
});
