import { Globe, RotateCcw, TriangleAlert } from "lucide-react";
import { EmptyState, NoMatchState } from "@/components/ui/empty-state";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import type { BrowserListModel } from "./use-browser-list-model";

interface BrowserListFeedbackProps {
  readonly model: BrowserListModel;
  readonly query: string;
  readonly onClearSearch: () => void;
}

/** Shared state and recovery controls for the desktop rail and task switcher. */
export function BrowserListFeedback(props: BrowserListFeedbackProps) {
  const { model } = props;
  if (model.loading)
    return (
      <div
        role="status"
        className="flex items-center gap-2 px-2 py-1.5 text-ui-sm text-muted-foreground"
      >
        <AgentSpinningDots
          className="shrink-0"
          testId={undefined}
          variant={undefined}
          tone="muted"
        />
        <span>Loading browsers…</span>
      </div>
    );
  if (model.status === "error")
    return (
      <div
        role="status"
        className="flex items-center gap-2 px-2 py-2 text-ui-xs text-muted-foreground"
      >
        <TriangleAlert className="size-3.5 shrink-0" aria-hidden />
        <span className="min-w-0 flex-1">Couldn't load browser tabs.</span>
        <Button
          type="button"
          variant="outline"
          size="xs"
          onClick={model.refresh}
        >
          <RotateCcw className="size-3.5" aria-hidden />
          Retry
        </Button>
      </div>
    );
  return model.matches.length === 0 ? (
    <BrowserListEmptyState {...props} />
  ) : null;
}

/**
 * One line, and a way back when a search or the offline filter hid what
 * there is. The list's heading carries the way to add a browser.
 */
function BrowserListEmptyState(props: BrowserListFeedbackProps) {
  const { model } = props;
  const includeOffline = model.hiddenOfflineMatches ? (
    <Button
      type="button"
      variant="outline"
      size="xs"
      onClick={() => model.preferences.setShowOffline(true)}
    >
      Include offline hosts
    </Button>
  ) : null;
  if (props.query.trim().length > 0) {
    return (
      <div
        className="flex flex-col items-center"
        data-testid="browser-list-empty-state"
      >
        <NoMatchState
          things="browsers"
          query={props.query}
          note={null}
          onClear={props.onClearSearch}
          size="panel"
          testId={undefined}
        />
        {includeOffline}
      </div>
    );
  }
  return (
    <EmptyState
      icon={Globe}
      title={
        model.filteredEmpty ? "No browsers on online hosts" : "No browsers yet"
      }
      description={
        model.filteredEmpty ? "Browsers on offline hosts are hidden." : null
      }
      action={includeOffline}
      testId="browser-list-empty-state"
    />
  );
}
