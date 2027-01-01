import { useId, useState, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { HostReportedSessionsList } from "@/components/hosts/sandbox-reported-sessions";
import { useRunnerHost } from "@/providers/use-runner-host";
import { useOpenLink } from "@/lib/links/open-link";
import type {
  TraycerRemoved,
  TraycerRemovalCheck,
} from "@traycer-clients/shared/platform/runner-host";
import {
  failedRemovalCheck,
  removalCheckQuery,
  removalWork,
  type RemovalWork,
} from "@/components/settings/host-scope/removal-check";
import {
  useRemovalConfirmOpen,
  type TraycerRemoval,
} from "@/components/settings/host-scope/use-traycer-removal";
import { HOST_OVERVIEW } from "@/components/settings/panels/host-overview.definitions";
import { SettingsRow } from "@/components/settings/settings-row";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { ConfirmDestructiveDialog } from "@/components/ui/confirm-destructive-dialog";
import { requestAppQuit } from "@/lib/desktop-app-lifecycle";

export function RemoveTraycerDialog(props: {
  readonly removal: TraycerRemoval;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
}): ReactNode {
  const { uninstall, canEdit } = props.removal;
  const open = useRemovalConfirmOpen(
    props.open,
    canEdit || uninstall.isPending,
    props.onOpenChange,
  );
  return open ? (
    <OpenRemovalDialog
      removal={props.removal}
      onOpenChange={props.onOpenChange}
    />
  ) : null;
}

// A fresh query on every open prevents a previous empty answer enabling a
// second removal before this computer has answered again.
function OpenRemovalDialog(props: {
  readonly removal: TraycerRemoval;
  readonly onOpenChange: (open: boolean) => void;
}): ReactNode {
  const { uninstall, blockedReason, canEditNow } = props.removal;
  const { hostManagement } = useRunnerHost();
  const openLink = useOpenLink();
  const queryClient = useQueryClient();
  const query = removalCheckQuery(hostManagement, useId());
  const check = useQuery({ ...query, enabled: !uninstall.isPending });
  const answer = check.isError ? UNKNOWN_CHECK : check.data;
  const work = answer === undefined ? null : removalWork(answer);
  const stillWorking = useStillWorking(work !== null, check.dataUpdatedAt);
  const failed = answer === undefined ? null : failedRemovalCheck(answer);
  // After an attempt, only an answer read since then can allow another one.
  const current =
    !uninstall.isPending && check.dataUpdatedAt > uninstall.submittedAt;
  const guidance = removalGuidance(answer, uninstall, failed, stillWorking);
  const clear = answer !== undefined && work === null && failed === null;
  const allowed = clear && current && blockedReason === null;
  const refresh = () => {
    void check.refetch();
  };
  return (
    <ConfirmDestructiveDialog
      blockedReason={allowed ? null : (blockedReason ?? "")}
      open
      onOpenChange={props.onOpenChange}
      title="Remove Traycer from this computer?"
      description="This stops and removes Traycer's background host and services and won't reinstall them automatically. Your agents, history and credentials stay on this computer - you can reinstall anytime from Settings."
      cascadeSummary={null}
      beforeCancel={
        guidance.help ? (
          <Button
            type="button"
            variant="link"
            size="inline"
            className="mr-auto shrink whitespace-normal underline"
            onClick={() =>
              void openLink(
                "https://docs.traycer.ai/install#removal-help",
                "docs",
                null,
              )
            }
          >
            Removal help
          </Button>
        ) : null
      }
      actionLabel="Remove Traycer"
      isPending={uninstall.isPending}
      onConfirm={() => {
        if (!allowed || !canEditNow()) return;
        // A check already on its way would answer from before this attempt.
        void queryClient.cancelQueries({ queryKey: query.queryKey });
        uninstall.mutate(undefined, {
          onSuccess: (result) => {
            if (result.kind !== "declined") props.onOpenChange(false);
            else refresh();
          },
          onError: refresh,
        });
      }}
    >
      <RemovalNotice
        work={work}
        failed={guidance.message}
        retryDisabled={check.isFetching || uninstall.isPending}
        onRetry={refresh}
        onNavigate={() => props.onOpenChange(false)}
      />
    </ConfirmDestructiveDialog>
  );
}

// A fresh relaunching answer allows another attempt. Keep the last
// refusal visible until the host publishes or the check changes.
function removalGuidance(
  answer: TraycerRemovalCheck | undefined,
  uninstall: TraycerRemoval["uninstall"],
  failed: string | null,
  stillWorking: boolean,
) {
  if (answer?.kind === "relaunching")
    return {
      help: true,
      message:
        uninstall.data?.kind === "declined" ? uninstall.data.message : null,
    };
  return { help: failed !== null || stillWorking, message: failed };
}

const UNKNOWN_CHECK: TraycerRemovalCheck = { kind: "unknown" };

/** Whether work was still there at a later check than the one that found it. */
function useStillWorking(working: boolean, checkedAt: number): boolean {
  const [since, setSince] = useState<number | null>(null);
  if (working && since === null) setSince(checkedAt);
  if (!working && since !== null) setSince(null);
  return working && since !== null && checkedAt > since;
}

/** Why the removal is off: open work, or a check without an answer. */
function RemovalNotice(props: {
  readonly work: RemovalWork | null;
  readonly failed: string | null;
  readonly retryDisabled: boolean;
  readonly onRetry: () => void;
  readonly onNavigate: () => void;
}): ReactNode {
  const { work, failed } = props;
  if (work === null && failed === null) return null;
  return (
    <div
      className="mx-5 mb-4 space-y-1.5 rounded-md border border-border bg-muted/30 px-3 py-2 text-ui-sm"
      aria-live="polite"
    >
      {work !== null ? (
        <RemovalWorkLines work={work} onNavigate={props.onNavigate} />
      ) : (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span>{failed}</span>
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={props.onRetry}
            disabled={props.retryDisabled}
          >
            Try again
          </Button>
        </div>
      )}
    </div>
  );
}

function RemovalWorkLines(props: {
  readonly work: RemovalWork;
  readonly onNavigate: () => void;
}): ReactNode {
  const { check, summary, named, oneLine } = props.work;
  return (
    <>
      <p className="font-medium">Running sessions</p>
      <div
        className={
          oneLine ? "flex flex-wrap items-baseline gap-x-1" : undefined
        }
      >
        <span>
          {summary}
          {oneLine ? " ·" : null}
        </span>
        {named ? (
          <HostReportedSessionsList
            hostId={check.hostId}
            sessions={check.sessions}
            onNavigate={props.onNavigate}
          />
        ) : null}
      </div>
      <p className="text-muted-foreground">
        Finish work and close terminals first.
      </p>
    </>
  );
}

/** What a removal left, and the one thing to do about it. */
export function RemovedTraycerStatus(props: {
  readonly removal: TraycerRemoval;
  readonly removed: TraycerRemoved;
}): ReactNode {
  const { removed } = props;
  const [confirmOpen, setConfirmOpen] = useState(false);
  const { uninstall, blockedReason, reasonId, canEdit, canEditNow } =
    props.removal;
  // The host's Scheduled Task is not this account's (another Windows user's,
  // or one whose owner could not be confirmed - main's copy says which): the
  // removal left it alone on purpose and removed everything of this
  // account's, so there is nothing to try again. Say so on the finished row.
  if (removed.removedHost && removed.serviceWarning !== null) {
    return (
      <SettingsRow
        row={HOST_OVERVIEW.definitions.removed}
        hint={
          <span data-testid="settings-remove-traycer-service-warning">
            {removed.serviceWarning}
          </span>
        }
        control={<QuitAfterRemovalButton />}
      />
    );
  }
  if (!removed.removedHost || removed.serviceRegistrationRetained === true) {
    return (
      <>
        <SettingsRow
          row={
            removed.serviceRegistrationRetained === true
              ? HOST_OVERVIEW.definitions.removalIncomplete
              : {
                  ...HOST_OVERVIEW.definitions.removalIncomplete,
                  description:
                    "Some files or services may remain. Try again before quitting Traycer.",
                }
          }
          hint={
            blockedReason === null ? undefined : (
              <span id={reasonId}>{blockedReason}</span>
            )
          }
          control={
            <Button
              type="button"
              variant="destructive"
              size="sm"
              disabled={
                !canEdit || uninstall.isPending || blockedReason !== null
              }
              aria-describedby={blockedReason === null ? undefined : reasonId}
              data-testid="settings-retry-uninstall"
              onClick={() => {
                if (canEditNow()) setConfirmOpen(true);
              }}
            >
              {uninstall.isPending ? (
                <AgentSpinningDots
                  className={undefined}
                  testId="settings-retry-uninstall-spinner"
                  variant={undefined}
                />
              ) : null}
              Try again
            </Button>
          }
        />
        <RemoveTraycerDialog
          open={confirmOpen}
          removal={props.removal}
          onOpenChange={setConfirmOpen}
        />
      </>
    );
  }
  if (removed.serviceRegistrationRetained === null) {
    return (
      <SettingsRow
        row={HOST_OVERVIEW.definitions.removalUnverified}
        control={
          <span className="text-muted-foreground text-xs">Check terminal</span>
        }
      />
    );
  }
  return (
    <SettingsRow
      row={HOST_OVERVIEW.definitions.removed}
      control={<QuitAfterRemovalButton />}
    />
  );
}

function QuitAfterRemovalButton(): ReactNode {
  return (
    <Button
      type="button"
      variant="destructive"
      size="sm"
      data-testid="settings-quit-after-uninstall"
      onClick={() => requestAppQuit()}
    >
      Quit Traycer
    </Button>
  );
}
