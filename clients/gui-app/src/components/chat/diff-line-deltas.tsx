import type { ReactNode } from "react";
import { RollingNumber } from "@/components/ui/rolling-number";
import type { DiffLineCounts } from "@/lib/file-change-diff-hunks";
import { cn } from "@/lib/utils";

/**
 * `+12 −4`, in the one pair of tones this app gives added and removed lines.
 *
 * Keep count formatting and colors consistent across the header, file rows
 * and folded chip.
 *
 * A zero side is omitted, never printed: `+12` alone says "nothing was
 * removed" more plainly than `+12 −0` does, and the count beside it is what
 * carries the case where both are zero.
 */
export function DiffLineDeltas(props: {
  readonly counts: DiffLineCounts;
  /** Layout only - the wrapper's own spacing and type are fixed here. */
  readonly className: string | undefined;
  /**
   * Whether the two numbers ROLL their digits when they change.
   *
   * Roll totals in the chip and header. Keep file rows static so a multi-file
   * change cannot animate many rows at once.
   *
   * The `+` and the `−` are static text either way. They must not roll, and
   * the `−` is U+2212 MINUS SIGN rather than a hyphen.
   */
  readonly rolling: boolean;
}): ReactNode {
  const { additions, deletions } = props.counts;
  return (
    <span
      className={cn(
        "flex shrink-0 items-center gap-1.5 font-mono text-code-xs",
        props.className,
      )}
    >
      {additions > 0 ? (
        <span data-diff-additions className="text-success-foreground">
          +
          {props.rolling ? (
            <RollingNumber
              value={additions}
              className={undefined}
              testId={undefined}
            />
          ) : (
            additions
          )}
        </span>
      ) : null}
      {deletions > 0 ? (
        <span data-diff-deletions className="text-destructive">
          −
          {props.rolling ? (
            <RollingNumber
              value={deletions}
              className={undefined}
              testId={undefined}
            />
          ) : (
            deletions
          )}
        </span>
      ) : null}
    </span>
  );
}
