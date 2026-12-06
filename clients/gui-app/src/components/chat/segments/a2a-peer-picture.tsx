import type { ReactNode } from "react";
import { Bot } from "lucide-react";
import { cn } from "@/lib/utils";

/**
 * Who an A2A card's message came from or went to, before the name: the agent
 * glyph. `glyphClassName` colours it.
 */
export function A2APeerPicture(props: {
  readonly glyphClassName: string;
}): ReactNode {
  return (
    <span className="inline-flex shrink-0" data-testid="a2a-peer-picture">
      <Bot
        className={cn("size-3.5 shrink-0", props.glyphClassName)}
        aria-hidden
      />
    </span>
  );
}
