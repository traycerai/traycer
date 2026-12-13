import {
  providerProfileSchema,
  type ProvidersListResponse,
} from "@traycer/protocol/host/provider-schemas";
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
import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { useProvidersAwaitLoginForClient } from "@/hooks/providers/use-providers-await-login-mutation";
import { profileAuthStatusText } from "@/components/providers/provider-profile-model";
import { PERSON_NOTICE_TEXT } from "@traycer-clients/shared/providers/profile-status";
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
import type { HostLocalRefusal } from "@traycer-clients/shared/environment/host-local-intent";
import type { EnvironmentMoveStopChoice } from "@traycer/protocol/host/environment/move-contracts";
import {
  useHostLocalSwitchMutation,
  type LocalSwitchAnswer,
} from "@/hooks/environment/use-host-local-switch";
import {
  LOCAL_SWITCH_STALE_LINE,
  localIntentRefusalLine,
  SWITCH_TO_LOCAL_FAILED,
} from "@/components/settings/move/switch-to-local-copy";

interface StopSharingSessionProps {
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly hostId: string | null;
  readonly hostName: string;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
}

/**
 * A sandbox's switch to Local as the sheet holding it knows it. The holder
 * keeps the operation, so it can tell whether the sandbox names it.
 */
export interface LocalSwitchHold {
  /** The sharing arrangement the switch ends. */
  readonly sharingGeneration: number;
  /**
   * The operation this sheet's presses record, kept so a resend resumes it;
   * null before the first press and after an answer that ends it.
   */
  readonly localOperationId: string | null;
  readonly onOperation: (localOperationId: string | null) => void;
}

interface SessionModeProps extends StopSharingSessionProps {
  /**
   * Non-null on a sandbox its owner may switch to Local: the sheet switches
   * it instead of stopping a computer's sharing.
   */
  readonly localSwitch: LocalSwitchHold | null;
}

/** Refusals that end the operation: the next press records a new one. */
const ENDED_INTENT_REFUSALS: ReadonlySet<HostLocalRefusal> = new Set([
  "sharing_generation_stale",
  "operation_not_found",
  "operation_stale",
]);

export function StopSharingSession(props: StopSharingSessionProps): ReactNode {
  return <StopSharingOwner key={props.hostId} {...props} localSwitch={null} />;
}

/**
 * A sandbox's Switch to Local: the Stop sheet's preview and choices, sent as
 * the owner's switch, with the owner's terms said first.
 */
export function LocalSwitchSession(
  props: StopSharingSessionProps & { readonly localSwitch: LocalSwitchHold },
): ReactNode {
  return <StopSharingOwner key={props.hostId} {...props} />;
}

function StopSharingOwner(props: SessionModeProps): ReactNode {
  const [pending, setPending] = useState<
    readonly EnvironmentMovePersonalProfile[]
  >([]);
  const done = useCallback((address: string): void => {
    setPending((current) =>
      current.filter((row) => personalLeaveAddress(row) !== address),
    );
  }, []);
  return (
    <>
      {props.open ? (
        <OpenStopSharingSession {...props} onPending={setPending} />
      ) : null}
      {pending.map((row) => (
        <PendingLeaveSignIn
          key={personalLeaveAddress(row)}
          row={row}
          client={props.client}
          hostId={props.hostId}
          onDone={done}
        />
      ))}
    </>
  );
}

/**
 * Follows the install a Stop left pending for `row`'s folder. The folder, not
 * this sheet's staged admission, names it: a Stop joined to another window's
 * may have installed that window's admission instead.
 */
function PendingLeaveSignIn(props: {
  readonly row: EnvironmentMovePersonalProfile;
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly hostId: string | null;
  readonly onDone: (address: string) => void;
}): ReactNode {
  const { row, client, hostId, onDone } = props;
  const wait = useProvidersAwaitLoginForClient({
    client,
    getCacheHostId: () => hostId,
  }).mutateAsync;
  useEffect(() => {
    const abort = new AbortController();
    const cancelled = (): boolean => abort.signal.aborted;
    let finished = false;
    const address = personalLeaveAddress(row);
    const id = toast(`${row.label}: ${PERSON_NOTICE_TEXT.waiting}`, {
      duration: Infinity,
    });
    const follow = async (): Promise<void> => {
      let count: number | null = null;
      let target = row.profileId;
      try {
        while (!cancelled()) {
          const answer = await wait({
            request: {
              providerId: row.providerId,
              profileId: target,
              lastSeenReaderCount: count,
            },
            signal: abort.signal,
            readsProfileOutcome: false,
          });
          if (cancelled()) return;
          if (
            answer.installation !== null &&
            answer.installation !== undefined
          ) {
            count = answer.installation.count;
            target = answer.installation.admissionId;
            continue;
          }
          const profile = answer.state?.profiles.find(
            (item) => item.profileId === row.profileId,
          );
          if (profile !== undefined)
            toast(
              `${row.label}: ${profileAuthStatusText(providerProfileSchema.parse(profile))}`,
              {
                id,
                duration: 4000,
              },
            );
          else toast.dismiss(id);
          finished = true;
          onDone(address);
          return;
        }
      } catch {
        if (!abort.signal.aborted) {
          toast.dismiss(id);
          onDone(address);
        }
      }
    };
    void follow();
    return () => {
      abort.abort();
      if (!finished) toast.dismiss(id);
    };
  }, [row, onDone, wait]);
  return null;
}

function OpenStopSharingSession(
  props: SessionModeProps & {
    readonly onPending: (
      rows: readonly EnvironmentMovePersonalProfile[],
    ) => void;
  },
): ReactNode {
  // A sandbox switching to Local keeps no Personal sign-in.
  const offersLeave =
    usePersonalLeaveSupport(props.client) && props.localSwitch === null;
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
  const local = useHostLocalSwitchMutation(props.client, props.hostId);
  const [localRefusal, setLocalRefusal] = useState<string | null>(null);
  const sending = stop.isPending || local.isPending;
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
      setLocalRefusal(null);
    }
    props.onOpenChange(open);
  };

  const endLocalOperation = (hold: LocalSwitchHold, line: string): void => {
    hold.onOperation(null);
    setLocalRefusal(line);
    void preview.refetch();
  };

  /**
   * A sandbox's sign-ins end with the switch, so it keeps no Personal
   * sign-in: the switch sends no profile mode and no sign-ins. The answer is
   * taken from the switch's own promise, which outlives the sheet: the card
   * may follow the switch from the status before it answers.
   */
  const onSwitch = (
    hold: LocalSwitchHold,
    choices: readonly EnvironmentMoveStopChoice[],
  ): void => {
    const answered = new Set(needsChoice.map(stopRowAddress));
    const operationId = hold.localOperationId ?? crypto.randomUUID();
    hold.onOperation(operationId);
    setLocalRefusal(null);
    const switched = local.mutateAsync({
      localOperationId: operationId,
      sharingGeneration: hold.sharingGeneration,
      profileMode: null,
      profileSignIns: [],
      choices: [...choices],
    });
    const onAnswer = (answer: LocalSwitchAnswer): void => {
      if (answer.kind === "refused") {
        // Another switch is open and current: the card follows it.
        if (answer.code === "operation_open") {
          onOpenChange(false);
          return;
        }
        const line = localIntentRefusalLine(answer.code);
        if (ENDED_INTENT_REFUSALS.has(answer.code))
          endLocalOperation(hold, line);
        else setLocalRefusal(line);
        return;
      }
      if (answer.kind === "abandoned") {
        endLocalOperation(hold, LOCAL_SWITCH_STALE_LINE);
        return;
      }
      switch (answer.response.outcome) {
        case "choices_missing":
          setAnsweredBeforeChange(answered);
          void preview.refetch();
          return;
        case "operation_stale":
        case "sign-ins-stale":
          endLocalOperation(hold, LOCAL_SWITCH_STALE_LINE);
          return;
        case "local":
        case "pending_cleanup":
        case "not_shared":
          // The card follows the sandbox's status from here; nothing says
          // Local before that status does.
          onOpenChange(false);
      }
    };
    const { client, hostId } = props;
    void switched.then(onAnswer, (error: unknown) => {
      if (
        !(error instanceof HostRpcError) ||
        !isUnknownOutcomeTransportFailure(error)
      )
        return;
      void showsLocalSwitch(queryClient, client, hostId, operationId).then(
        (underWay) => {
          if (underWay) onOpenChange(false);
          else toastFromHostError(error, SWITCH_TO_LOCAL_FAILED);
        },
      );
    });
  };

  const onStop = (choices: readonly StopChoiceEntry[]): void => {
    if (props.localSwitch !== null) {
      onSwitch(
        props.localSwitch,
        choices.map((entry) => ({
          kind: entry.kind,
          key: entry.key,
          choice: entry.choice,
        })),
      );
      return;
    }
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
          if (data.outcome === "sign-ins-stale") {
            accounts.releaseStale(data.staleSignIns);
            return;
          }
          props.onPending(
            (personalProfiles ?? []).filter((row) => {
              const address = personalLeaveAddress(row);
              const result = data.profileResults?.find(
                (item) => personalLeaveAddress(item) === address,
              );
              return (
                accounts.states.get(address)?.kind === "signed-in" &&
                result?.signIn === "installation-pending"
              );
            }),
          );
          accounts.settle(data.profileResults ?? []);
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
        switchesToLocal={props.localSwitch !== null}
        refusal={localRefusal}
        managed={managed}
        needsChoice={needsChoice}
        changedRows={changedRows}
        previewStatus={previewStatus}
        confirmPending={sending}
        personalAccounts={personalAccountsSection({
          rows: personalProfiles,
          providers: metadata.list?.providers ?? [],
          states: accounts.states,
          pending: sending,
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

/**
 * After a switch whose answer was lost, whether the sandbox's status, read
 * now, shows this operation: the switch is offered only while none is under
 * way, so its id there is this press's. A status that does not answer shows
 * nothing, and the lost answer is said as it is.
 */
async function showsLocalSwitch(
  queryClient: QueryClient,
  client: HostClient<HostRpcRegistry> | null,
  hostId: string | null,
  localOperationId: string,
): Promise<boolean> {
  if (client === null || hostId === null) return false;
  const read = environmentStatusQueryOptions(
    { hostClient: client },
    hostId,
    true,
  );
  try {
    await queryClient.cancelQueries({ queryKey: read.queryKey, exact: true });
    const status = await queryClient.fetchQuery({ ...read, staleTime: 0 });
    return status.localSwitch?.localOperationId === localOperationId;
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
      result.signIn !== "installation-failed" &&
      result.signIn !== "skipped"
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
