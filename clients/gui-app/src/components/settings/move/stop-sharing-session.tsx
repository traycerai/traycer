import type { ProvidersListResponse } from "@traycer/protocol/host/provider-schemas";
import { toast } from "sonner";
import type {
  EnvironmentMovePersonalProfile,
  EnvironmentMoveStopPreviewResponseV13,
} from "@traycer/protocol/host/environment/move-contracts";
import type { EnvironmentMoveProfileResult } from "@traycer/protocol/host/environment-schemas";
import { useStopNotesStore } from "@/stores/settings/stop-notes-store";
import { PersonalLeaveAccounts } from "./personal-leave-accounts";
import { PersonalLeaveSignIn } from "./personal-leave-sign-in";
import {
  personalLeaveAddress,
  type PersonalLeaveAccountStates,
  type PersonalLeaveAccountState,
} from "./personal-leave-model";
import {
  PERSONAL_LEAVE_GUIDANCE,
  personalLeaveSignInNotKept,
} from "./personal-leave-copy";
import {
  personalLeaveSignIns,
  requirePersonalLeaveSupport,
  usePersonalLeaveAccounts,
  usePersonalLeaveProviders,
  usePersonalLeaveSupport,
} from "./use-personal-leave";
import { providerDisplayName } from "@/lib/provider-ordering";
import { useMemo, useState, type ReactNode } from "react";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { computerNeedsConnection } from "@/lib/environment/computer-needs-connection";
import {
  stopManagedFromPreview,
  stopNeedsChoiceFromPreview,
} from "@/components/settings/move/stop-preview-rows";
import {
  stopRowAddress,
  type StopChoiceEntry,
} from "@/components/settings/move/stop-sharing-choices";
import {
  StopSharingSheet,
  type StopPreviewStatus,
} from "@/components/settings/move/stop-sharing-sheet";
import {
  STOP_SHARING_FAILED,
  useEnvironmentMoveStopMutation,
} from "@/hooks/environment/use-environment-move-stop-mutation";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import {
  isUnknownOutcomeTransportFailure,
  toastFromHostError,
} from "@/lib/host-error-toast";
import { environmentStatusQueryOptions } from "@/hooks/environment/use-registered-host-environment-statuses";
import { useHostQuery } from "@/hooks/host/use-host-query";
import { useHostMethodSupport } from "@/hooks/host/use-host-supports-method";
import type { HostRpcRegistry } from "@/lib/host";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";

interface StopSharingSessionProps {
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly hostId: string | null;
  readonly hostName: string;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
}

export function StopSharingSession(props: StopSharingSessionProps): ReactNode {
  return props.open ? (
    <OpenStopSharingSession key={props.hostId} {...props} />
  ) : null;
}

function OpenStopSharingSession(props: StopSharingSessionProps): ReactNode {
  const offersLeave = usePersonalLeaveSupport(props.client);
  const accounts = usePersonalLeaveAccounts(props.client);
  const [signingIn, setSigningIn] =
    useState<EnvironmentMovePersonalProfile | null>(null);
  const supported = useHostMethodSupport(
    props.hostId,
    "environment.move.stopPreview",
  );
  const preview = useHostQuery<HostRpcRegistry, "environment.move.stopPreview">(
    {
      cacheKeyIdentity: undefined,
      client: props.client,
      method: "environment.move.stopPreview",
      params: { profileMode: offersLeave ? "keep-personal" : null },
      preflight: () => {
        if (offersLeave) requirePersonalLeaveSupport(props.client);
      },
      requiredHostMethodVersion: () =>
        offersLeave
          ? {
              method: "environment.move.stopPreview",
              version: { major: 1, minor: 3 },
            }
          : null,
      options: {
        enabled: props.open && props.hostId !== null && supported === true,
      },
    },
  );
  const stop = useEnvironmentMoveStopMutation(props.client);
  const queryClient = useQueryClient();
  const personalProfiles = offersLeave
    ? (preview.data?.personalProfiles ?? null)
    : null;
  const metadata = usePersonalLeaveProviders(
    props.client,
    personalProfiles !== null,
  );
  // The needs-choice rows the person answered when the host refused the stop
  // as `choices_missing`; null until it does. The preview is read again, and
  // shows the loading state until the new one arrives.
  const [answeredBeforeChange, setAnsweredBeforeChange] =
    useState<ReadonlySet<string> | null>(null);
  const [refusalRefreshPending, setRefusalRefreshPending] = useState(false);
  const previewStatus = stopPreviewStatus(
    supported,
    preview,
    answeredBeforeChange !== null,
    refusalRefreshPending,
  );
  const { managed, needsChoice } = useMemo(
    () => stopRowsForMode(preview.data, personalProfiles !== null),
    [preview.data, personalProfiles],
  );
  const changedRows =
    answeredBeforeChange === null
      ? null
      : needsChoice.filter(
          (row) => !answeredBeforeChange.has(stopRowAddress(row)),
        );

  const onOpenChange = (open: boolean): void => {
    if (!open) {
      setAnsweredBeforeChange(null);
      setRefusalRefreshPending(false);
    }
    props.onOpenChange(open);
  };

  const onStop = (choices: readonly StopChoiceEntry[]): void => {
    const answered = new Set(needsChoice.map(stopRowAddress));
    const rows = personalProfiles ?? [];
    const states = accounts.states;
    const stopped = stop.mutateAsync(
      {
        profileMode: personalProfiles === null ? null : "keep-personal",
        profileSignIns: personalLeaveSignIns(rows, states),
        choices: choices.map((entry) => ({
          kind: entry.kind,
          key: entry.key,
          choice: entry.choice,
        })),
      },
      {
        onSuccess: (data) => {
          if (data.outcome === "choices_missing") {
            setAnsweredBeforeChange(answered);
            void preview.refetch();
            return;
          }
          accounts.committed();
          onOpenChange(false);
        },
        onError: () => {
          if (personalProfiles === null) return;
          // Per-mutate callbacks precede the mutation observer's listeners:
          // raise the gate before the settled mutation can enable Stop.
          setRefusalRefreshPending(true);
          void preview.refetch().finally(() => {
            setRefusalRefreshPending(false);
          });
        },
      },
    );
    const lines = (results: readonly EnvironmentMoveProfileResult[]) =>
      unkeptSignInLines(results, rows, states);
    // Said from the stop's own answer, which outlives the sheet: a stop
    // answered after the sheet closed still tells each sign-in it could not
    // keep, once. Only a lost answer is said from the status instead.
    announceUnkeptSignIns(
      stopped.then(
        (data) =>
          data.outcome === "choices_missing"
            ? []
            : lines(data.profileResults ?? []),
        () => [],
      ),
    );
    const { client, hostId } = props;
    void stopped.catch((error: unknown) => {
      if (
        !(error instanceof HostRpcError) ||
        !isUnknownOutcomeTransportFailure(error)
      )
        return;
      void showsStopped(queryClient, client, hostId).then((stoppedNow) => {
        if (hostId === null || !stoppedNow) {
          toastFromHostError(error, STOP_SHARING_FAILED);
          return;
        }
        accounts.committed();
        onOpenChange(false);
        useStopNotesStore.getState().add({ hostId, lines });
      });
    });
  };

  return (
    <>
      <StopSharingSheet
        open={props.open}
        hostName={props.hostName}
        managed={managed}
        needsChoice={needsChoice}
        changedRows={changedRows}
        previewStatus={previewStatus}
        confirmPending={stop.isPending}
        personalAccounts={personalAccountsSection({
          rows: personalProfiles,
          providers: metadata.list?.providers ?? [],
          states: accounts.states,
          pending: stop.isPending,
          onSignIn: setSigningIn,
          onChange: accounts.change,
        })}
        onOpenChange={onOpenChange}
        onStop={onStop}
      />
      {signingIn !== null && personalProfiles !== null ? (
        <PersonalLeaveSignIn
          row={signingIn}
          client={props.client}
          hostId={props.hostId}
          providers={metadata.list?.providers ?? []}
          metadataQuery={metadata.query}
          onSettled={(state) => accounts.change(signingIn, state)}
          onClose={() => setSigningIn(null)}
        />
      ) : null}
    </>
  );
}

function stopPreviewStatus(
  supported: boolean | null,
  preview: {
    readonly error: HostRpcError | null;
    readonly isFetching: boolean;
    readonly data: unknown;
  },
  choicesChanged: boolean,
  refusalRefreshPending: boolean,
): StopPreviewStatus {
  if (refusalRefreshPending || (choicesChanged && preview.isFetching))
    return "loading";
  if (supported === false) return "failed";
  if (preview.error !== null)
    return computerNeedsConnection(preview.error)
      ? "needs_connection"
      : "failed";
  if (preview.data !== undefined) return "ready";
  return "loading";
}

function PersonalLeaveGuidance(props: {
  readonly rows: readonly EnvironmentMovePersonalProfile[];
}): ReactNode {
  return props.rows.some((row) => row.signIn === "offered") ? (
    <p className="mb-2 text-ui-xs text-muted-foreground">
      {PERSONAL_LEAVE_GUIDANCE}
    </p>
  ) : null;
}

/**
 * After a stop whose answer was lost, whether the computer's status, read now,
 * shows it stopped sharing: stopping is offered only while it shares, so a
 * `stoppedAt` is this stop's. A status that does not answer shows nothing,
 * and the lost answer is then said as it is: it may have gone through.
 */
async function showsStopped(
  queryClient: QueryClient,
  client: HostClient<HostRpcRegistry> | null,
  hostId: string | null,
): Promise<boolean> {
  if (client === null || hostId === null) return false;
  const read = environmentStatusQueryOptions(
    { hostClient: client },
    hostId,
    true,
  );
  try {
    // A read already out may have been answered before the stop.
    await queryClient.cancelQueries({ queryKey: read.queryKey, exact: true });
    const status = await queryClient.fetchQuery({ ...read, staleTime: 0 });
    return status.stoppedAt !== null;
  } catch {
    return false;
  }
}

function announceUnkeptSignIns(unkept: Promise<readonly string[]>): void {
  void unkept.then((lines) => {
    for (const line of lines) toast(line);
  });
}

/** The sign-ins a stop that went through could not keep, in the app's words. */
function unkeptSignInLines(
  results: readonly EnvironmentMoveProfileResult[],
  rows: readonly EnvironmentMovePersonalProfile[],
  states: PersonalLeaveAccountStates,
): readonly string[] {
  const byAddress = new Map(
    rows.map((row) => [personalLeaveAddress(row), row]),
  );
  const lines: string[] = [];
  for (const result of results) {
    if (
      result.signIn !== "sign-in-unavailable" &&
      result.signIn !== "installation-failed"
    )
      continue;
    const address = personalLeaveAddress(result);
    const row = byAddress.get(address);
    if (row !== undefined && states.get(address)?.kind === "signed-in")
      lines.push(
        personalLeaveSignInNotKept(
          row.label,
          providerDisplayName(row.providerId),
          row.shared,
        ),
      );
  }
  return lines;
}

function stopRowsForMode(
  data: EnvironmentMoveStopPreviewResponseV13 | undefined,
  keepPersonal: boolean,
) {
  if (data === undefined) return { managed: [], needsChoice: [] };
  const managed = stopManagedFromPreview(data);
  const needsChoice = stopNeedsChoiceFromPreview(data);
  if (!keepPersonal) return { managed, needsChoice };
  return {
    managed: managed.filter((row) => row.kind !== "managed_profile"),
    needsChoice: needsChoice.filter((row) => row.kind !== "managed_profile"),
  };
}

/** The sheet's empty-state decision needs null, rather than an empty element. */
function personalAccountsSection(props: {
  readonly rows: readonly EnvironmentMovePersonalProfile[] | null;
  readonly providers: ProvidersListResponse["providers"];
  readonly states: PersonalLeaveAccountStates;
  readonly pending: boolean;
  readonly onSignIn: (row: EnvironmentMovePersonalProfile) => void;
  readonly onChange: (
    row: EnvironmentMovePersonalProfile,
    state: PersonalLeaveAccountState | null,
  ) => void;
}): ReactNode {
  if (props.rows === null || props.rows.length === 0) return null;
  return (
    <PersonalLeaveAccounts
      rows={props.rows}
      providers={props.providers}
      states={props.states}
      pending={props.pending}
      guidance={<PersonalLeaveGuidance rows={props.rows} />}
      onSignIn={props.onSignIn}
      onChange={props.onChange}
    />
  );
}
