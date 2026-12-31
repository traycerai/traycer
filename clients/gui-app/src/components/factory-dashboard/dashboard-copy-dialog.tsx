import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { toast } from "sonner";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type {
  FactoryDashboardTab,
  HostFactoryDashboardCopyLayoutResponse,
} from "@traycer/protocol/host/factory-dashboard";
import {
  DashboardTaskPicker,
  type PickedTask,
} from "@/components/factory-dashboard/dashboard-task-picker";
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
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import {
  useDashboardCopyLayoutMutation,
  useDashboardLayoutDefaultMutation,
} from "@/hooks/factory-dashboard/use-dashboard-copy-mutations";
import { useDashboardLayoutDefaultQuery } from "@/hooks/factory-dashboard/use-dashboard-layout-default-query";
import { useWriteSlot } from "@/hooks/use-write-slot";
import {
  copiedTabsLine,
  emptyChartsLine,
  layoutDefaultLine,
  leftOutChartsLine,
} from "@/lib/factory-dashboard/dashboard-copy";
import type { HostRpcRegistry } from "@/lib/host";
import { cn } from "@/lib/utils";
import { getViewerTimeZone } from "@/lib/usage-analytics/viewer-timezone";

interface DashboardCopyDialogProps {
  readonly epicId: string;
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly tabs: readonly FactoryDashboardTab[];
  readonly open: boolean;
  readonly returnFocusTo: HTMLElement | null;
  readonly onOpenChange: (open: boolean) => void;
}

/** Copies the dashboard's layout to one task, or to every task from now on. */
export function DashboardCopyDialog(
  props: DashboardCopyDialogProps,
): ReactNode {
  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      <DialogContent
        className="w-[min(92vw,28rem)] sm:max-w-md"
        returnFocusTo={props.returnFocusTo}
        data-testid="dashboard-copy-dialog"
      >
        <DialogHeader>
          <DialogTitle>Copy layout to other tasks</DialogTitle>
          <DialogDescription>{copiedTabsLine(props.tabs)}</DialogDescription>
        </DialogHeader>
        <CopyForm {...props} />
      </DialogContent>
    </Dialog>
  );
}

type CopyTarget = "picked" | "new-tasks";

function CopyForm(props: DashboardCopyDialogProps): ReactNode {
  const { client, epicId, onOpenChange, tabs } = props;
  const [target, setTarget] = useState<CopyTarget>("picked");
  const [picked, setPicked] = useState<PickedTask | null>(null);
  const layoutDefault = useDashboardLayoutDefaultQuery({ client, epicId });
  const copyLayout = useDashboardCopyLayoutMutation(client);
  const writeDefault = useDashboardLayoutDefaultMutation(client);
  const { holder, take } = useWriteSlot<"copy" | "turn-off">();
  // An answer that comes after the dialog went away closes no later one.
  const drawn = useRef(false);
  useEffect(() => {
    drawn.current = true;
    return () => {
      drawn.current = false;
    };
  }, []);
  const close = (): void => {
    if (drawn.current) onOpenChange(false);
  };
  const current = layoutDefault.data?.layoutDefault ?? null;
  const notes = [leftOutChartsLine(tabs), emptyChartsLine(tabs)].filter(
    (line) => line !== null,
  );

  const send = async (): Promise<void> => {
    if (target === "new-tasks") {
      await writeDefault.mutateAsync({ action: "save", epicId });
      toast("Tasks you start from now on get this layout.");
      close();
      return;
    }
    if (picked === null) return;
    const answer = await copyLayout.mutateAsync({
      epicId,
      toEpicId: picked.epicId,
      operationId: crypto.randomUUID(),
    });
    const problem = copyProblem(answer);
    toast(problem ?? `Layout copied to ${picked.title}.`);
    if (problem === null) close();
  };
  // A failed call has said so itself; the dialog stays for another try.
  const run = (kind: "copy" | "turn-off", write: () => Promise<unknown>) => {
    const release = take(kind);
    if (release === null) return;
    void write()
      .catch(() => undefined)
      .finally(release);
  };
  const ready = target === "new-tasks" || picked !== null;
  return (
    <>
      {/* The buttons lie over the cards but outside the radio group, which
          takes back the focus that Shift+Tab moves out of anything in it. One
          comes first, or Shift+Tab could not leave the group for the end of
          the dialog. */}
      <div className="grid grid-cols-[minmax(0,1fr)_fit-content(45%)] items-center gap-2">
        <div className="z-1 col-start-2 row-start-1 flex min-w-0 justify-end pr-3">
          <DashboardTaskPicker
            epicId={epicId}
            picked={picked}
            disabled={holder !== null}
            onPick={(task) => {
              setPicked(task);
              setTarget("picked");
            }}
          />
        </div>
        <RadioGroup
          value={target}
          onValueChange={(value) =>
            setTarget(value === "new-tasks" ? "new-tasks" : "picked")
          }
          disabled={holder !== null}
          aria-label="Copy to"
          className="col-span-full row-span-2 row-start-1 grid-cols-subgrid grid-rows-subgrid"
        >
          <CopyOption
            value="picked"
            title="A task I pick"
            detail="Replaces its layout. You can undo it there."
            hasButton
          />
          <CopyOption
            value="new-tasks"
            title="Every task I start from now on"
            detail={newTasksDetail(current, layoutDefault.isError)}
            hasButton={current !== null}
          />
        </RadioGroup>
        {current === null ? null : (
          <div className="col-start-2 row-start-2 flex justify-end pr-3">
            <Button
              type="button"
              variant="outline"
              size="sm"
              aria-disabled={holder !== null || undefined}
              data-testid="dashboard-copy-turn-off"
              onClick={() =>
                run("turn-off", () =>
                  writeDefault.mutateAsync({ action: "clear", epicId }),
                )
              }
            >
              {holder === "turn-off" ? <Working /> : null}
              Turn off
            </Button>
          </div>
        )}
      </div>
      {notes.map((line) => (
        <p key={line} className="text-pretty text-ui-sm text-muted-foreground">
          {line}
        </p>
      ))}
      <DialogFooter>
        <Button
          type="button"
          variant="ghost"
          onClick={() => onOpenChange(false)}
        >
          Cancel
        </Button>
        <Button
          type="button"
          disabled={!ready}
          aria-disabled={holder !== null || undefined}
          className="aria-disabled:opacity-50"
          data-testid="dashboard-copy-confirm"
          onClick={() => run("copy", send)}
        >
          {holder === "copy" ? <Working /> : null}
          Copy layout
        </Button>
      </DialogFooter>
    </>
  );
}

function CopyOption(props: {
  readonly value: CopyTarget;
  readonly title: string;
  readonly detail: string;
  /** Whether a button lies over the card's end. */
  readonly hasButton: boolean;
}): ReactNode {
  const id = useId();
  return (
    <div className="col-span-full grid grid-cols-subgrid rounded-lg border border-border/60 has-data-[state=checked]:border-primary has-data-[state=checked]:bg-primary/5">
      <div
        className={cn(
          "flex min-w-0 items-center gap-3 p-3",
          !props.hasButton && "col-span-full",
        )}
      >
        <RadioGroupItem
          id={id}
          value={props.value}
          aria-describedby={`${id}-detail`}
        />
        <label
          htmlFor={id}
          className="min-w-0 flex-1 cursor-pointer text-ui-sm"
        >
          <span className="block font-medium text-foreground">
            {props.title}
          </span>
          <span
            id={`${id}-detail`}
            className="block text-pretty text-muted-foreground"
          >
            {props.detail}
          </span>
        </label>
      </div>
    </div>
  );
}

function Working(): ReactNode {
  return (
    <AgentSpinningDots
      variant="dots"
      className={undefined}
      testId={undefined}
      tone="muted"
    />
  );
}

function newTasksDetail(
  current: {
    readonly savedAt: number;
    readonly tabTitles: readonly string[];
  } | null,
  unread: boolean,
): string {
  if (current !== null) return layoutDefaultLine(current, getViewerTimeZone());
  return unread
    ? "Couldn't check whether this is already on."
    : "You can turn this off again from any task.";
}

/** Why nothing was copied; `null` when it was. */
function copyProblem(
  answer: HostFactoryDashboardCopyLayoutResponse,
): string | null {
  if (answer.refusal === "too_many_metrics")
    return "That task already has as many metrics as a task can have, so the layout wasn't copied.";
  return answer.outcome === "stale"
    ? "That task's dashboard was changing, so the layout wasn't copied. Try again."
    : null;
}
