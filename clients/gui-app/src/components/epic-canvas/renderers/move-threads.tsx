import { useId, useState, type ReactNode } from "react";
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
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog";
import { MoveDialogContent } from "./move-dialog";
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
  if (coverage !== "covered") return null;
  if (row.working)
    return (
      <span className="flex items-center gap-1.5 text-info-foreground">
        <AgentSpinningDots
          variant="ring"
          tone="inherit"
          className="size-3"
          testId="thread-working"
        />
        Working
      </span>
    );
  return "Idle";
}

export function SeparationWarning({ service }: { service: string | null }) {
  if (!service) return null;
  return (
    <span className="flex gap-1.5 text-ui-xs text-warning-foreground">
      <TriangleAlert className="mt-0.5 size-3.5 shrink-0" />
      New {service} messages get no answer while this thread and its bot are on
      different computers.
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
  const prefix = useId();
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
    const details = prefix + "-" + encodeURIComponent(row.id);
    const warn = warns(row);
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
        <span className="grid grid-cols-[1rem_minmax(0,1fr)_minmax(0,30%)] items-center gap-x-3 @min-[34rem]:grid-cols-[1rem_minmax(0,5fr)_minmax(0,4fr)_minmax(0,2fr)]">
          {there ? (
            <MapPin className="size-4 shrink-0" />
          ) : (
            <Checkbox
              disabled={!!row.reason}
              aria-label={row.title}
              aria-describedby={
                details +
                "-computer " +
                details +
                "-status" +
                (warn ? " " + details + "-warning" : "")
              }
              checked={checked}
              onCheckedChange={() => toggle(row.id)}
            />
          )}
          <span className="grid min-w-0 @min-[34rem]:contents">
            <span className="font-medium">{row.title}</span>
            <span
              id={details + "-computer"}
              className="text-muted-foreground max-sm:text-ui-xs"
            >
              {row.computer}
            </span>
          </span>
          <span
            id={details + "-status"}
            className="flex min-w-0 flex-col items-end text-right text-ui-xs text-muted-foreground"
          >
            {there ? null : <Activity row={row} />}
            {there ? "Already there" : row.reason}
          </span>
        </span>
        {warn ? (
          <span id={details + "-warning"} className="mt-1 block pl-7">
            <SeparationWarning service={row.service} />
          </span>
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
                    <SeparationWarning service={row.service} />
                  </div>
                ))}
          </div>
        ) : null}
      </div>
      {children}
    </>
  );
}
export type MoveStatus =
  | "queued"
  | "moving"
  | "moved"
  | "checking"
  | "failed"
  | "unconfirmed";
export interface MoveProgressRow {
  id: string;
  title: string;
  status: MoveStatus;
  reason?: string | undefined;
  sourceName?: string | undefined;
}

function progressSummary(
  rows: readonly MoveProgressRow[],
  target: string,
  busy: boolean,
) {
  const total = rows.length;
  const moved = rows.filter((row) => row.status === "moved").length;
  const failed = rows.filter((row) => row.status === "failed").length;
  const checking = rows.some((row) => row.status === "checking");
  const progress = `${moved} of ${total} chats moved.`;
  if (busy || checking) {
    let description = total === 1 ? "Moving the bot." : progress;
    if (checking && total === 1) description = "Checking the bot’s move.";
    if (checking && rows.some((row) => row.status === "queued"))
      description += " Closing now leaves waiting threads where they are.";
    return { title: `Moving to ${target}`, description };
  }
  if (rows.some((row) => row.status === "unconfirmed"))
    return {
      title:
        total === 1
          ? "Bot move unconfirmed"
          : `Moved ${moved} of ${total} chats`,
      description: `Couldn’t confirm every move to ${target}.`,
    };
  if (total === 1) {
    if (failed)
      return {
        title: "Couldn’t move the bot",
        description: `The bot couldn’t move to ${target}.`,
      };
    return {
      title: "Moved the bot",
      description: `The bot is now on ${target}.`,
    };
  }
  const title = `Moved ${moved} of ${total} chats`;
  if (rows[0]?.status === "failed")
    return {
      title,
      description: `The bot couldn’t move to ${target}. No threads moved.`,
    };
  if (failed === 0)
    return { title, description: `All ${total} chats are now on ${target}.` };
  const threads = failed === 1 ? "One thread" : `${failed} threads`;
  return { title, description: `${threads} couldn’t move to ${target}.` };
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
  const prefix = useId();
  const checking = rows.some((row) => row.status === "checking");
  const blocked =
    rows[0]?.status === "failed" || rows[0]?.status === "unconfirmed";
  const statuses = {
    queued: blocked ? "Not moved" : "Waiting",
    moving: "Moving",
    moved: "Moved",
    checking: "Still checking",
    failed: "Not moved",
    unconfirmed: "Unconfirmed",
  };
  const { title, description } = progressSummary(rows, target, busy);
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) close();
      }}
    >
      <MoveDialogContent group closeDisabled={busy}>
        <DialogHeader>
          <DialogTitle className="wrap-anywhere">{title}</DialogTitle>
          <DialogDescription className="wrap-anywhere">
            {description}
          </DialogDescription>
        </DialogHeader>
        <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto *:shrink-0">
          <div className="divide-y rounded-lg border" aria-live="polite">
            {rows.map((row, index) => (
              <div
                key={row.id}
                className="flex flex-wrap items-center gap-2 px-3 py-3 wrap-anywhere"
              >
                {row.status === "moved" && (
                  <CircleCheck className="size-4 text-success-foreground" />
                )}
                {(row.status === "failed" || row.status === "unconfirmed") && (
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
                <span
                  className={cn(
                    "text-ui-sm text-muted-foreground",
                    row.status === "moved" && "text-success-foreground",
                  )}
                >
                  {statuses[row.status]}
                </span>
                {row.status === "failed" || row.status === "unconfirmed" ? (
                  <Button
                    variant="outline"
                    size="sm"
                    aria-label={"Try again for " + row.title}
                    aria-describedby={prefix + index}
                    disabled={busy || checking}
                    onClick={() => retry(row.id)}
                  >
                    Try again
                  </Button>
                ) : null}
                {row.reason ? (
                  <span
                    id={prefix + index}
                    className="w-full text-ui-sm text-muted-foreground"
                  >
                    {row.sourceName ? (
                      <span className="sr-only">{row.sourceName}. </span>
                    ) : null}
                    {row.reason}
                  </span>
                ) : null}
              </div>
            ))}
          </div>
          {changes}
        </div>
        <DialogFooter>
          <Button disabled={busy} onClick={close}>
            {checking ? "Close" : "Done"}
          </Button>
        </DialogFooter>
      </MoveDialogContent>
    </Dialog>
  );
}
