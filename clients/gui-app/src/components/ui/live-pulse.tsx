import { PingRing } from "@/components/ui/ping-ring";
import { cn } from "@/lib/utils";

export type LivePulseSize = "xs" | "sm" | "md";
export type LivePulseTone = "active" | "idle";

interface LivePulseProps {
  size: LivePulseSize;
  tone: LivePulseTone;
  /**
   * Whether the thing this dot stands for is running right now. The ring is
   * drawn only then: a ring at rest keeps the window redrawing while nothing
   * on it changes, so a dot at rest is still and keeps its tone.
   */
  running: boolean;
  ariaLabel: string;
  className: string | undefined;
}

const SIZE_CLASS: Record<LivePulseSize, string> = {
  xs: "size-1.5",
  sm: "size-2",
  md: "size-2.5",
};

const TONE_CLASS: Record<LivePulseTone, string> = {
  active: "bg-emerald-500",
  idle: "bg-muted-foreground/50",
};

const ACTIVE_RING_PEAK_OPACITY = 0.75;

export function LivePulse({
  size,
  tone,
  running,
  ariaLabel,
  className,
}: LivePulseProps) {
  const toneClass = TONE_CLASS[tone];

  return (
    <span
      aria-label={ariaLabel}
      className={cn("relative inline-flex", SIZE_CLASS[size], className)}
    >
      {running ? (
        <PingRing
          toneClass={toneClass}
          peakOpacity={ACTIVE_RING_PEAK_OPACITY}
        />
      ) : null}
      <span
        className={cn(
          "relative inline-flex h-full w-full rounded-full",
          toneClass,
        )}
      />
    </span>
  );
}
