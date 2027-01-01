import type { ReactNode } from "react";

/** Several attachments of one kind as one card, which a press opens. */
export function AttachmentGroupCard(props: {
  readonly kind: "comment" | "quote";
  readonly attributes: Readonly<Record<`data-${string}`, string>>;
  readonly picture: ReactNode;
  readonly title: string;
  readonly preview: string | null;
  readonly warning: ReactNode;
  /** What a press does, at the card's end; `null` where the card alone says it. */
  readonly action: string | null;
  readonly opensDialog: boolean;
  readonly onOpen: () => void;
}): ReactNode {
  return (
    <button
      type="button"
      data-testid={`${props.kind}-group-card`}
      {...props.attributes}
      // The words of the first one alone would light one match of many.
      data-find-skip=""
      aria-haspopup={props.opensDialog ? "dialog" : undefined}
      onMouseDown={(event) => event.preventDefault()}
      onClick={props.onOpen}
      className="flex min-h-14 min-w-[min(100%,15rem)] max-w-max flex-1 cursor-pointer items-center gap-2.5 rounded-xl bg-foreground/5 p-2 pe-2.5 text-start outline-none transition-colors hover:bg-foreground/8 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
    >
      {props.picture}
      <span className="flex min-w-0 max-w-96 flex-1 flex-col">
        <span className="truncate text-ui-sm font-semibold text-foreground">
          {props.title}
        </span>
        {props.preview === null ? null : (
          <span className="truncate text-ui-xs text-foreground/75">
            {props.preview}
          </span>
        )}
        {props.warning}
      </span>
      {props.action === null ? null : (
        <span className="shrink-0 text-ui-xs font-medium text-foreground/75">
          {props.action}
        </span>
      )}
    </button>
  );
}
