import { useId, useState, type ReactNode, type SyntheticEvent } from "react";
import {
  TASK_SPEND_LIMIT_MAX_CREDITS,
  type TaskSpendLimit,
  type TaskSpendLimitCounts,
} from "@traycer/protocol/host/epic/spend-limit";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  useSetTaskSpendLimit,
  useTaskSpendLimitQuery,
} from "@/hooks/epic/use-task-spend-limit";
import { formatCredits } from "@/lib/auth/traycer-subscription-content";
import {
  useTaskSpendLimitDialogStore,
  type TaskSpendLimitDialogTarget,
} from "@/stores/task-spend-limit-dialog-store";

const COUNTS_LABEL: Readonly<Record<TaskSpendLimitCounts, string>> = {
  all: "Everything",
  sandbox: "Sandboxes",
  model: "Model use",
};
const COUNTS: readonly TaskSpendLimitCounts[] = ["all", "sandbox", "model"];
// The field takes a dot for decimals in every locale, so the number is written the same way.
const AMOUNT_REFUSAL = `Enter 0.01 to ${TASK_SPEND_LIMIT_MAX_CREDITS.toLocaleString("en-US")}, with at most two decimals, or leave it empty for no limit.`;

/**
 * A task's spending limit: what it has spent, the amount, and what the amount
 * counts. Mounted once; a task menu opens it through
 * `useTaskSpendLimitDialogStore`.
 */
export function TaskSpendLimitDialog(): ReactNode {
  const target = useTaskSpendLimitDialogStore((state) => state.target);
  const close = useTaskSpendLimitDialogStore((state) => state.close);
  const read = useTaskSpendLimitQuery(target);
  let body: ReactNode = null;
  if (target !== null) {
    if (read.data !== undefined) {
      body = (
        <TaskSpendLimitForm target={target} limit={read.data} onSaved={close} />
      );
    } else {
      body = (
        <p role="status" className="px-4 pb-4 text-ui-sm text-muted-foreground">
          {read.isError
            ? "This task's limit couldn't be read."
            : "Reading this task's limit…"}
        </p>
      );
    }
  }
  return (
    <Dialog
      open={target !== null}
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogContent
        layout="banded"
        className="grid max-h-[min(86dvh,calc(100dvh-2rem))] w-[min(92vw,28rem)] max-w-[min(92vw,28rem,var(--safe-area-width))] grid-rows-[auto_minmax(0,1fr)] overflow-hidden"
        data-testid="task-spend-limit-dialog"
      >
        <DialogHeader>
          <DialogTitle>Task spending limit</DialogTitle>
          <DialogDescription>
            At the limit, this task can&apos;t start a sandbox or a model turn
            paid with Traycer credits. A sandbox that is already running keeps
            running.
          </DialogDescription>
        </DialogHeader>
        {body}
      </DialogContent>
    </Dialog>
  );
}

/** The amount as typed: a limit in credits, `null` for none, or not an amount. */
function parseLimit(text: string): number | null | "invalid" {
  const trimmed = text.trim();
  if (trimmed === "") return null;
  if (!/^\d+(\.\d{1,2})?$/.test(trimmed)) return "invalid";
  const amount = Number(trimmed);
  return amount > 0 && amount <= TASK_SPEND_LIMIT_MAX_CREDITS
    ? amount
    : "invalid";
}

function TaskSpendLimitForm(props: {
  readonly target: TaskSpendLimitDialogTarget;
  readonly limit: TaskSpendLimit;
  readonly onSaved: () => void;
}): ReactNode {
  const { target, limit } = props;
  const amountId = useId();
  const refusalId = useId();
  const countsId = useId();
  const [text, setText] = useState(
    limit.limitCredits === null ? "" : String(limit.limitCredits),
  );
  const [counts, setCounts] = useState(limit.counts);
  const save = useSetTaskSpendLimit();
  const amount = parseLimit(text);
  const changed =
    amount !== limit.limitCredits ||
    (amount !== null && counts !== limit.counts);
  const canSave = amount !== "invalid" && changed && !save.isPending;

  const handleSubmit = (event: SyntheticEvent) => {
    event.preventDefault();
    if (amount === "invalid" || !changed || save.isPending) return;
    save.mutate(
      {
        hostId: target.hostId,
        epicId: target.taskId,
        limitCredits: amount,
        counts,
      },
      { onSuccess: props.onSaved },
    );
  };

  return (
    <form
      onSubmit={handleSubmit}
      className="grid min-h-0 grid-rows-[minmax(0,1fr)_auto]"
    >
      <div className="flex min-h-0 flex-col gap-4 overflow-y-auto px-4 pb-4">
        <p
          className="text-ui-sm text-muted-foreground"
          data-testid="task-spend-limit-used"
        >
          Spent so far: sandboxes {formatCredits(limit.sandboxUsedCredits)},
          model use{" "}
          {limit.modelUsedCredits === null
            ? "not known right now"
            : formatCredits(limit.modelUsedCredits)}
          .
        </p>
        <div className="flex flex-col gap-2">
          <Label htmlFor={amountId}>Limit in dollars</Label>
          <Input
            id={amountId}
            value={text}
            inputMode="decimal"
            placeholder="No limit"
            aria-invalid={amount === "invalid"}
            aria-describedby={amount === "invalid" ? refusalId : undefined}
            onChange={(event) => setText(event.target.value)}
            data-testid="task-spend-limit-amount"
          />
          {amount === "invalid" ? (
            <p
              id={refusalId}
              role="alert"
              className="text-ui-xs text-destructive"
            >
              {AMOUNT_REFUSAL}
            </p>
          ) : null}
        </div>
        <div className="flex flex-col gap-2">
          <Label htmlFor={countsId}>Counts</Label>
          <Select
            value={counts}
            onValueChange={(value) => {
              const picked = COUNTS.find((candidate) => candidate === value);
              if (picked !== undefined) setCounts(picked);
            }}
          >
            <SelectTrigger id={countsId} className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {COUNTS.map((option) => (
                <SelectItem key={option} value={option}>
                  {COUNTS_LABEL[option]}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </div>
      <DialogFooter>
        <Button
          type="submit"
          disabled={!canSave}
          data-testid="task-spend-limit-save"
        >
          {save.isPending ? (
            <AgentSpinningDots
              className={undefined}
              testId="task-spend-limit-saving"
              variant={undefined}
            />
          ) : null}
          Save
        </Button>
      </DialogFooter>
    </form>
  );
}
