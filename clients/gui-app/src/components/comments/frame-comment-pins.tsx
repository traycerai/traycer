import { useEffect, useMemo, useRef, useState } from "react";
import type { HtmlSource, PassagePlace } from "@traycer/html-source";
import { useCanvasSelectionStore } from "@/components/canvas-artifact/canvas-selection-store";
import type { CommentThreadWire } from "@traycer/protocol/host/epic/unary-schemas";
import type { SandboxBridgeHost } from "@/lib/sandbox/bridge-host";
import type { CanvasBox } from "@/lib/sandbox/canvas-bridge";
import { frameCommentStatus } from "@/lib/comments/frame-comment-positions";
import { stackPinsOnOneSpot } from "@/lib/comments/stack-comment-pins";
import {
  useCommentThreadsStore,
  useActiveThreadId,
  useFlashThread,
} from "@/stores/comments/comment-threads-store";
import { cn } from "@/lib/utils";
import {
  commentPinLabel,
  pendingCommentText,
} from "@/lib/comments/pending-comment-text";
import { usePendingCommentStatuses } from "@/stores/comments/pending-comment-store";
import { PendingPinChip } from "./pending-comment-notice";
import type { OrderedFrameThread } from "./use-ordered-frame-threads";

function usePinFlash(epicId: string) {
  const flash = useFlashThread(epicId);
  useEffect(() => {
    if (flash === null) return;
    const timer = window.setTimeout(
      () =>
        useCommentThreadsStore.getState().clearFlashThread(epicId, flash.nonce),
      1500,
    );
    return () => window.clearTimeout(timer);
  }, [epicId, flash]);
  return flash;
}

export type PlaceWithoutId =
  | { readonly kind: "element"; readonly marker: number }
  /** What a reader of the shared page quoted, where the page's file has it. */
  | { readonly kind: "passage"; readonly passage: PassagePlace };
type LocateWithoutId = (threadId: string) => PlaceWithoutId | null;

async function commentThreadBox(
  bridge: SandboxBridgeHost,
  thread: CommentThreadWire,
  locateWithoutId: LocateWithoutId,
): Promise<CanvasBox | null> {
  const tid = thread.data.elementId;
  if (tid !== undefined) {
    if (
      thread.data.anchorKind === "text" &&
      thread.data.startOffset !== undefined &&
      thread.data.endOffset !== undefined
    ) {
      const box = await bridge.textRangeRect({
        tid,
        start: thread.data.startOffset,
        end: thread.data.endOffset,
        quotedText: thread.data.quotedText,
      });
      if (box !== null) return box;
    }
    const box = await bridge.elementBox({ tid });
    if (box !== null) return box;
  }
  const place = locateWithoutId(thread.threadId);
  if (place === null) return null;
  return place.kind === "element"
    ? bridge.elementBox({ marker: place.marker })
    : bridge.passageBox(place.passage, false);
}
async function readPinBoxes(
  bridge: SandboxBridgeHost,
  threads: readonly CommentThreadWire[],
  locateWithoutId: LocateWithoutId,
  active: () => boolean,
): Promise<readonly { threadId: string; box: CanvasBox }[]> {
  const boxes: { threadId: string; box: CanvasBox }[] = [];
  // The bridge caps ALL canvas requests at 32; reserve room for selection/editing.
  for (const thread of threads) {
    if (!active()) break;
    const box = await commentThreadBox(bridge, thread, locateWithoutId);
    if (box !== null) boxes.push({ threadId: thread.threadId, box });
  }
  return boxes;
}
function pinPosition(
  frame: HTMLIFrameElement,
  container: HTMLDivElement,
  box: CanvasBox,
): CanvasBox | null {
  if (box.width <= 0 || box.height <= 0) return null;
  const frameRect = frame.getBoundingClientRect();
  const parentRect = container.getBoundingClientRect();
  if (
    frame.clientWidth === 0 ||
    frame.clientHeight === 0 ||
    parentRect.width === 0 ||
    parentRect.height === 0
  )
    return null;
  const scaleX = frameRect.width / frame.clientWidth;
  const scaleY = frameRect.height / frame.clientHeight;
  const parentScaleX = parentRect.width / container.clientWidth;
  const parentScaleY = parentRect.height / container.clientHeight;
  const x =
    (frameRect.left - parentRect.left + (box.x + box.width) * scaleX) /
    parentScaleX;
  const y = (frameRect.top - parentRect.top + box.y * scaleY) / parentScaleY;
  return x < 0 ||
    y < 0 ||
    x > container.clientWidth ||
    y > container.clientHeight
    ? null
    : { x, y, width: 0, height: 0 };
}

/** A box outside the view still has a place: the page can bring it back. */
function unplacedThreads(
  threads: readonly CommentThreadWire[],
  measured: readonly { threadId: string; box: CanvasBox }[],
): readonly string[] {
  const placed = new Set(
    measured.flatMap(({ threadId, box }) =>
      box.width > 0 && box.height > 0 ? [threadId] : [],
    ),
  );
  return threads.flatMap(({ threadId }) =>
    placed.has(threadId) ? [] : [threadId],
  );
}

function samePins(
  previous: readonly { threadId: string; box: CanvasBox }[],
  next: readonly { threadId: string; box: CanvasBox }[],
): boolean {
  return (
    previous.length === next.length &&
    previous.every(
      (pin, index) =>
        pin.threadId === next[index].threadId &&
        pin.box.x === next[index].box.x &&
        pin.box.y === next[index].box.y,
    )
  );
}

export function FrameCommentPins(props: {
  readonly epicId: string;
  readonly artifactId: string;
  readonly artifactType: "canvas" | "html";
  readonly ordered: readonly OrderedFrameThread[];
  readonly threads: readonly CommentThreadWire[];
  readonly source: HtmlSource | null;
  readonly bridge: SandboxBridgeHost | null;
  readonly frame: HTMLIFrameElement | null;
  /** Where a comment is in a page that has no id for its element. */
  readonly locateWithoutId: LocateWithoutId;
  /** Hears which comments' elements a loaded page does not have. */
  readonly onUnplaced: (threadIds: readonly string[]) => void;
  readonly onActivate: (threadId: string) => void;
}) {
  const { epicId, threads, source, bridge, frame, onActivate } = props;
  const { locateWithoutId, onUnplaced } = props;
  const layer = useRef<HTMLDivElement | null>(null);
  const [pins, setPins] = useState<
    readonly { threadId: string; box: CanvasBox }[]
  >([]);
  const flash = usePinFlash(epicId);
  const pendingStatuses = usePendingCommentStatuses(epicId, props.artifactId);
  const activeThreadId = useActiveThreadId(epicId);
  const capturing = useCanvasSelectionStore((state) => state.capturing);
  // A resolved thread selected in the sidebar still needs its pin. A pending
  // comment's element has its id in the live page before the text does.
  const present = useMemo(
    () =>
      threads.filter(
        (thread) =>
          (!thread.resolved || thread.threadId === activeThreadId) &&
          (pendingStatuses.has(thread.threadId) ||
            (source !== null &&
              frameCommentStatus(source, thread) === "present")),
      ),
    [threads, source, activeThreadId, pendingStatuses],
  );
  useEffect(() => {
    if (bridge === null || frame === null || present.length === 0) return;
    let active = true;
    let pending = false;
    // A move while a measurement is out is measured once that one lands, so
    // the pins come to rest where the page did.
    let movedSince = false;
    const refresh = (): void => {
      if (pending) {
        movedSince = true;
        return;
      }
      pending = true;
      // A page still loading answers every box with none, and so does one that
      // gives way to the next page, or is about to, before its answers are in.
      const measuredPage = bridge.servedDocumentGeneration();
      void readPinBoxes(bridge, present, locateWithoutId, () => active)
        .then((measured) => {
          const container = layer.current;
          if (!active || container === null) return;
          const next = measured.flatMap(({ threadId, box }) => {
            const position = pinPosition(frame, container, box);
            return position === null ? [] : [{ threadId, box: position }];
          });
          // Pins stay on the canvas whatever the mode, so most measurements
          // find them where they were: those render nothing.
          setPins((previous) => (samePins(previous, next) ? previous : next));
          // A frame hidden without a layout has no place for any element.
          if (
            bridge.documentSettled() &&
            bridge.servedDocumentGeneration() === measuredPage &&
            frame.clientWidth > 0
          )
            onUnplaced(unplacedThreads(present, measured));
        })
        .catch(() => {
          // A replacement frame will start a new measurement cycle.
        })
        .finally(() => {
          pending = false;
          if (!movedSince || !active) return;
          movedSince = false;
          refresh();
        });
    };
    refresh();
    const update = refresh;
    const interval = window.setInterval(update, 250);
    const observer = new ResizeObserver(update);
    observer.observe(frame);
    window.addEventListener("resize", update);
    window.addEventListener("scroll", update, true);
    // A page scrolled or zoomed inside its own document, which no listener
    // here can hear.
    const stopPageLayout = bridge.onPageActivity((activity) => {
      if (activity.kind === "layout") update();
    });
    return () => {
      active = false;
      window.clearInterval(interval);
      observer.disconnect();
      window.removeEventListener("resize", update);
      window.removeEventListener("scroll", update, true);
      stopPageLayout();
    };
  }, [present, bridge, frame, locateWithoutId, onUnplaced]);
  return (
    <div
      ref={layer}
      className={cn(
        "pointer-events-none absolute inset-0 z-30",
        capturing && "invisible",
      )}
      data-slot="frame-comment-pins"
    >
      {bridge === null || frame === null
        ? null
        : stackPinsOnOneSpot(
            pins.flatMap((pin) => {
              if (!present.some((thread) => thread.threadId === pin.threadId))
                return [];
              const entry = props.ordered.find(
                ({ thread }) => thread.threadId === pin.threadId,
              );
              return entry === undefined
                ? []
                : [{ ...pin, number: entry.number }];
            }),
          ).map((pin) => (
            <button
              key={pin.threadId}
              type="button"
              data-comment-pin={pin.threadId}
              aria-label={commentPinLabel(
                `Open comment ${pin.number}`,
                pendingCommentText(pendingStatuses.get(pin.threadId)),
              )}
              className={cn(
                "canvas-nopan touch-auto pointer-events-auto absolute flex size-6 -translate-x-full items-center justify-center rounded-full border border-primary bg-primary text-xs font-medium text-primary-foreground shadow-sm",
                // Easier to hit with a finger than it looks, and no taller than
                // the gap to a pin stacked under it.
                "pointer-coarse:after:absolute pointer-coarse:after:-inset-x-2 pointer-coarse:after:-inset-y-1",
                // Above its neighbours, so its ring is not cut off by a pin
                // stacked on the same spot.
                (flash?.threadId === pin.threadId ||
                  activeThreadId === pin.threadId) &&
                  "z-10 ring-2 ring-ring ring-offset-2",
                flash?.threadId === pin.threadId && "animate-pulse",
                pendingStatuses.get(pin.threadId)?.state === "failed" &&
                  "border-destructive bg-destructive text-destructive-foreground",
              )}
              // A pin is size-6 (1.5rem): each one stacked under another on
              // its spot sits a pin and a 0.25rem gap lower.
              style={{
                left: pin.box.x,
                top: `calc(${pin.box.y}px + ${pin.stacked} * 1.75rem)`,
              }}
              onPointerDown={(event) => event.stopPropagation()}
              onClick={(event) => {
                event.stopPropagation();
                onActivate(pin.threadId);
              }}
            >
              {pin.number}
              <PendingPinChip
                threadId={pin.threadId}
                status={pendingStatuses.get(pin.threadId)}
                side="left"
              />
            </button>
          ))}
    </div>
  );
}
