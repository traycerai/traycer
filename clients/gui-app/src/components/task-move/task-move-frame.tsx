import { ArrowRight, ChevronDown, User } from "lucide-react";
import { useId, useLayoutEffect, useRef, type ReactNode } from "react";
import { DialogContent, DialogTitle } from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { useIsMobileViewport } from "@/hooks/ui/use-mobile-viewport";
import type { MovePlaceLabel } from "@/lib/task-move/task-move-overview";
import { cn } from "@/lib/utils";
import "./task-move-frame.css";

// Percentages also cap the progress dialog to its task's surface.
export const moveDialogSize =
  "h-[min(100%,44rem,calc(var(--spacing-safe-dvh)-var(--spacing-safe-bottom)-2rem))] w-[min(100%,92vw,42rem)]";

export function TaskMoveDialogContent(props: {
  readonly closeDisabled: boolean;
  readonly children: ReactNode;
}): ReactNode {
  const phone = useIsMobileViewport();
  return (
    <DialogContent
      layout="banded"
      fillsScreen={phone}
      closeDisabled={props.closeDisabled}
      className={cn(
        "flex flex-col overflow-hidden [&>[data-slot=dialog-close]]:top-3 [&>[data-slot=dialog-close]]:right-3",
        !phone && [moveDialogSize, "sm:max-w-none"],
      )}
      onOpenAutoFocus={(event) => {
        event.preventDefault();
        if (event.currentTarget instanceof HTMLElement) {
          event.currentTarget
            .querySelector<HTMLElement>('[data-slot="dialog-title"]')
            ?.focus();
        }
      }}
    >
      {props.children}
    </DialogContent>
  );
}

export interface TaskMoveRoute {
  readonly from: MovePlaceLabel | null;
  readonly to: MovePlaceLabel | null;
}

export function MovePlace({
  place,
}: {
  readonly place: MovePlaceLabel | null;
}): ReactNode {
  if (place === null) return null;
  if (place.kind === "loading") return <Skeleton className="h-2.5 w-20" />;
  return (
    <span className="inline-flex min-w-0 items-center gap-1.5 font-medium">
      <span
        aria-hidden
        className={cn(
          "grid size-5 shrink-0 place-items-center rounded-sm text-[0.6875rem] font-bold",
          place.kind === "team"
            ? "bg-primary text-primary-foreground"
            : "bg-foreground/8 text-foreground",
        )}
      >
        {place.kind === "personal" ? (
          <User className="size-3" />
        ) : (
          Array.from(place.name)[0]?.toUpperCase()
        )}
      </span>
      <span className="truncate">{place.name}</span>
    </span>
  );
}

export function MoveRoute(props: TaskMoveRoute): ReactNode {
  if (props.to === null || props.from === null)
    return <MovePlace place={props.from ?? props.to} />;
  return (
    <div className="grid min-w-0 grid-cols-[minmax(0,auto)_auto_minmax(0,auto)] items-center gap-2">
      <MovePlace place={props.from} />
      <ArrowRight aria-hidden className="size-3.5" />
      <span className="sr-only">to</span>
      <MovePlace place={props.to} />
    </div>
  );
}

function observeMiddle(body: HTMLDivElement) {
  const inner = body.firstElementChild;
  if (!inner) return;
  const sibling = body.parentElement?.nextElementSibling;
  const strip =
    sibling instanceof HTMLElement && sibling.hasAttribute("aria-live")
      ? sibling
      : null;
  const pane = body.closest<HTMLElement>('[data-overlay-scope="task"]');
  let visible: Element | null = null;
  // Intersection updates follow resize delivery. Use the previous intersection
  // so a person can scroll away from the focused control without being pulled back.
  const visibility =
    typeof IntersectionObserver === "undefined"
      ? null
      : new IntersectionObserver(
          (entries) => {
            for (const entry of entries) {
              if (entry.target === document.activeElement) {
                visible = entry.isIntersecting ? entry.target : null;
              }
            }
          },
          { root: body },
        );
  const trackFocus = () => {
    visibility?.disconnect();
    visible = null;
    const active = document.activeElement;
    if (active && inner.contains(active)) visibility?.observe(active);
  };
  body.addEventListener("focusin", trackFocus);
  const resize = new ResizeObserver(() => {
    body.tabIndex = body.scrollHeight > body.clientHeight ? 0 : -1;
    if (strip) {
      // The review can replace the checking strip without remounting the frame.
      const warnings =
        strip.querySelector<HTMLElement>("[data-slot=move-warning-scroll]") ??
        strip;
      warnings.tabIndex =
        warnings.scrollHeight > warnings.clientHeight ? 0 : -1;
    }
    if (pane) {
      const gap = Math.max(
        0,
        window.innerHeight - pane.getBoundingClientRect().bottom,
      );
      pane.style.setProperty("--move-bottom-gap", String(gap) + "px");
    }
    if (!visible || visible !== document.activeElement) return;
    const bounds = body.getBoundingClientRect();
    const item = visible.getBoundingClientRect();
    if (item.top < bounds.top) body.scrollTop += item.top - bounds.top;
    else if (item.bottom > bounds.bottom)
      body.scrollTop += item.bottom - bounds.bottom;
  });
  resize.observe(body);
  resize.observe(inner);
  if (strip) {
    resize.observe(strip);
    if (strip.firstElementChild) resize.observe(strip.firstElementChild);
  }
  if (pane) resize.observe(pane);
  return () => {
    body.removeEventListener("focusin", trackFocus);
    visibility?.disconnect();
    resize.disconnect();
  };
}

export function TaskMoveFrame(props: {
  readonly onSharedScrollChange?: (shared: boolean) => void;
  readonly title: string;
  readonly subtitle: ReactNode;
  readonly bodyTestId: string;
  readonly step?: string;
  readonly children: ReactNode;
  readonly strip: ReactNode;
  readonly footer: ReactNode;
}): ReactNode {
  const area = useRef<HTMLDivElement>(null);
  const { onSharedScrollChange } = props;
  useLayoutEffect(() => {
    const content = area.current;
    if (!content || !onSharedScrollChange) return;
    // The space between header and footer excludes the safe area and stays
    // constant when warnings move between the strip and Details.
    const resize = new ResizeObserver(() => {
      const rem = Number.parseFloat(
        getComputedStyle(document.documentElement).fontSize,
      );
      const strip = 8 * rem;
      const details = 2.25 * rem;
      onSharedScrollChange(content.clientHeight < strip + details);
    });
    resize.observe(content);
    return () => resize.disconnect();
  }, [onSharedScrollChange]);
  const frameId = useId();
  const title = useRef<HTMLHeadingElement>(null);
  const focused = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    const heading = title.current;
    const dialog = heading?.closest<HTMLElement>('[role="dialog"]');
    if (!heading || !dialog) return;
    // A toast can replace the review while the same dialog stays open.
    const step = `${frameId}:${props.step ?? props.bodyTestId}`;
    const previousStep = dialog.dataset.moveStep;
    dialog.dataset.moveStep = step;
    const previous = focused.current;
    if (
      (previousStep !== undefined && previousStep !== step) ||
      (previous &&
        (!previous.isConnected || previous.matches(":disabled")) &&
        (document.activeElement === document.body ||
          document.activeElement === previous))
    ) {
      heading.focus();
    }
  });

  return (
    <div
      data-slot="task-move-frame"
      className="@container flex min-h-0 flex-1 flex-col group-data-fills-screen/dialog-content:[--move-inset:max(0px,calc(var(--spacing-safe-bottom)-var(--move-bottom-gap,0px)))]"
      onFocusCapture={(event) => {
        if (event.currentTarget.contains(event.target))
          focused.current = event.target;
      }}
      onBlurCapture={(event) => {
        const next = event.relatedTarget;
        if (next instanceof Node && event.currentTarget.contains(next)) return;
        const menu = event.target.getAttribute("aria-controls");
        if (
          menu &&
          next instanceof Node &&
          document.getElementById(menu)?.contains(next)
        )
          return;
        if (next !== null) focused.current = null;
        else {
          const previous = focused.current;
          queueMicrotask(() => {
            if (
              previous?.isConnected &&
              focused.current === previous &&
              document.activeElement !== previous
            )
              focused.current = null;
          });
        }
      }}
    >
      <div
        data-slot="dialog-header"
        className="flex h-19 shrink-0 flex-col gap-1 pt-4 pr-13 pl-5 @min-[31rem]:pl-6 [&>h2]:outline-none"
      >
        <DialogTitle
          size="lg"
          ref={title}
          tabIndex={-1}
          title={props.title}
          className="truncate"
        >
          {props.title}
        </DialogTitle>
        <div className="flex h-5.5 min-w-0 items-center gap-2 text-[0.8125rem] leading-4.5 whitespace-nowrap text-muted-foreground">
          {props.subtitle}
        </div>
      </div>
      <div ref={area} className="flex min-h-0 flex-1 flex-col">
        <div className="relative min-h-0 flex-1">
          <div
            ref={observeMiddle}
            role="group"
            aria-label="Details"
            data-testid={props.bodyTestId}
            data-slot="task-move-middle"
            className="h-full overflow-y-auto overscroll-contain"
          >
            <div className="flex flex-col gap-3 px-5 pt-2 pb-5 wrap-anywhere @min-[31rem]:px-6">
              {props.children}
            </div>
          </div>
          <ChevronDown
            aria-hidden
            className="pointer-events-none invisible absolute right-2 bottom-1.5 size-3.5 text-muted-foreground"
          />
        </div>
        {props.strip}
      </div>
      <div
        data-slot="dialog-footer"
        className="flex h-[calc(4rem+var(--move-inset,0px))] shrink-0 items-center justify-end gap-2 border-t bg-foreground/3 px-5 pb-[var(--move-inset,0px)] @min-[31rem]:px-6 @max-[19rem]:px-3 @max-[19rem]:*:px-1.5 @max-[31rem]:*:flex-1 @max-[31rem]:*:min-h-10"
      >
        {props.footer}
      </div>
    </div>
  );
}

export function MoveStrip(props: {
  readonly pinned?: ReactNode;
  readonly pinnedOnly?: boolean;
  readonly id?: string;
  readonly children: ReactNode;
  readonly testId?: string;
}): ReactNode {
  return (
    <div
      data-testid={props.testId}
      aria-live="polite"
      data-slot="task-move-strip"
      data-pinned-only={props.pinnedOnly || undefined}
      id={props.id}
      className={cn(
        "shrink-0 text-[0.8125rem] leading-4.5 wrap-anywhere text-muted-foreground",
        props.pinned
          ? "flex flex-col gap-1 border-t px-5 pt-2.5 pb-3 @min-[31rem]:px-6 @max-[18rem]:px-2 [@media(27rem<height<=38rem)]:has-[[role=checkbox]]:py-1.5 [@media(max-height:27rem)]:gap-0.5 [@media(max-height:27rem)]:py-0.5"
          : "overflow-y-auto overscroll-contain",
      )}
    >
      {props.pinned ? (
        <>
          {!props.pinnedOnly && (
            <div
              data-slot="move-warning-scroll"
              className="overflow-y-auto overscroll-contain empty:hidden"
            >
              {props.children}
            </div>
          )}
          {props.pinned}
        </>
      ) : (
        <div className="border-t px-5 pt-2.5 pb-3 empty:hidden @min-[31rem]:px-6">
          {props.children}
        </div>
      )}
    </div>
  );
}
