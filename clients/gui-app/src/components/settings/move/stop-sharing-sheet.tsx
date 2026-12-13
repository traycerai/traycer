/**
 * Preview of what Personal manages on this computer, in two groups: the rows
 * that need a choice before Stop using Personal can complete, and the rows the
 * stop removes from this computer. Confirm stays disabled until every
 * needs-choice row is kept or removed. `changedRows` is non-null after the
 * host refused a stop because the preview changed: the rows that appeared
 * since, which need a choice. A sandbox's Switch to Local shows the same
 * preview in the sandbox's words.
 */
import { useMemo, useState, type ReactNode } from "react";
import {
  stopChoiceEntries,
  stopRemovedRows,
  stopRowAddress,
  stopSharingConfirmEnabled,
  type StopChoiceEntry,
  type StopChoiceMap,
  type StopManagedRow,
  type StopNeedsChoiceRow,
} from "@/components/settings/move/stop-sharing-choices";
import {
  STOP_CHOICES,
  STOP_SHARING_CONFIRM,
  STOP_SHARING_KEEP,
  STOP_SHARING_MANAGED_EMPTY,
  STOP_SHARING_NEEDS_CHOICE,
  STOP_SHARING_REMOVED,
  STOP_SHARING_REMOVED_LINE,
  STOP_SHARING_TITLE,
  stopChoiceReasonLine,
  stopPreviewChangedLine,
  stopSharingDescription,
  type StopChoice,
  type StopChoiceAction,
  type StopChoiceOrigin,
} from "@/components/settings/move/stop-sharing-copy";
import {
  SWITCH_CHOICES,
  SWITCH_MANAGED_EMPTY,
  SWITCH_NEEDS_CHOICE,
  SWITCH_NEEDS_CONNECTION,
  SWITCH_REMOVED,
  SWITCH_REMOVED_LINE,
  SWITCH_TO_LOCAL_CONFIRM,
  SWITCH_TO_LOCAL_EFFECT,
  switchChoiceReasonLine,
  switchPreviewChangedLine,
  switchToLocalTitle,
} from "@/components/settings/move/switch-to-local-copy";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { STOP_NEEDS_CONNECTION } from "@/lib/environment/computer-needs-connection";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

export type { StopChoice, StopChoiceEntry, StopManagedRow, StopNeedsChoiceRow };

/** `needs_connection`: the computer could not reach Traycer to read it (`computerNeedsConnection`). */
export type StopPreviewStatus =
  | "loading"
  | "ready"
  | "failed"
  | "needs_connection";

/** The preview's lines, in a computer's or a switching sandbox's words. */
interface PreviewCopy {
  readonly needsChoice: string;
  readonly choices: readonly StopChoiceAction[];
  readonly reasonLine: (
    origin: StopChoiceOrigin,
    usedBy: readonly string[],
  ) => string;
  readonly changedLine: (labels: readonly string[]) => string;
  readonly removed: string;
  readonly removedLine: string;
  readonly empty: string;
  readonly needsConnection: string;
}

const STOP_PREVIEW_COPY: PreviewCopy = {
  needsChoice: STOP_SHARING_NEEDS_CHOICE,
  choices: STOP_CHOICES,
  reasonLine: stopChoiceReasonLine,
  changedLine: stopPreviewChangedLine,
  removed: STOP_SHARING_REMOVED,
  removedLine: STOP_SHARING_REMOVED_LINE,
  empty: STOP_SHARING_MANAGED_EMPTY,
  needsConnection: STOP_NEEDS_CONNECTION,
};

const SWITCH_PREVIEW_COPY: PreviewCopy = {
  needsChoice: SWITCH_NEEDS_CHOICE,
  choices: SWITCH_CHOICES,
  reasonLine: switchChoiceReasonLine,
  changedLine: switchPreviewChangedLine,
  removed: SWITCH_REMOVED,
  removedLine: SWITCH_REMOVED_LINE,
  empty: SWITCH_MANAGED_EMPTY,
  needsConnection: SWITCH_NEEDS_CONNECTION,
};

export function StopSharingSheet(props: {
  readonly open: boolean;
  readonly hostName: string;
  /** A sandbox switching to Local, rather than a computer stopping. */
  readonly switchesToLocal: boolean;
  /** Why authn or the sandbox did not take the last press; null otherwise. */
  readonly refusal: string | null;
  readonly managed: readonly StopManagedRow[];
  readonly needsChoice: readonly StopNeedsChoiceRow[];
  readonly changedRows: readonly StopNeedsChoiceRow[] | null;
  readonly previewStatus: StopPreviewStatus;
  readonly confirmPending: boolean;
  readonly personalAccounts: ReactNode;
  readonly onOpenChange: (open: boolean) => void;
  readonly onStop: (choices: readonly StopChoiceEntry[]) => void;
}): ReactNode {
  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      {props.open ? (
        <StopSharingBody
          hostName={props.hostName}
          switchesToLocal={props.switchesToLocal}
          refusal={props.refusal}
          managed={props.managed}
          needsChoice={props.needsChoice}
          changedRows={props.changedRows}
          previewStatus={props.previewStatus}
          confirmPending={props.confirmPending}
          personalAccounts={props.personalAccounts}
          onOpenChange={props.onOpenChange}
          onStop={props.onStop}
        />
      ) : null}
    </Dialog>
  );
}

function StopSharingBody(props: {
  readonly hostName: string;
  readonly switchesToLocal: boolean;
  readonly refusal: string | null;
  readonly managed: readonly StopManagedRow[];
  readonly needsChoice: readonly StopNeedsChoiceRow[];
  readonly changedRows: readonly StopNeedsChoiceRow[] | null;
  readonly previewStatus: StopPreviewStatus;
  readonly confirmPending: boolean;
  readonly personalAccounts: ReactNode;
  readonly onOpenChange: (open: boolean) => void;
  readonly onStop: (choices: readonly StopChoiceEntry[]) => void;
}): ReactNode {
  const [choices, setChoices] = useState<StopChoiceMap>({});
  const previewReady = props.previewStatus === "ready";
  const confirmEnabled =
    previewReady && stopSharingConfirmEnabled(props.needsChoice, choices);
  const removed = useMemo(
    () => stopRemovedRows(props.managed, props.needsChoice),
    [props.managed, props.needsChoice],
  );
  const copy = props.switchesToLocal ? SWITCH_PREVIEW_COPY : STOP_PREVIEW_COPY;

  return (
    <DialogContent
      layout="banded"
      className="flex max-h-[min(85dvh,44rem)] w-[min(92vw,40rem)] flex-col overflow-hidden sm:max-w-none"
      data-testid="stop-sharing-sheet"
    >
      <StopSharingHeader
        hostName={props.hostName}
        switchesToLocal={props.switchesToLocal}
      />
      <div className="flex min-h-0 flex-col gap-4 overflow-y-auto px-5 pb-5">
        <RefusalLine refusal={props.refusal} />
        {props.previewStatus === "loading" ? (
          <p
            className="flex items-center gap-2 text-ui-sm text-muted-foreground"
            data-testid="stop-sharing-preview-loading"
          >
            Loading what Personal manages here
            <AgentSpinningDots
              className={undefined}
              testId={undefined}
              variant={undefined}
              tone="muted"
            />
          </p>
        ) : null}
        {props.previewStatus === "failed" ? (
          <p
            className="text-ui-sm text-muted-foreground"
            data-testid="stop-sharing-preview-failed"
          >
            Couldn't load what Personal manages here.
          </p>
        ) : null}
        {props.previewStatus === "needs_connection" ? (
          <p
            className="text-ui-sm text-muted-foreground"
            data-testid="stop-sharing-preview-needs-connection"
          >
            {copy.needsConnection}
          </p>
        ) : null}
        {previewReady ? (
          <>
            {props.changedRows !== null ? (
              <p
                className="rounded-md border border-warning/30 bg-warning/10 px-3 py-2 text-ui-sm text-warning-foreground"
                data-testid="stop-sharing-preview-changed"
              >
                {copy.changedLine(props.changedRows.map((row) => row.label))}
              </p>
            ) : null}
            {removed.length === 0 &&
            props.needsChoice.length === 0 &&
            props.personalAccounts === null ? (
              <p
                className="text-ui-sm text-muted-foreground"
                data-testid="stop-sharing-managed-empty"
              >
                {copy.empty}
              </p>
            ) : null}
            {props.needsChoice.length > 0 ? (
              <section data-testid="stop-sharing-needs-choice">
                <h3 className="mb-2 text-ui-sm font-medium text-foreground">
                  {copy.needsChoice}
                </h3>
                <ul className="flex flex-col gap-3">
                  {props.needsChoice.map((row) => (
                    <li
                      key={stopRowAddress(row)}
                      className="flex flex-col gap-1.5"
                      data-testid={`stop-sharing-choice-row-${row.kind}-${row.key}`}
                    >
                      <PreviewRow
                        label={row.label}
                        detail={row.detail}
                        testId={`stop-sharing-choice-label-${row.kind}-${row.key}`}
                      />
                      <p className="text-ui-xs text-muted-foreground">
                        {copy.reasonLine(row.origin, row.usedBy)}
                      </p>
                      <div className="flex flex-wrap gap-1.5">
                        {copy.choices.map((action) => {
                          const selected =
                            choices[stopRowAddress(row)] === action.choice;
                          return (
                            <Button
                              key={action.choice}
                              type="button"
                              size="xs"
                              variant="outline"
                              aria-pressed={selected}
                              disabled={props.confirmPending}
                              data-testid={`stop-sharing-choice-${row.kind}-${row.key}-${action.choice}`}
                              onClick={() =>
                                setChoices(
                                  selectChoice(
                                    choices,
                                    stopRowAddress(row),
                                    action.choice,
                                  ),
                                )
                              }
                            >
                              {action.label}
                            </Button>
                          );
                        })}
                      </div>
                    </li>
                  ))}
                </ul>
              </section>
            ) : null}
            {removed.length > 0 ? (
              <section data-testid="stop-sharing-managed">
                <h3 className="mb-1 text-ui-sm font-medium text-foreground">
                  {copy.removed}
                </h3>
                <p className="mb-2 text-ui-xs text-muted-foreground">
                  {copy.removedLine}
                </p>
                <ul className="flex flex-col gap-2">
                  {removed.map((row) => (
                    <PreviewRow
                      key={stopRowAddress(row)}
                      label={row.label}
                      detail={row.detail}
                      testId={`stop-sharing-managed-${row.kind}-${row.key}`}
                    />
                  ))}
                </ul>
              </section>
            ) : null}
            {props.personalAccounts}
          </>
        ) : null}
      </div>
      <DialogFooter>
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={props.confirmPending}
          data-testid="stop-sharing-keep"
          onClick={() => props.onOpenChange(false)}
        >
          {STOP_SHARING_KEEP}
        </Button>
        <Button
          type="button"
          size="sm"
          disabled={!confirmEnabled || props.confirmPending}
          data-testid="stop-sharing-confirm"
          onClick={() =>
            props.onStop(stopChoiceEntries(props.needsChoice, choices))
          }
        >
          {props.switchesToLocal
            ? SWITCH_TO_LOCAL_CONFIRM
            : STOP_SHARING_CONFIRM}
          {props.confirmPending ? (
            <AgentSpinningDots
              className={undefined}
              testId={undefined}
              variant={undefined}
              tone="muted"
            />
          ) : null}
        </Button>
      </DialogFooter>
    </DialogContent>
  );
}

function StopSharingHeader(props: {
  readonly hostName: string;
  readonly switchesToLocal: boolean;
}): ReactNode {
  return (
    <DialogHeader>
      <DialogTitle>
        {props.switchesToLocal
          ? switchToLocalTitle(props.hostName)
          : STOP_SHARING_TITLE}
      </DialogTitle>
      <DialogDescription>
        {props.switchesToLocal
          ? SWITCH_TO_LOCAL_EFFECT
          : stopSharingDescription(props.hostName)}
      </DialogDescription>
    </DialogHeader>
  );
}

function RefusalLine(props: { readonly refusal: string | null }): ReactNode {
  return props.refusal === null ? null : (
    <p
      role="alert"
      className="rounded-md border border-warning/30 bg-warning/10 px-3 py-2 text-ui-sm text-warning-foreground"
      data-testid="stop-sharing-refusal"
    >
      {props.refusal}
    </p>
  );
}

function PreviewRow(props: {
  readonly label: string;
  readonly detail: string | null;
  readonly testId: string;
}): ReactNode {
  return (
    <div data-testid={props.testId}>
      <p className="text-ui-sm text-foreground">{props.label}</p>
      {props.detail !== null ? (
        <p className="text-ui-xs text-muted-foreground">{props.detail}</p>
      ) : null}
    </div>
  );
}

function selectChoice(
  current: StopChoiceMap,
  address: string,
  choice: StopChoice,
): StopChoiceMap {
  return { ...current, [address]: choice };
}
