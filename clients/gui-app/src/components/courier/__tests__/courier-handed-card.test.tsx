import "../../../../__tests__/test-browser-apis";
import { cleanup, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { userEvent } from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  TriggerProposalContext,
  type TriggerProposalSession,
} from "@/components/chat/segments/trigger-proposal-context";
import { CourierConnectorLine } from "@/components/courier/courier-connector-line";
import type { DrawnConnectorLine } from "@/components/courier/courier-connector-lines";
import {
  chatProjection,
  coolAllEpics,
  warmEpicAtHost,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { openTaskChat } from "@/components/task-bots/task-panel/task-panel-open";
import {
  MobileTileOpenTargetContext,
  type MobileTileOpenTarget,
} from "@/lib/canvas/tile-open/mobile-tile-open-target-context";
import {
  __getOpenEpicRegistryForTests,
  EpicSessionContext,
} from "@/lib/registries/epic-session-registry";
import { paneLayout } from "@/stores/epics/canvas/__tests__/canvas-test-fixtures";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import type { ChatProjection } from "@/stores/epics/open-epic/types";

vi.mock("@/components/task-bots/task-panel/task-panel-open", { spy: true });

const TASK = "handed-card-task";
const HOST = "host-1";
const BOT = "bot-chat-1";
const WORKER = "worker-1";

const SESSION: TriggerProposalSession = {
  bot: { taskId: TASK, botOwnerKey: "owner-1", botChatId: BOT },
  hostId: HOST,
  canEdit: true,
  publishedCopy: false,
  connecting: false,
  connect: () => undefined,
  confirmation: () => null,
};

/** Where the line is drawn: the bot of its chat, and the phone's other tile. */
interface Place {
  readonly session: TriggerProposalSession | null;
  readonly mobileTarget: MobileTileOpenTarget | null;
}
const IN_THE_BOT: Place = { session: SESSION, mobileTarget: null };

type ReceiverLine = Extract<DrawnConnectorLine, { kind: "receiver" }>;
const HANDED: ReceiverLine = {
  kind: "receiver",
  provider: "pagerduty",
  receiver: { chatId: WORKER, name: "PagerDuty triage" },
  gets: "all",
};

function worker(overrides: Partial<ChatProjection>): ChatProjection {
  return chatProjection(WORKER, {
    title: "PagerDuty triage",
    parentId: BOT,
    hostId: HOST,
    ...overrides,
  });
}

let viewTabId = "";

/** Draws `line` in the bot's chat, in a task that holds `workers` too. */
function draw(
  line: DrawnConnectorLine,
  workers: ReadonlyArray<ChatProjection>,
  place: Place,
): string {
  warmEpicAtHost(
    TASK,
    [
      chatProjection(BOT, {
        title: "Incident triage",
        chatKind: "bot",
        hostId: HOST,
      }),
      ...workers,
    ],
    HOST,
  );
  const task = __getOpenEpicRegistryForTests().peek(TASK);
  if (task === null) throw new Error("the task is not open");
  const { container } = render(
    <QueryClientProvider client={new QueryClient()}>
      <EpicSessionContext value={task}>
        <MobileTileOpenTargetContext value={place.mobileTarget}>
          <TriggerProposalContext value={place.session}>
            <CourierConnectorLine segmentId="segment-1" line={line} />
          </TriggerProposalContext>
        </MobileTileOpenTargetContext>
      </EpicSessionContext>
    </QueryClientProvider>,
  );
  return container.textContent;
}

/** The ids of the chats the task shows beside each other. */
function openChats(): ReadonlyArray<string> {
  const canvas = useEpicCanvasStore.getState().canvasByTabId[viewTabId];
  if (canvas === undefined) throw new Error("the task has no canvas");
  return paneLayout(canvas).flatMap((pane) => pane.tabs);
}

beforeEach(() => {
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  viewTabId = useEpicCanvasStore.getState().openEpicTab(TASK, "Task");
});
afterEach(() => {
  cleanup();
  coolAllEpics();
  vi.clearAllMocks();
});

describe("the card of a worker that gets PagerDuty's incidents", () => {
  it("names the worker and what it gets, and a press opens its chat", async () => {
    const words = draw(HANDED, [worker({})], IN_THE_BOT);

    expect(words).toBe("PagerDuty triageNow receives every incident");
    expect(openChats()).toEqual([]);

    await userEvent
      .setup()
      .click(screen.getByRole("button", { name: /^PagerDuty triage/u }));

    expect(openChats()).toEqual([WORKER]);
  });

  it("opens the chat in the phone's other tile", async () => {
    const mobileTarget = { tabId: "tab-1", slot: "secondary" } as const;
    draw(HANDED, [worker({})], { ...IN_THE_BOT, mobileTarget });

    await userEvent.setup().click(screen.getByRole("button"));

    expect(openTaskChat).toHaveBeenCalledExactlyOnceWith(
      TASK,
      WORKER,
      mobileTarget,
    );
  });

  it.each([
    {
      gets: ["Checkout API · Incident triggered · High urgency"],
      words: "Now receives: Checkout API · Incident triggered · High urgency",
    },
    {
      gets: [
        "1 service · Incident triggered",
        "1 service · Incident triggered",
      ],
      words:
        "Now receives:\n1 service · Incident triggered\n1 service · Incident triggered",
    },
  ])("says a trigger with filters in its own words: $gets", (received) => {
    expect(
      draw({ ...HANDED, gets: received.gets }, [worker({})], IN_THE_BOT),
    ).toBe(`PagerDuty triage${received.words}`);
  });

  it("keeps the name the worker had", () => {
    expect(
      draw(HANDED, [worker({ title: "Renamed since" })], IN_THE_BOT),
    ).toContain("PagerDuty triage");
  });

  it.each([
    { name: "the worker is gone", workers: [], session: SESSION },
    {
      name: "its computer is still converting it",
      workers: [worker({ pendingMove: true })],
      session: SESSION,
    },
    { name: "no bot is known", workers: [worker({})], session: null },
  ])("has nothing to press while $name", ({ workers, session }) => {
    expect(draw(HANDED, workers, { ...IN_THE_BOT, session })).toBe(
      "PagerDuty triageNow receives every incident",
    );
    expect(screen.queryByRole("button")).toBeNull();
  });

  it.each<{ name: string; line: ReceiverLine; words: string }>([
    {
      name: "an older computer wrote",
      line: { ...HANDED, gets: undefined },
      words: "PagerDuty › PagerDuty triage",
    },
    {
      name: "is about another service",
      line: { ...HANDED, provider: "sentry" },
      words: "Sentry › PagerDuty triage",
    },
    {
      name: "gives them back to the bot",
      line: { ...HANDED, receiver: null },
      words: "PagerDuty",
    },
    {
      name: "names no chat",
      line: { ...HANDED, receiver: { chatId: WORKER, name: " " } },
      words: "PagerDuty",
    },
  ])("stays a quiet line where it $name", ({ line, words }) => {
    expect(draw(line, [worker({})], IN_THE_BOT)).toBe(words);
  });
});
