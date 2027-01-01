import { useState, type ReactNode } from "react";
import {
  MapPin,
  ChevronRight,
  CircleCheck,
  CircleAlert,
  TriangleAlert,
} from "lucide-react";
import { Checkbox } from "@/components/ui/checkbox";
import { Button } from "@/components/ui/button";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog";
import { cn } from "@/lib/utils";
import { useAgentActivityCoverage } from "@/stores/agent-activity-store";

export interface ThreadChoice {
  id: string;
  title: string;
  hostId: string | null;
  computer: string;
  archived: boolean;
  working: boolean;
  service: string | null;
  reason: string | null;
}
function Activity({ row }: { row: ThreadChoice }) {
  const coverage = useAgentActivityCoverage(row.hostId);
  const idle = coverage === "covered" ? "Idle" : "Activity unknown";
  return (
    <span className="text-ui-xs text-muted-foreground">
      {row.working ? "Working" : idle}
    </span>
  );
}
function warning(row: ThreadChoice) {
  return (
    <span className="flex gap-1.5 text-ui-xs text-muted-foreground">
      <TriangleAlert className="mt-0.5 size-3.5 shrink-0" />
      New {row.service} messages get no answer while this thread and its bot are
      on different computers.
    </span>
  );
}
export function ThreadPicker({
  rows,
  selected,
  toggle,
  targetId,
  children,
}: {
  rows: readonly ThreadChoice[];
  selected: ReadonlySet<string>;
  toggle: (id: string) => void;
  targetId: string | null;
  children: ReactNode;
}) {
  const [expanded, expand] = useState(false);
  const archived = rows.filter((row) => row.archived);
  function warns(row: ThreadChoice) {
    return (
      targetId !== null &&
      row.hostId !== targetId &&
      !selected.has(row.id) &&
      row.service !== null
    );
  }
  function renderRow(row: ThreadChoice) {
    const checked = selected.has(row.id);
    const there = targetId !== null && row.hostId === targetId;
    return (
      <label
        key={row.id}
        className={cn(
          "block px-3 py-2 wrap-anywhere max-sm:py-1.5",
          there || row.reason
            ? "text-muted-foreground"
            : "cursor-pointer hover:bg-foreground/5",
          checked && "bg-foreground/5",
        )}
      >
        <span className="flex items-center gap-3">
          {there ? (
            <MapPin className="size-4 shrink-0" />
          ) : (
            <Checkbox
              disabled={!!row.reason}
              aria-label={row.title}
              checked={checked}
              onCheckedChange={() => toggle(row.id)}
            />
          )}
          <span className="grid min-w-0 flex-1 items-center gap-x-2 @min-[34rem]:grid-cols-[52%_1fr]">
            <span className="font-medium">{row.title}</span>
            <span className="text-muted-foreground max-sm:text-ui-xs">
              {row.computer}
            </span>
          </span>
          <span className="flex max-w-[32%] flex-col items-end text-right text-ui-xs">
            <Activity row={row} />
            {there ? "Already there" : row.reason}
          </span>
        </span>
        {warns(row) ? (
          <span className="mt-1 block pl-7">{warning(row)}</span>
        ) : null}
      </label>
    );
  }
  return (
    <>
      <div className="mt-2 font-medium max-sm:mt-1">Threads to move</div>
      <div className="min-w-0 divide-y rounded-lg border">
        {rows.filter((row) => !row.archived).map(renderRow)}
        {archived.length > 0 ? (
          <div>
            <button
              type="button"
              className="flex w-full items-center gap-2 px-3 py-2 text-muted-foreground hover:bg-foreground/5"
              aria-expanded={expanded}
              onClick={() => expand(!expanded)}
            >
              <ChevronRight className={cn("size-4", expanded && "rotate-90")} />
              {archived.length} archived
            </button>
            {expanded
              ? archived.map(renderRow)
              : archived.filter(warns).map((row) => (
                  <div className="px-3 pb-2 wrap-anywhere" key={row.id}>
                    {row.title}
                    {warning(row)}
                  </div>
                ))}
          </div>
        ) : null}
      </div>
      {children}
    </>
  );
}
export type MoveStatus = "queued" | "moving" | "moved" | "checking" | "failed";
export interface MoveProgressRow {
  id: string;
  title: string;
  status: MoveStatus;
  reason?: string | undefined;
}
export function MoveProgress({
  rows,
  target,
  changes,
  retry,
  close,
}: {
  rows: readonly MoveProgressRow[];
  target: string;
  changes: ReactNode;
  retry: (id: string) => void;
  close: () => void;
}) {
  const busy = rows.some((row) => row.status === "moving");
  const blocked = rows[0]?.status === "failed";
  const statuses = {
    queued: blocked ? "Not moved" : "Waiting",
    moving: "Moving",
    moved: "Moved",
    checking: "Still checking",
    failed: "Not moved",
  };
  let description = "Destination · " + target;
  if (blocked) description = "The bot couldn’t move. No threads moved.";
  if (rows[0]?.status === "checking")
    description =
      "Threads wait until the bot’s move is confirmed. Closing now leaves them where they are.";
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) close();
      }}
    >
      <DialogContent closeDisabled={busy}>
        <DialogHeader>
          <DialogTitle>{busy ? "Moving bot" : "Move bot"}</DialogTitle>
          <DialogDescription className="wrap-anywhere">
            {description}
          </DialogDescription>
        </DialogHeader>
        <div className="divide-y rounded-lg border" aria-live="polite">
          {rows.map((row) => (
            <div
              key={row.id}
              className="flex flex-wrap items-center gap-2 px-3 py-3 wrap-anywhere"
            >
              {row.status === "moved" && <CircleCheck className="size-4" />}
              {row.status === "failed" && (
                <CircleAlert className="size-4 text-destructive" />
              )}
              {row.status === "moving" && (
                <AgentSpinningDots
                  variant="ring"
                  tone="inherit"
                  testId="move-progress"
                  className="size-4"
                />
              )}
              <span className="min-w-0 flex-1 font-medium">{row.title}</span>
              <span className="text-ui-sm text-muted-foreground">
                {statuses[row.status]}
              </span>
              {row.status === "failed" ? (
                <Button
                  variant="outline"
                  size="sm"
                  disabled={busy}
                  onClick={() => retry(row.id)}
                >
                  Try again
                </Button>
              ) : null}
              {row.reason ? (
                <span className="w-full text-ui-sm text-muted-foreground">
                  {row.reason}
                </span>
              ) : null}
            </div>
          ))}
        </div>
        {changes}
        <DialogFooter>
          <Button disabled={busy} onClick={close}>
            Done
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
