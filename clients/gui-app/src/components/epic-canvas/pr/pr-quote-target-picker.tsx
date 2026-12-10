import { type ReactNode } from "react";
import { ChevronDown, MessagesSquare } from "lucide-react";
import type { PrQuoteTarget } from "@/lib/pr/pr-quote";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Button } from "@/components/ui/button";
import { useRelativeTimestamp } from "@/lib/relative-time";
import { cn } from "@/lib/utils";

/**
 * Picks which chat this tile's `⌁` affordances send to.
 *
 * Deliberately the same anatomy as `OpenInEditorButton`: a surface showing the
 * current pick, a chevron opening the list, and the choice becoming the new
 * default. The PR view has many quote sources (a check, a review, a file, the
 * description) and one destination, so the destination is chosen ONCE here
 * rather than being asked for at every quote.
 *
 * Three variants for the three width states the card ladder produces. They
 * differ only in chrome - the same target, the same list, the same callback -
 * so the answer to "where does this go?" cannot drift between them.
 */
export function PrQuoteTargetPicker(props: {
  readonly target: PrQuoteTarget | null;
  readonly targets: readonly PrQuoteTarget[];
  readonly onSelectTarget: (target: PrQuoteTarget) => void;
  readonly variant: "card" | "compact";
}): ReactNode {
  if (props.targets.length === 0) {
    return (
      <p className="text-ui-xs text-muted-foreground/70">
        No agents in this task yet
      </p>
    );
  }

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant="outline"
          size="xs"
          data-testid="pr-quote-target-trigger"
          className={cn("min-w-0", props.variant === "card" && "w-full")}
        >
          <span className="min-w-0 flex-1 truncate text-left text-foreground">
            {props.target?.title ?? "Choose an agent"}
          </span>
          <ChevronDown
            className="size-3 shrink-0 text-muted-foreground"
            aria-hidden
          />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="start"
        className="w-[min(90vw,17rem)]"
        data-testid="pr-quote-target-menu"
      >
        {/* A radio GROUP, not a list of items: exactly one destination is the
            current one, and the check indicator plus the checked tint are the
            primitive's way of saying so. The hand-drawn `bg-accent/50` this
            replaces was also the fill AGENTS.md rules out inside a popover. */}
        <DropdownMenuRadioGroup
          value={props.target?.id ?? ""}
          onValueChange={(id) => {
            const picked = props.targets.find((entry) => entry.id === id);
            if (picked !== undefined) props.onSelectTarget(picked);
          }}
        >
          <DropdownMenuLabel>Agents in this task</DropdownMenuLabel>
          {props.targets.map((entry) => (
            <PrQuoteTargetItem key={entry.id} entry={entry} />
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function PrQuoteTargetItem(props: {
  readonly entry: PrQuoteTarget;
}): ReactNode {
  const relative = useRelativeTimestamp(props.entry.updatedAt);
  return (
    <DropdownMenuRadioItem
      data-testid="pr-quote-target-item"
      value={props.entry.id}
    >
      <MessagesSquare
        className="size-3.5 shrink-0 text-muted-foreground"
        aria-hidden
      />
      <span className="min-w-0 flex-1 truncate">{props.entry.title}</span>
      <span className="shrink-0 text-ui-xs text-muted-foreground/70">
        {relative}
      </span>
    </DropdownMenuRadioItem>
  );
}
