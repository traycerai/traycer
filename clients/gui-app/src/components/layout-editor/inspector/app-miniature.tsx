import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Wrench } from "lucide-react";
import {
  type AppFrame,
  AppFrameComposerStack,
  AppFramePanelTaskHeader,
  AppFrameRailEntries,
  AppFrameRegion,
  AppFrameSideStrip,
  AppFrameStatusBarRow,
  AppFrameTopBar,
} from "@/components/layout-editor/inspector/app-frame-chrome";
import {
  SIDE_STRIP_DEFAULT_WIDTH_PX,
  SIDE_STRIP_RAIL_WIDTH_PX,
} from "@/components/layout/tabs/side-strip/side-strip-tokens";
import { SampleLiveAgentItems } from "@/components/sample-workspace/sample-strip-live-agents";
import {
  sideTabStripEdge,
  statusBarHostsAnyRegion,
  type EdgeSide,
  type LayoutArrangement,
} from "@/lib/layout/layout-arrangement";
import type { LayoutValues } from "@/lib/layout/layout-values";
import { cn } from "@/lib/utils";
import { DEFAULT_SIDEBAR_WIDTH_PX } from "@/stores/epics/left-panel-store";
import { useSideStripCollapsed } from "@/stores/layout/side-tab-strip-store";

/** The app window a miniature draws, in the app's own pixels. */
export interface AppMiniatureFrame {
  readonly width: number;
  readonly height: number;
  /**
   * The ratio of the box it is scaled into, as a class. The frame's own shows
   * all of it; a flatter one crops its foot.
   */
  readonly box: string;
}

/**
 * The ratio a card in the 380px dock lands on, used until the box has been
 * measured. Seeded rather than 0 because a box that measures zero at layout
 * time (a collapsed group, a hidden tab) never measures again, and a frame at
 * `scale(0)` is an empty card.
 */
const MINIATURE_SEED_SCALE = 0.103;

/**
 * A few turns of a conversation, as inert static markup: at this scale what
 * makes a preset legible is the SHAPE of a page of chat, and nothing here is
 * a region, so it costs no host frame or observer.
 */
const MINIATURE_TRANSCRIPT: ReadonlyArray<{
  readonly id: string;
  readonly kind: "user" | "assistant" | "tool";
  readonly text: string;
}> = [
  { id: "u1", kind: "user", text: "Make the task list easier to scan." },
  { id: "t1", kind: "tool", text: "Read src/task-list.tsx" },
  {
    id: "a1",
    kind: "assistant",
    text: "I'll group related tasks, give the titles more room, and keep the progress visible beside each item. The changes can stay inside the existing list component.",
  },
  {
    id: "u2",
    kind: "user",
    text: "Keep the layout comfortable on smaller windows.",
  },
  {
    id: "a2",
    kind: "assistant",
    text: "The list now uses the available width. Long titles wrap, metadata stays beside its task, and the controls keep their touch targets.",
  },
];

/**
 * A uniformly scaled miniature of the real app frame: `values` drawn with the
 * same `depictRegion` the canvas uses, under `arrangement`. The frame around
 * the regions comes from `app-frame-chrome.tsx`.
 *
 * `inert`: several depictions render a real `<button>`, and `aria-hidden`
 * would leave them in the tab order at 1/12 scale.
 */
export function AppMiniature(props: {
  readonly values: LayoutValues;
  readonly arrangement: LayoutArrangement;
  readonly frame: AppMiniatureFrame;
}): ReactNode {
  const { values, arrangement } = props;
  const { width: frameWidth, height: frameHeight, box: boxClass } = props.frame;
  const boxRef = useRef<HTMLDivElement | null>(null);
  const [scale, setScale] = useState(MINIATURE_SEED_SCALE);

  useLayoutEffect(() => {
    const box = boxRef.current;
    if (box === null) return;
    const update = (width: number) => {
      // A width of 0 is "not laid out", not a zero-wide card.
      if (width === 0) return;
      setScale(width / frameWidth);
    };
    update(box.clientWidth);
    if (typeof ResizeObserver === "undefined") return;
    // Its width is not rounded to a whole pixel, as `clientWidth` is: rounded
    // down, the drawing stops short of the box's edge.
    const observer = new ResizeObserver(([entry]) => {
      update(entry.contentRect.width);
    });
    observer.observe(box);
    return () => observer.disconnect();
  }, [frameWidth]);

  const collapsed = useSideStripCollapsed();
  const frame = { values, arrangement };
  const edge = sideTabStripEdge(arrangement.tabStripPlacement);

  const panel = <MiniaturePanel {...frame} />;
  // The live canvas border, less any side on the surface's seam line and less
  // the bottom, which the status strip draws its own border against.
  const sideSeam = edge === arrangement.sidebarSide ? null : edge;
  const content = (
    <div
      className={cn(
        "flex min-w-0 flex-1 flex-col overflow-clip border border-canvas-border/70 bg-canvas",
        statusBarHostsAnyRegion(arrangement) && "border-b-0",
        edge === null && "border-t-0",
        sideSeam === "left" && "border-s-0",
        sideSeam === "right" && "border-e-0",
      )}
    >
      <MiniatureChatArea {...frame} />
      <div className="px-6 py-2">
        <AppFrameComposerStack {...frame} />
      </div>
      <MiniatureComposerFoot {...frame} />
    </div>
  );
  const strip =
    edge === null ? null : (
      <MiniatureSideStrip {...frame} edge={edge} collapsed={collapsed} />
    );

  return (
    <div
      ref={boxRef}
      inert
      data-testid="app-miniature"
      className={cn(
        "relative w-full overflow-hidden rounded border border-border bg-shell-ground",
        boxClass,
      )}
    >
      <div
        // Its own anchor scope: the live frame's bridge must never find this
        // picture's tab or frame, nor this one the live frame's.
        className="absolute top-0 left-0 flex origin-top-left flex-col overflow-hidden bg-shell-ground text-canvas-foreground [anchor-scope:--sheet-joined,--task-frame]"
        style={{
          width: frameWidth,
          height: frameHeight,
          transform: `scale(${scale})`,
        }}
      >
        {edge === null ? <MiniatureTopBar {...frame} /> : null}
        <div className="flex min-h-0 flex-1">
          {edge === "left" ? strip : null}
          <div
            data-tab-edge={edge ?? "top"}
            className="task-surface-frame flex min-h-0 min-w-0 flex-1"
          >
            <div
              data-shell-sheet="task"
              className="flex min-h-0 min-w-0 flex-1 overflow-clip"
            >
              {arrangement.sidebarSide === "left" ? panel : null}
              {content}
              {arrangement.sidebarSide === "right" ? panel : null}
            </div>
          </div>
          {edge === "right" ? strip : null}
        </div>
        <MiniatureStatusBar {...frame} />
        {edge === null ? (
          <span
            aria-hidden
            data-sheet-join-bridge="top"
            data-join-active=""
            data-join-pane="canvas"
          />
        ) : null}
      </div>
    </div>
  );
}

/** The app's own 40px bar on the ground, holding the frame chrome's top-bar row. */
function MiniatureTopBar({ values, arrangement }: AppFrame): ReactNode {
  return (
    <div className="flex h-10 shrink-0 items-center gap-2 px-3">
      <AppFrameTopBar values={values} arrangement={arrangement} />
    </div>
  );
}

/** The vertical strip at its real width (the rail's while collapsed). */
function MiniatureSideStrip({
  values,
  arrangement,
  edge,
  collapsed,
}: AppFrame & {
  readonly edge: EdgeSide;
  readonly collapsed: boolean;
}): ReactNode {
  return (
    <div
      className="flex h-full shrink-0 flex-col"
      style={{
        width: collapsed
          ? SIDE_STRIP_RAIL_WIDTH_PX
          : SIDE_STRIP_DEFAULT_WIDTH_PX,
      }}
    >
      <AppFrameSideStrip
        values={values}
        arrangement={arrangement}
        edge={edge}
        collapsed={collapsed}
      />
    </div>
  );
}

/** The transcript, with the minimap on the side the arrangement puts it. */
function MiniatureChatArea({ values, arrangement }: AppFrame): ReactNode {
  const side = arrangement.minimapSide;
  const minimap = (
    <AppFrameRegion
      regionId="minimap"
      values={values}
      arrangement={arrangement}
    />
  );
  return (
    <div className="flex min-h-0 flex-1 border-b border-border">
      {side === "left" ? minimap : null}
      <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-4 overflow-hidden px-6 pt-5">
        {MINIATURE_TRANSCRIPT.map((message) => (
          <MiniatureMessage key={message.id} kind={message.kind}>
            {message.text}
          </MiniatureMessage>
        ))}
      </div>
      {side === "right" ? minimap : null}
    </div>
  );
}

/** One turn: a bubble against the right, a paragraph, or a tool line. */
function MiniatureMessage(props: {
  readonly kind: "user" | "assistant" | "tool";
  readonly children: string;
}): ReactNode {
  if (props.kind === "user") {
    return (
      <span className="max-w-[78%] shrink-0 self-end rounded-lg border border-border bg-foreground/5 px-3.5 py-2.5 text-ui-sm">
        {props.children}
      </span>
    );
  }
  if (props.kind === "tool") {
    return (
      <span className="flex shrink-0 items-center gap-2 text-ui-xs text-muted-foreground">
        <Wrench className="size-3.5 shrink-0" />
        {props.children}
      </span>
    );
  }
  return (
    <span className="shrink-0 text-ui-sm leading-relaxed">
      {props.children}
    </span>
  );
}

function MiniatureComposerFoot({ values, arrangement }: AppFrame): ReactNode {
  return (
    <div className="flex items-center justify-end px-6 pb-2">
      <AppFrameRegion
        regionId="contextUsage"
        values={values}
        arrangement={arrangement}
      />
    </div>
  );
}

/** The status strip, drawn only while a reading is still in it. */
function MiniatureStatusBar({ values, arrangement }: AppFrame): ReactNode {
  if (!statusBarHostsAnyRegion(arrangement)) return null;
  return (
    <div className="flex h-7 shrink-0 items-center gap-3 border-t border-border/90 bg-canvas px-3">
      <AppFrameStatusBarRow values={values} arrangement={arrangement} />
    </div>
  );
}

/**
 * The task's panel at its default width: the task header across its top, the
 * rail under it and the Agents tree.
 */
function MiniaturePanel({ values, arrangement }: AppFrame): ReactNode {
  return (
    <div
      className="flex h-full min-h-0 shrink-0 flex-col overflow-hidden bg-(--sidebar)"
      style={{ width: DEFAULT_SIDEBAR_WIDTH_PX }}
    >
      <AppFramePanelTaskHeader />
      <div className="flex h-10 w-full min-w-0 shrink-0 flex-row items-center justify-center-safe gap-1 overflow-hidden px-2 [&_[data-layout-depiction=rail]]:w-auto [&_[data-layout-depiction=rail]]:py-0">
        <AppFrameRailEntries values={values} arrangement={arrangement} />
      </div>
      <ul className="flex flex-col gap-0.5 px-2 pt-1">
        <SampleLiveAgentItems />
      </ul>
    </div>
  );
}
