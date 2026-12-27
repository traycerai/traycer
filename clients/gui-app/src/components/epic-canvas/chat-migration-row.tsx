import type { ReactNode } from "react";
import { ReportIssueAction } from "@/components/report-issue/report-issue-action";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import {
  chatMigrationRowCopy,
  chatMigrationRowForReadiness,
  chatMigrationRowState,
  chatMigrationRowStateWhileRunning,
  chatMigrationRowStateWithResult,
  type ChatMigrationRowState,
} from "@/components/epic-canvas/chat-migration-row-state";
import {
  useChatMigrationRetry,
  type ChatMigrationRetry,
} from "@/components/epic-canvas/use-chat-migration-retry";
import {
  useChatMigrationResultShown,
  useChatMigrationRun,
} from "@/components/epic-canvas/use-chat-migration-run";
import { useChatMigrationState } from "@/lib/epic-selectors";
import { HostUpdateAction } from "@/components/settings/host-scope/host-update-required-action";
import { useEpicSessionHostId } from "@/hooks/epic/use-epic-session-host-id";
import { useHostRunsOlderTraycer } from "@/lib/bots-in-tasks/older-computer";
import { useSoftwareKeyboardOpen } from "@/hooks/ui/use-software-keyboard-open";
import { cn } from "@/lib/utils";

/**
 * The row at the top of a task that says why some of its chats are read-only,
 * from the last finished result on the status lane's current binding, or
 * that they are being updated while a run is still going after a moment.
 * Nothing while there is nothing to say, and nothing from a host that sends
 * no chat migration state. Try again only where that host serves it.
 */
export function ChatMigrationRow(): ReactNode {
  const { result, lastFinished, running } = useChatMigrationState();
  const retry = useChatMigrationRetry();
  const laneHostId = useEpicSessionHostId();
  const laneHostRunsOlder = useHostRunsOlderTraycer(laneHostId ?? "");
  const runShown = useChatMigrationRun(null) !== null;
  const justUpdated = useChatMigrationResultShown();
  const row = chatMigrationRowStateWhileRunning(
    chatMigrationRowStateWithResult(
      chatMigrationRowState(
        lastFinished,
        laneHostId !== null && laneHostRunsOlder ? laneHostId : null,
      ),
      justUpdated,
    ),
    runShown ? { progress: running?.progress ?? null } : null,
  );
  const state = chatMigrationRowForReadiness(row, result);
  if (state === null) return null;
  return <ChatMigrationRowView state={state} retry={retry} />;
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
  const retryShown = copy.offersRetry && retry.available;
  const hasActions =
    retryShown || props.state.kind === "older-computer" || copy.report !== null;
  // While a phone's keyboard is up the row gives its height to the chat being
  // typed in, as the phone's header does.
  const keyboardUp = useSoftwareKeyboardOpen();
  return (
    // A polite live region: the row appears without a focus move, and it is
    // the only place that says why some chats take no message.
    <div
      role="status"
      data-testid="chat-migration-row"
      data-state={props.state.kind}
      hidden={keyboardUp}
      // On touch its 28px buttons get a finger-sized hit area.
      data-mobile-shell-touch-scope=""
      className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-warning/40 bg-warning/10 px-4 py-2 text-ui-sm"
    >
      {props.state.kind === "updating" ? (
        <AgentSpinningDots
          className="shrink-0"
          testId="chat-migration-updating"
          variant={undefined}
        />
      ) : null}
      {/* The warning colour is the sentence's alone: Try again keeps a
          button's own foreground, so it reads as enabled in every theme. On a
          phone the sentence takes the whole width and its buttons share the
          line below, rather than squeezing it into a narrow column. */}
      <span
        className={cn(
          "min-w-0 flex-1 text-warning-foreground",
          hasActions && "max-md:basis-full",
        )}
      >
        {copy.text}
      </span>
      {retryShown ? (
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
      {props.state.kind === "older-computer" ? (
        <HostUpdateAction
          hostId={props.state.hostId}
          testId="chat-migration-update"
          buttonVariant="outline"
        />
      ) : null}
      {copy.report === null ? null : (
        <ReportIssueAction
          context={copy.report}
          presentation="text"
          variant="outline"
          className="shrink-0"
        />
      )}
    </div>
  );
}
