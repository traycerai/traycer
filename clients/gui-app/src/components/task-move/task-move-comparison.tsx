import { useLayoutEffect, useRef, type ReactNode } from "react";
import { TriangleAlert } from "lucide-react";
import {
  HOST_SANDBOX_STATES,
  hostSandboxStateWord,
} from "@traycer/protocol/host/host-status";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
} from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import {
  isTargetAsleepOrOffline,
  inMovePreview,
  type MoveFacts,
  type TargetComputer,
} from "@/lib/task-move/task-move-facts";
import { listWords } from "@/lib/task-move/task-move-overview";
import { cn } from "@/lib/utils";
import { MovePlace, type TaskMoveRoute } from "./task-move-frame";

type Side = MoveFacts["now"];
type Principal = NonNullable<Side["owners"]>[number];

export function Names({
  names,
  count,
}: {
  readonly names: readonly string[];
  readonly count: string;
}): ReactNode {
  if (names.length <= 2) return listWords(names);
  return (
    <details>
      <summary className="w-fit cursor-pointer list-none rounded-sm underline decoration-dotted underline-offset-3 focus-visible:outline-2 focus-visible:outline-ring">
        {count}
      </summary>
      <span>{listWords(names)}</span>
    </details>
  );
}

function principalLabel(
  person: Principal,
  first: boolean,
  readers: boolean,
  now: boolean,
): string {
  if (person.kind === "person") {
    if (person.viewer) return first ? "You" : "you";
    return person.name ?? (first ? "Someone" : "someone");
  }
  const name = person.name ?? "the team";
  if (!readers) return name;
  const role = now && person.sharedAsEditor ? " as Editor" : "";
  const size =
    person.memberCount === null || role
      ? ""
      : ` (${String(person.memberCount)})`;
  return `${first ? "Everyone" : "everyone"} in ${name}${size}${role}`;
}

function principalNames(
  rows: readonly Principal[],
  names: readonly string[],
): ReactNode {
  if (
    names.length === 3 &&
    rows.some((row) => row.kind === "person" && row.viewer)
  )
    return listWords(names);
  const noun = rows.some((row) => row.kind === "team")
    ? "people and teams"
    : "people";
  return <Names names={names} count={`${String(names.length)} ${noun}`} />;
}

export function Principals({
  side,
  field,
  now,
}: {
  readonly side: Side;
  readonly field: "owners" | "readers" | "canMove";
  readonly now: boolean;
}): ReactNode {
  const rows = field === "readers" ? side.readers : side.owners;
  if (!rows?.length) return "—";
  if (field === "canMove" && side.canMove === "team-admins") {
    const name = rows[0].name;
    return name
      ? `${name}${name.endsWith("s") ? "’" : "’s"} admins`
      : "Team admins";
  }
  if (!now && field === "readers" && side.canMove === "owners")
    return "Only you";
  const names = rows.map((row, i) =>
    principalLabel(row, i === 0, field === "readers", now),
  );
  return principalNames(rows, names);
}

function AccessChanges({ facts }: { readonly facts: MoveFacts }): ReactNode {
  const { losses, shareLinkStops, inBothTeams, lossTeam } = facts.access;
  const lost =
    losses?.map((loss, index) => {
      switch (loss.kind) {
        case "person":
          return loss.name ?? (index === 0 ? "One person" : "one person");
        case "team":
          return loss.name ?? (index === 0 ? "Another team" : "another team");
        case "organization":
          return index === 0 ? "Your organization" : "your organization";
        default:
          return index === 0 ? "Others" : "others";
      }
    }) ?? [];
  const both = inBothTeams ?? [];
  const origin = lossTeam ? ` in ${lossTeam}` : "";
  const noun = losses?.every((loss) => loss.kind === "person")
    ? "people" + origin
    : "people and groups";
  return (
    <div className="space-y-0.5 text-[0.8125rem] leading-4.5 font-normal empty:hidden">
      {both.length > 0 && (
        <div>
          In both teams ·{" "}
          {principalNames(
            both,
            both.map((member) => principalLabel(member, false, false, false)),
          )}
        </div>
      )}
      {lost.length > 0 && (
        <div className="mt-0.5 flex items-start gap-1.5 text-warning-foreground">
          <TriangleAlert aria-hidden className="mt-0.5 size-3.5 shrink-0" />
          {lost.length > 2 ? (
            <Names
              names={lost}
              count={`${String(lost.length)} ${noun} lose access`}
            />
          ) : (
            <span>
              {listWords(lost)}{" "}
              {lost.length === 1 && losses?.[0]?.kind !== "unknown"
                ? "loses"
                : "lose"}{" "}
              access
            </span>
          )}
        </div>
      )}
      {shareLinkStops ? (
        <div className="mt-0.5 flex items-start gap-1.5 text-warning-foreground">
          <TriangleAlert aria-hidden className="mt-0.5 size-3.5 shrink-0" />
          The share link stops working
        </div>
      ) : null}
    </div>
  );
}

function ComputerLabel({
  target,
}: {
  readonly target: TargetComputer;
}): ReactNode {
  const off = isTargetAsleepOrOffline(target);
  const state = HOST_SANDBOX_STATES.find((s) => s === target.sandboxState);
  const online = off ? "Offline" : "Online";
  const status = target.sandbox && state ? hostSandboxStateWord(state) : online;
  return (
    <span className="flex min-w-0 flex-1 items-center gap-2">
      <span
        aria-hidden
        className={cn(
          "size-2 shrink-0 rounded-full",
          off ? "border border-muted-foreground" : "bg-success",
        )}
      />
      <span className="truncate">{target.label}</span>
      <span className="ml-auto text-ui-xs text-muted-foreground">{status}</span>
    </span>
  );
}

interface ComputerProps {
  readonly facts: MoveFacts;
  readonly noteId: string;
  readonly error: string | null;
  readonly locked: boolean;
  readonly onPickTarget: (hostId: string) => void;
}

function Computer({
  facts,
  noteId,
  error,
  locked,
  onPickTarget,
}: ComputerProps): ReactNode {
  const { target, credits } = facts;
  const field = useRef<HTMLDivElement>(null);
  const previous = useRef(target?.hostId);
  useLayoutEffect(() => {
    if (previous.current !== target?.hostId) {
      previous.current = target?.hostId;
      field.current?.scrollIntoView({ block: "nearest" });
    }
  }, [target?.hostId]);
  if (!target) return "—";
  const waits = isTargetAsleepOrOffline(target);
  const other = facts.after.computers.filter((c) => c.hostId !== target.hostId);
  return (
    <div ref={field} className="-my-1 scroll-my-2">
      <Select
        disabled={locked}
        value={target.hostId}
        onValueChange={onPickTarget}
      >
        <SelectTrigger
          className="w-full"
          aria-label="Computer"
          data-testid="task-move-computer-select"
          aria-invalid={error !== null}
          aria-describedby={noteId}
        >
          <ComputerLabel target={target} />
        </SelectTrigger>
        <SelectContent>
          {facts.targetOptions.map((option) => (
            <SelectItem key={option.hostId} value={option.hostId}>
              <ComputerLabel target={option} />
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <div
        id={noteId}
        className="mt-1.5 space-y-1 pb-1 text-[0.8125rem] leading-4.5 font-normal text-muted-foreground empty:hidden"
      >
        {error ? (
          <p role="alert" className="font-medium text-destructive">
            {error}
          </p>
        ) : (
          <>
            {waits ? (
              <p className="text-warning-foreground">
                Bots wait until it’s on. The task can’t move again before that.
                {target.sandbox
                  ? " Moving won’t wake it. The first message to a bot does."
                  : null}
              </p>
            ) : null}
            {credits ? (
              <p>
                Uses {credits === "personal" ? "your" : "team"} credits while
                awake.
              </p>
            ) : null}
          </>
        )}
        {other.length > 0 && (
          <p>
            Also on {listWords(other.map((c) => c.label ?? "another computer"))}
          </p>
        )}
      </div>
    </div>
  );
}

const rows = [
  ["owners", "Owns and pays", "w-[30%]", "w-[45%]"],
  ["readers", "Can open it", "w-[55%]", "w-[70%]"],
  ["canMove", "Can move it", "w-[30%]", "w-[60%]"],
  ["computers", "Bots run on", "w-1/2", "w-4/5"],
] as const;

export function MoveComparison(
  props: Omit<ComputerProps, "facts"> & {
    readonly facts: MoveFacts | null;
    readonly route: TaskMoveRoute;
  },
): ReactNode {
  const { facts, route } = props;
  const none = facts?.selection?.count === 0;
  const computer =
    facts && !none && (facts.trees.some(inMovePreview) || props.error);
  const hosts =
    facts?.now.computers.map((c) => c.label ?? "Another computer") ?? [];
  const currentHosts = (
    <>
      <span className="@min-[31rem]:hidden">Now </span>
      <Names names={hosts} count={`${String(hosts.length)} computers`} />
    </>
  );
  let destination: ReactNode = "No bots move";
  if (!none)
    destination =
      facts && computer ? (
        <Computer {...props} facts={facts} />
      ) : (
        listWords(
          facts?.after.computers.map((c) => c.label ?? "Another computer") ??
            [],
        )
      );
  return (
    <table
      aria-label="What changes"
      aria-hidden={!facts}
      className="grid grid-cols-2 overflow-clip rounded-[0.625rem] border text-left text-sm leading-5 @min-[31rem]:grid-cols-[8.25rem_minmax(0,1fr)_minmax(0,1.25fr)]"
    >
      <thead className="contents">
        <tr className="contents">
          <th scope="col" className="bg-foreground/3 @max-[31rem]:sr-only">
            <span className="sr-only">What</span>
          </th>
          {(["Now", "After"] as const).map((label) => (
            <th
              key={label}
              scope="col"
              className={cn(
                "flex min-w-0 items-center gap-2 overflow-hidden px-3.5 py-2.5 font-semibold whitespace-nowrap [&>span]:text-muted-foreground",
                label === "Now"
                  ? "bg-foreground/3"
                  : "@max-[31rem]:bg-foreground/3 @min-[31rem]:border-l",
              )}
            >
              {label}{" "}
              <MovePlace place={label === "Now" ? route.from : route.to} />
            </th>
          ))}
        </tr>
      </thead>
      <tbody className="contents">
        {rows.map(([field, label, before, after]) => {
          const computers = field === "computers";
          if (
            computers &&
            facts &&
            !none &&
            !computer &&
            !facts.after.computers.length
          )
            return null;
          const now =
            facts && !computers ? (
              <Principals side={facts.now} field={field} now />
            ) : (
              currentHosts
            );
          const afterValue =
            facts && !computers ? (
              <Principals side={facts.after} field={field} now={false} />
            ) : (
              destination
            );
          return (
            <tr key={field} className="contents">
              <th
                scope="row"
                className="col-span-2 border-t px-3.5 pt-2.25 font-normal text-muted-foreground @max-[31rem]:text-[0.8125rem] @min-[31rem]:col-span-1 @min-[31rem]:bg-foreground/3 @min-[31rem]:py-2.25"
              >
                {label}
              </th>
              <td
                className={cn(
                  "min-w-0 px-3.5 pt-1 pb-2.25 text-muted-foreground @min-[31rem]:border-t @min-[31rem]:bg-foreground/3 @min-[31rem]:pt-2.25",
                  computers && "@max-[31rem]:col-span-2",
                )}
              >
                {facts ? (
                  now
                ) : (
                  <Skeleton className={cn("my-1.25 h-2.5", before)} />
                )}
              </td>
              <td
                className={cn(
                  "min-w-0 px-3.5 pt-1 pb-2.25 font-medium @min-[31rem]:border-t @min-[31rem]:border-l @min-[31rem]:pt-2.25",
                  computers && "@max-[31rem]:col-span-2",
                )}
              >
                {facts ? (
                  afterValue
                ) : (
                  <Skeleton className={cn("my-1.25 h-2.5", after)} />
                )}
                {field === "readers" && facts ? (
                  <AccessChanges facts={facts} />
                ) : null}
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}
