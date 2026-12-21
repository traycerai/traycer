import { type ReactNode } from "react";
import { useStore } from "zustand";
import { MessageSquareLock } from "lucide-react";
import { NotificationIndicatorIcon } from "@/components/notifications/notification-indicator-icon";
import { useSurfaceNotificationIndicatorState } from "@/components/notifications/notification-indicator-context";
import { useRegisteredEpicAgentActivityTiers } from "@/lib/epic-selectors";
import { useExistingChatSessionHandle } from "@/lib/registries/chat-session-registry";
import { chatActivityIndicator } from "@/components/epic-canvas/renderers/chat-tile-session-state";
import type { IndicatorRunningKind } from "@/components/notifications/notification-indicator-icon";
import type { AgentActivityCoverage } from "@/lib/agent-activity";
import { useAgentActivityCoverage } from "@/stores/agent-activity-store";
import type { ChatSessionStoreHandle } from "@/stores/chats/chat-session-store";
import type { NeedsYouReason } from "@/stores/notifications/needs-you-items";
import type { NotificationIndicatorState } from "@/stores/notifications/notification-indicator-state";
import { hasUnreadNonTerminalFailure } from "@/components/notifications/notification-indicator-tones";
import { EPIC_NODE_ICONS } from "@/lib/artifacts/node-display";
import { useChatTitleKind } from "@/lib/bots-in-tasks/use-chat-title-kind";
import { chatNoun } from "@/lib/display-title";
import { cn } from "@/lib/utils";
import { useSettingsStore } from "@/stores/settings/settings-store";

import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { RETIREMENT_HOLD_SHORT } from "@/components/chat/composer/chat-retirement-hold-context";
/**
 * Optional rolled-up status from child workers of this chat (e.g. a thread
 * tab reflecting a worker spawned under it), merged with the chat's own live
 * activity and notification indicators.
 */
export interface ChatProgressRollup {
  readonly activity: "working" | "waiting" | "idle";
  readonly needsYou: NeedsYouReason | null;
  readonly failed: boolean;
}

interface ChatProgressIconProps {
  readonly epicId: string;
  readonly chatId: string;
  /**
   * The host that owns this chat, named by the surface rendering the icon: a
   * canvas tab passes its ref's bound host, a sidebar row passes the host off
   * its own projection row. A chat id alone does not identify a session (it is
   * host-minted), so without this the icon could read a same-id chat on
   * another machine. `null` (a row whose projection carries no host) simply
   * means no session to read - the icon falls back to epic awareness. The same
   * host also scopes the notification indicator to this chat's origin.
   */
  readonly hostId: string | null;
  readonly className: string | undefined;
  readonly mutedClassName: string;
  readonly testId: string;
  /**
   * Optional idle-slot content (e.g. title-generation spinner). Shown only
   * when no notification status, running state, or read-only lock replaces it.
   */
  readonly defaultIcon: ReactNode | undefined;
  /** Optional rolled-up status from child workers under this chat. */
  readonly rollup?: ChatProgressRollup | null;
  /**
   * When `false`, withholds live running, notification, and rolled-up status
   * indicators and draws only the resting/read-only icon. Defaults to `true`.
   */
  readonly liveStatusAllowed?: boolean;
  /**
   * `glyph`: the status glyph in the icon's slot, the resting icon when
   * nothing holds. `dot`: the status as a dot after a title, and nothing at
   * rest, where the tab's own icon says the rest.
   */
  readonly presentation: "glyph" | "dot";
}

export function ChatProgressIcon(props: ChatProgressIconProps) {
  // Sidebar-level awareness covers chats running host-side without a renderer
  // session handle. An opened session adds run-status race smoothing and
  // authoritative chat access; notification rows own prompt and outcome
  // presentation.
  //
  // Read as a TIER, not as membership of the active-id set. The two have
  // identical membership, but the set alone cannot say whether an unopened
  // chat is mid-turn or merely kept alive by background work, so it forced the
  // turn spinner on both. The tier is the same awareness data the descendant
  // rollup already reads, so a background-only chat now presents the same way
  // whether you look at its own row or at the collapsed parent standing in
  // for it. A host that has not classified its agents still reports `"turn"`.
  //
  // Both reads go through the REGISTERED (keyed, non-throwing) selectors, not
  // the ambient `useEpicAgentActivityTiers()` / `useEpicPermissionRole()`: this
  // icon already carries its `epicId`, and it is a presentational leaf that
  // must stay renderable wherever a chat node is drawn. With the ambient hooks it was the
  // least-defended node icon: any render outside an `<EpicSessionProvider>`
  // (or under one whose handle is momentarily `null`) threw from here and
  // blanked the window via the root boundary. Outside a session both degrade
  // - no activity, `null` role - which is the same neutral idle the icon
  // already shows for an unknown permission.
  const awarenessRunning: IndicatorRunningKind =
    useRegisteredEpicAgentActivityTiers(props.epicId).get(props.chatId) ??
    false;
  // Read for the HANDLE-LESS arm below, but hooks cannot be called
  // conditionally so it is resolved here for both. `null` answers
  // `indeterminate` by construction, which is the right reading for a row
  // whose projection carries no host: unable to name the machine, unable to
  // detect exclusion.
  const awarenessCoverage = useAgentActivityCoverage(props.hostId);
  const handle = useExistingChatSessionHandle(
    props.epicId,
    props.chatId,
    props.hostId,
  );
  const indicatorState = useSurfaceNotificationIndicatorState(
    {
      epicId: props.epicId,
      chatId: props.chatId,
    },
    props.hostId,
  );
  const liveStatusAllowed = props.liveStatusAllowed ?? true;
  if (handle === null) {
    return (
      <ChatProgressPresentation
        indicatorState={indicatorState}
        running={awarenessRunning}
        retirementHeld={false}
        activityCoverage={awarenessCoverage}
        // An unopened row claims nothing: every task role may write, and
        // whether this particular chat is somebody else's is the session's own
        // access snapshot to say, which this arm does not have.
        isReadOnly={false}
        subjectId={props.chatId}
        className={props.className}
        mutedClassName={props.mutedClassName}
        testId={props.testId}
        defaultIcon={props.defaultIcon}
        rollup={props.rollup ?? null}
        liveStatusAllowed={liveStatusAllowed}
        presentation={props.presentation}
      />
    );
  }
  return (
    <ChatProgressIconWithHandle
      handle={handle}
      awarenessRunning={awarenessRunning}
      indicatorState={indicatorState}
      className={props.className}
      mutedClassName={props.mutedClassName}
      testId={props.testId}
      subjectId={props.chatId}
      defaultIcon={props.defaultIcon}
      rollup={props.rollup ?? null}
      liveStatusAllowed={liveStatusAllowed}
      presentation={props.presentation}
    />
  );
}

function ChatProgressIconWithHandle(props: {
  readonly handle: ChatSessionStoreHandle;
  readonly awarenessRunning: IndicatorRunningKind;
  readonly indicatorState: NotificationIndicatorState;
  readonly className: string | undefined;
  readonly mutedClassName: string;
  readonly testId: string;
  readonly subjectId: string;
  readonly defaultIcon: ReactNode | undefined;
  readonly rollup: ChatProgressRollup | null;
  readonly liveStatusAllowed: boolean;
  readonly presentation: "glyph" | "dot";
}) {
  // `useStore(api, selector)` instead of `props.handle.store(...)`: the
  // bound-store call form isn't recognizable as a hook to the React Compiler,
  // which memoizes it away and corrupts the hook order.
  //
  // The selector collapses the session state to the tri-state activity kind
  // (a primitive), so array-identity churn on queue/backgroundItems can't
  // re-render this icon.
  const activity = useStore(props.handle.store, (state) =>
    chatActivityIndicator(state),
  );
  const access = useStore(props.handle.store, (state) => state.access);
  const retirementHeld = useStore(
    props.handle.store,
    (state) => state.retirementHold?.kind === "previous_run",
  );
  return (
    <ChatProgressPresentation
      indicatorState={props.indicatorState}
      // The session's own tri-state is authoritative when it reads any
      // activity: it sees the queue and background items directly, while
      // awareness reports what the HOST classified. Awareness only backfills
      // the brief subscription-gap window where the store still reads idle.
      running={activity ?? props.awarenessRunning}
      retirementHeld={retirementHeld}
      // An OPEN session is a direct subscription to this chat on its own host,
      // so the activity plane's reach is not what this icon depends on -
      // whatever that plane can or cannot see, this row has its own source.
      // `indeterminate` says exactly that: no exclusion to report.
      activityCoverage="indeterminate"
      // A session's access snapshot is authoritative. Keep the icon neutral
      // while it is unknown so an owner never sees the unopened-chat fallback
      // lock flash before the snapshot arrives.
      isReadOnly={access !== null && access.role !== "owner"}
      subjectId={props.subjectId}
      className={props.className}
      mutedClassName={props.mutedClassName}
      testId={props.testId}
      defaultIcon={props.defaultIcon}
      rollup={props.rollup}
      liveStatusAllowed={props.liveStatusAllowed}
      presentation={props.presentation}
    />
  );
}

function mergeChatProgressRollup(
  indicatorState: NotificationIndicatorState,
  running: IndicatorRunningKind,
  rollup: ChatProgressRollup | null,
): {
  readonly indicatorState: NotificationIndicatorState;
  readonly running: IndicatorRunningKind;
} {
  if (rollup === null) {
    return { indicatorState, running };
  }
  const mergedIndicator: NotificationIndicatorState = {
    ...indicatorState,
    unreadFailure: indicatorState.unreadFailure || rollup.failed,
    unreadNonTerminalFailure:
      hasUnreadNonTerminalFailure(indicatorState) || rollup.failed,
    pendingInterview:
      indicatorState.pendingInterview || rollup.needsYou === "reply",
    pendingApproval:
      indicatorState.pendingApproval ||
      rollup.needsYou === "approval" ||
      rollup.needsYou === "secret",
    unreadDone:
      indicatorState.unreadDone &&
      !rollup.failed &&
      rollup.needsYou === null &&
      rollup.activity === "idle",
  };
  let mergedRunning: IndicatorRunningKind = running;
  if (rollup.activity === "working") {
    mergedRunning = "turn";
  } else if (rollup.activity === "waiting" && mergedRunning === false) {
    mergedRunning = "background";
  }
  return { indicatorState: mergedIndicator, running: mergedRunning };
}

function ChatProgressPresentation(props: {
  readonly indicatorState: NotificationIndicatorState;
  readonly running: IndicatorRunningKind;
  readonly retirementHeld: boolean;
  readonly activityCoverage: AgentActivityCoverage;
  readonly isReadOnly: boolean;
  readonly subjectId: string;
  readonly className: string | undefined;
  readonly mutedClassName: string;
  readonly testId: string;
  readonly defaultIcon: ReactNode | undefined;
  readonly rollup: ChatProgressRollup | null;
  readonly liveStatusAllowed: boolean;
  readonly presentation: "glyph" | "dot";
}) {
  const icon = useChatIconDisplay(props.className, props.mutedClassName);
  let idleIcon: ReactNode;
  if (props.presentation === "dot") {
    idleIcon = null;
  } else if (props.isReadOnly) {
    idleIcon = (
      <ReadOnlyChatIcon
        chatId={props.subjectId}
        className={icon.className}
        style={icon.style}
      />
    );
  } else if (props.defaultIcon !== undefined) {
    idleIcon = props.defaultIcon;
  } else {
    idleIcon = (
      <EPIC_NODE_ICONS.chat className={icon.className} style={icon.style} />
    );
  }
  if (!props.liveStatusAllowed) {
    return idleIcon;
  }
  const merged = mergeChatProgressRollup(
    props.indicatorState,
    props.running,
    props.rollup,
  );
  return (
    <NotificationIndicatorIcon
      state={merged.indicatorState}
      running={merged.running}
      activityCoverage={props.activityCoverage}
      subjectId={props.subjectId}
      testIdPrefix={props.testId}
      // A dot keeps to its 8px slot and takes no chat tint.
      className={props.presentation === "dot" ? "size-2" : icon.className}
      style={props.presentation === "dot" ? undefined : icon.style}
      runningTitle={runningTitleOf(props.retirementHeld, props.presentation)}
      defaultIcon={idleIcon}
      agentSurface="gui"
      presentation={props.presentation}
    />
  );
}

function runningTitleOf(
  retirementHeld: boolean,
  presentation: "glyph" | "dot",
): string {
  if (retirementHeld) return RETIREMENT_HOLD_SHORT;
  return presentation === "dot" ? "Running" : "Agent in progress";
}

/** The lock a chat shows the person who cannot write in it, naming its kind. */
function ReadOnlyChatIcon(props: {
  readonly chatId: string;
  readonly className: string;
  readonly style: { color: string | undefined } | undefined;
}) {
  const label = `Read-only ${chatNoun(useChatTitleKind(props.chatId))}`;
  return (
    <TooltipWrapper
      label={label}
      side="top"
      sideOffset={undefined}
      align={undefined}
    >
      <span
        role="status"
        aria-label={label}
        className={props.className}
        style={props.style}
      >
        <MessageSquareLock aria-hidden className="size-3.5" />
      </span>
    </TooltipWrapper>
  );
}

function useChatIconDisplay(
  className: string | undefined,
  mutedClassName: string,
): {
  readonly className: string;
  readonly style: { color: string | undefined } | undefined;
} {
  const colorMode = useSettingsStore((s) => s.artifactIconColorMode);
  const color = useSettingsStore((s) => s.artifactIconColors.chat);
  return {
    className: cn(
      "size-3.5 shrink-0",
      colorMode === "none" && mutedClassName,
      className,
    ),
    style: colorMode === "byType" ? { color } : undefined,
  };
}
