import {
  useLaunchBox,
  type LaunchPosition,
  usePositionedMark,
  usePendingLaunch,
} from "./launch-position";
import { useLayoutEffect, type CSSProperties, type ReactNode } from "react";
import { createPortal } from "react-dom";
import {
  BRAND_DARK_GROUND_CLASS,
  BRAND_DARK_TOKENS_CLASS,
} from "@/components/auth/brand-surface";
import { DesktopMenuHeader } from "@/components/layout/header/desktop-menu-header";
import { isMobileApp } from "@/lib/mobile-app";
import { cn } from "@/lib/utils";
import { BrandEntrance } from "@/components/auth/brand-entrance";
import { useBootWaitElapsedMs } from "@/components/host/use-boot-wait";
import { HOST_PROGRESS_IDLE_HEADING } from "@/lib/host/host-progress-copy";

/**
 * What a launch shows until the app opens: the animated Traycer mark, and
 * nothing else.
 *
 * A launch crosses several React trees that each draw this (the runtime
 * fallback, then the gate's covers), so every wait looks the same and a
 * hand-off between them is invisible.
 *
 * It offers no actions because nothing here waits for a host: a host that
 * cannot start is reported over the open app. The desktop's "Settings…" menu
 * command works while this is up (`BootDesktopMenus`).
 */
export function HostBootSurface(props: {
  readonly testId: string;
  readonly startup?: boolean;
}): ReactNode {
  const box = useLaunchBox(props.startup === true);
  return <BootVisual testId={props.testId} ref={box} />;
}

export function BootVisual({
  testId,
  ref,
}: {
  readonly testId?: string;
  readonly ref?: React.Ref<HTMLDivElement>;
}): ReactNode {
  const waitedMs = useBootWaitElapsedMs();
  // Resumes the mark's arrival where the previous surface left it.
  const arrivalStyle: CSSProperties &
    Record<"--brand-arrival-elapsed", string> = {
    "--brand-arrival-elapsed": `${String(Math.round(waitedMs))}ms`,
  };
  return (
    <div
      ref={ref}
      data-testid={testId}
      style={arrivalStyle}
      role={testId ? "status" : undefined}
      aria-hidden={!testId}
    >
      {testId ? (
        <span className="sr-only">{HOST_PROGRESS_IDLE_HEADING}</span>
      ) : null}
      <BrandEntrance size="boot">
        <p
          aria-hidden
          className="brand-entrance-copy font-heading text-title-xs font-medium tracking-tight text-foreground"
        >
          traycer
        </p>
      </BrandEntrance>
    </div>
  );
}

/** What the launch surfaces are painted on, the same on every hand-off. */
export function launchGroundClass(): string {
  return isMobileApp()
    ? `${BRAND_DARK_GROUND_CLASS} ${BRAND_DARK_TOKENS_CLASS}`
    : "bg-background";
}

/**
 * The launch mark once the app is mounted: it keeps the whole window until the
 * first chat can be shown, while the task loads and lays out underneath. A
 * dialog still opens above it. Nothing covered can take focus or a click.
 *
 * It is centered on the window, never inside the chat area: the logo must not
 * share the screen with the task's tabs and panels.
 */
export function CarriedMark(props: {
  readonly point: LaunchPosition;
  readonly status: string;
}) {
  const ref = usePositionedMark(props.point);
  useLayoutEffect(() => {
    const root = document.getElementById("root");
    if (!root) return;
    root.inert = true;
    return () => {
      root.inert = false;
    };
  }, []);
  return createPortal(
    <div
      role="status"
      data-testid="launch-cover"
      className={cn(
        "fixed inset-0 z-50 flex flex-col overflow-hidden text-foreground",
        launchGroundClass(),
      )}
    >
      <DesktopMenuHeader variant="boot" />
      <BootVisual ref={ref} />
      <span className="sr-only">{props.status}</span>
    </div>,
    document.body,
  );
}

// The router and deferred task module both mount before they can draw
// content. Continue only a live handoff, never start a mark here.
export function PendingLaunch(props: {
  readonly target: { readonly epicId: string; readonly tabId: string } | null;
  readonly fallback: ReactNode;
}) {
  const point = usePendingLaunch(props.target);
  if (!point) return props.fallback;
  return (
    <CarriedMark
      point={point}
      status={props.target ? "Loading task…" : HOST_PROGRESS_IDLE_HEADING}
    />
  );
}
