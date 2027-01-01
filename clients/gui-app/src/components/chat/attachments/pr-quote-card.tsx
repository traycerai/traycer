import { useState, type ReactNode } from "react";
import { GitPullRequest, X } from "lucide-react";

import { AttachmentGroupCard } from "@/components/chat/attachments/attachment-group-card";
import { Button } from "@/components/ui/button";
import { useIsTextTruncated } from "@/hooks/ui/use-is-text-truncated";
import {
  attachedPrQuoteGroups,
  type AttachedPrQuote,
} from "@/lib/composer/attached-pr-quotes";
import { copiedPrQuotesAttribute } from "@/lib/composer/copied-pr-quotes";
import { cn } from "@/lib/utils";

/** One quote from a pull request, attached to a message. */
export function PrQuoteCard(props: {
  readonly quote: AttachedPrQuote;
  /** `row` stands in a list whose heading already names the pull request. */
  readonly layout: "card" | "row";
  readonly onRemove: (() => void) | null;
  /** Whether the message is being sent, so Remove can't be pressed. */
  readonly locked: boolean;
}): ReactNode {
  const { quote, layout, onRemove } = props;
  const [whole, setWhole] = useState(false);
  const { ref, isTruncated } = useIsTextTruncated<HTMLSpanElement>(quote.text);
  const place = [layout === "card" ? quote.slug : null, quote.origin]
    .filter((part) => part !== null)
    .join(" · ");
  const { ref: placeRef, isTruncated: isPlaceTruncated } =
    useIsTextTruncated<HTMLSpanElement>(place);
  return (
    <div
      data-testid="pr-quote-card"
      {...copiedPrQuotesAttribute([quote])}
      className={cn(
        "flex min-w-0 items-start gap-2.5",
        layout === "card"
          ? "min-h-14 min-w-[min(100%,15rem)] max-w-max flex-1 rounded-xl bg-foreground/5 p-2 pe-2.5"
          : "w-full py-1",
      )}
    >
      <PrQuotePicture />
      <div
        className={cn(
          "flex min-h-10 min-w-0 flex-1 flex-col items-start justify-center",
          layout === "card" && (whole ? "max-w-prose" : "max-w-96"),
          // The message box keeps its controls in view, and its list scrolls.
          whole &&
            onRemove !== null &&
            layout === "card" &&
            "block max-h-[min(40vh,20rem)] overflow-y-auto overscroll-y-contain",
        )}
      >
        <span
          ref={ref}
          className={cn(
            "block min-w-0 max-w-full text-ui-sm font-medium whitespace-pre-wrap text-foreground wrap-anywhere",
            !whole && "line-clamp-3",
          )}
        >
          {quote.text}
        </span>
        {place.length === 0 ? null : (
          <span
            ref={placeRef}
            className={cn(
              "block min-w-0 max-w-full text-ui-xs text-foreground/75 wrap-anywhere",
              !whole && "line-clamp-3",
            )}
          >
            {place}
          </span>
        )}
        {whole || isTruncated || isPlaceTruncated ? (
          <Button
            type="button"
            variant="muted"
            size="xs"
            data-find-skip=""
            aria-expanded={whole}
            className="-ms-2"
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => setWhole(!whole)}
          >
            {whole ? "Show less" : "Show more"}
          </Button>
        ) : null}
      </div>
      {onRemove === null ? null : (
        <Button
          type="button"
          variant="muted"
          size="icon-xs"
          aria-label="Remove quote"
          className="shrink-0 self-center"
          disabled={props.locked}
          onMouseDown={(event) => event.preventDefault()}
          onClick={onRemove}
        >
          <X />
        </Button>
      )}
    </div>
  );
}

/** Several quotes from pull requests as one card. */
export function PrQuoteGroupCard(props: {
  readonly quotes: ReadonlyArray<AttachedPrQuote>;
  readonly action: string | null;
  readonly onOpen: () => void;
}): ReactNode {
  const groups = attachedPrQuoteGroups(props.quotes);
  const from =
    groups.length === 1
      ? groups[0].slug
      : `${String(groups.length)} pull requests`;
  return (
    <AttachmentGroupCard
      kind="quote"
      attributes={copiedPrQuotesAttribute(props.quotes)}
      picture={<PrQuotePicture />}
      title={`${String(props.quotes.length)} quotes from ${from}`}
      preview={props.quotes[0].text}
      warning={null}
      action={props.action}
      opensDialog={false}
      onOpen={props.onOpen}
    />
  );
}

function PrQuotePicture(): ReactNode {
  return (
    <span
      aria-hidden
      className="flex h-10 w-12 shrink-0 items-center justify-center rounded-lg border border-border/70 bg-foreground/5 text-muted-foreground"
    >
      <GitPullRequest className="size-4" />
    </span>
  );
}
