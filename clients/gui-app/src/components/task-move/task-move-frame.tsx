import { ArrowRight, ChevronDown, User } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, type ReactNode } from "react";
import { DialogContent, DialogTitle } from "@/components/ui/dialog";
import { useIsMobileViewport } from "@/hooks/ui/use-mobile-viewport";
import { cn } from "@/lib/utils";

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
        "flex flex-col overflow-hidden",
        !phone && [moveDialogSize, "sm:max-w-none"],
      )}
      onOpenAutoFocus={(event) => event.preventDefault()}
    >
      {props.children}
    </DialogContent>
  );
}

interface Place {
  readonly kind: "team" | "personal" | "person";
  readonly name: string;
}

export interface TaskMoveRoute {
  readonly from: Place;
  readonly to: Place;
}

export function MovePlace({ place }: { readonly place: Place }): ReactNode {
  return (
    <span className="inline-flex min-w-0 items-center gap-1.5 font-medium">
      <span
        aria-hidden
        className={cn(
          "grid size-5 shrink-0 place-items-center rounded-sm text-ui-xs font-bold",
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

export function MoveRoute(
  props: TaskMoveRoute & { readonly step?: string },
): ReactNode {
  return (
    <>
      <MovePlace place={props.from} />
      <ArrowRight aria-hidden className="size-3.5 shrink-0" />
      <span className="sr-only">to</span>
      <MovePlace place={props.to} />
      {props.step === undefined ? null : (
        <span className="ml-2 shrink-0 border-l pl-4">{props.step}</span>
      )}
    </>
  );
}

export function TaskMoveFrame(props: {
  readonly taskTitle: string;
  readonly subtitle: ReactNode;
  readonly bodyTestId: string;
  readonly children: ReactNode;
  readonly strip: ReactNode;
  readonly footer: ReactNode;
}): ReactNode {
  const title = useRef<HTMLHeadingElement>(null);
  const middle = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const cue = useRef<SVGSVGElement>(null);
  const focused = useRef<HTMLElement | null>(null);

  // Wait for DialogContent to record its opener before focusing a new step.
  useEffect(() => {
    title.current?.focus();
  }, []);

  useLayoutEffect(() => {
    const previous = focused.current;
    if (
      previous !== null &&
      !previous.isConnected &&
      document.activeElement === document.body
    ) {
      title.current?.focus();
    }
  });

  useLayoutEffect(() => {
    const body = middle.current;
    const inner = content.current;
    const arrow = cue.current;
    if (!body || !inner || !arrow) return;
    const updateCue = () => {
      arrow.style.visibility =
        body.scrollTop + body.clientHeight < body.scrollHeight - 1
          ? "visible"
          : "hidden";
    };
    const resize = () => {
      body.tabIndex = body.scrollHeight > body.clientHeight ? 0 : -1;
      const active = document.activeElement;
      if (
        active !== body &&
        active instanceof HTMLElement &&
        body.contains(active)
      ) {
        active.scrollIntoView({ block: "nearest", inline: "nearest" });
      }
      updateCue();
    };
    const observer = new ResizeObserver(resize);
    observer.observe(body);
    observer.observe(inner);
    body.addEventListener("scroll", updateCue);
    return () => {
      observer.disconnect();
      body.removeEventListener("scroll", updateCue);
    };
  }, []);

  return (
    <div
      className="@container flex min-h-0 flex-1 flex-col"
      onFocusCapture={(event) => {
        focused.current = event.target;
      }}
    >
      <header
        data-slot="dialog-header"
        className="flex h-19 shrink-0 flex-col gap-1 pt-4 pr-13 pl-5 @min-[31rem]:pl-6 [&>h2]:outline-none"
      >
        <DialogTitle size="lg" ref={title} tabIndex={-1} className="truncate">
          Move “{props.taskTitle}”
        </DialogTitle>
        <div className="flex h-5.5 min-w-0 items-center gap-2 text-ui-xs whitespace-nowrap text-muted-foreground">
          {props.subtitle}
        </div>
      </header>
      <div className="relative min-h-0 flex-1">
        <div
          ref={middle}
          role="group"
          aria-label="Details"
          data-testid={props.bodyTestId}
          className="h-full overflow-y-auto overscroll-contain"
        >
          <div
            ref={content}
            className="flex flex-col gap-3 px-5 pt-2 pb-5 wrap-anywhere @min-[31rem]:px-6"
          >
            {props.children}
          </div>
        </div>
        <ChevronDown
          ref={cue}
          aria-hidden
          className="pointer-events-none invisible absolute bottom-2 left-0.5 size-4 text-muted-foreground"
        />
      </div>
      {props.strip}
      <footer
        data-slot="dialog-footer"
        className="flex h-16 shrink-0 items-center justify-end gap-2 border-t bg-foreground/5 px-5 group-data-fills-screen/dialog-content:mb-safe-bottom @min-[31rem]:px-6 *:min-w-0 @max-[31rem]:*:flex-auto @max-[31rem]:*:min-h-10"
      >
        {props.footer}
      </footer>
    </div>
  );
}

export function MoveStrip(props: {
  readonly children: ReactNode;
  readonly testId?: string;
}): ReactNode {
  return (
    <div
      data-testid={props.testId}
      aria-live="polite"
      className="shrink-0 border-t px-5 py-2.5 text-ui-xs wrap-anywhere text-muted-foreground empty:hidden @min-[31rem]:px-6"
    >
      {props.children}
    </div>
  );
}
