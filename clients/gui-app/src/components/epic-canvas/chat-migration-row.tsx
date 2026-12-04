import type { ReactNode } from "react";
import { ReportIssueAction } from "@/components/report-issue/report-issue-action";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import {
  chatMigrationRowCopy,
  chatMigrationRowState,
  type ChatMigrationRowState,
} from "@/components/epic-canvas/chat-migration-row-state";
import { useEpicSessionHostId } from "@/hooks/epic/use-epic-session-host-id";
import { useHostSupportsMethod } from "@/hooks/host/use-host-supports-method";
import {
  useChatMigrationRetryPending,
  useChatMigrationState,
  useRetryChatMigration,
} from "@/lib/epic-selectors";

const RETRY_CHAT_MIGRATION_METHOD = "epic.retryChatMigration";

/**
 * The row at the top of a task that says why some of its chats are read-only,
 * from the last finished result on the status lane's current binding. Nothing
 * while there is nothing to say, and nothing from a host that sends no chat
 * migration state. Try again only where that host serves it.
 */
export function ChatMigrationRow(): ReactNode {
  const { lastFinished } = useChatMigrationState();
  const pending = useChatMigrationRetryPending();
  const onRetry = useRetryChatMigration();
  const available = useHostSupportsMethod(
    useEpicSessionHostId(),
    RETRY_CHAT_MIGRATION_METHOD,
  );
  const state = chatMigrationRowState(lastFinished);
  if (state === null) return null;
  return (
    <ChatMigrationRowView
      state={state}
      retry={{ available, pending, onRetry }}
    />
  );
}

export interface ChatMigrationRetry {
  /** The status lane's host serves Try again. */
  readonly available: boolean;
  /** A Try again sent on this binding has not been answered yet. */
  readonly pending: boolean;
  readonly onRetry: () => void;
}

/**
 * The row itself, from its state, with no reads of its own. Waiting has no
 * button: the update finishes on its own at the task's next fresh open.
 */
export function ChatMigrationRowView(props: {
  readonly state: ChatMigrationRowState;
  readonly retry: ChatMigrationRetry;
}): ReactNode {
  const { retry } = props;
  const copy = chatMigrationRowCopy(props.state);
  return (
    // A polite live region: the row appears without a focus move, and it is
    // the only place that says why some chats take no message.
    <div
      role="status"
      data-testid="chat-migration-row"
      data-state={props.state.kind}
      className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-warning/40 bg-warning/10 px-4 py-2 text-ui-sm"
    >
      {/* The warning colour is the sentence's alone: Try again keeps a
          button's own foreground, so it reads as enabled in every theme. */}
      <span className="min-w-0 flex-1 text-warning-foreground">
        {copy.text}
      </span>
      {copy.offersRetry && retry.available ? (
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={retry.pending}
          onClick={retry.onRetry}
          data-testid="chat-migration-retry"
        >
          Try again
          {retry.pending ? (
            <AgentSpinningDots
              className="shrink-0"
              testId={undefined}
              variant={undefined}
            />
          ) : null}
        </Button>
      ) : null}
      {copy.report === null ? null : (
        <ReportIssueAction
          context={copy.report}
          presentation="icon"
          variant="warning-ghost"
          className="shrink-0"
        />
      )}
    </div>
  );
}
