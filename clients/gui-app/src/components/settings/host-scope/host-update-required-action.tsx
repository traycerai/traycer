import { LocalHostUpdateRecovery } from "@/components/host/local-host-update-recovery";
import { useState, type ReactNode } from "react";
import type { SelectionIncompatibility } from "@traycer-clients/shared/host-selection/selection-authority-contract";
import { Button } from "@/components/ui/button";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { HostEnsureFailureMessage } from "@/components/host/host-ensure-failure-message";
import { HostUpdateStatusText } from "@/components/host/host-update-status-text";
import { HostUpdateBusyDialog } from "@/components/host/host-update-busy-dialog";
import {
  useOlderHostUpdate,
  type OlderHostUpdate,
} from "@/hooks/host/use-older-host-update";
import { useHostProvisioningProgress } from "@/hooks/host/use-host-provisioning-progress";
import { useReactiveLocalHostId } from "@/hooks/host/use-reactive-local-host-id";
import { getClientAppVersion } from "@/lib/app-version";
import { hostUpdateActionApplies } from "@/lib/host/window-narration";
import {
  HOST_REPAIR_NOTICE,
  HOST_UPDATE_PENDING_LABEL,
  HOST_UPDATE_SKEW_COPY,
} from "@/lib/host/version-skew-copy";
import { HostUpdateCheckInLine } from "@/components/settings/host-scope/host-registry-updates";

/** Checks which side needs the update for a compatibility refusal. */
export function HostUpdateRequiredAction(props: {
  readonly hostId: string;
  readonly detail: SelectionIncompatibility;
  readonly testId: string;
  readonly buttonVariant?: "default" | "outline";
}): ReactNode {
  const { detail, ...action } = props;
  if (!hostUpdateActionApplies(detail, getClientAppVersion())) return null;
  return <HostUpdateAction key={action.hostId} {...action} />;
}

interface HostUpdateActionProps {
  readonly hostId: string;
  readonly testId: string;
  readonly buttonVariant?: "default" | "outline";
}

/** Updates the named host even while the surface has no host connection. */
export function HostUpdateAction(props: HostUpdateActionProps): ReactNode {
  return (
    <LocalHostUpdateRecovery hostId={props.hostId}>
      <UpdateControls {...props} />
    </LocalHostUpdateRecovery>
  );
}

function UpdateControls(props: HostUpdateActionProps): ReactNode {
  const update = useOlderHostUpdate(props.hostId);
  const localHostId = useReactiveLocalHostId();
  const progress = useHostProvisioningProgress();
  const localStatus =
    props.hostId === localHostId
      ? (progress?.heading ?? update.localStatus)
      : null;
  return (
    <div
      data-host-update-group=""
      className="flex w-full flex-col items-start gap-2"
    >
      {update.remotePending || update.repairNotice ? null : (
        <div data-host-update-group="" className="flex flex-wrap gap-2">
          <Button
            type="button"
            variant={props.buttonVariant ?? "default"}
            size="sm"
            disabled={update.pending || !update.writable}
            onClick={update.update}
            data-testid={props.testId}
          >
            {update.pending ? (
              <AgentSpinningDots
                className="mr-2 size-3"
                testId={undefined}
                variant={undefined}
              />
            ) : null}
            {HOST_UPDATE_SKEW_COPY.action}
          </Button>
          {update.stopWork === null ? null : (
            <StopWorkAndUpdate
              stopWork={update.stopWork}
              pending={update.pending}
            />
          )}
        </div>
      )}
      <HostUpdateStatusText>
        <RemoteUpdateNotice update={update} />
        {localStatus ? (
          <p className="text-ui-sm text-muted-foreground" role="status">
            {localStatus}
          </p>
        ) : null}
        {update.failure === null ? null : (
          <div role="alert">
            <HostEnsureFailureMessage
              message={update.failure.message}
              code={update.failure.code}
            />
          </div>
        )}
      </HostUpdateStatusText>
    </div>
  );
}

function RemoteUpdateNotice({
  update,
}: {
  readonly update: OlderHostUpdate;
}): ReactNode {
  if (!update.remotePending && !update.repairNotice) {
    if (!update.remoteRequested) return null;
    return (
      <p className="text-ui-sm text-muted-foreground" role="status">
        {update.remoteRequired
          ? "Update required. The host will update after it checks in and its running work finishes."
          : HOST_REPAIR_NOTICE["check-in"]}
      </p>
    );
  }
  return (
    <div role="status">
      {update.remotePending ? (
        <p className="text-ui-sm text-muted-foreground">
          {HOST_UPDATE_PENDING_LABEL}
        </p>
      ) : null}
      {update.repairNotice ? (
        <p className="text-ui-sm text-muted-foreground">
          {HOST_REPAIR_NOTICE[update.repairNotice]}
        </p>
      ) : (
        <HostUpdateCheckInLine />
      )}
    </div>
  );
}

/** Asks as every forced update does before it ends running work. */
function StopWorkAndUpdate(props: {
  readonly stopWork: NonNullable<OlderHostUpdate["stopWork"]>;
  readonly pending: boolean;
}): ReactNode {
  const { stopWork, pending } = props;
  const [asking, setAsking] = useState(false);
  const close = () => setAsking(false);
  return (
    <>
      <Button
        type="button"
        variant="outline"
        size="sm"
        disabled={pending}
        onClick={() => setAsking(true)}
      >
        {stopWork.label}
      </Button>
      <HostUpdateBusyDialog
        olderHostUpdate={stopWork.state}
        busy={
          asking
            ? {
                continuation: "retry-with-force",
                message: stopWork.state.message,
              }
            : null
        }
        isForcing={pending}
        onForce={() => {
          stopWork.update();
          close();
        }}
        onDefer={close}
        onActivateOutcome={close}
      />
    </>
  );
}
