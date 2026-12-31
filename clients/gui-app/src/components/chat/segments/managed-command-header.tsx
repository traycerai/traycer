import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

/**
 * The words of a shell card's header, after its icon. They share one line while
 * the shell's title and host have room beside the rest, and take a line each
 * below that, so what happened never squeezes out which shell it was or where.
 *
 * Every part has room on its left for a dot. The pull to the left puts that
 * room outside the clip for the first part of each line, so no line starts with
 * a dot.
 */
export function ManagedCommandHeader(props: {
  /** False keeps one line at every width. */
  readonly stacks: boolean;
  readonly children: ReactNode;
}): ReactNode {
  return (
    <span className="min-w-0 flex-1 [clip-path:inset(-1rem_-1rem_-1rem_0)]">
      <span
        className={cn(
          "-ml-5 flex items-center gap-y-0.5",
          props.stacks && "flex-wrap",
        )}
      >
        {props.children}
      </span>
    </span>
  );
}

const HEADER_DOT = (
  <span aria-hidden className="absolute left-2 text-muted-foreground/40">
    ·
  </span>
);

/**
 * The part that names the shell and its host: it grows, and is given room
 * first, more of it when there is a host to name.
 */
export function ManagedCommandHeaderTitle(props: {
  readonly dot: boolean;
  readonly children: ReactNode;
}): ReactNode {
  return (
    <span className="relative flex min-w-0 flex-[1_1_6rem] items-center pl-5 has-[[data-other-host]]:basis-64">
      {props.dot ? HEADER_DOT : null}
      {props.children}
    </span>
  );
}

/** A short fact beside the title: what changed, how it ended. */
export function ManagedCommandHeaderFact(props: {
  readonly children: ReactNode;
}): ReactNode {
  return (
    <span className="relative flex max-w-full min-w-0 items-center pl-5 text-ui-xs text-muted-foreground">
      {HEADER_DOT}
      {props.children}
    </span>
  );
}

/** What a running shell shows at the end of its last line. */
export function ManagedCommandHeaderEnd(props: {
  readonly children: ReactNode;
}): ReactNode {
  return (
    <span className="ml-auto flex shrink-0 items-center gap-1.5 pl-5">
      {props.children}
    </span>
  );
}
