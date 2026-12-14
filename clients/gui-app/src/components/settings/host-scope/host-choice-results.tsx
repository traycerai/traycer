import {
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { useLongPress } from "@/hooks/ui/use-long-press";
import type { HostChoice } from "./host-choice-model";

function clipped(node: HTMLElement | null): boolean {
  return node !== null && node.scrollWidth > node.clientWidth;
}

function optionFor(target: EventTarget | null): HTMLElement | null {
  return target instanceof Element
    ? target.closest<HTMLElement>('[role="option"]')
    : null;
}

function previewText(option: HTMLElement | null): string | null {
  if (!option?.isConnected) return null;
  const name = option.querySelector<HTMLElement>(
    '[data-slot="host-choice-name"]',
  );
  const cue = option.querySelector<HTMLElement>(
    '[data-slot="host-choice-cue"]',
  );
  const detail = option.querySelector(
    '[data-slot="host-choice-description"]',
  )?.textContent;
  const fullName = clipped(name) ? name?.textContent : null;
  if (
    !fullName &&
    !clipped(cue) &&
    (!detail || detail === cue?.textContent || detail === "Remote computer")
  )
    return null;
  return [fullName, detail ?? cue?.textContent].filter(Boolean).join(" · ");
}

function measureWakeLabels(list: HTMLElement): void {
  const labels = Array.from(
    list.querySelectorAll<HTMLElement>("[data-host-wake]"),
  );
  const overflow = labels.map(clipped);
  labels.forEach((label, index) => {
    label.toggleAttribute("data-overflow", overflow[index]);
  });
}

/** Hover, arrow focus and touch hold share one preview for the whole inventory. */
export function HostChoiceResults(props: {
  readonly list: RefObject<HTMLDivElement | null>;
  readonly listId: string;
  readonly activeId: string | undefined;
  readonly showSearch: boolean;
  readonly rows: readonly HostChoice[];
  readonly review: HostChoice | null;
  readonly cancelPointer: () => void;
  readonly children: ReactNode;
}): ReactNode {
  const { list, activeId, rows, review } = props;
  const [preview, setPreview] = useState<string | null>(null);
  const pressed = useRef<HTMLElement | null>(null);
  const hold = useLongPress({
    disabled: false,
    acceptsMouse: false,
    acceptsPen: true,
    onLongPress() {
      props.cancelPointer();
      setPreview(previewText(pressed.current));
    },
  });

  useLayoutEffect(() => {
    const viewport = list.current;
    if (!viewport?.querySelector("[data-host-wake]")) return;
    measureWakeLabels(viewport);
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => measureWakeLabels(viewport));
    observer.observe(viewport);
    return () => observer.disconnect();
  }, [list, rows]);

  useLayoutEffect(() => {
    const option = activeId
      ? list.current?.ownerDocument.getElementById(activeId)
      : null;
    setPreview(previewText(option ?? null));
  }, [activeId, list, rows, review]);

  const label = review ? null : preview;
  return (
    <>
      <TooltipWrapper
        label={<span data-slot="host-choice-details">{label}</span>}
        open={!!label}
        side="right"
        sideOffset={8}
        align="center"
      >
        <div
          role="listbox"
          ref={list}
          aria-label="Hosts"
          id={props.listId}
          tabIndex={props.showSearch ? -1 : 0}
          aria-activedescendant={activeId}
          {...hold.handlers}
          onPointerDownCapture={(event) => {
            pressed.current = optionFor(event.target);
            setPreview(null);
          }}
          onPointerOver={(event) => {
            if (event.pointerType === "mouse")
              setPreview(previewText(optionFor(event.target)));
          }}
          onPointerLeave={(event) => {
            if (event.pointerType === "mouse") setPreview(null);
          }}
          onFocus={(event) => setPreview(previewText(optionFor(event.target)))}
          onBlur={() => setPreview(null)}
          onScroll={() => {
            if (!activeId) setPreview(null);
          }}
          className="relative min-h-12 max-h-72 overflow-x-hidden overflow-y-auto overscroll-contain scroll-py-1 p-1 outline-none [overflow-anchor:none] focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        >
          {props.children}
        </div>
      </TooltipWrapper>
      {review ? (
        <div
          key={review.hostId}
          data-slot="host-choice-details"
          role="status"
          className="max-h-24 shrink-0 overflow-y-auto overscroll-contain border-t px-3 py-2 text-ui-xs wrap-anywhere"
        >
          <p className="font-medium">{review.wakeLabel}</p>
          <p>{review.name}</p>
          <p className="text-muted-foreground">Choose again to continue.</p>
        </div>
      ) : null}
    </>
  );
}
