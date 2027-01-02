import {
  Bot,
  Check,
  Folder,
  ListChecks,
  LockKeyhole,
  Plug,
  Zap,
} from "lucide-react";
import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import {
  type PreMoveBindingRow,
  type SetupBotRef,
} from "@/lib/task-move/task-move-dependencies";
import type { MoveFacts } from "@/lib/task-move/task-move-facts";
import { Names } from "./task-move-comparison";
import {
  CheckAgain,
  ReviewRow,
  WarningLine,
  type RecheckProps,
} from "./task-move-review-row";

export function SetupItem({
  icon,
  name,
  bots,
  children,
  detail,
}: {
  readonly icon: ReactNode;
  readonly name: string;
  readonly bots: readonly SetupBotRef[];
  readonly children: ReactNode;
  readonly detail?: ReactNode;
}): ReactNode {
  return (
    <li className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2">
      <div className="flex min-w-0 flex-1 items-center gap-2.5 [&>svg]:size-4 [&>svg]:shrink-0">
        {icon}
        <div className="min-w-0">
          <span className="font-medium">{name}</span>
          {detail ? (
            <div className="text-[0.8125rem] leading-4.5 text-muted-foreground">
              {detail}
            </div>
          ) : null}
          {bots.length > 0 && (
            <div
              data-slot="setup-bots"
              className="text-[0.8125rem] leading-4.5 text-muted-foreground @min-[31rem]:inline"
            >
              {" "}
              for{" "}
              <Names
                names={bots.map((b) =>
                  b.title.trim() && b.title !== b.chatId ? b.title : "This bot",
                )}
                count={`${String(bots.length)} bots`}
              />
            </div>
          )}
        </div>
      </div>
      <div className="text-[0.8125rem] leading-4.5 text-muted-foreground">
        {children}
      </div>
    </li>
  );
}

function bindingStatus(
  row: PreMoveBindingRow,
  connect: () => void,
  locked: boolean,
): ReactNode {
  if (row.outcome === "keeps_running")
    return (
      <span className="flex items-center gap-1 text-success-foreground">
        <Check aria-hidden className="size-3.5" />
        Connected
      </span>
    );
  if (row.showOpenConnectors)
    return (
      <span className="text-foreground">
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={locked}
          onClick={connect}
        >
          Connect now
        </Button>
      </span>
    );
  if (row.outcome === "may_pause") return "May pause";
  return "Will pause. Set up again in Bot Settings.";
}

function setupSummary(
  setup: MoveFacts["setup"],
  bindings: readonly PreMoveBindingRow[],
  hasMissingAccounts: boolean,
  unchecked: boolean,
): ReactNode {
  const summary = new Set(["Bot folders"]);
  if (hasMissingAccounts) summary.add("Model");
  for (const row of setup.mcpServers) summary.add(row.name);
  for (const row of bindings)
    if (row.outcome !== "keeps_running") summary.add(row.providerLabel);
  for (const row of setup.secrets) summary.add(row.key);
  const pause = setup.slackImpacts.find(
    (row) => row.canConnectToPrevent && row.outcome !== "keeps_running",
  );
  const checking = setup.checking ? "Checking setup…" : null;
  const note = unchecked ? "Couldn’t check the destination setup." : checking;
  return (
    <>
      {[...summary].join(", ")}
      {pause ? (
        <WarningLine>
          Slack may pause unless{" "}
          {pause.showOpenConnectors
            ? "you connect it first"
            : "it’s connected first"}
        </WarningLine>
      ) : null}
      {note ? <WarningLine>{note}</WarningLine> : null}
    </>
  );
}

export function ReviewSetup(
  props: RecheckProps & {
    readonly facts: MoveFacts;
    readonly open: boolean;
    readonly onOpenChange: (open: boolean) => void;
    readonly onOpenConnectors: () => void;
  },
): ReactNode {
  const { setup, missingAccounts } = props.facts;
  const bindings = [...setup.slackImpacts, ...setup.otherBindings];
  const model = missingAccounts ?? [];
  const slack = new Set(setup.slackImpacts);
  const unchecked = [...setup.mcpServers, ...setup.secrets].some(
    (row) => row.status === "unchecked",
  );
  return (
    <ReviewRow
      title="To set up"
      icon={<ListChecks aria-hidden className="text-warning-foreground" />}
      open={props.open}
      onOpenChange={props.onOpenChange}
      summary={setupSummary(setup, bindings, model.length > 0, unchecked)}
    >
      <ul className="divide-y rounded-lg border">
        <SetupItem icon={<Folder aria-hidden />} name="Bot folders" bots={[]}>
          Choose one for each bot
        </SetupItem>
        {model.length > 0 && (
          <SetupItem icon={<Bot aria-hidden />} name="Model" bots={model}>
            {model.length === 1
              ? "Asks on its next message"
              : "Ask on their next message"}
          </SetupItem>
        )}
        {setup.mcpServers.map((row) => (
          <SetupItem
            key={row.id}
            name={row.name}
            icon={<Plug aria-hidden />}
            bots={row.bots}
          >
            {row.status === "missing"
              ? "Off until connected"
              : "Couldn’t check"}
          </SetupItem>
        ))}
        {bindings.map((row) => (
          <SetupItem
            key={row.id}
            name={[row.providerLabel, row.scopeLabel].filter(Boolean).join(" ")}
            icon={slack.has(row) ? <Plug aria-hidden /> : <Zap aria-hidden />}
            bots={[row.bot]}
          >
            {bindingStatus(row, props.onOpenConnectors, props.locked)}
          </SetupItem>
        ))}
        {setup.secrets.map((row) => (
          <SetupItem
            key={row.id}
            name={row.key}
            icon={<LockKeyhole aria-hidden />}
            bots={row.bots}
          >
            {row.status === "missing" && "Missing until added"}
            {row.status === "check-on-host" &&
              `Check on ${row.targetHostLabel ?? "the computer"}`}
            {row.status === "unchecked" && "Couldn’t check"}
          </SetupItem>
        ))}
        {setup.alreadyConfigured.map((row) => (
          <SetupItem
            key={row.id}
            name={row.label}
            icon={<Check aria-hidden />}
            bots={row.bots}
          >
            {row.kind === "mcp" ? "Connected" : "Already configured"}
          </SetupItem>
        ))}
      </ul>
      {unchecked ? (
        <CheckAgain
          locked={props.locked}
          rechecking={props.rechecking}
          onCheckAgain={props.onCheckAgain}
        />
      ) : null}
      <p className="text-[0.8125rem] leading-4.5 text-muted-foreground">
        You can do this after the move. Bots ask for approval again.
      </p>
    </ReviewRow>
  );
}
