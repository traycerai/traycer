/**
 * Click-through for one AGENT: everything this epic captured that the agent took
 * part in, interleaved chronologically - messages it sent AND received, and
 * notices about its threads.
 *
 * A PURE FILTER over the merged array (`sender OR receiver`), not a new
 * aggregation: the pair panel folds by pair because the canvas draws pairs, but
 * an agent's activity is just its slice of the same raw record, in the same
 * order.
 *
 * "ACTIVITY", NOT "everything it did". The log holds communications only - not
 * tool calls, not file edits, not reasoning, not shell commands.
 * The copy says what is actually here, because a panel that claims completeness
 * it does not have is worse than one that shows less.
 */
import { ExternalLinkIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { EpicNodeTabIcon } from "@/components/epic-canvas/epic-node-tab-icon";
import { TaskChatTabIcon } from "@/components/task-bots/task-chat-mark-icon";
import { WorkerMark } from "@/components/task-bots/worker-mark";
import type { CommGraphEvent } from "@/lib/comm-graph/comm-graph-events";
import type {
  CommGraphAgentNode,
  CommGraphForeignEndOf,
} from "@/lib/comm-graph/comm-graph-model";
import type { CommGraphHeldFeed } from "@/lib/comm-graph/held-feed";
import { UNKNOWN_HOST_PLACEHOLDER } from "@/lib/host/constants";
import { useChatTitleKind } from "@/lib/bots-in-tasks/use-chat-title-kind";
import { chatNoun } from "@/lib/display-title";
import { CommGraphCardMark } from "@/components/epic-canvas/comm-graph/comm-graph-card-mark";
import { CommGraphDetailPanel } from "@/components/epic-canvas/comm-graph/comm-graph-detail-panel";
import type { CommGraphJump } from "@/components/epic-canvas/comm-graph/use-comm-graph-jump";

export interface CommGraphAgentDetailPanelProps {
  readonly agent: CommGraphAgentNode;
  readonly epicId: string;
  readonly agentNames: ReadonlyMap<string, string>;
  readonly foreignEndOf: CommGraphForeignEndOf;
  readonly held: Pick<CommGraphHeldFeed, "older" | "state">;
  /** Already filtered to this agent, in merged-array order. */
  readonly events: ReadonlyArray<CommGraphEvent>;
  readonly initialHistoryCaughtUp: boolean;
  readonly canOpenAgentForEvent: CommGraphJump["canOpenAgentForEvent"];
  readonly canJump: (event: CommGraphEvent) => boolean;
  readonly onJump: (event: CommGraphEvent) => void;
  /** Sender-side jump to the "Sent message" card - see `CommGraphJump`. */
  readonly canJumpToSender: (event: CommGraphEvent) => boolean;
  readonly onJumpToSender: (event: CommGraphEvent) => void;
  /** Created-row jump to the child's transcript start - see `CommGraphJump`. */
  readonly canJumpToCreated: (event: CommGraphEvent) => boolean;
  readonly onJumpToCreated: (event: CommGraphEvent) => void;
  /** Opens an agent's tile with no scroll - an anchor-less heading link. */
  readonly onOpenAgentId: (agentId: string) => void;
  readonly onOpenAgent: (agent: CommGraphAgentNode) => void;
  readonly onClose: () => void;
}

export function CommGraphAgentDetailPanel(
  props: CommGraphAgentDetailPanelProps,
) {
  const {
    agent,
    agentNames,
    canOpenAgentForEvent,
    canJump,
    canJumpToCreated,
    canJumpToSender,
    epicId,
    foreignEndOf,
    held,
    initialHistoryCaughtUp,
    events,
    onClose,
    onJump,
    onJumpToCreated,
    onJumpToSender,
    onOpenAgent,
    onOpenAgentId,
  } = props;
  const recordedKind = useChatTitleKind(agent.id);
  const noun = chatNoun(agent.card?.kind ?? recordedKind);
  const openLabel = `Open ${noun}`;
  const iconNode = {
    id: agent.id,
    instanceId: agent.id,
    type: agent.kind,
    name: agent.name,
    hostId: agent.hostId ?? UNKNOWN_HOST_PLACEHOLDER,
  };
  const workerIcon = (
    <EpicNodeTabIcon
      node={iconNode}
      epicId={epicId}
      variant="live"
      className="size-3.5 shrink-0"
      defaultIcon={<WorkerMark className="size-3.5" />}
    />
  );
  return (
    <CommGraphDetailPanel
      ariaLabel={`Activity for ${agent.name}`}
      testId="comm-graph-agent-panel"
      title={
        <>
          {/* Same icon renderer as the node and the nav surfaces, so an agent
              looks like itself wherever it appears. */}
          <TaskChatTabIcon
            tab={{
              chatId: agent.id,
              ownerUserId: null,
              hostId: agent.hostId,
            }}
            mascotSize={14}
            thread={null}
            worker={workerIcon}
            fallback={
              <CommGraphCardMark
                chatId={agent.id}
                cardKind={agent.card?.kind ?? null}
                worker={workerIcon}
                fallback={
                  <EpicNodeTabIcon
                    node={iconNode}
                    epicId={epicId}
                    variant="live"
                    className="size-3.5 shrink-0"
                    defaultIcon={undefined}
                  />
                }
              />
            }
          />
          <span className="min-w-0 truncate">{agent.name}</span>
        </>
      }
      actions={
        <TooltipWrapper
          label={openLabel}
          side="bottom"
          sideOffset={4}
          align="end"
        >
          <Button
            type="button"
            size="icon-xs"
            variant="muted"
            aria-label={openLabel}
            data-testid="comm-graph-agent-panel-open"
            onClick={() => onOpenAgent(agent)}
          >
            <ExternalLinkIcon />
          </Button>
        </TooltipWrapper>
      }
      events={events}
      initialHistoryCaughtUp={initialHistoryCaughtUp}
      epicId={epicId}
      agentNames={agentNames}
      foreignEndOf={foreignEndOf}
      heldState={held.state}
      emptyLabel={`No captured activity for this ${noun} yet. The graph records messages between agents and broker notices.`}
      olderNote={
        held.older === "more" ? "Earlier messages are not loaded" : null
      }
      canOpenAgentForEvent={canOpenAgentForEvent}
      canJump={canJump}
      onJump={onJump}
      canJumpToSender={canJumpToSender}
      onJumpToSender={onJumpToSender}
      canJumpToCreated={canJumpToCreated}
      onJumpToCreated={onJumpToCreated}
      onOpenAgentId={onOpenAgentId}
      onClose={onClose}
    />
  );
}
