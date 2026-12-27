import type { ReactNode } from "react";
import { ChevronRight } from "lucide-react";
import { ConnectorMarkImage } from "@/components/settings/environment/connector-mark";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import "@/components/layout/shell/mobile-shell-touch-targets.css";

/**
 * One quiet line about a service in a bot's conversation: the service's mark
 * and one line of words, cut where it doesn't fit. The whole line is one
 * button; without `onOpen` it is only its words. `expanded` is `null` for a
 * line that opens something elsewhere, not under itself.
 */
export function CourierQuietLine(props: {
  readonly provider: string;
  readonly text: string;
  readonly findUnitId: string;
  readonly onOpen: ((opener: HTMLElement) => void) | null;
  readonly expanded: boolean | null;
}): ReactNode {
  const { provider, text, findUnitId, onOpen, expanded } = props;
  const words = (
    <>
      <ConnectorMarkImage
        id={provider}
        className="size-3.5 shrink-0"
        fallback={null}
      />
      <span data-chat-find-unit={findUnitId} className="min-w-0 truncate">
        {text}
      </span>
    </>
  );
  return (
    <div
      data-courier-quiet-line=""
      data-mobile-shell-touch-scope=""
      className="flex w-full justify-start py-0.5"
    >
      {onOpen === null ? (
        <p className="m-0 flex max-w-full min-w-0 items-center gap-2 px-1 py-1 text-ui-sm text-muted-foreground">
          {words}
        </p>
      ) : (
        <Button
          type="button"
          variant="muted"
          size="activity-row"
          data-find-include="true"
          aria-expanded={expanded ?? undefined}
          onClick={(press) => onOpen(press.currentTarget)}
        >
          {words}
          <ChevronRight
            aria-hidden
            className={cn(
              "size-3.5 shrink-0",
              expanded === true && "rotate-90",
            )}
          />
        </Button>
      )}
    </div>
  );
}
