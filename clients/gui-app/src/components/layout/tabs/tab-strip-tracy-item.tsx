import type { ReactNode, Ref } from "react";
import { TracyGlyph } from "@/components/bots/tracy-glyph";
import { useEpicDndStore } from "@/components/epic-canvas/dnd/dnd-store";
import { useLayoutRegion } from "@/components/layout-editor/use-layout-region";
import { TabChrome } from "@/components/layout/tabs/header-tab-visual";
import { useSurfaceJoinPane } from "@/components/layout/tabs/surface-join-pane";
import { headerTabClassName } from "@/components/layout/tabs/tab-chrome-tokens";
import { NotificationIndicatorIcon } from "@/components/notifications/notification-indicator-icon";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { cn } from "@/lib/utils";
import type { SheetJoinPane } from "./side-strip/side-tab-join";
import { FixedTabContextMenu } from "./tab-strip-context-menu";
import { useTracyRowState } from "./tracy-row-state";
import {
  TRACY_ENTRY_LABEL,
  useOpenTracy,
  type TracyEntry,
} from "./use-tracy-entry";

/**
 * The fixed Tracy tab beside Home, before the scrolling task tabs: no drag, no
 * close and no Alt-digit. It is the assistant task's own tab, so it wears a
 * task tab's states and joins its sheet while it is in front.
 */
export function TracyStripSlot(props: {
  readonly entry: TracyEntry;
}): ReactNode {
  const { epicId, tab, isActive } = props.entry;
  const { ref } = useLayoutRegion({ regionId: "tracyTab", instanceId: null });
  const { open, isPending } = useOpenTracy();
  const dragging = useEpicDndStore((state) => state.activeHeaderTab !== null);
  const joined = useSurfaceJoinPane(isActive && !dragging ? tab : null, "top");
  return (
    <FixedTabContextMenu regionId="tracyTab">
      <TracyStripItemView
        ref={ref}
        isActive={isActive}
        joined={joined}
        pending={isPending}
        icon={
          isPending ? (
            <AgentSpinningDots
              className="size-3.5"
              testId="tracy-opening"
              variant="dots2"
              tone="muted"
            />
          ) : (
            <TracyTabIcon id={epicId} />
          )
        }
        onActivate={() => open(() => undefined)}
      />
    </FixedTabContextMenu>
  );
}

/** Tracy's mark under its task's state, as a task tab's icon is. */
function TracyTabIcon(props: { readonly id: string }): ReactNode {
  const { indicator, activityStatus } = useTracyRowState(props.id);
  return (
    <NotificationIndicatorIcon
      state={indicator}
      running={activityStatus === "idle" ? false : activityStatus}
      activityCoverage="indeterminate"
      subjectId={props.id}
      testIdPrefix="header-tab"
      className="text-muted-foreground"
      style={undefined}
      runningTitle="Task activity in progress"
      defaultIcon={<TracyGlyph size="xs" className={undefined} />}
      agentSurface="gui"
      presentation="glyph"
    />
  );
}

export function TracyStripItemView(props: {
  readonly isActive: boolean;
  readonly joined: SheetJoinPane | null;
  /** The task is being asked for: a press does nothing, and focus stays here. */
  readonly pending: boolean;
  readonly icon: ReactNode;
  readonly onActivate: () => void;
  readonly ref?: Ref<HTMLButtonElement>;
}): ReactNode {
  const { isActive, joined, pending, icon, onActivate, ref } = props;
  return (
    <button
      ref={ref}
      type="button"
      role="tab"
      aria-selected={isActive}
      aria-disabled={pending || undefined}
      data-testid="tab-tracy"
      data-tab-kind="tracy"
      onClick={onActivate}
      className={cn(
        headerTabClassName("own", isActive),
        // A desktop header in a window narrower than the phone breakpoint has
        // room for the mark alone; the word stays as the tab's name.
        "w-auto shrink-0 cursor-pointer gap-1.5 max-md:[--header-tab-padding:0.125rem] [-webkit-app-region:no-drag]",
      )}
    >
      <TabChrome
        isActive={isActive}
        joined={joined}
        concealed={false}
        color={null}
        session={false}
      />
      <span className="relative z-20 flex size-4 shrink-0 items-center justify-center">
        {icon}
      </span>
      <span className="relative z-20 max-md:sr-only">{TRACY_ENTRY_LABEL}</span>
    </button>
  );
}
