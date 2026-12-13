import { useState, type ReactNode } from "react";
import { v4 as uuidv4 } from "uuid";
import type {
  SandboxControlFailure,
  SandboxHandoffFetchResult,
} from "@traycer-clients/shared/host-client/sandbox-control";
import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import {
  SANDBOX_HANDOFF_RETENTION_DAYS,
  sandboxHandoffOperationKeySchema,
  type SandboxHandoffKind,
  type SandboxHandoffPlanBody,
  type SandboxHandoffSide,
  type SandboxHandoffStatus,
} from "@traycer/protocol/host/sandbox-handoff";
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
  sandboxConfigurationOf,
  useSandboxConfigurations,
  type SandboxConfigurations,
} from "@/hooks/sandboxes/use-sandbox-configurations";
import {
  useSandboxHandoffStatus,
  useSandboxHandoffStep,
} from "@/hooks/sandboxes/use-sandbox-handoff";
import { useClipboardCopy } from "@/hooks/ui/use-clipboard-copy";
import {
  SANDBOX_HANDOFF_CODE_COPIED,
  SANDBOX_HANDOFF_COPY_CODE,
  sandboxHandoffAcceptedLine,
  sandboxHandoffConfirmLabel,
  sandboxHandoffFailureLine,
  sandboxHandoffNeedsOtherParty,
  sandboxHandoffQuoteLines,
  sandboxHandoffRefusalLine,
  sandboxHandoffReopenLine,
  sandboxHandoffShareLine,
  sandboxHandoffStage,
  sandboxHandoffStageLine,
  sandboxHandoffTitle,
  sandboxHandoffWhatHappens,
  type SandboxHandoffParties,
  type SandboxHandoffStage,
} from "@/lib/sandboxes/sandbox-handoff-copy";
import type { SandboxPageConfiguration } from "@/lib/sandboxes/sandbox-row-lines";

type RetentionDays = (typeof SANDBOX_HANDOFF_RETENTION_DAYS)[number];
type ReturnMode = "reopen-retained" | "fresh";

const DIALOG_STYLE = { maxWidth: "min(92vw, 32rem)" } as const;

interface TeamDestination {
  readonly environmentId: string;
  readonly teamName: string;
}

/** The teams a sandbox can be given to: every team of the person's but the one it is in. */
function teamDestinations(
  configurations: readonly SandboxPageConfiguration[],
  currentEnvironmentId: string | null,
): readonly TeamDestination[] {
  return configurations.flatMap((configuration) =>
    configuration.kind === "team" &&
    configuration.environmentId !== null &&
    configuration.environmentId !== currentEnvironmentId
      ? [
          {
            environmentId: configuration.environmentId,
            teamName: configuration.teamName,
          },
        ]
      : [],
  );
}

function teamNameOf(
  configurations: readonly SandboxPageConfiguration[],
  environmentId: string | null,
): string | null {
  for (const configuration of configurations) {
    if (
      configuration.kind === "team" &&
      configuration.environmentId === environmentId
    ) {
      return configuration.teamName;
    }
  }
  return null;
}

/** What the form asks before a plan: where it goes, how, and the kept copy's term. */
interface PlanForm {
  readonly kind: SandboxHandoffKind;
  readonly destinationId: string | null;
  readonly mode: ReturnMode;
  readonly retentionDays: RetentionDays;
}

interface PlanKey {
  readonly key: string;
  /** The form the key was minted for. */
  readonly signature: string;
}

function planSignature(form: PlanForm): string {
  return `${form.kind}|${form.destinationId ?? ""}|${form.mode}|${form.retentionDays}`;
}

/** A Give needs a team; a Return needs nothing more. */
function planReady(form: PlanForm): boolean {
  return form.kind === "return" || form.destinationId !== null;
}

/**
 * Plans a move from the form. A retried press of the same form replays the
 * plan under its key; a changed form, or a reset after a plan ended, is a new
 * plan with a new key.
 */
function useHandoffPlan(
  sandboxId: string,
  onPlanned: (operationKey: string) => void,
): {
  readonly plan: (form: PlanForm) => void;
  readonly reset: () => void;
  readonly failure: SandboxControlFailure | null;
  readonly pending: boolean;
} {
  const step = useSandboxHandoffStep();
  const [planKey, setPlanKey] = useState<PlanKey | null>(null);
  const [failure, setFailure] = useState<SandboxControlFailure | null>(null);
  const plan = (form: PlanForm): void => {
    const signature = planSignature(form);
    const requestKey =
      planKey?.signature === signature ? planKey.key : uuidv4();
    const body = planBody({ ...form, requestKey });
    if (body === null) return;
    setPlanKey({ key: requestKey, signature });
    setFailure(null);
    step.mutate(
      { verb: "plan", sandboxId, body },
      {
        onSuccess: (answer) => {
          if (answer.kind === "ok") onPlanned(answer.status.operationKey);
          else setFailure(answer);
        },
      },
    );
  };
  const reset = (): void => {
    setPlanKey(null);
    setFailure(null);
  };
  return { plan, reset, failure, pending: step.isPending };
}

/** The status the server answered, or null before one was read or when refused. */
function readStatus(
  answer: SandboxHandoffFetchResult | undefined,
): SandboxHandoffStatus | null {
  return answer?.kind === "ok" ? answer.status : null;
}

/** A move the row says is pending but whose status could not be read. */
function unreadPending(
  answer: SandboxHandoffFetchResult | undefined,
): SandboxControlFailure | null {
  return answer === undefined || answer.kind === "ok" ? null : answer;
}

/** The team a row belongs to, by name; null for a personal row. */
function rowTeamName(
  sandbox: SandboxSummary,
  configurations: SandboxConfigurations,
): string | null {
  const configuration = sandboxConfigurationOf(sandbox, configurations);
  return configuration?.kind === "team" ? configuration.teamName : null;
}

/** Preselects the team when there is only one to give to. */
function onlyDestination(
  destinations: readonly TeamDestination[],
): string | null {
  return destinations.length === 1 ? destinations[0].environmentId : null;
}

/** Who moves it and who receives it, in the words the dialog uses. */
function handoffParties(input: {
  readonly kind: SandboxHandoffKind;
  readonly sandbox: SandboxSummary;
  readonly sourceTeam: string | null;
  readonly destinationTeam: string | null;
}): SandboxHandoffParties {
  const sandboxName = input.sandbox.displayName;
  if (input.kind === "give") {
    return {
      kind: input.kind,
      sandboxName,
      from: "you",
      to: input.destinationTeam ?? "the team",
    };
  }
  return {
    kind: input.kind,
    sandboxName,
    from: input.sourceTeam ?? "the team",
    to:
      input.sandbox.handoff?.returnTo?.displayName ?? "the person who gave it",
  };
}

/**
 * The plan the form describes, or null while a Give has no team picked. A
 * Return names no destination: the server takes it from the giver's own
 * kept copy.
 */
function planBody(form: {
  readonly kind: SandboxHandoffKind;
  readonly destinationId: string | null;
  readonly mode: ReturnMode;
  readonly retentionDays: RetentionDays;
  readonly requestKey: string;
}): SandboxHandoffPlanBody | null {
  const { kind, destinationId, mode, retentionDays, requestKey } = form;
  if (kind === "return") {
    return { kind, destination: { mode }, retentionDays, requestKey };
  }
  if (destinationId === null) return null;
  return {
    kind,
    destinationEnvironmentId: destinationId,
    destination: { mode: "fresh" },
    retentionDays,
    requestKey,
  };
}

interface SandboxHandoffDialogProps {
  readonly sandbox: SandboxSummary;
  readonly kind: SandboxHandoffKind;
  /** `destination` for the giver's kept copy, which a Return comes back to. */
  readonly side: SandboxHandoffSide;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
}

/**
 * Give a sandbox to a team, or return it to the person who gave it. The
 * person picks where it goes and how long the private copy left behind is
 * kept, reads each payer's own charge from the server's quote, and confirms.
 * Someone who holds both sides accepts both in one press; otherwise the
 * dialog waits for the other side and offers the code to send them. A move
 * already under way (the row's pending operation) opens on its status.
 */
export function SandboxHandoffDialog(
  props: SandboxHandoffDialogProps,
): ReactNode {
  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      <DialogContent
        layout="banded"
        className="w-full min-w-0"
        style={DIALOG_STYLE}
        showCloseButton={false}
        data-testid="sandbox-handoff-dialog"
      >
        {props.open ? (
          <SandboxHandoffFlow
            sandbox={props.sandbox}
            kind={props.kind}
            side={props.side}
            onClose={() => props.onOpenChange(false)}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

function SandboxHandoffFlow(props: {
  readonly sandbox: SandboxSummary;
  readonly kind: SandboxHandoffKind;
  readonly side: SandboxHandoffSide;
  readonly onClose: () => void;
}): ReactNode {
  const { sandbox } = props;
  const sandboxConfigurations = useSandboxConfigurations();
  const { configurations } = sandboxConfigurations;
  const destinations = teamDestinations(configurations, sandbox.environmentId);
  const [destinationId, setDestinationId] = useState(() =>
    onlyDestination(destinations),
  );
  const [retentionDays, setRetentionDays] = useState<RetentionDays>(
    SANDBOX_HANDOFF_RETENTION_DAYS[0],
  );
  const [mode, setMode] = useState<ReturnMode>("reopen-retained");
  const [operationKey, setOperationKey] = useState<string | null>(
    sandbox.handoff?.pendingOperationKey ?? null,
  );
  const planner = useHandoffPlan(sandbox.id, setOperationKey);
  const status = useSandboxHandoffStatus(operationKey);
  const current = readStatus(status.data);
  const kind = current?.kind ?? props.kind;
  const form: PlanForm = { kind, destinationId, mode, retentionDays };
  const parties = handoffParties({
    kind,
    sandbox,
    sourceTeam: rowTeamName(sandbox, sandboxConfigurations),
    destinationTeam: teamNameOf(configurations, destinationId),
  });

  const headline =
    kind === "return" &&
    (current?.destinationMode ?? mode) === "reopen-retained"
      ? sandboxHandoffReopenLine(parties)
      : sandboxHandoffWhatHappens(parties, retentionDays)[0];

  return (
    <>
      <DialogHeader>
        <DialogTitle className="wrap-anywhere">
          {sandboxHandoffTitle(parties)}
        </DialogTitle>
        <DialogDescription className="wrap-anywhere">
          {headline}
        </DialogDescription>
      </DialogHeader>
      {current === null ? (
        <SandboxHandoffForm
          kind={kind}
          destinations={destinations}
          destinationId={destinationId}
          onDestination={setDestinationId}
          retentionDays={retentionDays}
          onRetention={setRetentionDays}
          mode={mode}
          onMode={setMode}
          failure={planner.failure ?? unreadPending(status.data)}
          pending={planner.pending || status.isFetching}
          onCancel={props.onClose}
          onReview={() => planner.plan(form)}
          reviewDisabled={!planReady(form)}
        />
      ) : (
        <SandboxHandoffProgress
          status={current}
          parties={parties}
          side={props.side}
          onClose={props.onClose}
          onStartAgain={() => {
            setOperationKey(null);
            planner.reset();
          }}
        />
      )}
    </>
  );
}

function SandboxHandoffForm(props: {
  readonly kind: SandboxHandoffKind;
  readonly destinations: readonly TeamDestination[];
  readonly destinationId: string | null;
  readonly onDestination: (environmentId: string) => void;
  readonly retentionDays: RetentionDays;
  readonly onRetention: (days: RetentionDays) => void;
  readonly mode: ReturnMode;
  readonly onMode: (mode: ReturnMode) => void;
  readonly failure: SandboxControlFailure | null;
  readonly pending: boolean;
  readonly reviewDisabled: boolean;
  readonly onCancel: () => void;
  readonly onReview: () => void;
}): ReactNode {
  return (
    <>
      <div className="flex flex-col gap-3 px-5 py-3 text-ui-sm">
        {props.kind === "give" ? (
          <div className="flex flex-col gap-1">
            <Label htmlFor="sandbox-handoff-team">Give to</Label>
            {props.destinations.length === 0 ? (
              <p className="text-ui-xs text-muted-foreground">
                You aren't in a team it can go to.
              </p>
            ) : (
              <Select
                value={props.destinationId ?? ""}
                onValueChange={props.onDestination}
              >
                <SelectTrigger
                  id="sandbox-handoff-team"
                  className="w-full"
                  data-testid="sandbox-handoff-team"
                >
                  <SelectValue placeholder="Choose a team" />
                </SelectTrigger>
                <SelectContent>
                  {props.destinations.map((destination) => (
                    <SelectItem
                      key={destination.environmentId}
                      value={destination.environmentId}
                    >
                      {destination.teamName}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
          </div>
        ) : (
          <div className="flex flex-col gap-1">
            <Label htmlFor="sandbox-handoff-mode">They get</Label>
            <Select
              value={props.mode}
              onValueChange={(value) =>
                props.onMode(value === "fresh" ? "fresh" : "reopen-retained")
              }
            >
              <SelectTrigger
                id="sandbox-handoff-mode"
                className="w-full"
                data-testid="sandbox-handoff-mode"
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="reopen-retained">
                  Their own private copy back
                </SelectItem>
                <SelectItem value="fresh">A clean workspace</SelectItem>
              </SelectContent>
            </Select>
          </div>
        )}
        <div className="flex flex-col gap-1">
          <Label htmlFor="sandbox-handoff-retention">
            Keep the private copy left behind for
          </Label>
          <Select
            value={String(props.retentionDays)}
            onValueChange={(value) =>
              props.onRetention(
                SANDBOX_HANDOFF_RETENTION_DAYS.find(
                  (days) => String(days) === value,
                ) ?? SANDBOX_HANDOFF_RETENTION_DAYS[0],
              )
            }
          >
            <SelectTrigger
              id="sandbox-handoff-retention"
              className="w-full"
              data-testid="sandbox-handoff-retention"
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {SANDBOX_HANDOFF_RETENTION_DAYS.map((days) => (
                <SelectItem key={days} value={String(days)}>
                  {`${days} days`}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        {props.failure === null ? null : (
          <p role="alert" className="text-ui-xs text-destructive">
            {sandboxHandoffRefusalLine(props.failure)}
          </p>
        )}
      </div>
      <DialogFooter>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled={props.pending}
          onClick={props.onCancel}
        >
          Cancel
        </Button>
        <Button
          type="button"
          size="sm"
          disabled={props.pending || props.reviewDisabled}
          data-testid="sandbox-handoff-review"
          onClick={props.onReview}
        >
          {props.pending ? <Spinner /> : null}
          See the price
        </Button>
      </DialogFooter>
    </>
  );
}

/**
 * A planned move and what follows: the quote and both accepts, the wait for
 * the other side, the move itself, and how it ended. `side` is the side this
 * person stands on; only the source side starts the move once both accepted.
 */
function SandboxHandoffProgress(props: {
  readonly status: SandboxHandoffStatus;
  readonly parties: SandboxHandoffParties;
  readonly side: SandboxHandoffSide;
  readonly onClose: () => void;
  readonly onStartAgain: (() => void) | null;
}): ReactNode {
  const { status, parties, side } = props;
  const step = useSandboxHandoffStep();
  const [failure, setFailure] = useState<SandboxControlFailure | null>(null);
  const [waiting, setWaiting] = useState(false);
  const stage = sandboxHandoffStage(status.phase);
  const bound = {
    expectedRevision: status.revision,
    bindingHash: status.bindingHash,
  };
  const acceptedOwnSide = status.approvals[side];
  const bothAccepted = status.approvals.source && status.approvals.destination;

  const execute = (): void => {
    step.mutate(
      { verb: "execute", operationKey: status.operationKey, body: bound },
      {
        onSuccess: (answer) => {
          if (answer.kind !== "ok") setFailure(answer);
        },
      },
    );
  };

  // The person's own side, then the other side when they hold it too, then the move.
  const accept = async (): Promise<void> => {
    setFailure(null);
    const sides: readonly SandboxHandoffSide[] =
      side === "source" ? ["source", "destination"] : ["destination"];
    for (const each of sides) {
      if (status.approvals[each]) continue;
      let answer: SandboxHandoffFetchResult;
      try {
        answer = await step.mutateAsync({
          verb: "accept",
          operationKey: status.operationKey,
          body: { ...bound, side: each },
        });
      } catch {
        // The shell refused the request before it reached Traycer.
        setFailure({
          kind: "network-error",
          detail: "the accept never reached Traycer",
        });
        return;
      }
      if (answer.kind === "ok") continue;
      if (each === "destination" && sandboxHandoffNeedsOtherParty(answer)) {
        setWaiting(true);
        return;
      }
      setFailure(answer);
      return;
    }
    if (side === "source") execute();
  };

  const cancel = (): void => {
    step.mutate(
      {
        verb: "cancel",
        operationKey: status.operationKey,
        body: { expectedRevision: status.revision },
      },
      {
        onSuccess: (answer) => {
          if (answer.kind !== "ok") setFailure(answer);
        },
      },
    );
  };

  const showShare =
    waiting ||
    (side === "source" &&
      stage === "awaiting-approval" &&
      acceptedOwnSide &&
      !bothAccepted);
  const offersMove =
    side === "source" && stage === "awaiting-approval" && bothAccepted;

  return (
    <>
      <div
        className="flex flex-col gap-2 px-5 py-3 text-ui-sm"
        data-testid="sandbox-handoff-progress"
        data-stage={stage}
      >
        {progressLines(status, parties, side, stage).map((line) => (
          <p key={line} className="wrap-anywhere">
            {line}
          </p>
        ))}
        {stage === "moving" ? (
          <p role="status" className="flex items-center gap-2">
            <Spinner />
          </p>
        ) : null}
        {status.failure === null ? null : (
          <p role="alert" className="text-ui-xs text-destructive">
            {sandboxHandoffFailureLine(status.failure.code)}
          </p>
        )}
        {showShare ? (
          <SandboxHandoffShare
            parties={parties}
            operationKey={status.operationKey}
          />
        ) : null}
        {failure === null ? null : (
          <p role="alert" className="text-ui-xs text-destructive">
            {sandboxHandoffRefusalLine(failure)}
          </p>
        )}
      </div>
      <SandboxHandoffProgressFooter
        stage={stage}
        side={side}
        confirmLabel={sandboxHandoffConfirmLabel(parties)}
        offersAccept={stage === "awaiting-approval" && !acceptedOwnSide}
        offersMove={offersMove}
        pending={step.isPending}
        onCancel={cancel}
        onStartAgain={props.onStartAgain}
        onClose={props.onClose}
        onAccept={() => void accept()}
        onMove={execute}
      />
    </>
  );
}

/** What the progress view says: the terms while it waits, the stage after. */
function progressLines(
  status: SandboxHandoffStatus,
  parties: SandboxHandoffParties,
  side: SandboxHandoffSide,
  stage: SandboxHandoffStage,
): readonly string[] {
  if (stage !== "awaiting-approval") {
    return [sandboxHandoffStageLine(parties, stage)];
  }
  const { quote } = status;
  const accepted =
    side === "destination" && status.approvals.destination
      ? [sandboxHandoffAcceptedLine(parties)]
      : [];
  return [
    ...sandboxHandoffWhatHappens(parties, quote.retentionDays).slice(1),
    ...sandboxHandoffQuoteLines(parties, quote),
    ...accepted,
  ];
}

function SandboxHandoffProgressFooter(props: {
  readonly stage: SandboxHandoffStage;
  readonly side: SandboxHandoffSide;
  readonly confirmLabel: string;
  readonly offersAccept: boolean;
  readonly offersMove: boolean;
  readonly pending: boolean;
  readonly onCancel: () => void;
  readonly onStartAgain: (() => void) | null;
  readonly onClose: () => void;
  readonly onAccept: () => void;
  readonly onMove: () => void;
}): ReactNode {
  const startAgain = props.stage === "rolled-back" ? props.onStartAgain : null;
  return (
    <DialogFooter>
      {props.stage === "awaiting-approval" ? (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled={props.pending}
          data-testid="sandbox-handoff-cancel"
          onClick={props.onCancel}
        >
          Cancel the move
        </Button>
      ) : null}
      {startAgain === null ? null : (
        <Button type="button" variant="ghost" size="sm" onClick={startAgain}>
          Start again
        </Button>
      )}
      <Button type="button" variant="ghost" size="sm" onClick={props.onClose}>
        Close
      </Button>
      {props.offersAccept ? (
        <Button
          type="button"
          size="sm"
          disabled={props.pending}
          data-testid="sandbox-handoff-accept"
          onClick={props.onAccept}
        >
          {props.pending ? <Spinner /> : null}
          {props.side === "source" ? props.confirmLabel : "Accept"}
        </Button>
      ) : null}
      {props.offersMove ? (
        <Button
          type="button"
          size="sm"
          disabled={props.pending}
          data-testid="sandbox-handoff-execute"
          onClick={props.onMove}
        >
          {props.pending ? <Spinner /> : null}
          Move now
        </Button>
      ) : null}
    </DialogFooter>
  );
}

function SandboxHandoffShare(props: {
  readonly parties: SandboxHandoffParties;
  readonly operationKey: string;
}): ReactNode {
  const clipboard = useClipboardCopy({
    resetMs: 2_000,
    onSuccess: null,
    onError: null,
  });
  return (
    <div className="flex flex-col gap-1" data-testid="sandbox-handoff-share">
      <p className="text-ui-xs text-muted-foreground">
        {sandboxHandoffShareLine(props.parties)}
      </p>
      <div className="flex min-w-0 items-center gap-2">
        <code className="min-w-0 flex-1 truncate text-ui-xs">
          {props.operationKey}
        </code>
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => clipboard.copy(props.operationKey)}
        >
          {clipboard.copied
            ? SANDBOX_HANDOFF_CODE_COPIED
            : SANDBOX_HANDOFF_COPY_CODE}
        </Button>
      </div>
    </div>
  );
}

/** Accept a move someone else started, from the Sandboxes page's toolbar. */
export function SandboxHandoffAcceptButton(props: {
  readonly offered: boolean;
}): ReactNode {
  const [open, setOpen] = useState(false);
  if (!props.offered) return null;
  return (
    <>
      <Button
        type="button"
        variant="outline"
        size="sm"
        data-testid="sandboxes-accept-move"
        onClick={() => setOpen(true)}
      >
        Accept a move
      </Button>
      <SandboxHandoffAcceptDialog open={open} onOpenChange={setOpen} />
    </>
  );
}

/**
 * The receiving side of a move someone else started: they paste the code
 * they were sent, read where the sandbox goes and what each side pays, and
 * accept. The server answers only someone who may stand on that side.
 */
function SandboxHandoffAcceptDialog(props: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
}): ReactNode {
  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      <DialogContent
        layout="banded"
        className="w-full min-w-0"
        style={DIALOG_STYLE}
        showCloseButton={false}
        data-testid="sandbox-handoff-accept-dialog"
      >
        {props.open ? (
          <SandboxHandoffAcceptFlow onClose={() => props.onOpenChange(false)} />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

function SandboxHandoffAcceptFlow(props: {
  readonly onClose: () => void;
}): ReactNode {
  const [draft, setDraft] = useState("");
  const [operationKey, setOperationKey] = useState<string | null>(null);
  const code = sandboxHandoffOperationKeySchema.safeParse(draft.trim());
  const status = useSandboxHandoffStatus(operationKey);
  const answer = status.data;
  const current = answer?.kind === "ok" ? answer.status : null;
  const parties: SandboxHandoffParties | null =
    current === null
      ? null
      : {
          kind: current.kind,
          sandboxName: "The sandbox",
          from: current.kind === "give" ? "its owner" : "the team",
          to: current.kind === "give" ? "your team" : "you",
        };
  return (
    <>
      <DialogHeader>
        <DialogTitle>Accept a move</DialogTitle>
        <DialogDescription>
          Paste the approval code you were sent.
        </DialogDescription>
      </DialogHeader>
      {current === null || parties === null ? (
        <>
          <div className="flex flex-col gap-1 px-5 py-3 text-ui-sm">
            <Label htmlFor="sandbox-handoff-code">Approval code</Label>
            <Input
              id="sandbox-handoff-code"
              value={draft}
              autoComplete="off"
              spellCheck={false}
              data-testid="sandbox-handoff-code"
              onChange={(event) => setDraft(event.target.value)}
            />
            {answer !== undefined && answer.kind !== "ok" ? (
              <p role="alert" className="text-ui-xs text-destructive">
                {sandboxHandoffRefusalLine(answer)}
              </p>
            ) : null}
          </div>
          <DialogFooter>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={props.onClose}
            >
              Cancel
            </Button>
            <Button
              type="button"
              size="sm"
              disabled={!code.success || status.isFetching}
              data-testid="sandbox-handoff-open-code"
              onClick={() => {
                if (code.success) setOperationKey(code.data);
              }}
            >
              {status.isFetching ? <Spinner /> : null}
              Continue
            </Button>
          </DialogFooter>
        </>
      ) : (
        <SandboxHandoffProgress
          status={current}
          parties={parties}
          side="destination"
          onClose={props.onClose}
          onStartAgain={null}
        />
      )}
    </>
  );
}

function Spinner(): ReactNode {
  return (
    <AgentSpinningDots
      className={undefined}
      testId={undefined}
      variant={undefined}
    />
  );
}
