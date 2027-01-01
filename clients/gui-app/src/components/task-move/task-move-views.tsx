import { useId, useState, type ReactNode } from "react";
import {
  ChevronDown,
  ChevronRight,
  GitBranch,
  Info,
  Laptop,
  LockKeyhole,
  Plug,
  Server,
} from "lucide-react";
import { ConnectorMarkBox } from "@/components/settings/environment/connector-mark";
import { BotMascot } from "@/components/task-bots/bot-mascot";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { DialogDescription } from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  formatRelativeTimestamp,
  useSampledNowWhen,
} from "@/lib/relative-time";
import {
  formatBotAttribution,
  type PreMoveBindingRow,
  type PreMoveSecretRow,
  type SetupBotRef,
  type TaskMoveSetupModel,
} from "@/lib/task-move/task-move-dependencies";
import {
  teamPlace,
  type MoveOverview,
  type OfflineChoiceItem,
  type TargetOption,
} from "@/lib/task-move/task-move-overview";
import { requestTimeLeftLabel } from "@/lib/task-move/task-move-progress";

import { cn } from "@/lib/utils";

import {
  MovePlace,
  MoveRoute,
  MoveStrip,
  TaskMoveFrame,
  type TaskMoveRoute,
} from "./task-move-frame";

export type TaskMoveReviewMode =
  | {
      readonly kind: "direct";
      readonly teamName: string;
      readonly source: TaskMoveRoute["from"];
    }
  | {
      readonly kind: "accept";
      readonly selfRequest: boolean;
      readonly fromTeamName: string | null | undefined;
      readonly askedBy: string | null;
      readonly expiresAt: number | null;
      readonly retryPersonal: (() => void) | null;
      readonly declining: boolean;
      readonly onDecline: () => void;
    };

interface TaskMoveOverviewActions {
  readonly onPickTarget: (hostId: string) => void;
  readonly onOfflineAnswer: (chatId: string, answer: "sync" | "leave") => void;
  readonly onTogglePrivate: (chatId: string) => void;
  readonly onCheckAgain: () => void;
  readonly onOpenDetails: () => void;
  readonly onCancel: () => void;
  readonly onStart: () => void;
}

interface TaskMoveOverviewProps {
  readonly taskTitle: string;
  readonly mode: TaskMoveReviewMode;
  /** `null` while initial computers/facts/preview are loading. */
  readonly overview: MoveOverview | null;
  readonly rechecking: boolean;
  readonly starting: boolean;
  readonly actions: TaskMoveOverviewActions;
}

export function TaskMoveOverviewView(props: TaskMoveOverviewProps): ReactNode {
  const { overview, actions, mode } = props;
  const now = useSampledNowWhen(
    mode.kind === "accept" && mode.expiresAt !== null,
  );
  const busy = props.starting || (mode.kind === "accept" && mode.declining);
  const route = reviewRoute(mode);
  const retry = mode.kind === "accept" ? mode.retryPersonal : null;
  const checking = overview === null && retry === null;
  const note =
    mode.kind === "accept"
      ? choicesLeftWords(overview)
      : directFooterNote(overview);
  return (
    <TaskMoveFrame
      title={`Move “${props.taskTitle}”`}
      subtitle={<MoveRoute {...route} />}
      bodyTestId="task-move-overview"
      strip={
        <MoveStrip testId="task-move-choices-left">
          {checking ? (
            <span
              className="flex items-center gap-2"
              data-testid="task-move-checking"
            >
              <Info aria-hidden className="size-3.75 shrink-0" />
              Checking what would change…
            </span>
          ) : (
            note
          )}
        </MoveStrip>
      }
      footer={
        <ReviewActions
          mode={mode}
          overview={overview}
          busy={busy || props.rechecking}
          starting={props.starting}
          actions={actions}
        />
      }
    >
      <DialogDescription className={checking ? "sr-only" : undefined}>
        {reviewDescription(mode, now)}
      </DialogDescription>
      {overview !== null ? (
        <OverviewBody
          overview={overview}
          mode={mode}
          rechecking={props.rechecking}
          actions={actions}
        />
      ) : null}
      {retry !== null ? (
        <div className="flex items-center justify-between gap-3">
          <p role="alert">Couldn’t load your personal computers.</p>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={busy}
            onClick={retry}
          >
            Try again
          </Button>
        </div>
      ) : null}
      {checking ? <PendingOverview {...route} /> : null}
    </TaskMoveFrame>
  );
}

export function DeclineMove({
  mode,
  busy,
  hasNextAction,
}: {
  readonly hasNextAction: boolean;
  readonly mode: Extract<TaskMoveReviewMode, { kind: "accept" }>;
  readonly busy: boolean;
}): ReactNode {
  return (
    <Button
      type="button"
      variant={mode.selfRequest && !hasNextAction ? "secondary" : "ghost"}
      disabled={busy}
      onClick={mode.onDecline}
      data-testid="task-move-decline"
    >
      {mode.declining ? (
        <AgentSpinningDots
          className={undefined}
          testId={undefined}
          variant={undefined}
        />
      ) : null}
      {mode.selfRequest ? "Cancel" : "Decline"}
    </Button>
  );
}

function ReviewActions(
  props: Pick<
    TaskMoveOverviewProps,
    "mode" | "overview" | "starting" | "actions"
  > & { readonly busy: boolean },
): ReactNode {
  const { mode, overview, busy, actions } = props;
  return (
    <>
      {mode.kind === "accept" ? (
        <DeclineMove mode={mode} busy={busy} hasNextAction />
      ) : (
        <Button
          type="button"
          variant="ghost"
          disabled={busy}
          onClick={actions.onCancel}
        >
          Cancel
        </Button>
      )}
      {overview === null && mode.kind === "direct" ? null : (
        <Button
          type="button"
          disabled={overview === null || overview.plan === null || busy}
          className={mode.kind === "direct" ? "min-w-0" : undefined}
          aria-busy={props.starting}
          onClick={actions.onStart}
          data-testid="task-move-start"
        >
          {props.starting ? (
            <AgentSpinningDots
              className={undefined}
              testId={undefined}
              variant={undefined}
            />
          ) : null}
          {mode.kind === "accept" ? (
            <span>Accept and move</span>
          ) : (
            <span className="inline-flex min-w-0 whitespace-pre">
              {"Move to "}
              <span className="truncate">{mode.teamName}</span>
            </span>
          )}
        </Button>
      )}
    </>
  );
}

export function TaskMoveReviewRoute({
  mode,
}: {
  readonly mode: TaskMoveReviewMode;
}): ReactNode {
  return <MoveRoute {...reviewRoute(mode)} />;
}
function reviewRoute(mode: TaskMoveReviewMode): TaskMoveRoute {
  const personal = { kind: "personal", name: "Personal" } as const;
  if (mode.kind === "accept") {
    return {
      from: teamPlace(mode.fromTeamName),
      to: personal,
    };
  }
  return {
    from: mode.source,
    to: { kind: "team", name: mode.teamName },
  };
}

function reviewDescription(mode: TaskMoveReviewMode, now: number): string {
  if (mode.kind === "accept") {
    const team = mode.fromTeamName ?? "the team";
    const meta = [
      mode.askedBy === null ? null : `Asked by ${mode.askedBy}`,
      requestTimeLeftLabel(mode.expiresAt, now),
    ]
      .filter((part): part is string => part !== null)
      .join(" · ");
    const ownership = `You’ll own and pay for this task. All team chats in the task move with it, and ${team} loses access.`;
    return meta.length > 0 ? `${meta}. ${ownership}` : ownership;
  }
  const folderWhere =
    mode.source?.kind === "personal" ? "your computer" : "their computers";
  return `${mode.teamName} will own and pay for this task. Local folders stay on ${folderWhere}.`;
}

const pendingRows = [
  ["Owns and pays", "w-[30%]", "w-[45%]"],
  ["Can open it", "w-[55%]", "w-[70%]"],
  ["Can move it", "w-[30%]", "w-[60%]"],
  ["Bots run on", "w-1/2", "w-4/5"],
] as const;

function PendingOverview(route: TaskMoveRoute): ReactNode {
  return (
    <div aria-hidden className="flex flex-col gap-3">
      <div className="grid grid-cols-2 overflow-clip rounded-[0.625rem] border @min-[31rem]:grid-cols-[8.25rem_minmax(0,1fr)_minmax(0,1.25fr)]">
        <div className="hidden bg-foreground/3 @min-[31rem]:block" />
        {(["Now", "After"] as const).map((label) => (
          <div
            key={label}
            className={cn(
              "flex min-w-0 items-center gap-2 px-3.5 py-2.5 font-semibold whitespace-nowrap [&>span]:text-muted-foreground",
              label === "Now"
                ? "bg-foreground/3"
                : "@max-[31rem]:bg-foreground/3 @min-[31rem]:border-l",
            )}
          >
            {label}{" "}
            <MovePlace place={label === "Now" ? route.from : route.to} />
          </div>
        ))}
        {pendingRows.map(([label, before, after]) => (
          <div key={label} className="contents">
            <div className="col-span-2 border-t px-3.5 pt-2.25 text-muted-foreground @max-[31rem]:text-[0.8125rem] @min-[31rem]:col-span-1 @min-[31rem]:bg-foreground/3 @min-[31rem]:py-2.25">
              {label}
            </div>
            <div className="px-3.5 pt-1 pb-2.25 @min-[31rem]:border-t @min-[31rem]:bg-foreground/3 @min-[31rem]:pt-2.25">
              <Skeleton className={cn("my-1.25 h-2.5", before)} />
            </div>
            <div className="px-3.5 pt-1 pb-2.25 @min-[31rem]:border-t @min-[31rem]:border-l @min-[31rem]:pt-2.25">
              <Skeleton className={cn("my-1.25 h-2.5", after)} />
            </div>
          </div>
        ))}
      </div>
      <div className="divide-y rounded-[0.625rem] border">
        {["w-[62%]", "w-[48%]", "w-[54%]"].map((width) => (
          <div key={width} className="px-3.5 py-3">
            <Skeleton className={cn("my-1.25 h-2.5", width)} />
          </div>
        ))}
      </div>
    </div>
  );
}

function choicesLeftWords(overview: MoveOverview | null): string | null {
  if (overview === null || overview.choicesLeft === 0) return null;
  return overview.choicesLeft === 1
    ? "1 choice left"
    : `${String(overview.choicesLeft)} choices left`;
}

function directFooterNote(overview: MoveOverview | null): string | null {
  if (overview === null) return null;
  const choices = choicesLeftWords(overview);
  if (choices !== null) return choices;
  if (overview.setup.hasGaps) {
    return "Configure missing items anytime after moving.";
  }
  return null;
}

function ComputerSelectRow(props: {
  readonly overview: MoveOverview;
  readonly onPickTarget: (hostId: string) => void;
}): ReactNode {
  const { overview } = props;
  const errorId = useId();
  const selectedOption =
    overview.target === null
      ? null
      : (overview.targetOptions.find(
          (option) => option.hostId === overview.target?.hostId,
        ) ?? null);
  return (
    <OverviewRow label="Computer" action={null}>
      <Select
        value={overview.target?.hostId ?? ""}
        disabled={overview.targetOptions.length === 0}
        onValueChange={props.onPickTarget}
      >
        <SelectTrigger
          className="w-full"
          aria-label="Computer"
          aria-invalid={overview.computerError !== null}
          aria-describedby={
            overview.computerError !== null ? errorId : undefined
          }
          data-testid="task-move-computer-select"
        >
          {selectedOption === null ? (
            <SelectValue placeholder={overview.noTargetLabel} />
          ) : (
            <span className="flex min-w-0 items-center gap-1.5">
              <HostStatusDot kind={selectedOption.dotKind} />
              <HostKindIcon sandbox={selectedOption.sandbox} />
              <span className="truncate">{selectedOption.label}</span>
              <span className="shrink-0 text-ui-xs text-muted-foreground">
                · {selectedOption.statusLabel}
              </span>
            </span>
          )}
        </SelectTrigger>
        <SelectContent>
          {overview.targetOptions.map((option) => (
            <SelectItem key={option.hostId} value={option.hostId}>
              <span className="flex min-w-0 items-center gap-1.5">
                <HostStatusDot kind={option.dotKind} />
                <HostKindIcon sandbox={option.sandbox} />
                <span className="truncate">{option.label}</span>
                <span className="shrink-0 text-ui-xs text-muted-foreground">
                  · {option.statusLabel}
                </span>
              </span>
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {overview.computerError !== null ? (
        <p id={errorId} role="alert" className="mt-1 text-destructive">
          {overview.computerError}
        </p>
      ) : null}
      {overview.computerError === null && overview.computerSub !== null ? (
        <Sub className="mt-1">{overview.computerSub}</Sub>
      ) : null}
    </OverviewRow>
  );
}

function LocalGitRow(props: {
  readonly localGit: NonNullable<MoveOverview["localGit"]>;
  readonly rechecking: boolean;
  readonly onCheckAgain: () => void;
}): ReactNode {
  return (
    <OverviewRow
      label="Local Git"
      action={
        <Button
          type="button"
          variant="muted"
          size="xs"
          aria-busy={props.rechecking}
          onClick={props.onCheckAgain}
          data-testid="task-move-check-again"
        >
          {props.rechecking ? (
            <AgentSpinningDots
              className={undefined}
              testId={undefined}
              variant={undefined}
              tone="muted"
            />
          ) : null}
          Check again
        </Button>
      }
    >
      <div className="flex flex-col gap-1" data-testid="task-move-git">
        {props.localGit.dirtyWorkspaces.map((workspace) => (
          <p key={workspace.key} className="flex items-center gap-1.5">
            <GitBranch
              className="size-3.5 shrink-0 text-warning-foreground"
              aria-hidden
            />
            <span className="min-w-0 truncate">
              <span className="font-medium">{workspace.name}</span> ·{" "}
              {workspace.detailLine}
            </span>
          </p>
        ))}
        <Sub>{props.localGit.subLine}</Sub>
      </div>
    </OverviewRow>
  );
}

function PrivateSectionRows(props: {
  readonly section: NonNullable<MoveOverview["privateSection"]>;
  readonly onTogglePrivate: (chatId: string) => void;
}): ReactNode {
  const { section } = props;
  const [privateOpen, setPrivateOpen] = useState(false);
  const firstSelectable = section.privateBots.find(
    (bot) => bot.refusal === null,
  );
  return (
    <>
      <OverviewRow
        label="Private"
        action={
          section.privateBots.length === 0 ? null : (
            <Button
              type="button"
              variant="muted"
              size="xs"
              aria-expanded={privateOpen}
              onClick={() => setPrivateOpen((open) => !open)}
              data-testid="task-move-share-private"
            >
              {privateOpen ? "Hide" : "Share some"}
            </Button>
          )
        }
      >
        <p>{section.summaryLine}</p>
        {section.privateUnderSharedWarning === null ? null : (
          <span
            className="mt-1 block text-ui-xs text-warning-foreground"
            data-testid="task-move-private-under-shared"
          >
            {section.privateUnderSharedWarning}
          </span>
        )}
      </OverviewRow>
      {privateOpen ? (
        <SubRow>
          <div className="flex flex-col gap-2">
            {section.privateBots.map((bot) => (
              <LabelledControl
                key={bot.chatId}
                label={bot.title}
                sub={
                  bot.refusal ??
                  (bot === firstSelectable ? section.tickSub : null)
                }
                testId="task-move-private-agent"
                control={{
                  kind: "checkbox",
                  checked: bot.ticked,
                  disabled: !bot.ticked && bot.refusal !== null,
                  onToggle: () => props.onTogglePrivate(bot.chatId),
                }}
              />
            ))}
          </div>
        </SubRow>
      ) : null}
    </>
  );
}

function SetupSummaryRow(props: {
  readonly setup: TaskMoveSetupModel;
  readonly onOpenDetails: () => void;
}): ReactNode {
  const { setup } = props;
  return (
    <OverviewRow
      label="Setup"
      action={
        setup.hasRows ? (
          <Button
            type="button"
            variant="muted"
            size="xs"
            onClick={props.onOpenDetails}
            data-testid="task-move-setup-details-btn"
          >
            Details
          </Button>
        ) : null
      }
    >
      <div className="flex flex-col gap-0.5" data-testid="task-move-setup">
        {setup.summaryLine !== null ? <p>{setup.summaryLine}</p> : null}
        {setup.summaryLine === null && setup.slackWarningLine !== null ? (
          <p
            className="text-warning-foreground"
            data-testid="task-move-slack-warning"
          >
            {setup.slackWarningLine}
          </p>
        ) : null}
        {setup.summaryLine !== null && setup.slackWarningLine !== null ? (
          <span
            className="block text-ui-xs text-warning-foreground"
            data-testid="task-move-slack-warning"
          >
            {setup.slackWarningLine}
          </span>
        ) : null}
        {setup.slackWarningLine === null &&
        setup.alreadyConfiguredSummary !== null ? (
          <Sub>{setup.alreadyConfiguredSummary}</Sub>
        ) : null}
      </div>
    </OverviewRow>
  );
}

function OverviewBody(props: {
  readonly overview: MoveOverview;
  readonly mode: TaskMoveReviewMode;
  readonly rechecking: boolean;
  readonly actions: TaskMoveOverviewActions;
}): ReactNode {
  const { overview, mode, actions } = props;

  const showSetupRow =
    overview.setup.hasRows ||
    (mode.kind === "accept" &&
      overview.setup.alreadyConfiguredSummary !== null);

  return (
    <div className="grid grid-cols-[auto_minmax(0,1fr)_auto] rounded-md border">
      <ComputerSelectRow
        overview={overview}
        onPickTarget={actions.onPickTarget}
      />

      <OverviewRow label="Access" action={null}>
        {overview.access.lossLine !== null ? (
          <>
            <p>{overview.access.lossLine}</p>
            <Sub>
              {overview.access.readersLine} {overview.access.governanceLine}
            </Sub>
          </>
        ) : (
          <>
            <p>{overview.access.readersLine}</p>
            <Sub>{overview.access.governanceLine}</Sub>
          </>
        )}
      </OverviewRow>

      {overview.localGit === null ? null : (
        <LocalGitRow
          localGit={overview.localGit}
          rechecking={props.rechecking}
          onCheckAgain={actions.onCheckAgain}
        />
      )}

      <OverviewRow label="Bots" action={null}>
        <div className="flex flex-col gap-1.5" data-testid="task-move-bots">
          <p>{overview.bots.countLine}</p>
          {overview.sizeError ? (
            <p role="alert" className="text-destructive">
              {overview.sizeError}
            </p>
          ) : null}
          {overview.bots.offlineChoices.map((choice) => (
            <OfflineChoiceBlock
              key={choice.chatId}
              choice={choice}
              onAnswer={(answer) =>
                answer === "leave" && choice.isPrivate
                  ? actions.onTogglePrivate(choice.chatId)
                  : actions.onOfflineAnswer(choice.chatId, answer)
              }
            />
          ))}
          {overview.bots.offlineNotes.map((note, index) => (
            <Sub key={`${String(index)}:${note}`}>{note}</Sub>
          ))}
          {overview.bots.freezeStopNote === null ? null : (
            <Sub>{overview.bots.freezeStopNote}</Sub>
          )}
          {overview.bots.extraNotes.map((note, index) => (
            <Sub key={`${String(index)}:${note}`}>{note}</Sub>
          ))}
        </div>
      </OverviewRow>

      {overview.privateSection === null ? null : (
        <PrivateSectionRows
          section={overview.privateSection}
          onTogglePrivate={actions.onTogglePrivate}
        />
      )}

      {showSetupRow ? (
        <SetupSummaryRow
          setup={overview.setup}
          onOpenDetails={actions.onOpenDetails}
        />
      ) : null}
    </div>
  );
}

function OfflineChoiceBlock(props: {
  readonly choice: OfflineChoiceItem;
  readonly onAnswer: (answer: "sync" | "leave") => void;
}): ReactNode {
  const { choice } = props;
  const labelId = useId();
  const now = useSampledNowWhen(choice.publishedAt !== null);
  const syncSub =
    choice.syncDisabledReason ??
    (choice.publishedAt !== null
      ? `Synced ${formatRelativeTimestamp(choice.publishedAt, now)}`
      : `Newer work on ${choice.computerLabel} stays there.`);

  return (
    <div
      className="flex flex-col gap-1.5 pt-1"
      data-testid="task-move-offline-choice"
    >
      <p id={labelId} className="text-ui-xs text-muted-foreground">
        {choice.title} is on {choice.computerLabel} (offline)
      </p>
      <RadioGroup
        aria-labelledby={labelId}
        value={choice.answer ?? ""}
        onValueChange={(value) => {
          if (value === "sync" || value === "leave") props.onAnswer(value);
        }}
      >
        <LabelledControl
          label="Move last synced copy"
          sub={syncSub}
          testId={undefined}
          control={{
            kind: "radio",
            value: "sync",
            disabled: choice.syncDisabledReason !== null,
          }}
        />
        <LabelledControl
          label="Leave with me"
          sub={`Stays private on ${choice.computerLabel}`}
          testId={undefined}
          control={{
            kind: "radio",
            value: "leave",
            disabled: false,
          }}
        />
      </RadioGroup>
    </div>
  );
}

function HostStatusDot(props: {
  readonly kind: TargetOption["dotKind"];
}): ReactNode {
  return (
    <span
      aria-hidden
      className={cn(
        "size-1.75 shrink-0 rounded-full",
        props.kind === "online" && "bg-success",
        props.kind === "asleep" && "bg-warning",
        props.kind === "offline" && "border border-muted-foreground/60",
      )}
    />
  );
}

function HostKindIcon(props: { readonly sandbox: boolean }): ReactNode {
  return props.sandbox ? (
    <Server className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
  ) : (
    <Laptop className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
  );
}

function bindingStatusLabel(row: PreMoveBindingRow): string {
  if (row.outcome === "keeps_running") return "Keeps running";
  return row.outcome === "may_pause" ? "May pause" : "Will pause";
}

function slackImpactSuffix(row: PreMoveBindingRow): string | null {
  if (row.outcome === "keeps_running") return null;
  if (row.canConnectToPrevent) {
    return "May pause unless connected before move";
  }
  if (row.outcome === "may_pause") {
    return "Re-links on move unless a thread conflicts";
  }
  return "Recreate in Bot Settings after move";
}

function otherImpactSuffix(row: PreMoveBindingRow): string | null {
  if (row.outcome === "keeps_running") return null;
  return row.outcome === "may_pause"
    ? "Re-links if workspace matches; otherwise pauses"
    : "Recreate in Bot Settings after move";
}

function secretRowStatusLabel(row: PreMoveSecretRow): string {
  if (row.status === "check-on-host") {
    return `Check on ${row.targetHostLabel ?? "computer"}`;
  }
  if (row.status === "missing") return "Needs secret";
  return "Couldn’t check";
}

export function TaskMoveSetupDetailsView(props: {
  readonly taskId: string;
  readonly breadcrumbLabel: string;
  readonly destinationLabel: string;
  readonly setup: TaskMoveSetupModel;
  readonly rechecking: boolean;
  readonly taskTitle: string;
  readonly onBack: () => void;
  readonly onCheckAgain: () => void;
  readonly onOpenConnectors: () => void;
}): ReactNode {
  const { setup } = props;
  const [configuredOpen, setConfiguredOpen] = useState(false);
  return (
    <TaskMoveFrame
      title={`Move “${props.taskTitle}”`}
      subtitle={
        <>
          <Button
            type="button"
            variant="plain-link"
            size="inline"
            className="min-w-0 shrink"
            onClick={props.onBack}
            data-testid="task-move-crumb"
          >
            <span className="truncate">{props.breadcrumbLabel}</span>
          </Button>
          <ChevronRight className="size-3.5 shrink-0" aria-hidden />
          <span className="shrink-0">Integrations &amp; secrets</span>
        </>
      }
      bodyTestId="task-move-setup-details"
      strip={null}
      footer={
        <Button type="button" onClick={props.onBack}>
          Done
        </Button>
      }
    >
      <DialogDescription>
        Read-only check of what moving bots use against {props.destinationLabel}
        . Add missing items in Settings after moving.
      </DialogDescription>
      <div className="flex flex-col gap-3">
        {setup.hasRows ? (
          <ul className="divide-y rounded-md border">
            {setup.slackImpacts.map((row) => (
              <li
                key={row.id}
                className="flex items-center justify-between gap-3 px-3 py-2.5"
                data-testid="task-move-setup-row"
              >
                <div className="flex min-w-0 items-center gap-2.5">
                  <SetupMarkBox
                    catalogueId={row.catalogueId}
                    fallbackName={row.providerLabel}
                    kind="connector"
                  />
                  <div className="min-w-0">
                    <p className="truncate font-medium">
                      {row.scopeLabel === null
                        ? row.providerLabel
                        : `${row.providerLabel} · ${row.scopeLabel}`}
                    </p>
                    <BotAttributionLine
                      taskId={props.taskId}
                      bots={[row.bot]}
                      suffix={slackImpactSuffix(row)}
                    />
                  </div>
                </div>
                <div className="shrink-0">
                  {row.showOpenConnectors ? (
                    <Button
                      type="button"
                      variant="outline"
                      size="xs"
                      onClick={props.onOpenConnectors}
                      data-testid="task-move-open-connectors"
                    >
                      Open Connectors ↗
                    </Button>
                  ) : (
                    <span className="text-ui-xs text-muted-foreground">
                      {bindingStatusLabel(row)}
                    </span>
                  )}
                </div>
              </li>
            ))}

            {setup.secrets.map((row) => (
              <li
                key={row.id}
                className="flex items-center justify-between gap-3 px-3 py-2.5"
                data-testid="task-move-setup-row"
              >
                <div className="flex min-w-0 items-center gap-2.5">
                  <SetupMarkBox
                    catalogueId={null}
                    fallbackName={row.key}
                    kind="secret"
                  />
                  <div className="min-w-0">
                    <p className="truncate font-mono text-ui-sm font-medium">
                      {row.key}
                    </p>
                    <BotAttributionLine
                      taskId={props.taskId}
                      bots={row.bots}
                      suffix={null}
                    />
                  </div>
                </div>
                <span
                  className={cn(
                    "shrink-0 text-ui-xs",
                    row.status === "unchecked"
                      ? "text-muted-foreground"
                      : "text-warning-foreground",
                  )}
                >
                  {secretRowStatusLabel(row)}
                </span>
              </li>
            ))}

            {setup.mcpServers.map((row) => (
              <li
                key={row.id}
                className="flex items-center justify-between gap-3 px-3 py-2.5"
                data-testid="task-move-setup-row"
              >
                <div className="flex min-w-0 items-center gap-2.5">
                  <SetupMarkBox
                    catalogueId={row.catalogueId}
                    fallbackName={row.name}
                    kind="connector"
                  />
                  <div className="min-w-0">
                    <p className="truncate font-medium">{row.name}</p>
                    <BotAttributionLine
                      taskId={props.taskId}
                      bots={row.bots}
                      suffix="MCP tools"
                    />
                  </div>
                </div>
                <span
                  className={cn(
                    "shrink-0 text-ui-xs",
                    row.status === "unchecked"
                      ? "text-muted-foreground"
                      : "text-warning-foreground",
                  )}
                >
                  {row.status === "missing"
                    ? "Not connected"
                    : "Couldn’t check"}
                </span>
              </li>
            ))}

            {setup.otherBindings.map((row) => (
              <li
                key={row.id}
                className="flex items-center justify-between gap-3 px-3 py-2.5"
                data-testid="task-move-setup-row"
              >
                <div className="flex min-w-0 items-center gap-2.5">
                  <SetupMarkBox
                    catalogueId={row.catalogueId}
                    fallbackName={row.providerLabel}
                    kind="connector"
                  />
                  <div className="min-w-0">
                    <p className="truncate font-medium">
                      {row.scopeLabel === null
                        ? row.providerLabel
                        : `${row.providerLabel} · ${row.scopeLabel}`}
                    </p>
                    <BotAttributionLine
                      taskId={props.taskId}
                      bots={[row.bot]}
                      suffix={otherImpactSuffix(row)}
                    />
                  </div>
                </div>
                <span className="shrink-0 text-ui-xs text-muted-foreground">
                  {bindingStatusLabel(row)}
                </span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-muted-foreground">
            {setup.checking
              ? `Checking the setup in ${props.destinationLabel}…`
              : `Everything moving bots use is configured in ${props.destinationLabel}.`}
          </p>
        )}

        <div className="flex flex-col gap-1.5 px-0.5">
          <div className="flex items-center justify-between gap-2 text-ui-xs text-muted-foreground">
            {setup.alreadyConfiguredFolded !== null ? (
              <Button
                type="button"
                variant="plain-link"
                size="inline-xs"
                className="min-w-0 shrink"
                aria-expanded={configuredOpen}
                onClick={() => setConfiguredOpen((open) => !open)}
                data-testid="task-move-already-configured-toggle"
              >
                {configuredOpen ? (
                  <ChevronDown className="size-3 shrink-0" aria-hidden />
                ) : (
                  <ChevronRight className="size-3 shrink-0" aria-hidden />
                )}
                <span className="truncate">
                  {setup.alreadyConfiguredFolded}
                </span>
              </Button>
            ) : (
              <span />
            )}
            <Button
              type="button"
              variant="plain-link"
              size="inline-xs"
              aria-busy={props.rechecking}
              onClick={props.onCheckAgain}
              data-testid="task-move-details-check-again"
            >
              {props.rechecking ? (
                <AgentSpinningDots
                  className={undefined}
                  testId={undefined}
                  variant={undefined}
                  tone="muted"
                />
              ) : null}
              Check again
            </Button>
          </div>
          {configuredOpen && setup.alreadyConfigured.length > 0 ? (
            <ul className="divide-y rounded-md border">
              {setup.alreadyConfigured.map((item) => (
                <li
                  key={item.id}
                  className="flex items-center justify-between gap-3 px-3 py-2 text-ui-xs"
                >
                  <span
                    className={cn(
                      "truncate",
                      item.kind === "secret" && "font-mono",
                    )}
                  >
                    {item.label}
                  </span>
                  <span className="min-w-0 text-right text-muted-foreground">
                    {formatBotAttribution(item.bots)}
                  </span>
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      </div>
    </TaskMoveFrame>
  );
}

export function SetupMarkBox(props: {
  readonly catalogueId: string | null;
  readonly fallbackName: string;
  readonly kind: "secret" | "connector";
}): ReactNode {
  if (props.kind === "secret") {
    return (
      <span
        aria-hidden
        className="flex size-8 shrink-0 items-center justify-center rounded-md bg-foreground/6 text-muted-foreground"
      >
        <LockKeyhole className="size-4" />
      </span>
    );
  }
  const initial = props.fallbackName.trim().slice(0, 1).toUpperCase();
  const fallback =
    initial.length > 0 ? (
      <span className="text-ui-xs font-semibold">{initial}</span>
    ) : (
      <Plug className="size-4" />
    );
  return (
    <ConnectorMarkBox
      id={props.catalogueId}
      className="size-8 rounded-md text-muted-foreground"
      fallback={fallback}
    />
  );
}

function BotAttributionLine(props: {
  readonly taskId: string;
  readonly bots: ReadonlyArray<SetupBotRef>;
  readonly suffix: string | null;
}): ReactNode {
  const attribution = formatBotAttribution(props.bots);
  const shown = props.bots.slice(0, 2);
  let text = attribution;
  if (props.suffix !== null) {
    text =
      attribution.length > 0
        ? `${attribution} · ${props.suffix}`
        : props.suffix;
  }
  return (
    <div className="flex min-w-0 items-center gap-1.5 text-ui-xs text-muted-foreground">
      {shown.map((bot) => (
        <BotMascot
          key={bot.chatId}
          chatId={bot.chatId}
          appearance={bot.appearance}
          taskId={props.taskId}
          size="xs"
        />
      ))}
      <span className="truncate">{text}</span>
    </div>
  );
}

export function LabelledControl(props: {
  readonly label: string;
  readonly sub: string | null;
  readonly testId: string | undefined;
  readonly control:
    | {
        readonly kind: "checkbox";
        readonly checked: boolean;
        readonly disabled: boolean;
        readonly onToggle: () => void;
      }
    | {
        readonly kind: "radio";
        readonly value: string;
        readonly disabled: boolean;
      };
}): ReactNode {
  const id = useId();
  const { control } = props;
  return (
    <div className="flex gap-2.5" data-testid={props.testId}>
      {control.kind === "checkbox" ? (
        <Checkbox
          id={id}
          checked={control.checked}
          disabled={control.disabled}
          onCheckedChange={control.onToggle}
          className="mt-0.5"
        />
      ) : (
        <RadioGroupItem
          id={id}
          value={control.value}
          disabled={control.disabled}
          className="mt-0.5"
        />
      )}
      <label htmlFor={id} className={cn(control.disabled && "opacity-60")}>
        <span className="block font-medium">{props.label}</span>
        {props.sub === null ? null : <Sub>{props.sub}</Sub>}
      </label>
    </div>
  );
}

function OverviewRow(props: {
  readonly label: string;
  readonly action: ReactNode;
  readonly children: ReactNode;
}): ReactNode {
  return (
    <div
      className="col-span-3 grid grid-cols-subgrid items-start gap-x-3 border-t px-3 py-2.5 first:border-t-0"
      data-testid="task-move-row"
    >
      <p className="text-ui-xs leading-5 text-muted-foreground">
        {props.label}
      </p>
      <div className="min-w-0">{props.children}</div>
      <div>{props.action}</div>
    </div>
  );
}

function SubRow(props: { readonly children: ReactNode }): ReactNode {
  return (
    <div className="col-span-3 grid grid-cols-subgrid gap-x-3 border-t px-3 pt-2.5 pb-3">
      <div className="col-start-2">{props.children}</div>
    </div>
  );
}

function Sub(props: {
  readonly children: ReactNode;
  readonly className?: string;
}): ReactNode {
  return (
    <span
      className={cn("block text-ui-xs text-muted-foreground", props.className)}
    >
      {props.children}
    </span>
  );
}
