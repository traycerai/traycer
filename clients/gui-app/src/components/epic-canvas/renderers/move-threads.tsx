import { useId, useState, type ReactNode } from "react";
import { MapPin, ChevronRight, CircleCheck, TriangleAlert } from "lucide-react";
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
  alreadyThere?: boolean | undefined;
}

const groups = [
  {
    title: "Moved",
    icon: CircleCheck,
    color: "text-success-foreground",
    statuses: ["moved"],
  },
  {
    title: "Already there",
    icon: MapPin,
    color: "text-muted-foreground",
    statuses: ["already-moved"],
  },
  {
    title: "Not moved",
    icon: MapPin,
    color: "text-muted-foreground",
    statuses: ["failed", "queued"],
  },
  {
    title: "Couldn’t be confirmed",
    icon: TriangleAlert,
    color: "text-warning-foreground",
    statuses: ["unconfirmed"],
  },
];

export function MoveProgress({
  rows,
  target,
  changes,
  restart,
  close,
}: {
  rows: readonly MoveProgressRow[];
  target: string;
  changes: ReactNode;
  restart: () => void;
  close: () => void;
}) {
  const active = rows.some(
    (row) => row.status === "moving" || row.status === "checking",
  );
  const moved = rows.filter(
    (row) => row.status === "moved" && !row.alreadyThere,
  ).length;
  const count = `${moved} of ${rows.length} chat${rows.length === 1 ? "" : "s"}`;
  const stopped = !active && rows.some((row) => row.status !== "moved");
  let description = `Destination · ${target}`;
  if (active) {
    description = count + " moved.";
    if (rows.some((row) => row.status === "queued"))
      description += " Closing now leaves waiting threads where they are.";
  } else if (stopped)
    description = `The move to ${target} stopped. Try again to review the remaining chats.`;
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <MoveDialogContent group>
        <DialogHeader>
          <DialogTitle className="wrap-anywhere">
            {active ? "Moving to " + target : "Moved " + count}
          </DialogTitle>
          <DialogDescription className="wrap-anywhere">
            {description}
          </DialogDescription>
        </DialogHeader>
        <div
          className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto *:shrink-0"
          aria-live="polite"
        >
          {active ? (
            <div className="divide-y rounded-lg border">
              {rows.map((row) => (
                <div
                  key={row.id}
                  className="flex items-center gap-2 px-3 py-3 wrap-anywhere"
                >
                  {row.status === "moved" && (
                    <CircleCheck className="size-4 text-success-foreground" />
                  )}
                  {row.status === "moving" && (
                    <AgentSpinningDots
                      variant="ring"
                      tone="inherit"
                      testId="move-progress"
                      className="size-4"
                    />
                  )}
                  <span className="min-w-0 flex-1 font-medium">
                    {row.title}
                  </span>
                  <span className="text-ui-sm text-muted-foreground">
                    {row.alreadyThere
                      ? "Already there"
                      : {
                          queued: "Waiting",
                          moving: "Moving",
                          checking: "Still checking",
                          moved: "Moved",
                          failed: "Not moved",
                          unconfirmed: "Unconfirmed",
                        }[row.status]}
                  </span>
                </div>
              ))}
            </div>
          ) : (
            groups.map(({ title, icon: Icon, color, statuses }) => {
              const chats = rows.filter((row) =>
                statuses.includes(
                  row.alreadyThere ? "already-moved" : row.status,
                ),
              );
              if (!chats.length) return null;
              return (
                <section key={title}>
                  <h3 className="mb-2 flex items-center gap-2 font-medium">
                    <Icon className={cn("size-4", color)} />
                    {title}
                  </h3>
                  <ul className="divide-y rounded-lg border">
                    {chats.map((row) => (
                      <li key={row.id} className="px-3 py-2 wrap-anywhere">
                        <span className="font-medium">{row.title}</span>
                        {row.reason ? (
                          <p className="mt-1 text-ui-sm text-muted-foreground">
                            {row.reason}
                          </p>
                        ) : null}
                      </li>
                    ))}
                  </ul>
                </section>
              );
            })
          )}
          {changes}
        </div>
        <DialogFooter>
          <Button variant={stopped ? "outline" : "default"} onClick={close}>
            Close
          </Button>
          {stopped ? <Button onClick={restart}>Try again</Button> : null}
        </DialogFooter>
      </MoveDialogContent>
    </Dialog>
  );
}
