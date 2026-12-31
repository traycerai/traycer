import { use, useState, type ReactNode } from "react";
import type { JsonContent } from "@traycer/protocol/common/registry";
import {
  ChevronDown,
  FileText,
  GitPullRequest,
  Quote,
  SquareTerminal,
} from "lucide-react";

import { prQuoteParts, type PrQuoteParts } from "@/lib/pr/pr-quote";
import { cn } from "@/lib/utils";

import { QuoteExpansionContext } from "./quote-expansion-context";

const ICON_TILE =
  "flex size-7 shrink-0 items-center justify-center rounded-lg bg-foreground/8 text-muted-foreground";

function QuoteIcon(props: {
  readonly node: JsonContent;
  readonly pr: PrQuoteParts | null;
}): ReactNode {
  const { node, pr } = props;
  if (pr !== null) return <GitPullRequest className="size-3.5" />;
  if (node.type !== "sourcedQuote") return <Quote className="size-3.5" />;
  return node.attrs?.sourceType === "terminal" ? (
    <SquareTerminal className="size-3.5" />
  ) : (
    <FileText className="size-3.5" />
  );
}

/**
 * Quoted text in a sent message. A pull request's quote leads with what was
 * said; where it was said, which its text puts first, stands under it.
 */
export function QuoteCard(props: {
  readonly node: JsonContent;
  readonly renderNodes: (
    nodes: ReadonlyArray<JsonContent>,
    part: string,
  ) => ReactNode;
}): ReactNode {
  const { node, renderNodes } = props;
  const pr = prQuoteParts(node);
  return (
    <blockquote className="relative my-0.5 flex min-h-11 min-w-0 flex-col justify-center rounded-xl bg-foreground/5 py-2 ps-12 pe-3 text-ui-sm leading-snug wrap-anywhere">
      <span className={cn(ICON_TILE, "absolute start-2.5 top-2")} aria-hidden>
        <QuoteIcon node={node} pr={pr} />
      </span>
      <div className="flex min-w-0 flex-col">
        {renderNodes(pr === null ? (node.content ?? []) : pr.body, "body")}
      </div>
      {pr === null || pr.source.length === 0 ? null : (
        <div className="flex min-w-0 flex-wrap gap-x-2 text-ui-xs text-foreground/75">
          {renderNodes(pr.source, "source")}
        </div>
      )}
    </blockquote>
  );
}

/** Quotes sent one after another, as one card a press opens. */
export function QuoteGroupCard(props: {
  readonly quotes: ReadonlyArray<JsonContent>;
  /** The quotes themselves, drawn while the card is open. */
  readonly children: ReactNode;
}): ReactNode {
  const { quotes } = props;
  const message = use(QuoteExpansionContext);
  const [ownOpen, setOwnOpen] = useState(false);
  const open = message?.expanded ?? ownOpen;
  const setOpen = message?.setExpanded ?? setOwnOpen;
  const prs = quotes.map(prQuoteParts);
  const preview = quotes
    .flatMap((quote, index) => prs[index]?.body ?? quote.content ?? [])
    .map(plainText)
    .find((line) => line.trim().length > 0);
  return (
    <div className="my-0.5 flex min-w-0 flex-col gap-1">
      <button
        type="button"
        data-find-skip=""
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className="flex min-h-14 w-full min-w-0 cursor-pointer items-center gap-2.5 rounded-xl bg-foreground/5 px-2.5 py-2 text-start leading-snug outline-none transition-colors hover:bg-foreground/8 focus-visible:ring-2 focus-visible:ring-ring"
      >
        <span className={ICON_TILE} aria-hidden>
          <QuoteIcon {...groupKind(quotes, prs)} />
        </span>
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="truncate text-ui-sm font-semibold">
            {groupTitle(prs)}
          </span>
          {open || preview === undefined ? null : (
            <span className="truncate text-ui-xs text-foreground/75">
              {preview}
            </span>
          )}
        </span>
        <ChevronDown
          className={cn(
            "size-4 shrink-0 text-muted-foreground transition-transform",
            open && "rotate-180",
          )}
          aria-hidden
        />
      </button>
      {open ? props.children : null}
    </div>
  );
}

function groupTitle(prs: ReadonlyArray<PrQuoteParts | null>): string {
  const count = `${prs.length} quotes`;
  const slugs = new Set(prs.map((pr) => pr?.slug ?? null));
  if (slugs.has(null)) return count;
  const [slug] = slugs;
  return slugs.size === 1
    ? `${count} from ${slug}`
    : `${count} from ${slugs.size} pull requests`;
}

/** What the group's icon stands for: its quotes' kind, or a plain quote. */
function groupKind(
  quotes: ReadonlyArray<JsonContent>,
  prs: ReadonlyArray<PrQuoteParts | null>,
): { readonly node: JsonContent; readonly pr: PrQuoteParts | null } {
  const kinds = new Set(
    quotes.map((quote, index) =>
      prs[index] === null
        ? `${quote.type}:${String(quote.attrs?.sourceType === "terminal")}`
        : "pull-request",
    ),
  );
  return kinds.size === 1
    ? { node: quotes[0], pr: prs[0] }
    : { node: { type: "blockquote" }, pr: null };
}

function plainText(node: JsonContent): string {
  return node.text ?? (node.content ?? []).map(plainText).join("");
}
