import type { ComponentProps, ReactNode } from "react";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/**
 * Takes no room from the name until the row is pointed at, or lit, and stays
 * inside the row: one that sticks out lets the list scroll sideways. Where
 * there is no pointer or little room, only a lit row has it.
 */
const UNSEEN_UNTIL_POINTED_AT =
  "right-2 not-group-hover/chat-row:not-group-data-lit/chat-row:not-focus-visible:not-aria-expanded:absolute not-group-hover/chat-row:not-group-data-lit/chat-row:not-focus-visible:not-aria-expanded:opacity-0 @max-2xl:not-group-data-lit/chat-row:hidden pointer-coarse:not-group-data-lit/chat-row:hidden";

const UNSEEN_UNTIL_LIT = "not-group-data-lit/chat-row:hidden";

/** What stands at the end of a chat's row about what the chat becomes. */
export function RowEndLine({
  underName,
  ...props
}: {
  /** Where the name starts that it stands under, `null` for beside it. */
  readonly underName: string | null;
} & ComponentProps<"div">): ReactNode {
  return (
    <div
      tabIndex={-1}
      style={underName === null ? undefined : { paddingLeft: underName }}
      className={cn(
        "outline-none ml-auto flex min-w-0 items-center gap-2 pr-2 text-muted-foreground empty:hidden @max-2xl:flex-wrap @max-2xl:justify-end @max-2xl:pl-2",
        underName !== null &&
          "basis-full flex-wrap pb-2 @max-2xl:justify-start",
      )}
      {...props}
    />
  );
}

export function Note(props: { readonly children: ReactNode }): ReactNode {
  return (
    <span role="status" className="min-w-0 text-ui-xs">
      {props.children}
    </span>
  );
}

export function ChangingDots(): ReactNode {
  return (
    <Note>
      <AgentSpinningDots
        className={undefined}
        testId={undefined}
        variant="typing"
      />
      <span className="sr-only">Changing</span>
    </Note>
  );
}

/** Opens the list of what the chat can become. */
export function ChangeToButton({
  name,
  seen,
  ...props
}: {
  readonly name: string;
  /** `when-lit` beside "Try again", which must not move from the pointer. */
  readonly seen: "always" | "when-lit" | "when-pointed-at";
} & ComponentProps<typeof Button>): ReactNode {
  return (
    <Button
      type="button"
      variant="outline"
      size="xs"
      aria-label={`Change to… ${name}`}
      className={cn(
        "my-0.5",
        seen === "when-pointed-at" && UNSEEN_UNTIL_POINTED_AT,
        seen === "when-lit" && UNSEEN_UNTIL_LIT,
      )}
      {...props}
    >
      Change to…
    </Button>
  );
}

export function TryAgain({
  name,
  ...props
}: { readonly name: string } & ComponentProps<typeof Button>): ReactNode {
  return (
    <Button
      type="button"
      variant="underlined"
      size="inline-xs"
      aria-label={`Try again: ${name}`}
      {...props}
    >
      Try again
    </Button>
  );
}
