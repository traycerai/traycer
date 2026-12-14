import { use, useState, type ReactNode } from "react";
import { useHostClientForHostId } from "@/hooks/host/use-host-client-for-host-id";
import { useRequestContextUserId } from "@/hooks/host/use-request-context-user-id";
import { useHostNegotiatedMethodVersion } from "@/hooks/host/use-host-negotiated-method-version";
import { TaskPresentationContext } from "@/lib/registries/task-presentation";
import { useSimulatorTileConnectRequest } from "@/lib/simulator-view/simulator-connect-requests";
import { simulatorVerbsAreV11 } from "@/lib/simulator-view/simulator-host-version";
import { findSessionFor } from "@/lib/simulator-view/simulator-tile-target";
import { useSimulatorSessionsForHost } from "@/lib/simulator-view/use-simulator-sessions";
import type {
  BrowserSessionTileRef,
  SimulatorTileRef,
} from "@/stores/epics/canvas/types";
import { TabHostContext } from "../hooks/use-tab-host-id";
import type { BrowserReopenTabHereOutcome } from "@/lib/browser-view/sessions/browser-sessions-coordinator";
import { FrameOpenChat } from "./frame-opening-surface";
import type { PaneStatus } from "../opening/pane-attempt";
import { OpeningProgress } from "../opening/opening-slot";
import { BrowserSessionsHostBoundary } from "./browser-sessions-provider";
import {
  BrowserCrashRetryPendingContext,
  BrowserNativeHandoffContext,
  BrowserNativeRecoveryContext,
} from "@/components/browser-tile/browser-tile-placement-context";
import { useBrowserSessionsContext } from "./browser-sessions-context";
import { renderTile, type TileRenderArgs } from "./tile-render";
import type { FrameTile } from "./frame-opening-prepare";

interface Route<T extends FrameTile = FrameTile> extends TileRenderArgs<T> {
  readonly render: (resolved: FrameTile) => ReactNode;
  readonly taskReady: boolean;
  readonly taskStatus: PaneStatus;
  readonly taskStart: number;
  readonly taskRetry: () => void;
}

function progress(props: Route, status: PaneStatus) {
  return (
    <OpeningProgress
      startedAt={props.taskStart}
      status={status}
      kind={props.node.type}
      hasContent={false}
      retry={props.taskRetry}
    />
  );
}

// Only an admitted route is sticky. A setup view may become ready, but
// refusal or takeover must never open a second, ordinary media subscription.
type Choice =
  | FrameTile
  | "ordinary"
  | "native"
  | "setup"
  | "waiting"
  | "unavailable"
  | "unsupported";
function FrameRouteChoice({ route, choice }: { route: Route; choice: Choice }) {
  const [selected, setSelected] = useState<FrameTile | null>(null);
  if (selected) return route.render(selected);
  if (typeof choice !== "string") {
    setSelected(choice);
    return route.render(choice);
  }
  if (choice === "ordinary") return renderTile(route);
  if (choice === "native")
    return (
      <BrowserNativeRecoveryContext
        value={
          <TabHostContext value={route.node.hostId}>
            <FrameOpenChat epicId={route.epicId} viewTabId={route.viewTabId} />
          </TabHostContext>
        }
      >
        {renderTile(route)}
      </BrowserNativeRecoveryContext>
    );
  return (
    <div className="flex size-full min-h-0 flex-col">
      {choice === "setup" ? (
        <div className="min-h-0 flex-1">{renderTile(route)}</div>
      ) : (
        progress(route, choice === "waiting" ? "checking" : choice)
      )}
      <div className="flex justify-center p-2">
        <TabHostContext value={route.node.hostId}>
          <FrameOpenChat epicId={route.epicId} viewTabId={route.viewTabId} />
        </TabHostContext>
      </div>
    </div>
  );
}

function BrowserRoute(props: Route<BrowserSessionTileRef>) {
  const { node } = props;
  const [recoveringCrash, setRecoveringCrash] = useState(false);
  const [transfer, setTransfer] = useState<{
    outcome: BrowserReopenTabHereOutcome | null;
    generation: number;
  }>({ outcome: null, generation: 0 });
  const sessions = useBrowserSessionsContext();
  const session = sessions.items.find(
    (item) => item.sessionId === node.sessionId,
  );
  const tab = session?.tabs.find((item) => item.tabId === node.tabId);
  function choice(): Choice {
    if (node.pending) return "ordinary";
    if (
      sessions.lifecycle === "connecting" ||
      sessions.lifecycle === "reconnecting"
    )
      return "waiting";
    if (sessions.lifecycle !== "live" || sessions.hostId !== node.hostId)
      return "unavailable";
    if (!sessions.inventoryReady) return "waiting";
    if (!session || !tab) return "unavailable";
    // Native placement, crash recovery and an explicit wake belong to the
    // browser session owner. They cannot be implemented by a screencast.
    if (
      recoveringCrash ||
      session.runtime.kind === "dormant" ||
      tab.status === "dormant" ||
      tab.status === "crashed"
    )
      return "setup";
    if (session.runtime.kind === "electron" && sessions.canMaterializeElectron)
      return "native";
    return node;
  }
  const current = choice();
  const handoff = transfer.outcome;
  // Only the authenticated result of a user-requested move can release an
  // already selected viewer to the native route without another Retry.
  if (
    current === "native" &&
    handoff?.ok === true &&
    handoff.runtimeKind === "electron" &&
    handoff.sessionId === node.sessionId &&
    handoff.tabId === node.tabId
  ) {
    setTransfer({ outcome: null, generation: transfer.generation + 1 });
  }
  return (
    <BrowserCrashRetryPendingContext value={setRecoveringCrash}>
      <FrameRouteChoice
        key={transfer.generation}
        choice={current}
        route={{
          ...props,
          render: (resolved) => (
            <BrowserNativeHandoffContext
              value={(outcome) => {
                setTransfer((current) => ({ ...current, outcome }));
              }}
            >
              {props.render(resolved)}
            </BrowserNativeHandoffContext>
          ),
        }}
      />
    </BrowserCrashRetryPendingContext>
  );
}

function SimulatorRoute(props: Route<SimulatorTileRef>) {
  const { node, epicId } = props;
  const host = useHostClientForHostId(node.hostId);
  const owner = useRequestContextUserId(host);
  const current = useSimulatorSessionsForHost({ hostId: node.hostId, epicId });
  const version = simulatorVerbsAreV11(
    useHostNegotiatedMethodVersion(host, "simulator.open"),
  );
  const session = owner
    ? findSessionFor(current.state, node.simulatorId, true, owner)
    : null;
  useSimulatorTileConnectRequest(node.id, session !== null);
  function choice(): Choice {
    if (version === false || current.lifecycle === "unsupported")
      return "unsupported";
    if (
      current.lifecycle === "connecting" ||
      current.lifecycle === "reconnecting" ||
      version === null
    )
      return "waiting";
    if (
      !current.state ||
      current.lifecycle !== "live" ||
      current.hostId !== node.hostId ||
      !owner
    )
      return "unavailable";
    // An inventory, setup or user connect request has no stream to bind yet.
    if (!session) return "setup";
    if (
      !session.instanceKey ||
      (node.instanceKey !== null && session.instanceKey !== node.instanceKey) ||
      !session.sessionId ||
      session.platform !== node.platform
    )
      return "unavailable";
    return { ...node, instanceKey: session.instanceKey };
  }
  return <FrameRouteChoice route={props} choice={choice()} />;
}

export function FrameOpeningRoute(props: Route) {
  const task = use(TaskPresentationContext);
  if (
    !props.taskReady ||
    !task?.ready ||
    task.task.signal.aborted ||
    !task.task.opening.permits()
  )
    return progress(props, props.taskStatus);
  const { node } = props;
  if (node.type === "simulator")
    return <SimulatorRoute {...props} node={node} />;
  return (
    <BrowserSessionsHostBoundary
      hostId={node.hostId}
      scope={{ kind: "epic", epicId: props.epicId }}
    >
      <BrowserRoute {...props} node={node} />
    </BrowserSessionsHostBoundary>
  );
}
