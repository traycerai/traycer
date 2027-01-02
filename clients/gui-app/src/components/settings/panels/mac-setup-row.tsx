import { SetupContext } from "./mac-setup-context";
import type { ReactNode } from "react";
import { useHostClientForHostId } from "@/hooks/host/use-host-client-for-host-id";
import { useHostMethodSupport } from "@/hooks/host/use-host-supports-method";
import { useHostQuery } from "@/hooks/host/use-host-query";
import {
  useSandboxSetupSettings,
  useSandboxSetupIdentity,
} from "@/hooks/sandbox-setup/use-sandbox-setup-reads";
import type { HostRpcRegistry } from "@/lib/host";
import {
  type MacSetupRun,
  currentMacRun,
  macSetupDetail,
} from "@/lib/sandboxes/mac-setup-runtime";
import { useNowMs } from "./host-settings-panel-hooks";
import { MacSetupLogActions } from "./mac-setup-log-actions";

export function MacSetupRow(props: {
  readonly children: ReactNode;
  readonly environmentId: string;
  readonly episode: string;
  readonly episodeNow: () => string;
  readonly hostId: string;
  readonly name: string;
  readonly now: number;
}) {
  const { hostId, environmentId, episode, episodeNow, now, name } = props;
  const client = useHostClientForHostId(hostId);
  const { userId } = useSandboxSetupIdentity();
  const supported = useHostMethodSupport(hostId, "environment.setup.attempts");
  const log = useHostMethodSupport(hostId, "environment.setup.log");
  const settings = useSandboxSetupSettings({ environmentId, os: "macos" });
  const query = useHostQuery<HostRpcRegistry, "environment.setup.attempts">({
    client,
    cacheKeyIdentity: ["mac-setup", episode, environmentId, userId],
    method: "environment.setup.attempts",
    params: {},
    options: {
      enabled: supported === true && userId !== null,
      poll: true,
      gcTime: 0,
      staleTime: 0,
    },
  });
  const run =
    userId && supported === true && !query.isError && settings.isSuccess
      ? currentMacRun(settings.data, query.data?.attempts ?? [])
      : null;
  const tick = useNowMs(1000, run?.kind === "running");
  const actions =
    run?.kind === "failed" && client && log === true && userId ? (
      <MacSetupLogActions
        key={JSON.stringify([episode, run.attemptId, userId])}
        run={run}
        userId={userId}
        name={name}
        now={now}
        hostId={hostId}
        client={client}
        environmentId={environmentId}
        current={() => episodeNow() === episode}
      />
    ) : null;
  const value = run
    ? {
        failed: run.kind === "failed",
        detail: macSetupDetail(run, now),
        status: statusOf(run, tick),
        actions,
      }
    : null;
  return (
    <SetupContext.Provider value={value}>
      {props.children}
    </SetupContext.Provider>
  );
}

function statusOf(run: MacSetupRun, now: number) {
  if (run.kind === "failed") return "Awake · Setup failed";
  if (run.kind !== "running") return null;
  const seconds = Math.max(0, Math.floor((now - run.startedAt) / 1000));
  return (
    "Awake · Setting up · " +
    Math.floor(seconds / 60) +
    ":" +
    String(seconds % 60).padStart(2, "0")
  );
}
