import { useMemo } from "react";
import { renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as rowProjection from "@traycer/protocol/persistence/chat-transcript/row-projection";
import type { Message } from "@traycer/protocol/persistence/epic/schemas";
import { useFoldedOutsideRows } from "@/components/courier/use-folded-outside-rows";
import { outsideTurnEvents } from "@/components/courier/outside-events";
import { createActivityGroupOpenStore } from "@/stores/chats/activity-group-open-store-core";
import { outsideActivityView } from "@/stores/chats/outside-activity-view";
import {
  ownerRow,
  outsideRow,
  priya,
} from "@/components/courier/__tests__/courier-outside-folds-support";
import {
  DISPLAY,
  renderedInput,
} from "@/components/courier/__tests__/courier-send-fixtures";
import { transcriptListRows } from "@/stores/chats/transcript-list-rows";
import { useRenderedMessages } from "@/stores/chats/rendered-messages";
import type { LiveAssistantMessage } from "@/stores/chats/chat-session-store";

const AT = new Date(2026, 11, 11, 9, 30).getTime();

function tracked<T>(
  items: ReadonlyArray<T>,
  visit: () => void,
): ReadonlyArray<T> {
  return new Proxy(items, {
    get(target, property, receiver) {
      if (typeof property === "string" && /^\d+$/.test(property)) visit();
      const value: unknown = Reflect.get(target, property, receiver);
      return value;
    },
  });
}

function live(text: string, version: number): LiveAssistantMessage {
  return {
    turnId: "streaming-turn",
    sender: {
      type: "agent",
      harnessId: "claude",
      agentId: "worker-1",
      displayName: "Worker",
      reply: { expectsReply: false },
      inReplyTo: null,
    },
    blocks: [
      {
        type: "text",
        blockId: "streaming-text",
        status: "streaming",
        timestamp: AT + version,
        text,
        providerNotice: null,
      },
    ],
    startedAt: AT,
    blocksVersion: version,
    imageResolutions: [],
    imageResolutionsVersion: 0,
    timestamp: AT + version,
    reasoningEffort: null,
    serviceTier: null,
  };
}

interface State {
  readonly messages: ReadonlyArray<Message>;
  readonly live: LiveAssistantMessage;
  readonly ownerId: string;
  readonly folding: boolean;
}

function useMeasured(state: State, visit: () => void) {
  const base = useMemo(() => renderedInput(state.messages), [state.messages]);
  const rendered = useRenderedMessages(
    {
      ...base,
      ownerId: state.ownerId,
      liveAssistantMessage: state.live,
      runStatus: "running",
    },
    DISPLAY,
  );
  const events = useMemo(() => outsideTurnEvents(rendered), [rendered]);
  const rows = useMemo(
    () =>
      transcriptListRows({
        window: null,
        rendered,
        projected: rendered,
        splitLongTurns: true,
        oldHistory: null,
      }),
    [rendered],
  );
  const openStore = useMemo(() => createActivityGroupOpenStore(null), []);
  return useFoldedOutsideRows({
    enabled: outsideActivityView(state.folding, false) !== undefined,
    rows: tracked(rows, visit),
    turnEvents: events,
    skeleton: undefined,
    openStore,
  });
}

function countOneToken(
  ownerId: string,
  folding: boolean,
): { visits: number; plans: number } {
  let visits = 0;
  const visit = () => {
    visits += 1;
  };
  const messages = tracked(
    Array.from({ length: 5_000 }, (_, index) =>
      folding
        ? outsideRow(priya(`outside-${index}`, AT + index))
        : ownerRow(`ordinary-${index}`, AT + index),
    ),
    visit,
  );
  const input: State = { messages, live: live("a", 1), ownerId, folding };
  const planning = vi.spyOn(rowProjection, "planAssistantTurnRows");
  const driver = renderHook(
    ({ state }: { state: State }) => useMeasured(state, visit),
    { initialProps: { state: input } },
  );
  visits = 0;
  planning.mockClear();
  driver.rerender({
    state: { ...input, live: live("a token", 2) },
  });
  expect(driver.result.current.lines.size).toBe(folding ? 1 : 0);
  const result = {
    visits,
    plans: planning.mock.calls.length,
  };
  driver.unmount();
  planning.mockRestore();
  return result;
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("streaming across 5,000 settled rows", () => {
  it("stays within the worker and ordinary chat budgets for source and fold reads per token", () => {
    const worker = countOneToken("worker-chat", true);
    const ordinary = countOneToken("ordinary-chat", false);
    process.stdout.write(
      `line-5k worker visits=${worker.visits} plans=${worker.plans}; ordinary visits=${ordinary.visits} plans=${ordinary.plans}\n`,
    );
    expect(worker.visits).toBeLessThanOrEqual(5_001);
    expect(worker.plans).toBe(1);
    expect(ordinary).toEqual({ visits: 0, plans: 1 });
  });
});
