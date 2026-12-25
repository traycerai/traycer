import { useMemo, useState } from "react";
import {
  stopManagedFromPreview,
  stopNeedsChoiceFromPreview,
} from "@/components/settings/move/stop-preview-rows";
import {
  stopChoiceEntries,
  stopRemovedRows,
  stopRowAddress,
  stopSharingConfirmEnabled,
  type StopChoiceMap,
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
} from "@/components/settings/move/stop-sharing-copy";
import {
  STOP_NEEDS_CONNECTION,
  computerNeedsConnection,
} from "@/lib/environment/computer-needs-connection";
import {
  HostRpcError,
  mayHaveReachedHost,
} from "@traycer/protocol/host-transport/remote/rpc-types";
import { toast } from "../../../shell/toast";
import { Group, Note, Row, rpc } from "../../controls";
import { useSettings } from "../../frame";
import { sayFailed } from "../hosts/failed";
import type { Answer } from "../hosts/live";
import { useHost, type HostState } from "../hosts/state";
import { useFleet } from "../inventory";
import {
  LeaveAccountsGroup,
  sayLeaveResults,
  sayLeaveResultsLater,
  useLeaveAccounts,
  type LeaveSignIn,
} from "./leave";
import { refreshAfterMove } from "./moves";
import {
  Hero,
  Failed,
  Loading,
  Notice,
  Step,
  useAsked,
  useKeptRemote,
} from "./parts";
import { leaveSignIns, supportsLeave } from "./reference/leave";
import { STOP_SHARING_FAILED } from "./reference/legacy";

function rowsOf(
  preview: Answer<"environment.move.stopPreview"> | null,
  keepsPersonal: boolean,
) {
  if (preview === null) return { managed: [], needsChoice: [] };
  const shown = (row: { readonly kind: string }) =>
    !keepsPersonal || row.kind !== "managed_profile";
  return {
    managed: stopManagedFromPreview(preview).filter(shown),
    needsChoice: stopNeedsChoiceFromPreview(preview).filter(shown),
  };
}

/** Opens what stopping Personal on one computer does, over what is on screen. */
export function useOpenStop(): (hostId: string, name: string) => void {
  const { present } = useSettings();
  return (hostId, name) =>
    present({
      title: "",
      detents: [1],
      body: <StopPage hostId={hostId} name={name} />,
    });
}

function StopPage({ hostId, name }: { hostId: string; name: string }) {
  const { back } = useSettings();
  return (
    <StopSharing host={useHost(hostId, name)} signIn={null} onClose={back} />
  );
}

/** What stopping Personal does here, with a choice for each item it can't decide. */
export function StopSharing({
  host,
  signIn,
  onClose,
}: {
  host: HostState;
  signIn: LeaveSignIn | null;
  onClose: () => void;
}) {
  const { hostId, name } = host;
  const fleet = useFleet();
  const remote = useKeptRemote(host.remote);
  const served = host.supports("environment.move.stopPreview");
  const offers = remote !== null && supportsLeave(remote);
  const preview = useAsked(
    useMemo(
      () =>
        remote !== null && served
          ? () =>
              rpc(remote, "environment.move.stopPreview", {
                profileMode: offers ? "keep-personal" : null,
              })
          : null,
      [remote, served, offers],
    ),
  );
  const accounts = useLeaveAccounts(remote);
  const [choices, setChoices] = useState<StopChoiceMap>({});
  /** The rows already answered when the computer said some were missing. */
  const [answered, setAnswered] = useState<ReadonlySet<string> | null>(null);
  const [sending, setSending] = useState(false);
  const profiles = offers ? (preview.data?.personalProfiles ?? null) : null;
  const { managed, needsChoice } = useMemo(
    () => rowsOf(preview.data, profiles !== null),
    [preview.data, profiles],
  );
  const removed = stopRemovedRows(managed, needsChoice);
  const ready = preview.data !== null && !preview.loading;
  const failed = !served || preview.error !== null;

  const stop = async () => {
    if (remote === null) return;
    const rows = profiles ?? [];
    const { states } = accounts;
    const signIns = leaveSignIns(rows, states);
    setSending(true);
    const submitted = accounts.submit(signIns);
    const done = () => {
      void refreshAfterMove(fleet, hostId);
      onClose();
    };
    try {
      const answer = await rpc(remote, "environment.move.stop", {
        profileMode: profiles === null ? null : "keep-personal",
        profileSignIns: signIns,
        choices: stopChoiceEntries(needsChoice, choices).map((entry) => ({
          ...entry,
        })),
      });
      if (answer.outcome === "choices_missing") {
        submitted.giveBack();
        setAnswered(new Set(needsChoice.map(stopRowAddress)));
        await preview.refetch();
        return;
      }
      if (answer.outcome === "sign-ins-stale") {
        submitted.giveBack();
        accounts.releaseStale(answer.staleSignIns);
        return;
      }
      const results = answer.profileResults ?? [];
      submitted.settle(results);
      sayLeaveResults(remote, rows, states, results);
      done();
    } catch (error) {
      if (mayHaveReachedHost(error)) {
        const status = await rpc(remote, "environment.status", {}).catch(
          () => null,
        );
        if (status !== null && status.stoppedAt !== null) {
          sayLeaveResultsLater(remote, rows, states).catch(() => undefined);
          done();
          return;
        }
      }
      submitted.giveBack();
      if (error instanceof HostRpcError && computerNeedsConnection(error))
        toast({ message: STOP_NEEDS_CONNECTION, tone: "error" });
      else sayFailed(error, STOP_SHARING_FAILED);
      if (profiles !== null) await preview.refetch();
    } finally {
      setSending(false);
    }
  };
  return (
    <Step
      title=""
      leave={{ label: STOP_SHARING_KEEP, onPress: onClose }}
      locked={false}
      main={{
        label: STOP_SHARING_CONFIRM,
        busy: sending,
        disabled: !ready || !stopSharingConfirmEnabled(needsChoice, choices),
        onPress: () => void stop(),
      }}
      problem={null}
    >
      <Hero
        symbol="laptopcomputer"
        title={STOP_SHARING_TITLE}
        detail={stopSharingDescription(name)}
      />
      {failed ? (
        <Failed
          message={
            preview.error instanceof HostRpcError &&
            computerNeedsConnection(preview.error)
              ? STOP_NEEDS_CONNECTION
              : "Couldn't load what Personal manages here."
          }
          action="Try again"
          busy={preview.loading}
          onRetry={() => void preview.refetch()}
        />
      ) : (
        !ready && <Loading label="Loading what Personal manages here" />
      )}
      {ready && !failed && (
        <>
          {answered !== null && (
            <Notice tone="warning">
              {stopPreviewChangedLine(
                needsChoice
                  .filter((row) => !answered.has(stopRowAddress(row)))
                  .map((row) => row.label),
              )}
            </Notice>
          )}
          {removed.length === 0 &&
            needsChoice.length === 0 &&
            (profiles === null || profiles.length === 0) && (
              <Note>{STOP_SHARING_MANAGED_EMPTY}</Note>
            )}
          {needsChoice.map((row, index) => {
            const address = stopRowAddress(row);
            return (
              <Group
                key={address}
                title={index === 0 ? STOP_SHARING_NEEDS_CHOICE : undefined}
                footer={stopChoiceReasonLine(row.origin, row.usedBy)}
              >
                <Row label={row.label} detail={row.detail} />
                {STOP_CHOICES.map((action) => (
                  <Row
                    key={action.choice}
                    label={action.label}
                    chevron={false}
                    checked={choices[address] === action.choice}
                    disabled={sending}
                    onPress={() =>
                      setChoices({ ...choices, [address]: action.choice })
                    }
                  />
                ))}
              </Group>
            );
          })}
          {removed.length > 0 && (
            <Group
              title={STOP_SHARING_REMOVED}
              footer={STOP_SHARING_REMOVED_LINE}
            >
              {removed.map((row) => (
                <Row
                  key={stopRowAddress(row)}
                  label={row.label}
                  detail={row.detail}
                />
              ))}
            </Group>
          )}
          {remote !== null && profiles !== null && profiles.length > 0 && (
            <LeaveAccountsGroup
              remote={remote}
              rows={profiles}
              accounts={accounts}
              signIn={signIn}
              busy={sending}
            />
          )}
        </>
      )}
    </Step>
  );
}
