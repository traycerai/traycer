import type { ReactNode } from "react";
import { Check, X } from "lucide-react";
import { LivePulse } from "@/components/ui/live-pulse";
import { useElapsedSeconds } from "@/hooks/use-elapsed-seconds";
import { formatStopwatch } from "@/lib/format-duration";
import {
  sandboxSetupBuildTime,
  type SandboxSetupBuildRun,
  type SandboxSetupImageStatus,
} from "./sandbox-setup-image-status";

const tones: Record<SandboxSetupImageStatus["kind"], string> = {
  queued: "text-foreground",
  building: "text-foreground",
  ready: "text-success-foreground",
  failed: "text-destructive",
  replaced: "text-muted-foreground",
  cancelled: "text-muted-foreground",
};

/** How an image is doing, in words behind the mark that says it at a glance. */
export function SandboxSetupImageWords(props: {
  readonly kind: SandboxSetupImageStatus["kind"];
  readonly children: ReactNode;
}) {
  return (
    <span className={tones[props.kind]}>
      <ImageMark kind={props.kind} />
      {props.children}
    </span>
  );
}

function ImageMark(props: { readonly kind: SandboxSetupImageStatus["kind"] }) {
  switch (props.kind) {
    case "queued":
      return (
        <span
          aria-hidden
          className="me-1.5 inline-block size-2 rounded-full border border-muted-foreground"
        />
      );
    case "building":
      return <SandboxSetupWorkingDot />;
    case "ready":
      return <Check aria-hidden className="me-1.5 inline size-3.5" />;
    case "failed":
      return <X aria-hidden className="me-1.5 inline size-3.5" />;
    case "replaced":
    case "cancelled":
      return null;
  }
}

export function SandboxSetupWorkingDot() {
  return (
    <span aria-hidden className="me-1.5">
      <LivePulse
        size="sm"
        tone="active"
        running
        ariaLabel="Building"
        className={undefined}
      />
    </span>
  );
}

/** ` · 2:10 of about 6 min`, counting while it is on screen. */
export function SandboxSetupBuildClock(props: {
  readonly startedAt: number | null;
  readonly usual: SandboxSetupBuildRun | null;
}) {
  const { startedAt, usual } = props;
  return startedAt === null ? null : (
    <span className="tabular-nums">
      {" · "}
      <Elapsed startedAt={startedAt} />
      {usual === null
        ? null
        : ` of about ${sandboxSetupBuildTime(usual.durationMs)}`}
    </span>
  );
}

function Elapsed(props: { readonly startedAt: number }) {
  return formatStopwatch(useElapsedSeconds(props.startedAt, 0, null));
}
