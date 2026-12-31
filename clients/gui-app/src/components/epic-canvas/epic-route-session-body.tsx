import { FirstLanding } from "./first-landing";
import type { CloudChatSummary } from "@traycer/protocol/host/epic/cloud-chat";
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
import { HeldChatDeletions } from "@/hooks/chats/use-held-chat-deletions";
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
  // `EpicAccessCoordinator` watches the mounted session of each open task
  // to close inaccessible tabs and redirect the active one to landing.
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
  // Hidden sessions poll until parked. Parking must unmount the queries
  // because a visible lease would reopen the released host slot every 20s.
  // Disabling polling alone permits focus refetches with a stale fence.
  // Remount after eviction to read the new store generation's fence.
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
  // Keep record sync outside the active gate. Background tiles and the
  // sidebar need chat rows even after a sweep.
  const poolChats = useEpicSyncChatRecords(props.epicId);
  useRetryChatMigrationOnReturn(props.epicId);
  return (
    <>
      <HeldChatDeletions epicId={props.epicId} />
      <OnActiveEpicSurface>
        <EpicRouteActiveEffects {...props} poolChats={poolChats} />
      </OnActiveEpicSurface>
    </>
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
  const cloudChats = useEpicRouteSynchronization({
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
      <EpicMigrationModal tabId={props.tabId} cloudChats={cloudChats} />
      <EpicConversionLossDialog epicId={props.epicId} />
    </>
  );
}
