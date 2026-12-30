import { useConfirmedSandboxLine } from "@/hooks/sandboxes/use-confirmed-sandbox-line";
import { use, useEffect, useRef, useState } from "react";
import { useRevokedSandboxQuery } from "@/hooks/sandboxes/use-revoked-sandbox-query";
import {
  EpicSessionContext,
  EpicSessionPresentationContext,
  getOpenEpicRegistry,
  isEpicSessionHandleDead,
} from "@/lib/registries/epic-session-registry";
import { useHostBinding } from "@/lib/host";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useEndedSandboxesStore } from "@/stores/sandboxes/listed-sandbox-states-store";
import { AlertTriangle, Box } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ConfirmDestructiveDialog } from "@/components/ui/confirm-destructive-dialog";
import { useLocalStoreRebindMutation } from "@/hooks/local-store/use-local-store-rebind-mutation";
import { useEpicSessionHostId } from "@/hooks/epic/use-epic-session-host-id";
import { useHostSupportsMethod } from "@/hooks/host/use-host-supports-method";
import {
  ClientUpdateAction,
  ClientUpdateRequiredAction,
} from "@/components/host/client-update-required-action";
import { ReportIssueAction } from "@/components/report-issue/report-issue-action";
import { useEpicRequestFreshSnapshot } from "@/lib/epic-selectors";
import { getClientAppVersion } from "@/lib/app-version";
import {
  CLIENT_UPDATE_SKEW_COPY,
  allowsHostUpdateGuidance,
  describeVersionSkew,
} from "@/lib/host/version-skew-copy";
import { useServerClockSkew } from "@/lib/clock/use-server-clock-skew";
import {
  clockCanMakeValidBearersLookExpired,
  describeClockOffset,
} from "@traycer-clients/shared/clock/server-time-offset-tracker";
import { cn } from "@/lib/utils";
import { createReportIssueContext } from "@/lib/report-issue-context";
import type {
  OpenEpicStoreHandle,
  SnapshotFetchError,
} from "@/stores/epics/open-epic/store";

interface SnapshotErrorBannerProps {
  readonly error: SnapshotFetchError;
  readonly className: string | undefined;
}

function stillRevoked(handle: OpenEpicStoreHandle): boolean {
  const account = useAuthStore.getState();
  const state = handle.store.getState();
  return (
    account.status === "signed-in" &&
    account.contextMetadata?.userId === handle.userId &&
    getOpenEpicRegistry().peek(handle.epicId) === handle &&
    !isEpicSessionHandleDead(handle) &&
    state.snapshotFetchError?.hostAccessRevoked === true &&
    !state.accessLost &&
    state.epicDeleted === null &&
    !useEndedSandboxesStore.getState().hostIds.has(handle.hostId)
  );
}

export function SnapshotErrorBanner(props: SnapshotErrorBannerProps) {
  const requestFreshSnapshot = useEpicRequestFreshSnapshot();
  const clock = useServerClockSkew();
  const sessionHostId = useEpicSessionHostId();
  const revokedHostId = props.error.hostAccessRevoked ? sessionHostId : null;
  const line = useConfirmedSandboxLine(revokedHostId);
  const presentation = use(EpicSessionPresentationContext);
  const handle = use(EpicSessionContext);
  const binding = useHostBinding();
  const check = useRevokedSandboxQuery(line === null ? revokedHostId : null);
  const [checking, setChecking] = useState(false);
  const latestPress = useRef(0);
  const retryTimer = useRef<number | undefined>(undefined);
  // When the last observer leaves, cancellation can return the cached row.
  // That row cannot authorize a reset on behalf of a dismissed banner.
  useEffect(
    () => () => {
      latestPress.current++;
      window.clearTimeout(retryTimer.current);
    },
    [],
  );

  async function retry() {
    if (!check.isEnabled || !binding) {
      requestFreshSnapshot();
      return;
    }
    // A fresh snapshot clears the revocation. Give the button back while a
    // slow check runs, but let only the latest press decide about the reset.
    const chosen = binding.auth.chosenSignIn();
    const press = ++latestPress.current;
    setChecking(true);
    retryTimer.current = window.setTimeout(() => setChecking(false), 2_000);
    const result = await check.refetch();
    if (latestPress.current !== press) return;
    window.clearTimeout(retryTimer.current);
    setChecking(false);
    // A failed refetch retains the last successful row.
    if (result.data === "destroying" || result.data === "destroyed") return;
    if (
      handle !== null &&
      handle.userId === chosen.userId &&
      binding.auth.signInCurrent(chosen) &&
      stillRevoked(handle)
    )
      requestFreshSnapshot();
  }
  if (line !== null)
    return (
      <div
        className={cn(
          "flex h-full min-h-0 w-full flex-col items-center justify-center gap-2 p-4",
          props.className,
        )}
      >
        <div
          role="status"
          className="flex max-w-sm flex-col items-center gap-2 text-center text-ui-sm text-foreground"
        >
          <Box className="size-6 text-muted-foreground" aria-hidden />
          <p className="font-medium">{line}</p>
        </div>
        <Button
          type="button"
          size="sm"
          variant="outline"
          onClick={presentation?.retry ?? requestFreshSnapshot}
        >
          Retry
        </Button>
      </div>
    );
  // A clock running FAST outranks whatever fatal code got recorded, because
  // under that skew the recorded code is a symptom: an UNAUTHORIZED whose cause
  // was the clock, or a session that went terminal on an older build before
  // parking existed. Retrying is futile until the clock is fixed, so the copy
  // has to say so rather than offering "Failed to load epic" as the diagnosis.
  //
  // Never on the error code — so a genuinely broken host on a machine with a
  // correct clock keeps its own message. And never on `skewed` alone: this
  // block REPLACES the recorded error with a causal claim, and a clock running
  // BEHIND cannot make any bearer look expired or make a host reject one, so
  // the claim would be false AND would bury the real message. The ambient
  // clock banner still tells that user their clock is wrong; this pane keeps
  // telling them what actually failed here.
  const clockOffsetMs = clockCanMakeValidBearersLookExpired(clock)
    ? clock.offsetMs
    : null;
  const skew =
    clockOffsetMs === null
      ? snapshotVersionSkew(props.error, sessionHostId)
      : null;
  const title = errorTitle(clockOffsetMs, skew?.title ?? null);
  const requirement = props.error.clientCompatibilityRequirement;
  const updateAction =
    requirement === undefined ? (
      <ClientUpdateAction />
    ) : (
      <ClientUpdateRequiredAction requirement={requirement} />
    );
  return (
    <div
      className={cn(
        "flex h-full min-h-0 w-full items-center justify-center p-4",
        props.className,
      )}
    >
      <div
        role="alert"
        data-testid="snapshot-error-banner"
        data-error-code={props.error.code}
        data-clock-skewed={clockOffsetMs === null ? undefined : "true"}
        className="flex max-w-sm flex-col items-center gap-2 text-center text-ui-sm"
      >
        <AlertTriangle className="size-6 text-destructive" aria-hidden />
        <p className="font-medium text-destructive">{title}</p>
        <p className="text-ui-xs text-muted-foreground">
          {clockOffsetMs !== null
            ? `This computer's clock is ${describeClockOffset(clockOffsetMs)}, so Traycer's sign-in tokens are rejected. Correct the clock and this reconnects on its own.`
            : props.error.message}
        </p>
        {props.error.code === "LOCAL_STORE_UNAVAILABLE" ? (
          <LocalStoreRepair error={props.error} />
        ) : null}
        {skew?.direction === "client-outdated" ? updateAction : null}
        <div className="flex flex-wrap justify-center gap-2">
          <Button
            type="button"
            size="sm"
            variant="outline"
            data-testid="snapshot-error-retry"
            disabled={checking}
            onClick={() => void retry()}
          >
            Retry
          </Button>
          <ReportIssueAction
            context={createReportIssueContext({
              title: "Failed to load task",
              message: "The task snapshot could not be loaded.",
              code: props.error.code,
              source: "Task snapshot",
            })}
            presentation="text"
            className={undefined}
          />
        </div>
      </div>
    </div>
  );
}

function snapshotVersionSkew(error: SnapshotFetchError, hostId: string | null) {
  if (error.code !== "INCOMPATIBLE") return null;
  if (error.clientCompatibilityRequirement !== undefined)
    return CLIENT_UPDATE_SKEW_COPY;
  const skew = describeVersionSkew({
    hostAppVersion: null,
    clientAppVersion: getClientAppVersion(),
    guidance: error.upgradeGuidance,
  });
  return skew.direction === "host-outdated" && !allowsHostUpdateGuidance(hostId)
    ? null
    : skew;
}

function LocalStoreRepair(props: { readonly error: SnapshotFetchError }) {
  const requestFreshSnapshot = useEpicRequestFreshSnapshot();
  // The refusing store is the one this epic was being served from, so the
  // session host is the machine to repair. Passed rather than read inside the
  // hook: a create-refusal surface has no session and must name its placement
  // host instead, and one hook reading one context could not serve both.
  const sessionHostId = useEpicSessionHostId();
  const rebindLocalStore = useLocalStoreRebindMutation(sessionHostId);
  // `host.rebindLocalStore` is an OPTIONAL unary, negotiated independently of
  // the stream that produced this error: a host can emit
  // `LOCAL_STORE_UNAVAILABLE` through `epic.subscribe` and still not carry the
  // repair RPC. The registry's own note on the method says the button is to
  // be absent for such a host, so the affordance is gated on the negotiated
  // manifest rather than inferred from the error - offering it there only
  // ended in an unsupported-RPC toast with no recovery behind it. Fails
  // closed (`null` reads as absent) and self-corrects: the directory poll
  // keeps talking to the session host, so a handshake that has not landed
  // yet fills in on its own.
  const rebindSupported = useHostSupportsMethod(
    sessionHostId,
    "host.rebindLocalStore",
  );
  const [confirmRepairOpen, setConfirmRepairOpen] = useState(false);
  const [repairRefusal, setRepairRefusal] = useState<{
    readonly message: string;
    readonly remedy: string;
  } | null>(null);
  const remedy = repairRefusal?.remedy ?? props.error.localStoreRemedy;
  return (
    <>
      {remedy === undefined || remedy.trim().length === 0 ? null : (
        <p
          className="text-ui-xs text-muted-foreground"
          data-testid="local-store-refusal-remedy"
        >
          {remedy}
        </p>
      )}
      {repairRefusal === null ? null : (
        <p className="text-ui-xs text-muted-foreground">
          {repairRefusal.message}
        </p>
      )}
      {rebindSupported ? (
        <Button
          type="button"
          size="sm"
          data-testid="local-store-rebind"
          onClick={() => setConfirmRepairOpen(true)}
        >
          Rebind local store
        </Button>
      ) : null}
      <ConfirmDestructiveDialog
        open={confirmRepairOpen}
        onOpenChange={setConfirmRepairOpen}
        title="Rebind this local store?"
        description="Confirm that no other Traycer host is using this data directory. Rebinding while another host is writing could put your local data at risk."
        cascadeSummary={null}
        blockedReason={null}
        actionLabel="I’ve stopped the other host"
        isPending={
          rebindLocalStore.isPending || rebindLocalStore.isHostEntryPending
        }
        onConfirm={() => {
          rebindLocalStore.mutate(
            { confirmOldHostStopped: true },
            {
              onSuccess: (response) => {
                // `not-needed` is a SUCCESS: a healthy process-held store the
                // stale panel asked to tear down. Treat it exactly like a
                // completed repair - leaving the destructive confirmation
                // open over an error that no longer exists is the one
                // outcome the honest no-op was added to avoid.
                if (
                  response.status === "rebound" ||
                  response.status === "not-needed"
                ) {
                  setConfirmRepairOpen(false);
                  setRepairRefusal(null);
                  requestFreshSnapshot();
                  return;
                }
                // Close FIRST: the remedy renders in the banner behind this
                // dialog, so leaving it open returns the user to an enabled
                // destructive button with no visible reason for the refusal.
                setConfirmRepairOpen(false);
                setRepairRefusal({
                  message: response.message,
                  remedy: response.remedy,
                });
              },
            },
          );
        }}
      />
    </>
  );
}

/**
 * Headline for the pane, in priority order: a wrong local clock outranks
 * everything (it explains every other code and makes retrying futile), then the
 * direction-aware version-skew title, then the generic failure.
 */
function errorTitle(
  clockOffsetMs: number | null,
  versionSkewTitle: string | null,
): string {
  if (clockOffsetMs !== null) {
    return "System clock is incorrect";
  }
  return versionSkewTitle ?? "Failed to load task";
}
