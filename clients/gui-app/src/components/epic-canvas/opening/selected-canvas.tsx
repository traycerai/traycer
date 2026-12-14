import {
  use,
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { usePaneFocused } from "@/components/epic-tabs/pane-visibility-context";
import { commitOpeningPane, selectPane } from "@/lib/perf/task-open";
import { useIsMobileViewport } from "@/hooks/ui/use-mobile-viewport";
import { TaskPresentationContext } from "@/lib/registries/task-presentation";
import { EpicSessionPresentationContext } from "@/lib/registries/epic-session-registry";
import { useEpicCanvas, useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { collectPanes, firstPaneId } from "@/stores/epics/canvas/tile-tree";
import { MobileTileOpenTargetContext } from "@/lib/canvas/tile-open/mobile-tile-open-target-context";
import type { MobileTileSlot } from "@/lib/canvas/tile-open/intent";
import { activeRefInPane } from "../chat-prewarm-selection";
import {
  SplitContainer,
  type SplitPaneComponentProps,
} from "../canvas/split-container";
import { useMobileTileReading } from "../mobile/use-mobile-tile-level2-form";
import { useMobilePaneFocus } from "../mobile/use-mobile-pane-focus";
import type { MobileTileSelection } from "../mobile/mobile-tile-selection";
import { claimHostedPaneActivation } from "../pane-activation";
import { registerTileSurfaceGeometrySlot } from "../surface-host/tile-surface-geometry-coordinator";
import { OpeningProgress } from "./opening-slot";
import { OpeningTarget } from "./opening-target";
import { OpeningTargets } from "./selected-pane";
import { SelectedDestination } from "./selected-destination";
import type { EpicCanvasState } from "@/stores/epics/canvas/types";
import { useEpicViewTabId } from "../view-tab-context";
import { useMaybeOpenEpicHandle } from "@/providers/use-open-epic-handle";

interface Selection extends MobileTileSelection {
  readonly slot: MobileTileSlot | null;
  readonly active: boolean;
}

interface Props {
  readonly epicId: string;
  readonly tabId: string;
  readonly children: ReactNode;
  readonly focus?: {
    readonly artifact: string | undefined;
    readonly instance: string | undefined;
    readonly agent: string | undefined;
  };
}

function PendingPane({ pane }: SplitPaneComponentProps) {
  const canvas = useEpicCanvas(useEpicViewTabId() ?? "");
  const id = activeRefInPane(canvas, pane)?.instanceId;
  return id ? <OpeningTarget instanceId={id} /> : null;
}

export function SelectedCanvas(props: Props) {
  if (use(TaskPresentationContext) === undefined) return props.children;
  return <AdmittedCanvas {...props} />;
}

function emptyPane(paneId: string, active: boolean): Selection {
  const id = `empty:${paneId}`;
  return {
    slot: null,
    paneId,
    active,
    ref: { type: "blank", name: "", hostId: "", instanceId: id, id },
  };
}

function visibleSelections(
  canvas: EpicCanvasState,
  mobile: boolean,
  layout: boolean,
  slots: {
    reading: import("../mobile/use-mobile-tile-level2-form").MobileTileReading;
    engagedSlot: MobileTileSlot;
  },
) {
  const { reading, engagedSlot } = slots;
  const selections: Selection[] = [];
  if (mobile) {
    if (reading.primary)
      selections.push({
        ...reading.primary,
        slot: "primary",
        active: engagedSlot === "primary",
      });
    else if (layout && canvas.root)
      selections.push(emptyPane(firstPaneId(canvas.root), true));
    if (reading.tiles === 2 && reading.secondary)
      selections.push({
        ...reading.secondary,
        slot: "secondary",
        active: engagedSlot === "secondary",
      });
  } else if (canvas.root) {
    for (const pane of collectPanes(canvas.root)) {
      const ref = activeRefInPane(canvas, pane);
      const active = pane.id === canvas.activePaneId;
      if (ref) selections.push({ ref, paneId: pane.id, slot: null, active });
      else if (layout) selections.push(emptyPane(pane.id, active));
    }
  }
  return selections;
}

function stillLocating(focus: Props["focus"], selections: Selection[]) {
  if (!focus) return false;
  if (focus.instance)
    return !selections.some((item) => item.ref.instanceId === focus.instance);
  if (focus.artifact)
    return !selections.some((item) => item.ref.id === focus.artifact);
  return !!focus.agent;
}

function AdmittedCanvas(props: Props) {
  const opening = use(TaskPresentationContext);
  const presentation = use(EpicSessionPresentationContext);
  const canvas = useEpicCanvas(props.tabId);
  const mobile = useIsMobileViewport();
  const reading = useMobileTileReading(props.tabId);
  const { engagedSlot, engage } = useMobilePaneFocus(reading);
  const focused = usePaneFocused();
  const handle = useMaybeOpenEpicHandle();
  const resize = useEpicCanvasStore((state) => state.resizeSplitInTab);
  const [targets, setTargets] = useState(new Map<string, HTMLElement>());
  const register = useCallback((id: string, element: HTMLElement) => {
    setTargets((old) => new Map(old).set(id, element));
    return () =>
      setTargets((old) => {
        if (old.get(id) !== element) return old;
        const next = new Map(old);
        next.delete(id);
        return next;
      });
  }, []);
  const [journey] = useState(() => performance.now());
  const [start, setStart] = useState(journey);
  const retry = () => {
    setStart(performance.now());
    presentation?.retry();
  };
  const task = opening?.task;
  const confirmation = opening?.confirmation;
  useLayoutEffect(() => {
    if (!task || !handle || !confirmation) return;
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => {
        if (!document.hidden && !task.signal.aborted)
          task.painted(confirmation);
      });
    });
    return () => cancelAnimationFrame(frame);
  }, [task, confirmation, handle]);

  const status =
    presentation?.kind === "failed"
      ? "unavailable"
      : (opening?.status ?? "checking");
  const hasLayout = handle !== null && !!confirmation;
  const placements = visibleSelections(canvas, mobile, hasLayout, {
    reading,
    engagedSlot,
  });
  // Deep links are resolved by the existing route synchronizer. Do not open a
  // stale restored destination in its place while the task is unavailable.
  const selections =
    !hasLayout && stillLocating(props.focus, placements) ? [] : placements;
  return (
    <OpeningTargets value={register}>
      {hasLayout ? (
        props.children
      ) : (
        <div
          className="relative flex min-h-0 min-w-0 flex-1 bg-canvas"
          data-testid="tile-canvas-loading"
        >
          {mobile ? (
            selections.map(({ ref }) => (
              <div className="min-h-0 min-w-0 flex-1" key={ref.instanceId}>
                <OpeningTarget instanceId={ref.instanceId} />
              </div>
            ))
          ) : (
            <SplitContainer
              root={canvas.root}
              sizesByGroupId={canvas.sizesByGroupId}
              PaneComponent={PendingPane}
              onResizeGroup={(id, sizes) => resize(props.tabId, id, sizes)}
            />
          )}
        </div>
      )}
      {selections.length === 0 && !hasLayout ? (
        <OpeningProgress
          key={start}
          startedAt={start}
          status={status}
          kind={null}
          hasContent={false}
          retry={retry}
        />
      ) : null}
      {selections.map((selection) => (
        <SelectedBody
          key={selection.ref.instanceId}
          selection={selection}
          target={targets.get(selection.ref.instanceId)}
          epicId={props.epicId}
          focused={Boolean(focused && selection.active)}
          tabId={props.tabId}
          engage={engage}
        >
          <SelectedDestination
            epicId={props.epicId}
            viewTabId={props.tabId}
            tileId={selection.paneId}
            node={selection.ref}
            isActive={Boolean(focused && selection.active)}
            taskStatus={status}
            taskReady={hasLayout}
            taskRetry={retry}
            taskStart={start}
            journey={journey}
          />
        </SelectedBody>
      ))}
    </OpeningTargets>
  );
}

function SelectedBody(props: {
  readonly selection: Selection;
  readonly epicId: string;
  readonly focused: boolean;
  readonly tabId: string;
  readonly target: HTMLElement | undefined;
  readonly children: ReactNode;
  readonly engage: (slot: MobileTileSlot) => void;
}) {
  const element = useRef<HTMLDivElement>(null);
  const { target, selection, tabId, epicId, focused } = props;
  const { slot, paneId, ref } = selection;
  useLayoutEffect(() => {
    const body = element.current;
    if (!target || !body || !focused) return;
    return commitOpeningPane({
      element: body,
      epicId,
      tabId,
      hostId: ref.hostId,
      node: { id: ref.id, instanceId: ref.instanceId, type: ref.type },
    });
  }, [
    target,
    focused,
    epicId,
    tabId,
    ref.hostId,
    ref.id,
    ref.instanceId,
    ref.type,
  ]);

  const engage = (entry: "touch" | "selection") => {
    if (slot === null) return;
    if (!selection.active)
      selectPane(
        { epicId, tabId, instance: ref.instanceId },
        performance.now(),
        entry,
      );
    props.engage(slot);
  };
  useLayoutEffect(() => {
    const body = element.current;
    if (!target || !body || !body.parentElement) return;
    const shell = body.parentElement;
    // Share the canvas observer, including its position-only remeasure pass.
    const unregister = registerTileSurfaceGeometrySlot(
      ref.instanceId,
      target,
      (rect) => {
        const origin = shell.getBoundingClientRect();
        const anchor = target.getBoundingClientRect();
        body.style.left = String(anchor.left - origin.left) + "px";
        body.style.top = String(anchor.top - origin.top) + "px";
        body.style.width = String(rect.width) + "px";
        body.style.height = String(rect.height) + "px";
        body.style.visibility =
          rect.width && rect.height ? "visible" : "hidden";
      },
    );
    return () => {
      unregister();
      body.style.visibility = "hidden";
    };
  }, [target, ref.instanceId]);

  return (
    <div
      ref={element}
      className="canvas-token-scope invisible absolute min-h-0 min-w-0 overflow-hidden bg-canvas text-canvas-foreground"
      data-open-bound=""
      data-active={String(focused)}
      data-hosted-tile-instance-id={ref.instanceId}
      data-hosted-canvas-pane-id={paneId}
      data-hosted-view-tab-id={tabId}
      data-hosted-view-tab-kind="epic"
      onPointerDownCapture={(event) => {
        if (slot !== null) engage("touch");
        else
          claimHostedPaneActivation(tabId, paneId, {
            defaultPrevented: event.defaultPrevented,
            scope: event.currentTarget,
            target: event.target,
          });
      }}
      onKeyDownCapture={() => engage("selection")}
    >
      <MobileTileOpenTargetContext
        value={
          slot === null
            ? null
            : { tabId, slot: slot === "primary" ? "secondary" : "primary" }
        }
      >
        {target ? props.children : null}
      </MobileTileOpenTargetContext>
    </div>
  );
}
