import { useId, type ReactNode } from "react";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { useReadingWidthStyle } from "@/lib/layout-overrides";
import { cn } from "@/lib/utils";

/**
 * What one edge of a conversation list shows past its last row: `loading`
 * while the rows beyond it load, `paused` when loading by itself has stopped
 * and waits to be asked, `failed` when they cannot load.
 */
export type ChatTranscriptEdgeState = "none" | "loading" | "paused" | "failed";

export interface ChatTranscriptEdges {
  readonly above: ChatTranscriptEdgeState;
  readonly below: ChatTranscriptEdgeState;
  readonly onRetry: () => void;
  readonly onShowMore: (edge: "above" | "below") => void;
}

const COPY = {
  above: {
    loading: "Loading earlier messages",
    more: "Show earlier",
    failed: "Couldn't load earlier messages",
  },
  below: {
    loading: "Loading newer messages",
    more: "Show newer",
    failed: "Couldn't load newer messages",
  },
} as const;

/**
 * An edge of a conversation list, drawn outside its rows: in the list's
 * header above the first row, in its footer below the last.
 */
export function ChatTranscriptEdge(props: {
  readonly edges: ChatTranscriptEdges;
  readonly edge: "above" | "below";
}): ReactNode {
  const readingWidth = useReadingWidthStyle();
  const failedTextId = useId();
  const { edges, edge } = props;
  const state = edges[edge];
  if (state === "none") return null;
  const copy = COPY[edge];
  return (
    <div
      data-testid={`chat-transcript-edge-${edge}`}
      data-state={state}
      className={cn(
        "mx-auto box-content flex w-[calc(100%-2rem)] items-center justify-center gap-2 px-4 py-2",
        readingWidth.className,
      )}
      style={{ maxWidth: readingWidth.maxWidth }}
    >
      {state === "loading" ? (
        <span role="status" aria-label={copy.loading} className="text-ui-xs">
          <AgentSpinningDots
            className={undefined}
            testId={undefined}
            variant={undefined}
            tone="muted"
          />
        </span>
      ) : null}
      {state === "paused" ? (
        <Button
          variant="muted"
          size="xs-touch"
          onClick={() => {
            edges.onShowMore(edge);
          }}
        >
          {copy.more}
        </Button>
      ) : null}
      {state === "failed" ? (
        <>
          <span id={failedTextId} className="text-ui-xs text-muted-foreground">
            {copy.failed}
          </span>
          <Button
            variant="muted"
            size="xs-touch"
            aria-describedby={failedTextId}
            onClick={edges.onRetry}
          >
            Retry
          </Button>
        </>
      ) : null}
    </div>
  );
}
