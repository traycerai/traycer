import type {
  ConnectorBotKey,
  ConnectorStandingRow,
} from "@traycer/protocol/environment/connector-bot-settings";
import { FailedLine } from "@/components/task-bots/bot-triggers/read-lines";
import { TriggerServiceMark } from "@/components/task-bots/bot-triggers/trigger-service-mark";
import { createWindowKept } from "@/components/task-bots/window-kept";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import {
  standingKey,
  useBotStanding,
} from "@/hooks/bot-triggers/use-bot-standing";
import { useCollaboratorDisplayName } from "@/hooks/epics/use-collaborator-display-name";

interface DrawnRow {
  readonly row: ConnectorStandingRow;
  /** Whether the bot may still do it without asking. */
  readonly allowed: boolean;
  /** Whether "Ask again" was pressed on it here. */
  readonly ended: boolean;
}

const useKeptEnded = createWindowKept<readonly DrawnRow[]>([]);
const useKeptFailed = createWindowKept<ReadonlyMap<string, boolean>>(new Map());

/**
 * What a bot may do without asking. A press works at once. A row ended here
 * stays in its place, with Undo, for as long as the list is open.
 */
export function StandingList(props: {
  readonly bot: ConnectorBotKey;
  readonly disabled: boolean;
}) {
  const standing = useBotStanding(props.bot);
  const [kept, setKept] = useKeptEnded();
  // What the last failed press on a row wanted: whether the bot may do it.
  const [failed, setFailed] = useKeptFailed();
  if (standing.status === "loading" || standing.status === "unsupported")
    return null;
  const drawn = drawnRows(standing.rows, kept);
  if (standing.status === "ready" && drawn.length === 0) return null;
  const press = ({ row, allowed }: DrawnRow): void => {
    const key = standingKey(row);
    const wanted = !allowed;
    if (allowed)
      setKept(() =>
        drawn.map((item) =>
          standingKey(item.row) === key ? { ...item, ended: true } : item,
        ),
      );
    setFailed((current) => {
      const next = new Map(current);
      next.delete(key);
      return next;
    });
    const sent = wanted ? standing.allow(row) : standing.askAgain(row);
    void sent.catch(() =>
      setFailed((current) => new Map(current).set(key, wanted)),
    );
  };
  return (
    <section aria-label="Without asking" className="flex flex-col gap-3">
      <h2 className="text-ui-sm font-medium text-foreground">Without asking</h2>
      {standing.status === "failed" ? (
        <LoadFailed retry={standing.retry} />
      ) : (
        <ul className="flex min-w-0 flex-col divide-y divide-border/60 rounded-lg border border-border/60">
          {drawn.map((item) => (
            <StandingRow
              key={standingKey(item.row)}
              item={item}
              taskId={props.bot.taskId}
              pending={standing.pending(item.row)}
              failed={failed.get(standingKey(item.row)) === !item.allowed}
              disabled={props.disabled}
              onPress={() => press(item)}
            />
          ))}
        </ul>
      )}
    </section>
  );
}

function StandingRow(props: {
  readonly item: DrawnRow;
  readonly taskId: string;
  readonly pending: boolean;
  readonly failed: boolean;
  readonly disabled: boolean;
  readonly onPress: () => void;
}) {
  const { allowed, row } = props.item;
  const allowedBy = useCollaboratorDisplayName(props.taskId, row.allowedBy);
  const action = allowed ? "Ask again" : "Undo";
  return (
    <li className="flex min-w-0 items-center gap-3 p-3">
      <TriggerServiceMark provider={row.provider} />
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="text-ui-sm font-medium wrap-anywhere">
          {row.label}
        </span>
        <span
          role="status"
          className="text-ui-xs wrap-anywhere text-muted-foreground"
        >
          {allowed ? allowedLine(allowedBy) : "Asks first"}
        </span>
        {props.failed ? (
          <FailedLine text="Couldn't save" className={undefined} />
        ) : null}
      </div>
      <Button
        type="button"
        size="sm"
        variant="outline"
        className="shrink-0 pointer-coarse:min-h-11"
        aria-label={`${action}: ${row.label}`}
        aria-busy={props.pending}
        disabled={props.disabled}
        onClick={props.onPress}
      >
        {action}
        {props.pending ? (
          <AgentSpinningDots
            className="ml-1"
            testId={undefined}
            variant={undefined}
          />
        ) : null}
      </Button>
    </li>
  );
}

function LoadFailed(props: { readonly retry: (() => void) | null }) {
  return (
    <div className="flex flex-col items-start gap-1">
      <FailedLine text="Couldn't load" className={undefined} />
      {props.retry === null ? null : (
        <Button
          type="button"
          variant="link"
          size="inline"
          className="pointer-coarse:min-h-11"
          onClick={props.retry}
        >
          Try again
        </Button>
      )}
    </div>
  );
}

function allowedLine(allowedBy: string | null): string {
  return allowedBy === null ? "Always" : `Always · ${allowedBy}`;
}

/** The rows as they were drawn, then the ones the server lists since. */
function drawnRows(
  rows: readonly ConnectorStandingRow[],
  kept: readonly DrawnRow[],
): readonly DrawnRow[] {
  const drawnBefore = new Set(kept.map(({ row }) => standingKey(row)));
  return [
    ...kept.flatMap((item): readonly DrawnRow[] => {
      const key = standingKey(item.row);
      const live = rows.find((row) => standingKey(row) === key);
      if (live !== undefined) return [{ ...item, row: live, allowed: true }];
      return item.ended ? [{ ...item, allowed: false }] : [];
    }),
    ...rows
      .filter((row) => !drawnBefore.has(standingKey(row)))
      .map((row) => ({ row, allowed: true, ended: false })),
  ];
}
