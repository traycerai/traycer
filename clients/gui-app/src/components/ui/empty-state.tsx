import type { ReactNode } from "react";
import { SearchX, type LucideIcon } from "lucide-react";
import { Button } from "@/components/ui/button";

/**
 * A list with nothing in it: "No bots yet", and the one next action. The app's
 * only empty state; a query or filter that hid every row is `NoMatchState`.
 * Loading and failed are neither, and keep looks of their own.
 *
 * It starts a fixed distance under the list's heading or search field rather
 * than centred, so it sits at the same height in a short panel and a tall one.
 */
export function EmptyState(props: {
  readonly icon: LucideIcon;
  readonly title: string;
  readonly description: string | null;
  /** The way out, drawn under the text; `null` for none. */
  readonly action: ReactNode;
  readonly testId: string | undefined;
}) {
  const Icon = props.icon;
  return (
    <div
      className="flex min-h-0 flex-1 flex-col items-center gap-2 px-4 pt-12 pb-8 text-center text-muted-foreground"
      data-testid={props.testId}
    >
      <Icon className="size-8 text-muted-foreground/45" aria-hidden />
      <div className="max-w-full space-y-1">
        <p className="text-ui-sm text-foreground">{props.title}</p>
        {props.description === null ? null : (
          <p className="text-ui-xs break-words text-muted-foreground">
            {props.description}
          </p>
        )}
      </div>
      {props.action}
    </div>
  );
}

/**
 * A query or a filter that hid every row: "No bots match", what was asked, and
 * the way back. `panel` fills a list's place; `inline` is the few lines a
 * picker or a menu has.
 */
export function NoMatchState(props: {
  /** What was looked for, in the plural: "bots". */
  readonly things: string;
  /** The search, echoed in quotes; `null` when a filter hid the rows. */
  readonly query: string | null;
  /** Anything true the reader needs besides; `null` for none. */
  readonly note: string | null;
  /** `null` where the caller cannot clear what it did not set. */
  readonly onClear: (() => void) | null;
  readonly size: "panel" | "inline";
  readonly testId: string | undefined;
}) {
  const title = `No ${props.things} match`;
  const quoted = props.query === null ? null : `“${props.query.trim()}”`;
  const clear =
    props.onClear === null ? null : (
      <Button
        type="button"
        variant="outline"
        size={props.size === "panel" ? "sm" : "xs"}
        onClick={props.onClear}
      >
        {props.query === null ? "Clear filters" : "Clear search"}
      </Button>
    );
  if (props.size === "panel") {
    return (
      <EmptyState
        icon={SearchX}
        title={title}
        description={
          [quoted, props.note].filter((line) => line !== null).join(" · ") ||
          null
        }
        action={clear}
        testId={props.testId}
      />
    );
  }
  return (
    <div
      role="status"
      className="flex flex-col items-center gap-2 px-3 py-4 text-center text-ui-sm text-muted-foreground"
      data-testid={props.testId}
    >
      <p className="max-w-full break-words">
        {quoted === null ? title : `${title} ${quoted}`}
      </p>
      {props.note === null ? null : <p className="text-ui-xs">{props.note}</p>}
      {clear}
    </div>
  );
}
