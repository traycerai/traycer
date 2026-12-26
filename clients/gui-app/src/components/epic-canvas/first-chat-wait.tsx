import { useEpicSurfaceActive } from "@/components/epic-tabs/epic-surface-route-context";
import {
  useTaskLaunch,
  LaunchContext,
  type LaunchPosition,
  usePositionedMark,
} from "@/components/host/launch-position";
import {
  BootVisual,
  HostBootSurface,
} from "@/components/host/host-boot-surface";
import type { ComponentPropsWithRef } from "react";
import type { MobileTileSlot } from "@/lib/canvas/tile-open/intent";

import { useMemo, use, useLayoutEffect, useState, type ReactNode } from "react";
import type { EpicCanvasTileRef } from "@/stores/epics/canvas/types";
import { usePaneVisible } from "@/components/epic-tabs/pane-visibility-context";
import {
  type StripPosition,
  ScopeContext,
  useFirstSelection,
  FirstChatInstance,
  useFirstChatAnswered,
  useFirstChatCover,
  useFirstChatHidden,
  usePanelWait,
  useChatSurface,
  useCalmWait,
  useInlineAnswer,
} from "./first-chat-pending";

// Only the first canvas of this shell can cover its panes. The shell can
// survive a failed load, a reconnection and switches to other tasks.
export function FirstChatScope(props: {
  readonly epicId: string;
  readonly tabId: string;
  readonly enabled: boolean;
  readonly children: ReactNode;
}) {
  const { epicId, tabId, enabled } = props;
  const visible = usePaneVisible();
  const [selections] = useState(() => new Map<string, string | null>());
  const [strips] = useState(() => new Map<string, StripPosition>());
  const [initial, setInitial] = useState(true);
  const scope = useMemo(
    () => ({
      epicId,
      tabId,
      initial,
      selections,
      strips,
      mounted: () => setInitial(false),
    }),
    [epicId, tabId, initial, selections, strips],
  );
  const [cancelled, cancel] = useState(!enabled);
  const [seen, setSeen] = useState(visible);
  if (visible && !seen) setSeen(true);
  if (!cancelled && (!enabled || (seen && !visible))) cancel(true);
  return (
    <ScopeContext value={cancelled ? null : scope}>
      {props.children}
    </ScopeContext>
  );
}

export function FirstCanvasMounted() {
  const scope = use(ScopeContext);
  useLayoutEffect(() => {
    if (scope?.initial) scope.mounted();
  }, [scope]);
  return null;
}

// Even an error boundary or a copy notice ends the wait. The only bodies
// which keep it up explicitly report an ordinary, non-actionable load.
export function FirstChatSurface(props: {
  readonly instanceId: string;
  readonly children: ReactNode;
}) {
  useChatSurface(props.instanceId);
  return (
    <FirstChatInstance value={props.instanceId}>
      {props.children}
    </FirstChatInstance>
  );
}

export function ChatRecovery({ active = true }: { readonly active?: boolean }) {
  useInlineAnswer(active ? use(FirstChatInstance) : null);
  return null;
}

export function CalmChatWait({ active = true }: { readonly active?: boolean }) {
  useCalmWait(active ? use(FirstChatInstance) : null);
  return null;
}

// Subscribe on the element that becomes inert, leaving the tab list and
// the rest of the pane alone when the first picture appears.
export function FirstChatControls({
  instanceId,
  inert,
  ...props
}: ComponentPropsWithRef<"div"> & { readonly instanceId: string | undefined }) {
  const waiting = useFirstChatHidden(instanceId ?? "");
  return <div {...props} inert={waiting || inert} />;
}

export function FirstChatPane(props: {
  readonly tile: EpicCanvasTileRef | null;
  readonly paneId: string;
  readonly slot?: MobileTileSlot;
  readonly engaged: boolean;
}) {
  const scope = use(ScopeContext);
  const original = useFirstSelection(props.tile, props.paneId, props.slot);
  const [done, setDone] = useState(false);
  const id =
    !done && original !== null ? (props.tile?.instanceId ?? null) : null;
  const answered = useFirstChatAnswered(id);
  if (!done && answered) setDone(true);
  const waiting = id !== null && !answered;
  usePanelWait(
    scope?.epicId ?? "",
    scope?.tabId ?? "",
    waiting && props.engaged,
  );
  useFirstChatCover(waiting ? id : null);
  if (!waiting) return null;
  return (
    <div
      className="absolute inset-0 z-10 bg-canvas"
      data-testid="first-chat-cover"
    >
      <ChatWaitLine chat={original} engaged={props.engaged} />
    </div>
  );
}

export function ChatWaitLine(props: {
  readonly chat: string | null;
  readonly engaged: boolean;
}) {
  const scope = use(ScopeContext);
  const active = useEpicSurfaceActive();
  const visible = usePaneVisible();
  const point = useTaskLaunch(
    scope?.selections ?? null,
    props.chat,
    active && visible && props.engaged,
  );
  if (point)
    return <CarriedMark point={point} status="Loading conversation…" />;
  return (
    <div
      role="status"
      className="grid h-full w-full place-items-center bg-canvas text-ui-sm text-muted-foreground"
    >
      Loading conversation…
    </div>
  );
}

export function TaskWait() {
  const scope = use(ScopeContext);
  const launch = use(LaunchContext);
  const point = useTaskLaunch(scope?.selections ?? null, null, true);
  if (point) return <CarriedMark point={point} status="Loading task…" />;
  if (launch !== null)
    return (
      <div role="status" className="text-ui-sm text-muted-foreground">
        Loading task…
      </div>
    );
  return <HostBootSurface testId="task-launch-mark" />;
}

function CarriedMark(props: {
  readonly point: LaunchPosition;
  readonly status: string;
}) {
  const ref = usePositionedMark(props.point);
  return (
    <div
      role="status"
      className="pointer-events-none relative h-full w-full overflow-hidden bg-canvas"
    >
      <BootVisual ref={ref} />
      <span className="sr-only">{props.status}</span>
    </div>
  );
}
