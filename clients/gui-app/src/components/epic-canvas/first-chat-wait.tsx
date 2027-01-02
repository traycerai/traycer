import type { ComponentPropsWithRef } from "react";
import type { MobileTileSlot } from "@/lib/canvas/tile-open/intent";

import { useMemo, use, useLayoutEffect, useState, type ReactNode } from "react";
import type { EpicCanvasTileRef } from "@/stores/epics/canvas/types";
import { DelayedPending } from "@/components/loading/route-pending-screen";
import { cn } from "@/lib/utils";
import { useEngagedFirstChat, useSectionPending } from "./first-artifacts";
import { useReturningBox } from "./hooks/use-returning-box";
import { useTileBodyVisible } from "./hooks/use-tile-body-visible";
import { WorkingShimmerText } from "@/components/ui/working-shimmer-text";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { usePaneVisible } from "@/components/epic-tabs/pane-visibility-context";
import { useMaybeEpicStore } from "@/hooks/use-epic-store";
import { isTakenBack } from "@/stores/epics/open-epic/task-reload";
import {
  type StripPosition,
  ScopeContext,
  useFirstSelection,
  FirstChatInstance,
  useFirstChatAnswered,
  useFirstChatCover,
  useUnreadWhileWaiting,
  useFirstChatHidden,
  usePanelWait,
  useChatSurface,
  useCalmWait,
  useInlineAnswer,
} from "./first-chat-pending";

// Only the first canvas of this shell can cover its panes. The shell can
// survive a failed load, a reconnection and switches to other tasks. A task
// whose computer took back what it showed ahead of its answer waits as at first.
export function FirstChatScope(props: {
  readonly epicId: string;
  readonly tabId: string;
  readonly enabled: boolean;
  readonly children: ReactNode;
}) {
  const { epicId, tabId, enabled } = props;
  const visible = usePaneVisible();
  const [selections, setSelections] = useState(
    () => new Map<string, string | null>(),
  );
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
  const takenBack = useMaybeEpicStore(isTakenBack, false);
  const [wasTakenBack, setWasTakenBack] = useState(takenBack);
  if (takenBack !== wasTakenBack) setWasTakenBack(takenBack);
  if (takenBack && !wasTakenBack) {
    setInitial(true);
    setSelections(new Map());
    cancel(!enabled);
    setSeen(visible);
  }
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
  const [done, setDone] = useState(false);
  const original = useFirstSelection(
    props.tile,
    props.paneId,
    props.slot,
    done,
  );
  const id =
    !done && original !== null && props.tile ? props.tile.instanceId : null;
  const { epicId, tabId } = scope ?? { epicId: "", tabId: "" };
  const sectionPending = useSectionPending(
    epicId,
    tabId,
    props.engaged && id !== null,
  );
  const answered = useFirstChatAnswered(id, sectionPending);
  if (!done && answered) setDone(true);
  const unanswered = id !== null && !answered;
  // Its record draws the message box, and the same line above it.
  const returning = useReturningBox(epicId, props.tile) !== null;
  const waiting = unanswered && !returning;
  const engaged = unanswered && props.engaged;
  usePanelWait(epicId, tabId, engaged);
  useEngagedFirstChat(tabId, engaged ? id : null);
  useFirstChatCover(waiting ? id : null);
  useUnreadWhileWaiting(unanswered ? id : null);
  if (!waiting) return null;
  return (
    <div
      className="absolute inset-0 z-10 bg-canvas"
      data-testid="first-chat-cover"
    >
      <ChatWaitLine />
    </div>
  );
}

// A hidden tile cannot finish measuring until it is selected. Only count
// time on screen, and never delay a wait that was already being shown.
export function ChatPreparation({
  delay,
  copy,
}: {
  readonly delay: boolean;
  readonly copy: boolean;
}) {
  const visible = useTileBodyVisible();
  const headline = (
    <WaitHeadline>
      {copy ? "Loading a copy of this chat…" : "Loading conversation…"}
    </WaitHeadline>
  );
  return (
    <div
      className={cn(
        "absolute inset-0 grid place-items-center",
        delay && "pointer-events-none",
      )}
      data-testid="chat-tile-preparing"
      role="status"
    >
      {!delay && headline}
      {delay && visible ? <DelayedPending>{headline}</DelayedPending> : null}
    </div>
  );
}

// The parent owns the live region. The dots are decorative and keep the
// shared clock's phase along with the words when a new pane takes over.
export function WaitHeadline({
  children,
  spinnerId,
  shimmer = true,
}: {
  readonly children: string;
  readonly spinnerId?: string;
  readonly shimmer?: boolean;
}) {
  return (
    <div className="flex w-full flex-col items-center gap-3 text-center">
      <AgentSpinningDots
        className="shrink-0"
        testId={spinnerId}
        variant={undefined}
        tone="muted"
      />
      <p className="max-w-md text-ui-sm text-muted-foreground">
        {shimmer ? (
          <WorkingShimmerText className={undefined}>
            {children}
          </WorkingShimmerText>
        ) : (
          children
        )}
      </p>
    </div>
  );
}

export function ChatWaitLine() {
  return (
    <div
      role="status"
      className="grid h-full w-full place-items-center bg-canvas"
    >
      <WaitHeadline>Loading conversation…</WaitHeadline>
    </div>
  );
}

export function TaskWait() {
  return (
    <div role="status">
      <WaitHeadline>Loading task…</WaitHeadline>
    </div>
  );
}
