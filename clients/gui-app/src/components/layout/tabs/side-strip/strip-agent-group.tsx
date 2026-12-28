import { useChatRowMove } from "@/hooks/chats/use-chat-row-move";
import { usePausedService } from "@/stores/task-bots/paused-services-store";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { useNavigate } from "@tanstack/react-router";
import { useChatRowOpenRef } from "@/components/epic-canvas/sidebar/use-chat-row-open-ref";
import { notificationChatOf } from "@/components/notifications/notification-chat";
import { NotificationChatMark } from "@/components/notifications/notification-chat-mark";
import { useFrontSentBot } from "@/components/task-bots/task-panel/use-draft-task-bots";
import type { InitialChatHandoff } from "@/stores/epics/initial-chat-handoff-store";
import { selectHostActiveSurfaceRefs } from "@/stores/tabs/selectors";
import { useTabsStore } from "@/stores/tabs/store";
import { OpenTaskChatMark } from "@/components/task-bots/task-chat-mark-icon";
import { useEpicTileNavigation } from "@/hooks/epic/use-epic-tile-navigation";
import { tileIntent } from "@/lib/canvas/tile-open/intent";
import {
  type RegisteredEpicLiveAgent,
  useRegisteredEpicDrawnAgents,
  useRegisteredEpicSessionHostId,
} from "@/lib/epic-selectors";
import { activateTabIntent, resourceEpicTabIntent } from "@/lib/tab-navigation";
import { knownChatPublicId } from "@/lib/chats/held-chat-public-id";
import { jumpOnPlacement } from "@/lib/chats/request-placed-transcript-jump";
import {
  clearPaneOutline,
  flashPaneOf,
  outlinePaneOf,
} from "@/stores/epics/canvas/pane-emphasis-store";
import type { MergedNotificationRow } from "@/stores/notifications/merged-notifications";
import { cn } from "@/lib/utils";
import {
  STRIP_AGENT_FADE_IN_CLASS,
  STRIP_AGENT_GROUP_CLASS,
  STRIP_AGENT_ROW_CLASS,
} from "./side-strip-tokens";
import { useAgentOnScreen } from "./strip-agent-on-screen";
import { StripAgentRow } from "./strip-agent-row";
import {
  stripAgentGroupId,
  stripTaskRowId,
  type StripGroupRow,
  type StripTaskGroup,
} from "./strip-task-group";
import type { StripAgent } from "./strip-task-agents";
import { useNeedsYouActivation } from "./use-needs-you-activation";

const NO_FOCUS = {
  focusedAt: undefined,
  focusArtifactId: undefined,
  focusAgentPublicId: undefined,
  focusThreadId: undefined,
  migrationSource: undefined,
};

/**
 * A task's nested agents under its row in the Activity view (D9): a
 * `role="group"` labelled by the task row, holding plain buttons. It is not a
 * tab, so the strip stays one tablist and the selected tab is still the one
 * `aria-selected` names.
 *
 * Expanded shows five agents and then "Show N more".
 */
export function StripAgentGroup(props: {
  readonly group: StripTaskGroup | null;
  /**
   * Under a split pair, which half these agents are: its caption, first in the
   * group. `null` under a task's own row.
   */
  readonly caption: ReactNode | null;
}): ReactNode {
  if (props.group === null) return null;
  return <StripAgentGroupBody group={props.group} caption={props.caption} />;
}

function StripAgentGroupBody(props: {
  readonly group: StripTaskGroup;
  readonly caption: ReactNode | null;
}): ReactNode {
  const { group } = props;
  const activate = useNeedsYouActivation();
  const sent = useFrontSentBot(group.epicId, group.tabId);
  const visible = useTabsStore(
    (state) =>
      sent !== null &&
      selectHostActiveSurfaceRefs(state).some((ref) => ref.id === group.tabId),
  );
  const fade =
    group.disclosure?.animate === true ? STRIP_AGENT_FADE_IN_CLASS : undefined;
  return (
    <div
      id={stripAgentGroupId(group.tabId)}
      role="group"
      aria-labelledby={stripTaskRowId(group.tabId)}
      data-testid="strip-agent-group"
      // A collapsed task with nobody waiting keeps the group its chevron
      // controls, but out of the accessibility tree.
      hidden={group.rows.length === 0}
      className={STRIP_AGENT_GROUP_CLASS}
    >
      {props.caption}
      {group.rows.map((row) => (
        <div key={row.agent.id} className={fade}>
          <GroupRow
            group={group}
            sent={visible && sent?.chatId === row.agent.id ? sent : null}
            row={row}
            onNeedsYou={activate}
          />
        </div>
      ))}
      {group.more > 0 ? (
        <button
          type="button"
          data-testid="strip-agent-show-more"
          onClick={group.showAll}
          className={cn(STRIP_AGENT_ROW_CLASS, fade)}
        >
          <span aria-hidden className="size-3.5 shrink-0" />
          Show {group.more} more
        </button>
      ) : null}
    </div>
  );
}

function GroupRow(props: {
  readonly sent: InitialChatHandoff | null;
  readonly group: StripTaskGroup;
  readonly row: StripGroupRow;
  readonly onNeedsYou: (row: MergedNotificationRow) => void;
}): ReactNode {
  const { group, row, onNeedsYou } = props;
  const { notification } = row;
  if (notification !== null) {
    // A prompt with no agent to open: the notification's own activation.
    return (
      <StripAgentRow
        agent={row.agent}
        onScreen={false}
        onClick={() => {
          onNeedsYou(notification);
        }}
        onHoverChange={undefined}
        leadMark={
          <NotificationChatMark
            chat={notificationChatOf(
              notification.payload,
              notification.chatSender ?? null,
            )}
            className="size-3.5"
            mascotSize={14}
            badge={null}
            fallback={null}
          />
        }
      />
    );
  }
  return (
    <OpenAgentRow
      epicId={group.epicId}
      tabId={group.tabId}
      active={group.active}
      sent={props.sent}
      agent={row.agent}
      prompt={row.prompt}
      onNeedsYou={onNeedsYou}
    />
  );
}

// Only the label and color follow a sent draft. Hover, flash and click
// still target the actual chat tile once the canvas has adopted it.
function isOpeningBot(
  sent: InitialChatHandoff | null,
  agent: StripAgent,
  live: RegisteredEpicLiveAgent | null,
): boolean {
  return (
    sent !== null &&
    agent.id === sent.chatId &&
    agent.id === agent.openId &&
    agent.titleKind === "bot" &&
    live?.userId === sent.userId &&
    live.hostId === sent.hostId
  );
}

/**
 * A warm task's agent row. It shows where the agent's chat is, and a click
 * takes the person to where that chat is live: it opens in the task's canvas,
 * or focuses the tile that is already open there, activating the task first
 * when it is not the one in front (the open is built from the task's session,
 * not its canvas, so it works from the strip). The chat then scrolls to its
 * live point: a prompt waiting on the person through the notification's own
 * activation, which lands on the pending card, and any other agent's at the
 * end of its transcript.
 *
 * The click also flashes the pane when it moves focus between two panes that
 * are both on screen, the one move nothing else on screen shows. Hovering a row
 * whose chat is on screen outlines its pane.
 */
function OpenAgentRow(props: {
  readonly sent: InitialChatHandoff | null;
  readonly epicId: string;
  readonly tabId: string;
  readonly active: boolean;
  readonly agent: StripAgent;
  readonly prompt: MergedNotificationRow | null;
  readonly onNeedsYou: (row: MergedNotificationRow) => void;
}): ReactNode {
  const { epicId, tabId, active, agent, prompt, onNeedsYou } = props;
  const pausedService = usePausedService(epicId, agent.id);
  const move = useChatRowMove(epicId, agent.id);
  const refs = useMemo(
    () => [
      { epicId, agentId: agent.id },
      { epicId, agentId: agent.openId },
    ],
    [epicId, agent.id, agent.openId],
  );
  const [live, opened] = useRegisteredEpicDrawnAgents(refs);
  // The row opens its waiting worker, under that worker's own name and host.
  const opensOwn = agent.openId === agent.id;
  const sessionHostId = useRegisteredEpicSessionHostId(epicId);
  const openRef = useChatRowOpenRef({
    epicId,
    nodeId: agent.openId,
    nodeName: (opensOwn ? agent.title : opened?.title) ?? "",
    ownerHostId: opened?.hostId ?? null,
    ownerUserId: opened?.userId ?? null,
    sessionHostId,
  });
  const { openTileReportingPlacement } = useEpicTileNavigation();
  const navigate = useNavigate();
  const identity = useMemo(() => openRef(), [openRef]);
  const onScreen = useAgentOnScreen(tabId, identity);
  const [hovering, setHovering] = useState(false);
  const outlinedInstanceId =
    hovering && onScreen !== null ? onScreen.instanceId : null;
  useEffect(() => {
    if (outlinedInstanceId === null) return;
    outlinePaneOf(outlinedInstanceId);
    return () => {
      clearPaneOutline(outlinedInstanceId);
    };
  }, [outlinedInstanceId]);
  return (
    <StripAgentRow
      agent={agent}
      move={move}
      pausedService={pausedService}
      onScreen={onScreen !== null || isOpeningBot(props.sent, agent, live)}
      onHoverChange={setHovering}
      leadMark={
        <OpenTaskChatMark
          epicId={epicId}
          chat={{
            chatId: agent.id,
            ownerUserId: live?.userId ?? null,
            hostId: live?.hostId ?? null,
          }}
          className="size-3.5"
          mascotSize={14}
          fallback={null}
        />
      }
      onClick={() => {
        if (onScreen !== null && !onScreen.focused) {
          flashPaneOf(onScreen.instanceId);
        }
        if (prompt !== null) {
          onNeedsYou(prompt);
          return;
        }
        const node = openRef();
        const land = jumpOnPlacement(
          {
            chatId: agent.openId,
            publicId: knownChatPublicId({
              taskId: epicId,
              chatId: agent.openId,
              ownerHostId: opened?.hostId ?? null,
              ownerUserId: opened?.userId ?? null,
            }),
          },
          { kind: "end" },
        );
        if (active) {
          const { placement } = openTileReportingPlacement(
            tileIntent(node, { tabId }, "single", "direct_ui"),
            "user",
          );
          land(placement);
        } else {
          // Tile placement alone does not activate another task's header tab.
          activateTabIntent(
            navigate,
            resourceEpicTabIntent({
              epicId,
              tabId,
              name: undefined,
              focus: NO_FOCUS,
              preparation: {
                kind: "open-tile",
                node,
                gesture: "single",
                onPlacement: land,
              },
              includeNestedFocus: true,
            }),
            undefined,
          );
        }
      }}
    />
  );
}
