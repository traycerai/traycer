import { use, useCallback, useEffect, useState, type ReactNode } from "react";
import {
  EpicSurfaceArrivingContext,
  useEpicSurfaceActive,
  useEpicSurfaceAddress,
} from "@/components/epic-tabs/epic-surface-route-context";
import { useTabSurfaceActivity } from "@/components/layout/tab-surface-activity-hooks";
import { useMaybeEpicStore } from "@/hooks/use-epic-store";
import { useIsMobileViewport } from "@/hooks/ui/use-mobile-viewport";
import { useEpicParked } from "@/lib/epics/epic-parking";
import { useMaybeOpenEpicHandle } from "@/providers/use-open-epic-handle";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { seededOpenerPaneId } from "@/stores/epics/canvas/tile-tree";
import { useArtifactIndexDisplaySession } from "@/stores/epics/artifact-index/artifact-index-session-context";
import {
  FirstLandingContext,
  LandingInstance,
  RememberedLandingFocusContext,
} from "./first-landing-state";
import { ChatWaitLine } from "./first-chat-wait";
import { ScopeContext, usePanelWait } from "./first-chat-pending";
import { createRememberedLandingFocus } from "./remembered-landing-focus";

export function FirstLanding(props: {
  readonly epicId: string;
  readonly tabId: string;
  readonly children: ReactNode;
}) {
  const inactive = useInactiveLanding();
  const address = useEpicSurfaceAddress();
  const parked = useEpicParked(props.epicId);
  const handle = useMaybeOpenEpicHandle();
  const [firstHandle, remember] = useState(handle);
  if (!firstHandle && handle) remember(handle);
  const [done, setDone] = useState(false);
  const rememberedFocus = useRememberedLandingFocus(props.epicId);
  const indexSession = useArtifactIndexDisplaySession();
  useEffect(() => {
    // The display session survives a standing hold. A replacement can
    // retire it even when no route effect needs to acquire another pin.
    rememberedFocus.keepSession(indexSession);
  }, [rememberedFocus, indexSession]);
  useEffect(() => () => rememberedFocus.stopWatching(), [rememberedFocus]);
  const [instance, setInstance] = useState<string | null>(null);
  const finish = useCallback((id: string | undefined) => {
    if (id !== undefined) setInstance(id);
    setDone(true);
  }, []);
  const undecided = useEpicCanvasStore((state) => {
    if (done) return false;
    const root = state.canvasByTabId[props.tabId]?.root;
    return !root || seededOpenerPaneId(root) !== null;
  });
  if (
    !done &&
    (inactive ||
      parked ||
      !undecided ||
      (firstHandle && firstHandle !== handle) ||
      address?.focusArtifactId !== undefined ||
      address?.focusAgentPublicId !== undefined ||
      address?.focusThreadId !== undefined)
  )
    setDone(true);
  return (
    <FirstLandingContext value={done ? null : finish}>
      <RememberedLandingFocusContext value={rememberedFocus}>
        <LandingInstance value={instance}>{props.children}</LandingInstance>
      </RememberedLandingFocusContext>
    </FirstLandingContext>
  );
}

function useRememberedLandingFocus(epicId: string) {
  const [scope, setScope] = useState(() => ({
    epicId,
    focus: createRememberedLandingFocus(),
  }));
  if (scope.epicId === epicId) return scope.focus;
  const focus = createRememberedLandingFocus();
  setScope({ epicId, focus });
  return focus;
}

// Reserve the same header space as the first chat, before we know its title.
export function FirstLandingWait() {
  // A task without a saved layout is still choosing its first tile. The
  // selected chat takes over this hold, or the landing wait unmounts.
  const scope = use(ScopeContext);
  usePanelWait(scope?.epicId ?? "", scope?.tabId ?? "", scope !== null);
  const mobile = useIsMobileViewport();
  return (
    <div
      className={
        mobile ? "h-full pt-[calc(var(--spacing)*11+1px)]" : "h-full pt-10"
      }
    >
      <ChatWaitLine />
    </div>
  );
}

function useInactiveLanding() {
  // History mounts the task before its route activates. A restored phone
  // or split pane may stay visible without ever mounting the route effects.
  const active = useEpicSurfaceActive();
  const arriving = use(EpicSurfaceArrivingContext);
  const { visible } = useTabSurfaceActivity();
  const [wasActive, setWasActive] = useState(active);
  if (active && !wasActive) setWasActive(true);
  const live = useMaybeEpicStore(
    (state) => !active && visible && state.snapshotLoaded,
    false,
  );
  return !active && (wasActive || (live && !arriving));
}
