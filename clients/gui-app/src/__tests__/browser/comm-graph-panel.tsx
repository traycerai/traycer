import { useMemo, useState, type ReactNode } from "react";
import { CommGraphThreadPanel } from "@/components/epic-canvas/comm-graph/comm-graph-thread-panel";
import type { CommGraphEvent } from "@/lib/comm-graph/comm-graph-events";
import {
  commGraphForeignEndAmong,
  commGraphPairId,
  commGraphPairRows,
} from "@/lib/comm-graph/comm-graph-model";
import { heldFeedOf } from "@/lib/comm-graph/__tests__/held-feed-fixture";
import { FixtureProviders } from "./chat-tree-fixture-providers";
import {
  createFixtureMessengerFactory,
  createFixtureRunnerHost,
  mountFixturePage,
} from "./chat-tree-fixture-session";
import { createPageQueryClient } from "./page-query-client";
import "@/lib/theme-applier";
import "@/index.css";

/**
 * THE MESSAGES OF ONE PAIR, in real Chrome: the real `CommGraphThreadPanel`
 * over 250 rows of differing height, as tall as the viewport. The buttons change
 * its rows as the feed does.
 */

const ROW_COUNT = 250;
/** One more than the panel draws at a step. */
const NEWER_ROWS = 101;
/** Takes the oldest drawn rows too, from well above the middle of the list. */
const DROPPED_ROWS = 170;
const PHRASE = "The notes say what changes for each package.";

/** Rows numbered `from` to `to`, oldest first. */
function numberedEvents(from: number, to: number): CommGraphEvent[] {
  return Array.from({ length: to - from + 1 }, (_unused, index) => {
    const id = from + index;
    return {
      hostId: "host-a",
      id,
      kind: "a2a_message",
      timestamp: id * 1_000,
      senderAgentId: "a",
      receiverAgentId: "b",
      responseId: null,
      inReplyTo: null,
      expectReply: false,
      messageText: `Row ${String(id)}. ${`${PHRASE} `.repeat(id % 4)}`,
      noticeReason: null,
      originKind: null,
      originChatId: null,
      originRefId: null,
      peerEpicId: null,
    };
  });
}

const AGENT_NAMES: ReadonlyMap<string, string> = new Map([
  ["a", "Orchestrator"],
  ["b", "Reviewer"],
]);

const FOREIGN_END_OF = commGraphForeignEndAmong(new Set(AGENT_NAMES.keys()));
const HELD = heldFeedOf({});
const queryClient = createPageQueryClient();
const runnerHost = createFixtureRunnerHost();
const messengerFactory = createFixtureMessengerFactory({
  requestIdPrefix: "comm-graph-panel",
  extra: {},
});

export function CommGraphPanelFixture(): ReactNode {
  const [events, setEvents] = useState(() => numberedEvents(1, ROW_COUNT));
  const pair = useMemo(
    () =>
      commGraphPairRows(
        events,
        new Set(["a", "b"]),
        commGraphPairId("a", "b"),
        FOREIGN_END_OF,
      ),
    [events],
  );
  return (
    <FixtureProviders
      queryClient={queryClient}
      runnerHost={runnerHost}
      messengerFactory={messengerFactory}
    >
      <div className="flex h-safe-dvh w-full justify-end">
        <div className="flex flex-col items-start gap-2 p-2">
          <button
            type="button"
            onClick={() => {
              setEvents((held) => [
                ...held,
                ...numberedEvents(ROW_COUNT + 1, ROW_COUNT + NEWER_ROWS),
              ]);
            }}
          >
            Add newer rows
          </button>
          <button
            type="button"
            onClick={() => {
              setEvents((held) => held.slice(DROPPED_ROWS));
            }}
          >
            Drop the oldest rows
          </button>
        </div>
        {pair === null ? null : (
          <CommGraphThreadPanel
            pair={pair}
            endNames={AGENT_NAMES}
            epicId="comm-graph-panel-epic"
            agentNames={AGENT_NAMES}
            foreignEndOf={FOREIGN_END_OF}
            held={HELD}
            initialHistoryCaughtUp
            canOpenAgentForEvent={() => true}
            canJump={() => false}
            onJump={() => undefined}
            canJumpToSender={() => false}
            onJumpToSender={() => undefined}
            canJumpToCreated={() => false}
            onJumpToCreated={() => undefined}
            onOpenAgentId={() => undefined}
            onClose={() => undefined}
          />
        )}
      </div>
    </FixtureProviders>
  );
}

mountFixturePage(() => <CommGraphPanelFixture />);
