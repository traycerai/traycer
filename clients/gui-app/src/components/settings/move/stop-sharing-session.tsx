import {
  providerProfileSchema,
  type ProvidersListResponse,
} from "@traycer/protocol/host/provider-schemas";
import { toast } from "sonner";
import type {
  EnvironmentMovePersonalProfile,
  EnvironmentMoveStopResponseV11,
  EnvironmentMoveStopPreviewResponseV13,
} from "@traycer/protocol/host/environment/move-contracts";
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
import { PERSON_NOTICE_TEXT } from "@/components/providers/profile-sync-copy";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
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
import { useEnvironmentMoveStopMutation } from "@/hooks/environment/use-environment-move-stop-mutation";
import { useHostQuery } from "@/hooks/host/use-host-query";
import { useHostMethodSupport } from "@/hooks/host/use-host-supports-method";
import type { HostRpcRegistry } from "@/lib/host";

interface StopSharingSessionProps {
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly hostId: string | null;
  readonly hostName: string;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
}

export function StopSharingSession(props: StopSharingSessionProps): ReactNode {
  return <StopSharingOwner key={props.hostId} {...props} />;
}

interface PendingSignIn {
  readonly row: EnvironmentMovePersonalProfile;
  readonly admissionId: string;
}

function StopSharingOwner(props: StopSharingSessionProps): ReactNode {
  const [pending, setPending] = useState<readonly PendingSignIn[]>([]);
  const done = useCallback((admissionId: string): void => {
    setPending((current) =>
      current.filter((entry) => entry.admissionId !== admissionId),
    );
  }, []);
  return (
    <>
      {props.open ? (
        <OpenStopSharingSession {...props} onPending={setPending} />
      ) : null}
      {pending.map((entry) => (
        <PendingLeaveSignIn
          key={entry.admissionId}
          entry={entry}
          client={props.client}
          hostId={props.hostId}
          onDone={done}
        />
      ))}
    </>
  );
}

function PendingLeaveSignIn(props: {
  readonly entry: PendingSignIn;
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly hostId: string | null;
  readonly onDone: (admissionId: string) => void;
}): ReactNode {
  const { entry, client, hostId, onDone } = props;
  const wait = useProvidersAwaitLoginForClient({
    client,
    getCacheHostId: () => hostId,
  }).mutateAsync;
  useEffect(() => {
    const abort = new AbortController();
    const cancelled = (): boolean => abort.signal.aborted;
    let finished = false;
    const id = toast(`${entry.row.label}: ${PERSON_NOTICE_TEXT.waiting}`, {
      duration: Infinity,
    });
    const follow = async (): Promise<void> => {
      let count: number | null = null;
      let admissionId = entry.row.profileId;
      try {
        while (!cancelled()) {
          const answer = await wait({
            request: {
              providerId: entry.row.providerId,
              profileId: admissionId,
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
            admissionId = answer.installation.admissionId;
            continue;
          }
          const profile = answer.state?.profiles.find(
            (item) => item.profileId === entry.row.profileId,
          );
          if (profile !== undefined)
            toast(
              `${entry.row.label}: ${profileAuthStatusText(providerProfileSchema.parse(profile))}`,
              {
                id,
                duration: 4000,
              },
            );
          else toast.dismiss(id);
          finished = true;
          onDone(entry.admissionId);
          return;
        }
      } catch {
        if (!abort.signal.aborted) {
          toast.dismiss(id);
          onDone(entry.admissionId);
        }
      }
    };
    void follow();
    return () => {
      abort.abort();
      if (!finished) toast.dismiss(id);
    };
  }, [entry, onDone, wait]);
  return null;
}

function OpenStopSharingSession(
  props: StopSharingSessionProps & {
    readonly onPending: (entries: readonly PendingSignIn[]) => void;
  },
): ReactNode {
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
    stop.mutate(
      {
        profileMode: personalProfiles === null ? null : "keep-personal",
        profileSignIns: personalLeaveSignIns(
          personalProfiles ?? [],
          accounts.states,
        ),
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
            accounts.forgetStale(data.staleSignIns);
            return;
          }
          announceUnkeptSignIns(data, personalProfiles ?? [], accounts.states);
          props.onPending(
            (personalProfiles ?? []).flatMap((row) => {
              const address = personalLeaveAddress(row);
              const state = accounts.states.get(address);
              const result = data.profileResults?.find(
                (item) => personalLeaveAddress(item) === address,
              );
              return state?.kind === "signed-in" &&
                result?.signIn === "installation-pending"
                ? [{ row, admissionId: state.admissionId }]
                : [];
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
    readonly isError: boolean;
    readonly isFetching: boolean;
    readonly data: unknown;
  },
  choicesChanged: boolean,
  refusalRefreshPending: boolean,
): StopPreviewStatus {
  if (refusalRefreshPending || (choicesChanged && preview.isFetching))
    return "loading";
  if (supported === false || preview.isError) return "failed";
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

function announceUnkeptSignIns(
  data: EnvironmentMoveStopResponseV11,
  rows: readonly EnvironmentMovePersonalProfile[],
  states: PersonalLeaveAccountStates,
): void {
  const byAddress = new Map(
    rows.map((row) => [personalLeaveAddress(row), row]),
  );
  for (const result of data.profileResults ?? []) {
    if (
      result.signIn !== "sign-in-unavailable" &&
      result.signIn !== "installation-failed" &&
      result.signIn !== "skipped"
    )
      continue;
    const address = personalLeaveAddress(result);
    const row = byAddress.get(address);
    if (row !== undefined && states.get(address)?.kind === "signed-in")
      toast(
        personalLeaveSignInNotKept(
          row.label,
          providerDisplayName(row.providerId),
          row.shared,
        ),
      );
  }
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
