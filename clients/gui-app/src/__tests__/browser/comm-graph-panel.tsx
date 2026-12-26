import type { ReactNode } from "react";
import { CommGraphThreadPanel } from "@/components/epic-canvas/comm-graph/comm-graph-thread-panel";
import type { CommGraphEvent } from "@/lib/comm-graph/comm-graph-events";
import { aggregateCommGraphEdges } from "@/lib/comm-graph/comm-graph-model";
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
 * over 250 rows of differing height, in a box of a fixed height.
 */

const ROW_COUNT = 250;
const PHRASE = "The notes say what changes for each package.";

const EVENTS: ReadonlyArray<CommGraphEvent> = Array.from(
  { length: ROW_COUNT },
  (_unused, index) => {
    const id = index + 1;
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
  },
);

const [EDGE] = aggregateCommGraphEdges(EVENTS, new Set(["a", "b"]));
const AGENT_NAMES: ReadonlyMap<string, string> = new Map([
  ["a", "Orchestrator"],
  ["b", "Reviewer"],
]);

const queryClient = createPageQueryClient();
const runnerHost = createFixtureRunnerHost();
const messengerFactory = createFixtureMessengerFactory({
  requestIdPrefix: "comm-graph-panel",
  extra: {},
});

export function CommGraphPanelFixture(): ReactNode {
  return (
    <FixtureProviders
      queryClient={queryClient}
      runnerHost={runnerHost}
      messengerFactory={messengerFactory}
    >
      <div className="flex h-150 w-full justify-end">
        <CommGraphThreadPanel
          edge={EDGE}
          epicId="comm-graph-panel-epic"
          agentNames={AGENT_NAMES}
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
      </div>
    </FixtureProviders>
  );
}

mountFixturePage(() => <CommGraphPanelFixture />);
