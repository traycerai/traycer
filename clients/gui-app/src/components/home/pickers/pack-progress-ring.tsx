import type { ReactNode } from "react";
import { cn } from "@/lib/utils";
/**
 * The harness icon wrapped in a circular progress ring - the dictation mic's
 * `MicProgressRing`, applied to a provider tab so the two "still being readied"
 * surfaces read as one system.
 *
 * Determinate (the ring fills) when a percent is known; indeterminate (a
 * spinning arc) when it is not, which is the honest rendering for a queued
 * pack or one whose download a live sibling host owns. A failed pack gets a
 * static destructive-toned ring rather than a spinner - a stuck install must
 * never animate like a progressing one.
 */
export function PackProgressRing(props: {
  readonly compact?: boolean;
  readonly percent: number | null;
  readonly failed: boolean;
  readonly children: ReactNode;
}) {
  const radius = 8.5;
  const circumference = 2 * Math.PI * radius;
  const determinate = props.percent !== null;
  const clamped = determinate
    ? Math.min(1, Math.max(0, props.percent / 100))
    : 0;
  return (
    <span
      className={cn(
        "relative items-center justify-center",
        props.compact ? "flex size-4" : "inline-flex size-5",
      )}
    >
      <svg
        viewBox="0 0 20 20"
        className={cn(
          "absolute inset-0 size-full -rotate-90",
          !determinate && !props.failed && "animate-spin",
          props.failed && "text-destructive",
        )}
        aria-hidden
      >
        <circle
          cx="10"
          cy="10"
          r={radius}
          fill="none"
          stroke="currentColor"
          strokeOpacity={0.25}
          strokeWidth="2"
        />
        <circle
          cx="10"
          cy="10"
          r={radius}
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeDasharray={
            determinate
              ? circumference
              : circumference * (props.failed ? 1 : 0.3)
          }
          strokeDashoffset={determinate ? circumference * (1 - clamped) : 0}
        />
      </svg>
      <span className="scale-75">{props.children}</span>
    </span>
  );
}
