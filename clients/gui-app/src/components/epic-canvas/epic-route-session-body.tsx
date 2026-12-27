import { FirstLanding } from "./first-landing";
import type { CloudChatSummary } from "@traycer/protocol/host/epic/cloud-chat";
import { AskWhatBotsCanChange } from "@/components/chat-role-change/ask-what-bots-can-change";
import { EpicConversionLossDialog } from "@/components/epic-canvas/dialogs/epic-conversion-loss-dialog";
import { EpicMigrationModal } from "@/components/epic-canvas/dialogs/epic-migration-modal";
import { TaskMoveLayer } from "@/components/task-move/task-move-moving";
import { EpicPlainTerminalCreateOwner } from "@/components/epic-canvas/epic-plain-terminal-create-owner";
import { BotPlaces } from "@/components/epic-canvas/bot-places";
import { BotServiceNeeds } from "@/components/epic-canvas/bot-service-needs";
import { EpicPlainTerminalTombstoneReconciler } from "@/components/epic-canvas/epic-plain-terminal-tombstone-reconciler";
import { EpicShell } from "@/components/epic-canvas/epic-shell";
import { useInitialChatHandoff } from "@/components/epic-canvas/hooks/use-initial-chat-handoff";
import { useEpicSyncChatRecords } from "@/hooks/chats/use-epic-chat-records";
import { useRetryChatMigrationOnReturn } from "./use-chat-migration-retry";
import { useHeldChatDeletions } from "@/hooks/chats/use-held-chat-deletions";
import { useEpicRouteSynchronization } from "@/components/epic-canvas/hooks/use-epic-route-synchronization";
import { AgentFocusRequestEffects } from "@/components/epic-canvas/hooks/use-agent-focus-request";
import { NewConversationModalHost } from "@/components/epic-canvas/sidebar/new-conversation-modal";
import { NewTerminalStagedHandoff } from "@/components/epic-canvas/sidebar/new-terminal-staged-handoff";
import { OnActiveEpicSurface } from "@/components/epic-tabs/epic-surface-route";
import { useEpicSurfaceAddress } from "@/components/epic-tabs/epic-surface-route-context";
import { EpicSessionGate } from "@/providers/epic-session-gate";
import { useEpicParked } from "@/lib/epics/epic-parking";

export interface EpicRouteSessionBodyProps {
  readonly epicId: string;
  readonly tabId: string;
}

export function EpicRouteSessionBody(props: EpicRouteSessionBodyProps) {
  useInitialChatHandoff(props.epicId, props.tabId);
  // Closing an unavailable/revoked/deleted epic tab (and redirecting an active
  // tab to landing) is owned by the app-level `EpicAccessCoordinator`, which
  // observes every live session - not just the active route.
  return (
    <FirstLanding {...props}>
      <EpicShell epicId={props.epicId} tabId={props.tabId} />
      <EpicPlainTerminalTombstoneReconciler epicId={props.epicId} />
      <EpicPlainTerminalCreateOwner epicId={props.epicId} />
      <OnActiveEpicSurface>
        <BotServiceNeeds epicId={props.epicId} />
        <BotPlaces epicId={props.epicId} />
        <TaskMoveLayer epicId={props.epicId} />
      </OnActiveEpicSurface>
      <EpicSessionGate fallback={null}>
        <EpicRouteSessionEffects {...props} />
      </EpicSessionGate>
    </FirstLanding>
  );
}

function EpicRouteSessionEffects(props: EpicRouteSessionBodyProps) {
  // The PARKED gate, beside the deliberate placement outside the active
  // surface below. The two are different questions and both
  // answers are load-bearing:
  //
  //  - hidden-but-not-parked still polls, for the reason stated on
  //    `EpicRecordSyncEffects`;
  //  - parked must NOT. Each of these reads opens the epic on the host with a
  //    request-scoped VISIBLE lease, so a parked epic that kept polling would
  //    rebuild the slot the park just released - cloud connect, artifact rooms
  //    and all - every 20 seconds, and the park would free nothing.
  //
  // A gate rather than a `poll: false`, because the queries must also stop
  // being observers: an enabled query refetches on window focus, and the fence
  // it would capture belongs to a store generation that no longer exists.
  // Unmounting takes the fence question with it - on show these remount and
  // read a fresh one, which is what `use-epic-chat-records.ts` documents as
  // the only safe answer after an eviction.
  const parked = useEpicParked(props.epicId);
  return (
    <>
      {parked ? (
        <OnActiveEpicSurface>
          <EpicRouteActiveEffects {...props} poolChats={null} />
        </OnActiveEpicSurface>
      ) : (
        <EpicRecordSyncEffects {...props} />
      )}
      {/* Outside the active gate: a staged sandbox's send started in this
          tab finishes though the tab goes to the background. The modal host
          shows the modal only while the tab is active. */}
      <NewConversationModalHost epicId={props.epicId} tabId={props.tabId} />
      <NewTerminalStagedHandoff epicId={props.epicId} tabId={props.tabId} />
    </>
  );
}

function EpicRecordSyncEffects(props: EpicRouteSessionBodyProps) {
  // Deliberately OUTSIDE the active gate: the record table backs the
  // sidebar tree and every open tile of this session, which keep rendering
  // while another tab is in front. A background epic that stopped hearing about
  // its own chats would lose the rows again the moment it was swept.
  const poolChats = useEpicSyncChatRecords(props.epicId);
  useHeldChatDeletions(props.epicId);
  useRetryChatMigrationOnReturn(props.epicId);
  return (
    <OnActiveEpicSurface>
      <EpicRouteActiveEffects {...props} poolChats={poolChats} />
    </OnActiveEpicSurface>
  );
}

function EpicRouteActiveEffects(
  props: EpicRouteSessionBodyProps & {
    readonly poolChats: readonly CloudChatSummary[] | null;
  },
) {
  // A Send makes the surface active before its page has an address.
  const address = useEpicSurfaceAddress();
  const focusedAt = address?.focusedAt;
  const focusArtifactId = address?.focusArtifactId;
  const focusAgentPublicId = address?.focusAgentPublicId;
  useEpicRouteSynchronization({
    epicId: props.epicId,
    tabId: props.tabId,
    focusedAt,
    focusArtifactId,
    focusAgentPublicId,
    focusThreadId: address?.focusThreadId,
    focusPaneId: address?.focusPaneId,
    focusTileInstanceId: address?.focusTileInstanceId,
    poolChats: props.poolChats,
  });
  // Asks about an agent the route names by public id; a bare id wins.
  const agentPublicId =
    focusArtifactId === undefined ? focusAgentPublicId : undefined;
  return (
    <>
      {agentPublicId === undefined ? null : (
        <AgentFocusRequestEffects
          epicId={props.epicId}
          tabId={props.tabId}
          publicId={agentPublicId}
          focusedAt={focusedAt}
        />
      )}
      <AskWhatBotsCanChange epicId={props.epicId} />
      <EpicMigrationModal tabId={props.tabId} />
      <EpicConversionLossDialog epicId={props.epicId} />
    </>
  );
}
