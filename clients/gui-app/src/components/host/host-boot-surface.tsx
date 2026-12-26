import {
  useLaunchBox,
  type LaunchPosition,
  usePositionedMark,
  usePendingLaunch,
} from "./launch-position";
import type { CSSProperties, ReactNode } from "react";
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

export function CarriedMark(props: {
  readonly point: LaunchPosition;
  readonly status: string;
}) {
  const ref = usePositionedMark(props.point);
  return (
    <div
      role="status"
      className="pointer-events-none relative h-full w-full overflow-hidden bg-canvas"
    >
      <BootVisual ref={ref} />
      <span className="sr-only">{props.status}</span>
    </div>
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
