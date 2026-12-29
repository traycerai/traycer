import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import {
  queryOptions,
  useMutation,
  useQuery,
  useQueryClient,
  type UseQueryResult,
} from "@tanstack/react-query";
import { toast } from "sonner";
import type {
  HostStartStatus,
  StartStoppedHostInput,
  IHostManagement,
} from "@traycer-clients/shared/platform/runner-host";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  AboveWindowDialogs,
  DialogTitle,
} from "@/components/ui/dialog";
import { useRunnerHostControllerStatusQuery } from "@/hooks/runner/use-runner-host-controller-status-query";
import { useWriteSlot } from "@/hooks/use-write-slot";
import {
  runnerMutationKeys,
  runnerQueryKeys,
} from "@/lib/query-keys/runner-mutation-keys";
import { useRunnerHost } from "@/providers/use-runner-host";
import {
  useHostStartFailure,
  useHostLaunchRecovery,
  useLocalStartTarget,
} from "@/stores/host/host-start-failure";

interface StartProps {
  readonly hostId: string | null;
  readonly lastVersion: string | null;
  readonly onClose: (status: HostStartStatus | null) => void;
  readonly children?: ReactNode;
  readonly initialStatus?: HostStartStatus;
  readonly ownerId?: string;
  readonly canStart?: () => boolean;
}

export function HostStartFailureDialog() {
  useHostLaunchRecovery();
  const failure = useHostStartFailure();
  if (!failure || failure.mode === "dismissed") return null;
  return (
    <LocalHostStartDialog
      key={failure.id}
      initialStatus={failure.mode === "offer" ? failure.status : undefined}
      hostId={failure.hostId}
      lastVersion={failure.lastVersion}
      onClose={(status) => {
        if (useHostStartFailure.getState() !== failure) return;
        useHostStartFailure.setState(
          status?.state === "stopped" && status.installGeneration
            ? { ...failure, status, mode: "dismissed" }
            : null,
          true,
        );
      }}
    />
  );
}

// A restart falls through to the existing confirmation if the process is running.
// After a failed operation only a fresh local probe can authorize a start.
export function LocalHostStartDialog(props: StartProps) {
  const management = useRunnerHost().hostManagement;
  if (!management?.getHostStartStatus || !management.startStoppedHost)
    return props.children;
  return (
    <AboveWindowDialogs>
      <StartDialog
        {...props}
        management={management}
        read={management.getHostStartStatus}
        start={management.startStoppedHost}
      />
    </AboveWindowDialogs>
  );
}

// macOS can require approval before an update stops a still-running host.
function needsNoStart(status: HostStartStatus | null | undefined): boolean {
  return (
    status === null ||
    (status?.state === "running" && status.reason !== "requires-approval")
  );
}

// The menu and Settings can own a recovery dialog independently of the launch
// offer. Treat live events as reasons to re-read the guarded status, never as
// authorization to start the host or to clear a login item approval.
function useRecoveryChecks(active: boolean, refetch: () => Promise<unknown>) {
  const runner = useRunnerHost();
  const { data: controller } = useRunnerHostControllerStatusQuery();
  const previous = useRef(controller);
  useEffect(() => {
    if (!active) return;
    const subscription = runner.onLocalHostChange((snapshot) => {
      if (snapshot?.availability === "available" && snapshot.websocketUrl)
        void refetch();
    });
    return () => subscription.dispose();
  }, [active, runner, refetch]);

  useEffect(() => {
    if (!active || !controller) return;
    const before = previous.current;
    previous.current = controller;
    if (!before) {
      if (
        controller.reachable ||
        controller.removedByUser ||
        controller.installedVersion !== null
      )
        void refetch();
      return;
    }
    // Ignore progress ticks. A completed mutation can replace the installed
    // generation even when its version string stays the same.
    if (
      before.installedVersion !== controller.installedVersion ||
      before.reachable !== controller.reachable ||
      before.removedByUser !== controller.removedByUser ||
      before.activation !== controller.activation ||
      (before.mutation && !controller.mutation)
    )
      void refetch();
  }, [active, controller, refetch]);
}

// Only the initial probe may open the normal restart confirmation directly.
// Once we offer recovery, a live host retires the entire flow instead.
function useStartDialogMode(
  check: UseQueryResult<HostStartStatus | null>,
  canRestart: boolean,
  busy: boolean,
  onClose: StartProps["onClose"],
) {
  const [mode, setMode] = useState<"opening" | "recovery" | "restart">(
    "opening",
  );
  const noStart = !check.isError && needsNoStart(check.data);
  if (mode === "opening" && !check.isPending && !noStart) setMode("recovery");
  const recovered = noStart && (mode === "recovery" || !canRestart);
  useRecoveryChecks(mode === "recovery" && !noStart && !busy, check.refetch);
  useEffect(() => {
    if (recovered) onClose(null);
  }, [onClose, recovered]);
  return {
    hidden: check.isPending || recovered,
    restart: mode === "restart" || noStart,
    confirmRestart: () => setMode("restart"),
  };
}

function StartDialog(
  props: StartProps & {
    readonly management: IHostManagement;
    readonly read: NonNullable<IHostManagement["getHostStartStatus"]>;
    readonly start: NonNullable<IHostManagement["startStoppedHost"]>;
  },
) {
  const { management, onClose } = props;
  const queryClient = useQueryClient();
  const runnerHost = useRunnerHost();
  const readTarget = useLocalStartTarget();
  // Bind consent to the identity shown when this dialog opened.
  const [{ hostId, lastVersion }] = useState(() =>
    props.hostId === null && !props.initialStatus
      ? readTarget()
      : { hostId: props.hostId, lastVersion: props.lastVersion },
  );
  const slot = useWriteSlot<"start" | "settings">();
  const dialogId = useId();
  const check = useQuery(
    queryOptions({
      queryKey: runnerQueryKeys.hostStartStatus(management, dialogId, hostId),
      queryFn: () => props.read(),
      initialData: props.initialStatus,
      retry: false,
      gcTime: 0,
      staleTime: Infinity,
      networkMode: "always",
    }),
  );
  const refresh = async () => {
    const result = await check.refetch();
    return result.isError ? undefined : result.data;
  };
  const start = useMutation({
    mutationKey: runnerMutationKeys.hostStart(props.ownerId ?? null),
    retry: false,
    networkMode: "always",
    mutationFn: (input: StartStoppedHostInput) => props.start(input),
    onSuccess: async (result) => {
      if (result.kind === "declined") {
        const current = await refresh();
        if (current?.state !== "running")
          toast.info("Host not started", { description: result.message });
        return;
      }
      toast.success("Host start requested");
      if (runnerHost.traycerCli)
        void queryClient.invalidateQueries({
          queryKey: runnerQueryKeys.traycerHostStatus(runnerHost.traycerCli),
        });
      for (const queryKey of [
        runnerQueryKeys.hostInstalledRecord(management),
        runnerQueryKeys.hostAvailableVersionsScope(management),
        runnerQueryKeys.hostRegistryUpdate(management),
        runnerQueryKeys.hostControllerStatus(management),
      ]) {
        void queryClient.invalidateQueries({ queryKey });
      }
    },
    onError: async () => {
      await refresh();
    },
  });
  const settings = useMutation({
    mutationKey: runnerMutationKeys.openHostLoginItems(),
    retry: false,
    networkMode: "always",
    mutationFn: async () => {
      await management.openHostLoginItems?.();
    },
  });
  const status = check.isError ? undefined : check.data;
  const dialog = useStartDialogMode(
    check,
    Boolean(props.children),
    slot.holder !== null,
    onClose,
  );
  if (dialog.hidden) return null;
  if (dialog.restart) return props.children;
  const failed = props.initialStatus !== undefined || start.isError;
  const copy = startCopy(status, failed);
  const pending = slot.holder !== null || check.isFetching;
  const dismiss = () => onClose(status ?? null);
  const run = async () => {
    if (!status?.installGeneration) {
      await refresh();
      return;
    }
    const generation = status.installGeneration;
    if (copy.action === "approve") {
      const current = await refresh();
      if (
        current?.state !== "stopped" ||
        current.installGeneration !== generation ||
        current.reason === "requires-approval" ||
        current.fallbackDisabled
      )
        return;
    } else if (status.state !== "stopped") {
      await refresh();
      return;
    }
    if (props.canStart && !props.canStart()) {
      onClose(null);
      return;
    }
    const result = await start
      .mutateAsync({
        expectedHostId: hostId,
        expectedInstallGeneration: generation,
        enableFallback: copy.action === "enable",
      })
      .catch(() => null);
    if (result?.kind === "restarted") onClose(null);
  };
  const requestStart = () => {
    if (pending) return;
    const release = slot.take("start");
    if (release) void run().finally(release);
  };
  const openSettings = () => {
    const release = slot.take("settings");
    if (release)
      void settings
        .mutateAsync()
        .catch(() => undefined)
        .finally(release);
  };
  const approval =
    copy.action === "approve" && management.openHostLoginItems !== undefined;
  return (
    <StartMessage
      copy={copy}
      details={status?.details}
      lastVersion={lastVersion}
      approval={approval}
      settingsError={settings.isError}
      onClose={dismiss}
      pending={pending}
    >
      <StartActions
        copy={copy}
        pending={pending}
        approval={approval}
        onClose={dismiss}
        requestStart={requestStart}
        openSettings={openSettings}
        openingSettings={slot.holder === "settings"}
        onRestart={
          props.children &&
          status?.state !== "stopped" &&
          copy.action !== "approve"
            ? dialog.confirmRestart
            : null
        }
      />
    </StartMessage>
  );
}

interface StartCopy {
  readonly title: string;
  readonly description: string;
  readonly detail: string | null;
  readonly action: "approve" | "start" | "enable" | "retry";
  readonly label: string;
}

interface DialogState {
  readonly copy: StartCopy;
  readonly approval: boolean;
  readonly pending: boolean;
  readonly onClose: () => void;
}

function StartMessage({
  copy,
  approval,
  pending,
  onClose,
  details,
  lastVersion,
  settingsError,
  children,
}: DialogState & {
  readonly details: string | null | undefined;
  readonly lastVersion: string | null;
  readonly settingsError: boolean;
  readonly children: ReactNode;
}) {
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !pending) onClose();
      }}
    >
      <DialogContent
        className="sm:max-w-md"
        showCloseButton={approval ? !pending : false}
      >
        <DialogHeader>
          <DialogTitle>{copy.title}</DialogTitle>
          <DialogDescription>{copy.description}</DialogDescription>
        </DialogHeader>
        {copy.detail ? <p className="text-ui-sm">{copy.detail}</p> : null}
        {lastVersion ? (
          <p className="text-ui-sm text-muted-foreground">
            Last reported version: {lastVersion}
          </p>
        ) : null}
        {(copy.action === "retry" || copy.action === "enable") && details ? (
          <details className="text-ui-sm">
            <summary>Details</summary>
            <p className="break-words select-text">{details}</p>
          </details>
        ) : null}
        {settingsError && approval ? (
          <p role="alert" className="text-ui-sm text-destructive">
            Couldn’t open Login Items. Open System Settings on this Mac.
          </p>
        ) : null}
        {children}
      </DialogContent>
    </Dialog>
  );
}

function StartActions({
  copy,
  approval,
  pending,
  onClose,
  onRestart,
  requestStart,
  openSettings,
  openingSettings,
}: DialogState & {
  readonly onRestart: (() => void) | null;
  readonly requestStart: () => void;
  readonly openSettings: () => void;
  readonly openingSettings: boolean;
}) {
  return (
    <DialogFooter>
      {!approval ? (
        <Button
          type="button"
          size="sm"
          variant="ghost"
          disabled={pending}
          onClick={onClose}
        >
          {copy.action === "enable" ? "Not now" : "Cancel"}
        </Button>
      ) : null}
      {onRestart ? (
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={pending}
          onClick={onRestart}
        >
          Restart…
        </Button>
      ) : null}
      <Button
        type="button"
        size="sm"
        variant={approval ? "outline" : "default"}
        disabled={pending}
        onClick={requestStart}
      >
        {pending && !openingSettings ? (
          <AgentSpinningDots
            className={undefined}
            testId={undefined}
            variant={undefined}
          />
        ) : null}
        {copy.label}
      </Button>
      {approval ? (
        <Button
          type="button"
          size="sm"
          disabled={pending}
          onClick={openSettings}
        >
          {openingSettings ? (
            <AgentSpinningDots
              className={undefined}
              testId={undefined}
              variant={undefined}
            />
          ) : null}
          Open Login Items
        </Button>
      ) : null}
    </DialogFooter>
  );
}

function startCopy(
  status: HostStartStatus | null | undefined,
  failed: boolean,
): StartCopy {
  const installed = status?.installedVersion
    ? `Version ${status.installedVersion} is installed. `
    : "";
  if (status?.reason === "requires-approval")
    return {
      title: "Allow Traycer to run in the background",
      description:
        installed + "macOS needs your permission to start Traycer Host.",
      detail:
        "In System Settings, open General → Login Items & Extensions. Turn on Traycer under Allow in the Background, then return here and try again.",
      action: "approve",
      label: "Try again",
    };
  if (status?.state !== "stopped" || !status.installGeneration)
    return {
      title: "Traycer Host isn’t responding",
      description:
        installed +
        "Restarting could interrupt agents and terminal sessions. Try again to check whether the host has stopped.",
      detail: null,
      action: "retry",
      label: "Try again",
    };
  if (status.fallbackDisabled)
    return {
      title: "Traycer Host couldn’t start",
      description: installed + "macOS couldn’t start Traycer’s login item.",
      detail:
        "You can enable an alternative background service to start Traycer Host now and when you log in.",
      action: "enable",
      label: "Enable and start host",
    };
  if (failed)
    return {
      title: "Traycer Host couldn’t start",
      description: installed + "Try again to start the host on this Mac.",
      detail: null,
      action: "retry",
      label: "Try again",
    };
  return {
    title: "Traycer Host is stopped",
    description: "Start the host on this Mac to reconnect to your tasks.",
    detail: installed.trim(),
    action: "start",
    label: "Start host",
  };
}
