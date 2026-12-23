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
    if (list.current === null || typeof ResizeObserver === "undefined") return;
    return fitWholeRows(list.current, '[data-slot="host-choice-row"]');
  }, [list]);

  return (
    <>
      <div className="flex min-h-12 flex-col">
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
          <p className="font-medium">{review.wakeLabel}</p>
          <p>{review.name}</p>
          <p className="text-muted-foreground">Choose again to continue.</p>
        </div>
      ) : null}
    </>
  );
}
