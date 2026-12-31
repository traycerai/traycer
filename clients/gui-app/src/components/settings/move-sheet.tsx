import {
  displayMoveRow,
  isGithubConnector,
} from "@/components/settings/move/connector-labels";
import { useMoveGithubLogins } from "@/components/settings/move/use-move-github-logins";
import {
  Fragment,
  useCallback,
  useEffect,
  useState,
  type ReactNode,
} from "react";
import { isMoveNotAwaiting } from "@traycer-clients/shared/environment/environment-move-flow";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { ChevronRight } from "lucide-react";
import {
  GUIDE_DIFFERS_NOTE,
  MOVE_DISCLOSURE,
  MOVE_DISCLOSURE_VERSION,
  MOVE_SECTIONS,
  moveKeyChoices,
  moveRecipientSentence,
  moveItemChoiceKey,
  moveRowChoices,
  movesSectionRows,
  movesSummary,
  MOVE_SHEET_DESCRIPTION,
  notAwaitingLine,
  nothingToMoveLine,
  PLAN_CHANGED_TEXT,
  planMovesASecret,
  planMovesNothing,
  rowsLeftHere,
  STAYS_MCP_SERVERS_TITLE,
  staysRowsByName,
  type MoveChoices,
  type MoveKeyChoice,
  type MovePlan,
  type MoveRow,
  type MovesSectionRow,
} from "@/components/settings/move-sheet-model";
import { needsUpdateSubtitle } from "@/components/settings/environment/environment-picker-model";
import { useHostsRunningPersonal } from "@/components/settings/environment/use-hosts-running-configuration";
import type { HostsRunningConfiguration } from "@/components/settings/environment/hosts-running-configuration-model";
import { TeamReadFailed } from "@/components/settings/environment/team-read-failed";
import { dataHandlingNoticeText } from "@/components/settings/members/data-handling-notice-text";
import { HowTraycerHandlesThis } from "@/components/settings/members/how-traycer-handles-this";
import { moveRowLabel } from "@/components/settings/personal/personal-page-status";
import { answeredThisOpening } from "@/components/settings/move/answered-this-opening";
import { useStatusReadFromNow } from "@/components/settings/move/use-status-read-from-now";
import type { EnvironmentStatusResponseV13 } from "@traycer/protocol/host/environment-schemas";
import {
  moveAttemptUnderWay,
  moveHasStopped,
} from "@/lib/environment/move-in-progress";
import {
  useMoveRerun,
  type MoveRerun,
} from "@/components/settings/move/use-move-rerun";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { usePersonalEnvironment } from "@/hooks/environment/use-addressed-environment";
import { useEnvironmentMoveStartMutation } from "@/hooks/environment/use-environment-move-start-mutation";
import { ownExecutablesToSave } from "@/lib/environment/move-own-executables";
import {
  stageNeedsConnection,
  MOVE_NEEDS_CONNECTION,
} from "@/lib/environment/computer-needs-connection";
import { usePersonalForMoveQuery } from "@/hooks/environment/use-personal-for-move-query";
import type {
  PersonalForMove,
  PersonalForMoveRead,
} from "@traycer-clients/shared/environment/personal-for-move";
import { useHostClientForHostId } from "@/hooks/host/use-host-client-for-host-id";
import { useHostQuery } from "@/hooks/host/use-host-query";
import { redialHostForRetry } from "@/lib/host/session-connectivity";
import { useHostMethodSupport } from "@/hooks/host/use-host-supports-method";
import type { HostRpcRegistry } from "@/lib/host";
import { ignoreError } from "@/lib/browser-view/ignore-error";
import { useMoveProgressDialogStore } from "@/stores/settings/move-progress-dialog-store";
import {
  useMoveSheetStore,
  type MoveSheetTarget,
} from "@/stores/settings/move-sheet-store";

const MOVE_START_FAILED = "Couldn't start the move.";

/**
 * Show the computer's plan before starting a move. Accept stages it,
 * records consent with authn under the person's sign-in and starts the
 * move, even for an empty plan. Not now closes without giving consent.
 * Mount once app-wide and name the other computers running Personal.
 */
export function MoveSheet(): ReactNode {
  const target = useMoveSheetStore((state) => state.target);
  const closeSheet = useMoveSheetStore((state) => state.closeSheet);
  return (
    <Dialog
      open={target !== null}
      onOpenChange={(open) => {
        if (!open) closeSheet();
      }}
    >
      <DialogContent
        layout="banded"
        className="flex max-h-[min(85dvh,44rem)] w-[min(92vw,40rem)] flex-col overflow-hidden sm:max-w-none"
      >
        {target === null ? null : (
          <MoveSheetBody
            key={target.hostId}
            target={target}
            onClose={closeSheet}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

/**
 * A new Personal can be absent from the list until it refreshes.
 * In that case use the id created by /me for both the plan and Accept.
 */
function movePersonal(
  listed: { readonly environmentId: string | null; readonly absent: boolean },
  read: PersonalForMoveRead | null | undefined,
): {
  readonly environmentId: string | null;
  readonly comparison: PersonalForMove | { readonly personal: null };
  /** No Personal is listed and `/me` could not be read: nothing names it. */
  readonly unnamed: boolean;
} {
  const comparison = read?.comparison ?? { personal: null };
  if (listed.environmentId !== null)
    return { environmentId: listed.environmentId, comparison, unnamed: false };
  return {
    environmentId: listed.absent ? (read?.environmentId ?? null) : null,
    comparison,
    unnamed: listed.absent && read === null,
  };
}

function MoveSheetBody(props: {
  readonly target: MoveSheetTarget;
  readonly onClose: () => void;
}): ReactNode {
  const { target } = props;
  // Read only while the sheet is open: the same reads the Environment
  // dropdown makes, which the app-wide mount must not hold open otherwise.
  const runningPersonal = useHostsRunningPersonal(true);
  // The same `environment.list` read the host list waits on, so its failure
  // is the host list's, with that list's Retry.
  const personal = usePersonalEnvironment(true);
  const client = useHostClientForHostId(target.hostId);
  const supported = useHostMethodSupport(
    target.hostId,
    "environment.move.plan",
  );
  // The computer draws the sheet against what this app read of Personal, on
  // the person's own sign-in; the plan waits for that read.
  const personalRead = usePersonalForMoveQuery(supported === true);
  const { environmentId, comparison, unnamed } = movePersonal(
    personal,
    personalRead.data,
  );
  const rerun = useMoveRerun(client, target.hostId);
  const plan = useHostQuery<HostRpcRegistry, "environment.move.plan">({
    cacheKeyIdentity: rerun.planKey,
    client,
    method: "environment.move.plan",
    params: {
      target: { kind: "personal", environmentId: environmentId ?? "" },
      ...comparison,
      savesExecutables: true,
    },
    options: {
      enabled:
        supported === true &&
        environmentId !== null &&
        personalRead.data !== undefined &&
        rerun.planReadable,
      refetchOnWindowFocus: false,
      // Every opening reads the plan again, however recent the cached one.
      staleTime: 0,
    },
  });
  // Held here, above the `Details` fold, so a choice made inside it outlives
  // the fold closing, and the fold's own state outlives a plan read again.
  const [choices, setChoices] = useState<MoveChoices>(() => new Map());
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [planChanged, setPlanChanged] = useState(false);
  const [notAwaiting, setNotAwaiting] = useState(false);
  const accept = useEnvironmentMoveStartMutation(client, (error) =>
    stageNeedsConnection(error) ? MOVE_NEEDS_CONNECTION : MOVE_START_FAILED,
  );
  const openProgress = useMoveProgressDialogStore((state) => state.openDialog);
  const { onClose } = props;
  // A resumed move already has consent. Go straight to progress.
  const { resumed } = rerun;
  useEffect(() => {
    if (!resumed) return;
    onClose();
    openProgress(target);
  }, [resumed, onClose, openProgress, target]);
  // `null` takes a Moves row's choice back: it moves as planned.
  const choose = (key: string, choice: MoveKeyChoice | null): void => {
    setChoices((current) => {
      const next = new Map(current);
      if (choice === null) next.delete(key);
      else next.set(key, choice);
      return next;
    });
  };
  const send = (data: MovePlan, environmentId: string): void => {
    accept.mutate(
      {
        hostId: target.hostId,
        target: { kind: "personal", environmentId },
        planHash: data.planHash,
        keyChoices: moveKeyChoices(data, choices),
        ...comparison,
        savesExecutables: true,
        ownExecutables: ownExecutablesToSave(data.rows.moves),
      },
      {
        onSuccess: (result) => {
          if (result.kind === "sign_in_changed") return;
          if (result.kind === "plan_changed" || result.kind === "refused") {
            // A refusal also requires a fresh comparison with Personal.
            void personalRead.refetch().catch(ignoreError);
            setPlanChanged(true);
            setChoices(new Map());
            return;
          }
          if (result.kind === "not_awaiting") {
            setNotAwaiting(true);
            return;
          }
          props.onClose();
          openProgress(target);
        },
      },
    );
  };
  // Retry a missing Personal read first unless a stopped move needs a
  // rerun. A new comparison triggers a new plan query. If the read
  // fails again, retry the same plan. Ignore cached answers until
  // this opening's read finishes.
  const planAnswered = answeredThisOpening(plan);
  const { movedOn, refusal } = planRefusal(
    plan,
    planAnswered,
    rerun,
    notAwaiting,
  );
  const showProgress = useCallback(() => {
    onClose();
    openProgress(target);
  }, [onClose, openProgress, target]);
  const retryPlan = (): void => {
    redialHostForRetry(target.hostId);
    if (rerun.stopped && refusal !== null) {
      rerun.rerun(() => {
        setChoices(new Map());
        setNotAwaiting(false);
      });
      return;
    }
    // An Accept answered with no move waiting: the plan read again decides.
    setNotAwaiting(false);
    if (personalRead.data !== null) {
      void plan.refetch().catch(ignoreError);
      return;
    }
    void personalRead
      .refetch()
      .then((reread) => (reread.data === null ? plan.refetch() : undefined))
      .catch(ignoreError);
  };
  const reachedHostNames = runningPersonal.hosts
    .filter((host) => host.hostId !== target.hostId)
    .map((host) => host.name);
  // Who the settings reach is said, and the plan offered, only once the
  // host list has answered: an unread list is not "no other computer".
  const shownPlan = planOnceReachKnown({
    running: runningPersonal,
    plan: plan.data,
    refused: refusal !== null,
    movedOn,
    readable: rerun.planReadable,
    answered: planAnswered,
  });
  const versionDiffers = disclosureDiffers(shownPlan);
  return (
    <>
      <DialogHeader>
        <DialogTitle>Move {target.hostName} to Personal?</DialogTitle>
        <DialogDescription data-testid="move-sheet-description">
          <span className="block empty:hidden">{target.purpose}</span>
          {MOVE_SHEET_DESCRIPTION}
        </DialogDescription>
      </DialogHeader>
      <div
        className="flex min-h-0 flex-col gap-4 overflow-y-auto px-5 pb-5"
        data-testid="move-sheet"
      >
        {shownPlan === null ? null : (
          <MovePlanSummary
            plan={shownPlan}
            hostName={target.hostName}
            choices={choices}
          />
        )}
        {supported === false || versionDiffers ? (
          <p className="text-ui-sm text-muted-foreground">
            {needsUpdateSubtitle(target.hostName)}
          </p>
        ) : null}
        <PlanRefusedLine
          refusal={refusal}
          testId={undefined}
          pending={rerun.pending}
          onRetry={retryPlan}
        />
        <HostListReadFailed running={runningPersonal} />
        <PersonalUnnamedLine shown={unnamed} onRetry={retryPlan} />
        <PlanLoading
          shown={
            supported === true &&
            !movedOn &&
            shownPlan === null &&
            runningPersonal.state !== "failed" &&
            !unnamed &&
            refusal === null
          }
        />
        {planChanged ? (
          <p
            role="status"
            className="rounded-md border border-info/30 bg-info/10 px-3 py-2 text-ui-sm text-info-foreground"
            data-testid="move-sheet-plan-changed"
          >
            {PLAN_CHANGED_TEXT}
          </p>
        ) : null}
        {movedOn ? (
          <MovedOnState
            client={client}
            hostId={target.hostId}
            hostName={target.hostName}
            onMoveUnderWay={showProgress}
            onNotThisMove={onClose}
            refusal={notAwaitingRefusal(planAnswered, plan.error)}
            pending={rerun.pending}
            onRetry={retryPlan}
          />
        ) : null}
        {shownPlan === null ? null : (
          <MovePlanDetails
            environmentId={environmentId}
            plan={shownPlan}
            choices={choices}
            reachedHostNames={reachedHostNames}
            onChoose={choose}
            open={detailsOpen}
            onOpenChange={setDetailsOpen}
          />
        )}
      </div>
      <DialogFooter>
        <Button
          type="button"
          variant="ghost"
          data-testid="move-sheet-not-now"
          onClick={props.onClose}
        >
          Not now
        </Button>
        <MoveAcceptButton
          plan={shownPlan}
          environmentId={environmentId}
          pending={accept.isPending}
          onAccept={send}
        />
      </DialogFooter>
    </>
  );
}

/**
 * When consent is no longer pending, use fresh status. Show progress for
 * this Personal move even when done. Close for a team computer or a
 * different or unidentified move underway. Otherwise show nothing moved.
 * For a stopped Personal move, wait for planRefusal's Retry line instead.
 * If status is unreadable, keep the original refusal and Retry.
 */
function MovedOnState(props: {
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly hostId: string;
  readonly hostName: string;
  readonly onMoveUnderWay: () => void;
  readonly onNotThisMove: () => void;
  readonly refusal: string;
  readonly pending: boolean;
  readonly onRetry: () => void;
}): ReactNode {
  const { onMoveUnderWay, onNotThisMove } = props;
  const { data, unread } = useStatusReadFromNow(props.client, props.hostId);
  const reading = data === null ? null : movedOnReading(data);
  useEffect(() => {
    if (reading === "this_move") onMoveUnderWay();
    else if (reading === "not_this_move") onNotThisMove();
  }, [reading, onMoveUnderWay, onNotThisMove]);
  if (!unread && reading !== "nothing") return <PlanLoading shown />;
  // Retry reads the plan again: the computer may yet wait for the person.
  return (
    <PlanRefusedLine
      refusal={unread ? props.refusal : notAwaitingLine(props.hostName)}
      testId={unread ? undefined : "move-sheet-not-awaiting"}
      pending={props.pending}
      onRetry={props.onRetry}
    />
  );
}

/**
 * A team computer is no longer the person's to move. Trust the attempt
 * target to identify Personal, never infer it from an older host's
 * unnamed attempt. While stopped, wait for planRefusal's Retry line.
 */
function movedOnReading(
  status: EnvironmentStatusResponseV13,
): "this_move" | "stopped" | "nothing" | "not_this_move" {
  if (status.principal?.kind === "team") return "not_this_move";
  const underWay = moveAttemptUnderWay(status);
  if (status.move?.target?.kind === "personal") {
    if (moveHasStopped(status)) return "stopped";
    if (underWay || status.move.state === "done") return "this_move";
  }
  return underWay ? "not_this_move" : "nothing";
}

function disclosureDiffers(plan: MovePlan | null): boolean {
  return plan !== null && plan.disclosureVersion !== MOVE_DISCLOSURE_VERSION;
}

/** Hide Accept for incompatible disclosures. Disable it until a plan loads. */
function MoveAcceptButton(props: {
  readonly plan: MovePlan | null;
  readonly environmentId: string | null;
  readonly pending: boolean;
  readonly onAccept: (plan: MovePlan, environmentId: string) => void;
}): ReactNode {
  const { plan, environmentId } = props;
  if (disclosureDiffers(plan)) return null;
  return (
    <Button
      type="button"
      data-testid="move-sheet-accept"
      disabled={plan === null || environmentId === null || props.pending}
      onClick={() => {
        if (plan !== null && environmentId !== null)
          props.onAccept(plan, environmentId);
      }}
    >
      Move to Personal
      {props.pending ? (
        <AgentSpinningDots
          className={undefined}
          testId={undefined}
          variant={undefined}
          tone="muted"
        />
      ) : null}
    </Button>
  );
}

/**
 * Wait for the host list and this opening's plan. A refusal or the end
 * of the consent wait can leave an obsolete plan in the cache.
 */
function planOnceReachKnown(read: {
  readonly running: HostsRunningConfiguration;
  readonly plan: MovePlan | undefined;
  readonly refused: boolean;
  readonly movedOn: boolean;
  readonly readable: boolean;
  readonly answered: boolean;
}): MovePlan | null {
  return read.running.state === "ready" &&
    read.plan !== undefined &&
    !read.refused &&
    !read.movedOn &&
    read.readable &&
    read.answered
    ? read.plan
    : null;
}

/**
 * A stopped move or a retry that stopped again can still offer Retry.
 * Otherwise, when consent is no longer pending, defer to fresh status.
 */
function planRefusal(
  plan: { readonly error: { readonly message: string } | null },
  answered: boolean,
  rerun: Pick<MoveRerun, "stoppedAgain" | "stoppedLine">,
  acceptNotAwaiting: boolean,
): { readonly movedOn: boolean; readonly refusal: string | null } {
  const refused = answered ? plan.error : null;
  const notAwaiting = acceptNotAwaiting || isMoveNotAwaiting(refused);
  if (rerun.stoppedLine !== null && (notAwaiting || rerun.stoppedAgain))
    return { movedOn: false, refusal: rerun.stoppedLine };
  if (notAwaiting) return { movedOn: true, refusal: null };
  return { movedOn: false, refusal: refused?.message ?? null };
}

/**
 * The refusal that brought the sheet to its moved-on state: this opening's
 * refused plan, or else the Accept that found no move waiting.
 */
function notAwaitingRefusal(
  answered: boolean,
  error: { readonly message: string } | null,
): string {
  return answered && error !== null ? error.message : MOVE_START_FAILED;
}

function PlanRefusedLine(props: {
  readonly refusal: string | null;
  readonly testId: string | undefined;
  readonly pending: boolean;
  readonly onRetry: () => void;
}): ReactNode {
  if (props.refusal === null) return null;
  return (
    <div
      role="status"
      data-testid={props.testId}
      className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-warning/30 bg-warning/10 px-3 py-2 text-ui-sm text-warning-foreground"
    >
      <span className="min-w-0">{props.refusal}</span>
      <PlanRetryButton pending={props.pending} onRetry={props.onRetry} />
    </div>
  );
}

function PlanLoading(props: { readonly shown: boolean }): ReactNode {
  if (!props.shown) return null;
  return (
    <AgentSpinningDots
      className={undefined}
      testId="move-sheet-loading"
      variant={undefined}
      tone="muted"
    />
  );
}

/** The refused plan's Retry; busy while a stopped move is started again. */
function PlanRetryButton(props: {
  readonly pending: boolean;
  readonly onRetry: () => void;
}): ReactNode {
  return (
    <Button
      type="button"
      size="sm"
      variant="ghost"
      disabled={props.pending}
      onClick={props.onRetry}
    >
      Retry
      {props.pending ? (
        <AgentSpinningDots
          className={undefined}
          testId={undefined}
          variant={undefined}
          tone="muted"
        />
      ) : null}
    </Button>
  );
}

const PERSONAL_UNREAD_LINE = "Couldn't read which computers run Personal.";

/**
 * With no listed Personal, retry /me before asking for a plan.
 */
function PersonalUnnamedLine(props: {
  readonly shown: boolean;
  readonly onRetry: () => void;
}): ReactNode {
  if (!props.shown) return null;
  return (
    <TeamReadFailed message={PERSONAL_UNREAD_LINE} onRetry={props.onRetry} />
  );
}

function HostListReadFailed(props: {
  readonly running: HostsRunningConfiguration;
}): ReactNode {
  if (props.running.state !== "failed") return null;
  return (
    <TeamReadFailed
      message={PERSONAL_UNREAD_LINE}
      onRetry={props.running.retry}
    />
  );
}

function MovePlanSummary(props: {
  readonly plan: MovePlan;
  readonly hostName: string;
  readonly choices: MoveChoices;
}): ReactNode {
  const moving = movesSectionRows(props.plan, props.choices);
  // Every Moves row left on this computer: no box, as no Moves section.
  if (!planMovesNothing(props.plan) && moving.length === 0) return null;
  return (
    <section className="flex flex-col gap-1 rounded-md border px-3 py-2">
      <h3 className="font-medium text-ui-sm">Moves to Personal</h3>
      {planMovesNothing(props.plan) ? (
        <p className="text-ui-sm" data-testid="move-sheet-nothing-to-move">
          {nothingToMoveLine(props.hostName)}
        </p>
      ) : (
        <p className="text-ui-sm" data-testid="move-sheet-moves-summary">
          {movesSummary(moving)}
        </p>
      )}
    </section>
  );
}

function MovePlanDetails(props: {
  readonly environmentId: string | null;
  readonly plan: MovePlan;
  readonly choices: MoveChoices;
  readonly reachedHostNames: readonly string[];
  readonly onChoose: (key: string, choice: MoveKeyChoice | null) => void;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
}): ReactNode {
  const { plan, choices } = props;
  const { rows } = plan;
  const needsGithub = Object.values(rows).some((section) =>
    section.some(isGithubConnector),
  );
  const logins = useMoveGithubLogins(
    needsGithub ? props.environmentId : null,
    null,
  );
  const display = (row: MoveRow) => displayMoveRow(row, logins);
  const movesNothing = planMovesNothing(plan);
  const moving = movesSectionRows(plan, choices).map((entry) => ({
    ...entry,
    row: display(entry.row),
  }));
  const leftHere = rowsLeftHere(plan, choices);
  const storesASecret = planMovesASecret(plan, choices);
  return (
    <Collapsible open={props.open} onOpenChange={props.onOpenChange}>
      <CollapsibleTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          data-testid="move-sheet-details"
        >
          <ChevronRight className="size-3.5" aria-hidden />
          Details
        </Button>
      </CollapsibleTrigger>
      <CollapsibleContent className="flex flex-col gap-4 pt-2">
        {moving.length === 0 ? null : (
          <MovesSection rows={moving} onChoose={props.onChoose} />
        )}
        {MOVE_SECTIONS.map((section) => {
          const stays = section.rows === "staysOnThisComputer";
          const sectionRows = rows[section.rows].map(display);
          const chosen = stays ? leftHere : [];
          // A sheet that moves nothing says so in its own line instead.
          const hidden =
            sectionRows.length + chosen.length === 0 &&
            (section.empty === null || movesNothing);
          return hidden ? null : (
            <MoveSection
              key={section.rows}
              testId={`move-sheet-${section.rows}`}
              title={section.title}
              rows={sectionRows}
              namesMcpServers={stays}
              chosen={chosen}
              onTakeBack={(row) => props.onChoose(moveItemChoiceKey(row), null)}
              empty={section.empty ?? ""}
              detailSeparator={section.detailSeparator}
            />
          );
        })}
        {plan.guideDiffers ? (
          // In no section and with no choice: the move never puts this guide
          // over Personal's.
          <p
            className="text-ui-sm text-muted-foreground"
            data-testid="move-sheet-guide-differs"
          >
            {GUIDE_DIFFERS_NOTE}
          </p>
        ) : null}
        {movesNothing ? null : (
          <div className="flex flex-col gap-1">
            {storesASecret ? (
              <p
                className="text-ui-sm text-muted-foreground"
                data-testid="move-sheet-disclosure"
              >
                {`${MOVE_DISCLOSURE} ${moveRecipientSentence(props.reachedHostNames)}`}
              </p>
            ) : null}
            <HowTraycerHandlesThis noticeText={dataHandlingNoticeText()} />
          </div>
        )}
      </CollapsibleContent>
    </Collapsible>
  );
}

function MovesSection(props: {
  readonly rows: readonly MovesSectionRow[];
  readonly onChoose: (key: string, choice: MoveKeyChoice | null) => void;
}): ReactNode {
  return (
    <section className="flex flex-col gap-1" data-testid="move-sheet-moves">
      <SectionTitle
        title="Moves to Personal"
        count={props.rows.length}
        testId="move-sheet-moves-count"
      />
      <ul className="flex flex-col gap-2">
        {props.rows.map((entry) => (
          <MovesRow
            key={`${entry.row.kind}:${entry.row.key}:${entry.row.os ?? ""}`}
            entry={entry}
            onChoose={(choice) => props.onChoose(entry.choiceKey, choice)}
          />
        ))}
      </ul>
    </section>
  );
}

function SectionTitle(props: {
  readonly title: string;
  readonly count: number;
  readonly testId: string;
}): ReactNode {
  return (
    <h3 className="font-medium text-ui-sm">
      {props.title}{" "}
      <span className="text-muted-foreground" data-testid={props.testId}>
        {props.count}
      </span>
    </h3>
  );
}

function MovesRow(props: {
  readonly entry: MovesSectionRow;
  readonly onChoose: (choice: MoveKeyChoice | null) => void;
}): ReactNode {
  const { entry } = props;
  const offers = moveRowChoices(entry.row);
  return (
    <li className="flex flex-col gap-1" data-testid="move-sheet-moves-row">
      <span className="text-ui-sm">
        {moveRowLabel(entry.row)}
        {entry.row.detail === null ? null : (
          <span className="text-muted-foreground"> · {entry.row.detail}</span>
        )}
      </span>
      {offers.stays ? (
        <div className="flex flex-wrap gap-2">
          <Button
            type="button"
            size="sm"
            variant="outline"
            aria-pressed={false}
            onClick={() => props.onChoose("stays")}
          >
            Leave on this computer only
          </Button>
        </div>
      ) : null}
    </li>
  );
}

/**
 * List rows the person chose to keep after the section's own rows.
 * The pressed button undoes that choice. Group MCP names on one line
 * only in the section for settings staying on this computer.
 */
function MoveSection(props: {
  readonly testId: string;
  readonly title: string;
  readonly rows: readonly MoveRow[];
  readonly namesMcpServers: boolean;
  readonly chosen: readonly MoveRow[];
  readonly onTakeBack: (row: MoveRow) => void;
  readonly empty: string;
  readonly detailSeparator: string | null;
}): ReactNode {
  const count = props.rows.length + props.chosen.length;
  const { mcpServerNames, others } = props.namesMcpServers
    ? staysRowsByName(props.rows)
    : { mcpServerNames: [], others: props.rows };
  return (
    <section className="flex flex-col gap-1" data-testid={props.testId}>
      <SectionTitle
        title={props.title}
        count={count}
        testId={`${props.testId}-count`}
      />
      {count === 0 ? (
        <p className="text-ui-sm text-muted-foreground">{props.empty}</p>
      ) : (
        <ul className="flex flex-col gap-1">
          {mcpServerNames.length === 0 ? null : (
            <li
              className="text-ui-sm"
              data-testid={`${props.testId}-mcp-servers`}
            >
              <span>{STAYS_MCP_SERVERS_TITLE}</span>{" "}
              {mcpServerNames.map((name, index) => (
                <Fragment key={`${String(index)}:${name}`}>
                  {index === 0 ? null : ", "}
                  <span className="text-muted-foreground">{name}</span>
                </Fragment>
              ))}
            </li>
          )}
          {others.map((row) => (
            <li
              key={`${row.kind}:${row.key}:${row.os ?? ""}`}
              className="text-ui-sm"
            >
              <MoveRowText row={row} separator={props.detailSeparator} />
            </li>
          ))}
          {props.chosen.map((row) => (
            <li
              key={`chosen:${row.kind}:${row.key}:${row.os ?? ""}`}
              className="flex flex-col gap-1 text-ui-sm"
              data-testid="move-sheet-left-here-row"
            >
              <span>{moveRowLabel(row)}</span>
              <div className="flex flex-wrap gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  aria-pressed
                  onClick={() => props.onTakeBack(row)}
                >
                  Leave on this computer only
                </Button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** A row's label and detail; a detail that names the item stands alone. */
function MoveRowText(props: {
  readonly row: MoveRow;
  readonly separator: string | null;
}): ReactNode {
  const { row, separator } = props;
  if (row.detail === null) return moveRowLabel(row);
  if (separator === null) return row.detail;
  return (
    <>
      {moveRowLabel(row)}
      <span className="text-muted-foreground">
        {separator}
        {row.detail}
      </span>
    </>
  );
}
