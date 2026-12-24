import { useLayoutEffect, type ReactNode, type RefObject } from "react";
import { fitWholeRows } from "@/lib/dom/fit-whole-rows";
import type { HostChoice } from "./host-choice-model";

function measureWakeLabels(list: HTMLElement): void {
  const labels = Array.from(
    list.querySelectorAll<HTMLElement>("[data-host-wake]"),
  );
  const overflow = labels.map((label) => label.scrollWidth > label.clientWidth);
  labels.forEach((label, index) => {
    label.toggleAttribute("data-overflow", overflow[index]);
  });
}

export function HostChoiceResults(props: {
  readonly list: RefObject<HTMLDivElement | null>;
  readonly listId: string;
  readonly activeId: string | undefined;
  readonly detailsId: string | undefined;
  readonly showSearch: boolean;
  readonly rows: readonly HostChoice[];
  readonly review: HostChoice | null;
  readonly onScroll: () => void;
  readonly children: ReactNode;
}): ReactNode {
  const { list, activeId, rows, review } = props;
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
    const viewport = list.current;
    if (viewport === null || typeof ResizeObserver === "undefined") return;
    const fit = (): (() => void) =>
      fitWholeRows(viewport, '[data-slot="host-choice-row"]');
    let stop = fit();
    // The panel moving to its trigger's other side changes the room for the
    // list and the size of nothing.
    const panel = viewport.closest("[data-side]");
    const moved = new MutationObserver(() => {
      stop();
      stop = fit();
    });
    if (panel !== null)
      moved.observe(panel, {
        attributes: true,
        attributeFilter: ["data-side"],
      });
    return () => {
      moved.disconnect();
      stop();
    };
  }, [list]);

  return (
    <>
      {/* Takes what the whole list's panel has spare, which is what tells the
          list to fit its rows again when the panel moves to a roomier side. */}
      <div className="flex min-h-12 flex-col in-data-host-browse:grow">
        <div
          role="listbox"
          ref={list}
          aria-label="Hosts"
          id={props.listId}
          tabIndex={props.showSearch ? -1 : 0}
          aria-activedescendant={activeId}
          aria-describedby={props.detailsId}
          onScroll={props.onScroll}
          className="relative max-h-72 min-h-0 overflow-x-hidden overflow-y-auto overscroll-contain scroll-py-1 outline-none [overflow-anchor:none] focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        >
          <div className="p-1">{props.children}</div>
        </div>
      </div>
      {review ? (
        <div
          key={review.hostId}
          data-slot="host-choice-details"
          role="status"
          className="max-h-24 shrink-0 overflow-y-auto overscroll-contain border-t px-3 py-2 text-ui-xs wrap-anywhere"
        >
          <p className="font-medium">{review.name}</p>
          <p>{review.wakeOffer?.cost ?? review.wakeLabel}</p>
          <p className="text-muted-foreground">
            {review.wakeOffer?.next ?? "Choose again to continue."}
          </p>
        </div>
      ) : null}
    </>
  );
}
