import { useRef, useState, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  usageBotKey,
  type ConnectorUsageBot,
} from "@traycer/protocol/environment/connector-usage";
import { botConnectorQueryKeys } from "@/lib/query-keys";
import { ConfirmDestructiveDialog } from "@/components/ui/confirm-destructive-dialog";
import { Button } from "@/components/ui/button";
import type { ConnectorUse } from "./connector-list-model";
import { BotTime } from "./bot-activity-filter";
import { UsageBotMascot } from "./usage-bot-mascot";
import type {
  ServiceBulkRemoval,
  UseServiceBulkRemoval,
} from "./bulk-removal/types";
interface QuestionProps {
  readonly useRemoval: UseServiceBulkRemoval;
  readonly service: string;
  readonly usedBy: ConnectorUse;
  readonly bots: readonly ConnectorUsageBot[];
  readonly now: number;
  readonly tasks: ReadonlyMap<string, string>;
  readonly onStart: () => void;
  readonly onClose: () => void;
  readonly onResult: (failed: ReadonlyMap<string, string>) => void;
}

export function BotRemovalQuestion(props: QuestionProps): ReactNode {
  const { bots, usedBy, useRemoval } = props;
  const read = useRemoval({ usedBy, bots, open: true });
  return <Confirmation {...props} read={read} />;
}

// Let the service finish its own render-time updates first. A later refresh
// must never substitute a different installation in an open question.
function Confirmation(
  props: QuestionProps & { readonly read: ServiceBulkRemoval },
): ReactNode {
  const { bots, now, tasks, service, read } = props;
  const [shown, setShown] = useState<ServiceBulkRemoval | null>(null);
  if (shown === null && read.body !== null && read.failed === null)
    setShown(read);
  const { body, failed, remove } = shown ?? read;
  const client = useQueryClient();
  const [pending, setPending] = useState(false);
  const started = useRef(false);
  const count = bots.length;
  async function confirm() {
    if (started.current || failed || body === null) return;
    started.current = true;
    setPending(true);
    props.onStart();
    const failures = new Map<string, string>();
    const queue = bots.values();
    async function worker() {
      for (const target of queue) {
        try {
          await remove(target);
        } catch (error) {
          failures.set(
            usageBotKey(target),
            error instanceof Error && error.message
              ? error.message
              : "Couldn't remove.",
          );
        }
      }
    }
    await Promise.all([worker(), worker(), worker()]);
    props.onResult(failures);
    void client.invalidateQueries({
      queryKey: botConnectorQueryKeys.usagePrefix,
    });
  }
  return (
    <ConfirmDestructiveDialog
      open
      onOpenChange={(open) => {
        if (!open && !pending) props.onClose();
      }}
      title={`Remove ${count} ${count === 1 ? "bot" : "bots"} from ${service}?`}
      description={null}
      asksInLists
      cascadeSummary={null}
      actionLabel="Remove"
      isPending={pending}
      blockedReason={failed?.message ?? (body === null ? "" : null)}
      onConfirm={() => void confirm()}
    >
      <div className="px-5 pb-4 text-ui-sm text-muted-foreground wrap-anywhere">
        {body}
      </div>
      {failed ? (
        <div className="px-5 pb-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={failed.retry}
          >
            Retry
          </Button>
        </div>
      ) : null}
      <ul className="max-h-[40dvh] min-w-0 divide-y overflow-y-auto px-5 pb-4">
        {bots.map((bot) => (
          <li
            key={usageBotKey(bot)}
            className="flex min-w-0 items-center gap-2 py-2 text-ui-sm"
          >
            <UsageBotMascot bot={bot} />
            <span className="min-w-0 flex-1 wrap-anywhere">
              {bot.title}
              <span className="block text-ui-xs text-muted-foreground">
                {tasks.get(bot.taskId)}
              </span>
            </span>
            <BotTime bot={bot} now={now} />
          </li>
        ))}
      </ul>
    </ConfirmDestructiveDialog>
  );
}
