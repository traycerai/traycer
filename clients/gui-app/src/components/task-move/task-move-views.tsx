import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import {
  ChevronDown,
  ChevronRight,
  GitBranch,
  Laptop,
  LockKeyhole,
  Plug,
  Server,
} from "lucide-react";
import { ConnectorMarkImage } from "@/components/settings/environment/connector-mark";
import { BotMascot } from "@/components/task-bots/bot-mascot";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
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
import type {
  MoveOverview,
  OfflineChoiceItem,
  TargetOption,
} from "@/lib/task-move/task-move-overview";
import { requestTimeLeftLabel } from "@/lib/task-move/task-move-progress";
import { focusDialogItself } from "@/lib/focus-dialog-itself";
import { cn } from "@/lib/utils";

/** Banded move dialog box: fluid up to 40rem (600px at 15px root). */
export function TaskMoveDialogContent(props: {
  readonly closeDisabled: boolean;
  /** Places the focus on close; undefined gives it back to what had it before. */
  readonly onCloseAutoFocus: ((event: Event) => void) | undefined;
  readonly children: ReactNode;
}): ReactNode {
  return (
    <DialogContent
      layout="banded"
      closeDisabled={props.closeDisabled}
      onCloseAutoFocus={props.onCloseAutoFocus}
      className="flex max-h-[min(85dvh,48rem,calc(var(--spacing-safe-dvh)-var(--spacing-safe-bottom)))] w-[min(92vw,40rem)] flex-col overflow-hidden sm:max-w-none"
      onOpenAutoFocus={focusDialogItself}
    >
      {props.children}
    </DialogContent>
  );
}

export type TaskMoveReviewMode =
  | {
      readonly kind: "direct";
      readonly teamName: string;
      readonly teamSource: boolean;
    }
  | {
      readonly kind: "accept";
      readonly fromTeamName: string | null;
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

export function TaskMoveOverviewView(props: {
  readonly taskTitle: string;
  readonly mode: TaskMoveReviewMode;
  /** `null` while initial computers/facts/preview are loading. */
  readonly overview: MoveOverview | null;
  readonly rechecking: boolean;
  readonly starting: boolean;
  /** Back from `Integrations & secrets`: returns focus to `Details`. */
  readonly focusDetails: boolean;
  readonly actions: TaskMoveOverviewActions;
}): ReactNode {
  const { overview, actions, mode } = props;
  const now = useSampledNowWhen(
    mode.kind === "accept" && mode.expiresAt !== null,
  );
  const header = reviewHeaderOf(props.taskTitle, mode, now);
  const busy = props.starting || (mode.kind === "accept" && mode.declining);

  return (
    <>
      <DialogHeader>
        <DialogTitle>{header.title}</DialogTitle>
        <DialogDescription>{header.description}</DialogDescription>
      </DialogHeader>
      <div
        className="flex min-h-0 flex-col gap-4 overflow-y-auto px-5 py-4"
        data-testid="task-move-overview"
      >
        {overview === null ? (
          <PendingOverview mode={mode} busy={busy} />
        ) : (
          <OverviewBody
            overview={overview}
            mode={mode}
            rechecking={props.rechecking}
            focusDetails={props.focusDetails}
            actions={actions}
          />
        )}
      </div>
      <DialogFooter className="items-center">
        {mode.kind === "accept" ? (
          <>
            <Button
              type="button"
              variant="destructive"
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
              Decline
            </Button>
            <span
              className="flex-1 text-ui-xs text-muted-foreground"
              aria-live="polite"
              data-testid="task-move-choices-left"
            >
              {choicesLeftWords(overview)}
            </span>
          </>
        ) : (
          <span
            className="flex-1 text-ui-xs text-muted-foreground"
            aria-live="polite"
            data-testid="task-move-choices-left"
          >
            {directFooterNote(overview)}
          </span>
        )}
        <Button
          type="button"
          variant="ghost"
          disabled={busy}
          onClick={actions.onCancel}
        >
          Cancel
        </Button>
        <Button
          type="button"
          disabled={overview === null || overview.plan === null || busy}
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
          {mode.kind === "accept"
            ? "Accept and move"
            : (overview?.moveLabel ?? `Move to ${mode.teamName}`)}
        </Button>
      </DialogFooter>
    </>
  );
}

function reviewHeaderOf(
  taskTitle: string,
  mode: TaskMoveReviewMode,
  now: number,
): { readonly title: string; readonly description: string } {
  if (mode.kind === "accept") {
    const team = mode.fromTeamName ?? "the team";
    const meta = [
      mode.askedBy === null ? null : `Asked by ${mode.askedBy}`,
      requestTimeLeftLabel(mode.expiresAt, now),
    ]
      .filter((part): part is string => part !== null)
      .join(" · ");
    const ownership = `You’ll own and pay for this task. All team chats in the task move with it, and ${team} loses access.`;
    return {
      title: `Take over “${taskTitle}”?`,
      description: meta.length > 0 ? `${meta}. ${ownership}` : ownership,
    };
  }
  const folderWhere = mode.teamSource ? "their computers" : "your computer";
  return {
    title: `Move “${taskTitle}” to ${mode.teamName}?`,
    description: `${mode.teamName} will own and pay for this task. Local folders stay on ${folderWhere}.`,
  };
}

function PendingOverview({
  mode,
  busy,
}: {
  readonly mode: TaskMoveReviewMode;
  readonly busy: boolean;
}): ReactNode {
  if (mode.kind === "accept" && mode.retryPersonal !== null) {
    return (
      <div className="flex items-center justify-between gap-3">
        <p role="alert">Couldn’t load your personal computers.</p>
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={busy}
          onClick={mode.retryPersonal}
        >
          Try again
        </Button>
      </div>
    );
  }
  return (
    <p
      className="flex items-center gap-2 text-muted-foreground"
      data-testid="task-move-checking"
    >
      <AgentSpinningDots
        className={undefined}
        testId={undefined}
        variant={undefined}
        tone="muted"
      />
      {mode.kind === "accept"
        ? "Checking your computers and setup"
        : "Checking bots and setup"}
    </p>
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
      {overview.computerSub === null ? null : (
        <Sub className="mt-1">{overview.computerSub}</Sub>
      )}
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
            {section.privateBots.map((bot, index) => (
              <LabelledControl
                key={bot.chatId}
                label={bot.title}
                sub={bot.refusal ?? (index === 0 ? section.tickSub : null)}
                testId="task-move-private-agent"
                control={{
                  kind: "checkbox",
                  checked: bot.ticked,
                  disabled: bot.refusal !== null,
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
  readonly focusDetails: boolean;
  readonly onOpenDetails: () => void;
}): ReactNode {
  const { setup, focusDetails } = props;
  const detailsRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (focusDetails) detailsRef.current?.focus();
  }, [focusDetails]);
  return (
    <OverviewRow
      label="Setup"
      action={
        setup.hasRows ? (
          <Button
            ref={detailsRef}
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
  readonly focusDetails: boolean;
  readonly actions: TaskMoveOverviewActions;
}): ReactNode {
  const { overview, mode, actions, focusDetails } = props;

  const showSetupRow =
    overview.setup.hasRows ||
    (mode.kind === "accept" &&
      overview.setup.alreadyConfiguredSummary !== null);

  return (
    <>
      {overview.blockers.map((blocker, index) => (
        <p
          key={`${String(index)}:${blocker}`}
          className="text-foreground"
          data-testid="task-move-blocker"
        >
          {blocker}
        </p>
      ))}
      <div className="grid grid-cols-[auto_minmax(0,1fr)_auto] rounded-md border">
        <ComputerSelectRow
          overview={overview}
          onPickTarget={actions.onPickTarget}
        />

        {mode.kind === "direct" ? (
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
        ) : null}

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
            {overview.bots.offlineChoices.map((choice) => (
              <OfflineChoiceBlock
                key={choice.chatId}
                choice={choice}
                onAnswer={(answer) =>
                  actions.onOfflineAnswer(choice.chatId, answer)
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
            focusDetails={focusDetails}
            onOpenDetails={actions.onOpenDetails}
          />
        ) : null}
      </div>
    </>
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

/** Read-only `Integrations & secrets` breakdown inside the move dialog. */
export function TaskMoveSetupDetailsView(props: {
  readonly taskId: string;
  readonly breadcrumbLabel: string;
  readonly destinationLabel: string;
  readonly setup: TaskMoveSetupModel;
  readonly rechecking: boolean;
  readonly focusCrumb: boolean;
  readonly onBack: () => void;
  readonly onCheckAgain: () => void;
  readonly onOpenConnectors: () => void;
}): ReactNode {
  const { setup, focusCrumb } = props;
  const crumbRef = useRef<HTMLButtonElement>(null);
  const [configuredOpen, setConfiguredOpen] = useState(false);

  useEffect(() => {
    if (focusCrumb) crumbRef.current?.focus();
  }, [focusCrumb]);

  return (
    <>
      <DialogHeader>
        <DialogTitle className="flex items-center gap-1.5">
          <Button
            ref={crumbRef}
            type="button"
            variant="plain-link"
            size="inline"
            onClick={props.onBack}
            data-testid="task-move-crumb"
          >
            {props.breadcrumbLabel}
          </Button>
          <ChevronRight
            className="size-3.5 text-muted-foreground"
            aria-hidden
          />
          <span>Integrations &amp; secrets</span>
        </DialogTitle>
        <DialogDescription>
          Read-only check of what moving bots use against{" "}
          {props.destinationLabel}. Add missing items in Settings after moving.
        </DialogDescription>
      </DialogHeader>
      <div
        className="flex min-h-0 flex-col gap-3 overflow-y-auto px-5 py-4"
        data-testid="task-move-setup-details"
      >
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
                  <span className="shrink-0 text-muted-foreground">
                    {formatBotAttribution(item.bots)}
                  </span>
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      </div>
      <DialogFooter>
        <Button type="button" onClick={props.onBack}>
          Done
        </Button>
      </DialogFooter>
    </>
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
      <span className="text-ui-xs font-semibold text-muted-foreground">
        {initial}
      </span>
    ) : (
      <Plug className="size-4 text-muted-foreground" />
    );
  return (
    <span
      aria-hidden
      className="flex size-8 shrink-0 items-center justify-center rounded-md bg-foreground/6"
    >
      {props.catalogueId === null ? (
        fallback
      ) : (
        <ConnectorMarkImage
          id={props.catalogueId}
          className="size-4"
          fallback={fallback}
        />
      )}
    </span>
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

/** A checkbox or radio with its name and optional muted subline. */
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

/** One banded row of the review: muted label, body column, right action. */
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
