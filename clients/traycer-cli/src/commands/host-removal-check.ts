import { serviceRecovery } from "@traycer-clients/shared/host-lifecycle/removal-messages";
import type { TraycerRemovalCheck } from "@traycer-clients/shared/platform/runner-host";
import { HostMethodVersionUnsatisfiedError } from "@traycer-clients/shared/host-transport/host-messenger";
import type { CommandFn } from "../runner/runner";
import type { Environment } from "../runner/environment";
import {
  isValidLocalHostWebsocketUrl,
  readHostPidMetadataEvidence,
  samePublishedHostProcess,
} from "../host/pid-metadata";
import { getPublishedProcessIdentityVerdict } from "../store/process-identity";
import { REMOVAL_REQUIREMENT } from "../service/cooperative-stop-capability";
import { readCrashRun } from "../host/crash-removal";
import { crashServiceRecovery } from "../service/removal-recovery";
import { removalSlotEmpty } from "../service";

async function checkLocalWork(
  environment: Environment,
): Promise<TraycerRemovalCheck> {
  const evidence = await readHostPidMetadataEvidence(environment);
  if (evidence.kind === "unreadable") return { kind: "unknown" };
  let recovery: string | null = null;
  if (
    await removalSlotEmpty(environment, {
      macScheduled: serviceRecovery.settings.older,
      explain: (message) => {
        recovery = message;
      },
    })
  )
    return { kind: "stopped" };
  const statusOfPid =
    evidence.kind === "read"
      ? await getPublishedProcessIdentityVerdict(
          evidence.metadata.pid,
          evidence.metadata.processStartIdentity,
        )
      : "dead";
  if (statusOfPid === "dead" || statusOfPid === "mismatch") {
    const crash = await readCrashRun(environment);
    if (crash !== null) {
      if (crash.supported) return { kind: "relaunching" };
      return {
        kind: "recovery",
        message: await crashServiceRecovery(environment, crash, true, true),
      };
    }
    return recovery === null
      ? { kind: "unknown" }
      : { kind: "recovery", message: recovery };
  }
  if (evidence.kind !== "read") return { kind: "unknown" };
  const host = evidence.metadata;
  const { pid, processStartIdentity, hostId, websocketUrl } = host;
  if (
    !isValidLocalHostWebsocketUrl(websocketUrl) ||
    processStartIdentity === null ||
    statusOfPid !== "current"
  )
    return { kind: "unknown" };

  const { callHostRpcAtExplicitEndpoint, PLAIN_DISPATCH } =
    await import("../internal/host-rpc");
  const status = await callHostRpcAtExplicitEndpoint(
    "host.status",
    {},
    { hostId, websocketUrl },
    {
      ...PLAIN_DISPATCH,
      requiredHostMethodVersion: REMOVAL_REQUIREMENT,
      failFast: true,
    },
  );
  const latest = await readHostPidMetadataEvidence(environment);
  const shells = status.busyBreakdown?.shells;
  if (
    latest.kind !== "read" ||
    !samePublishedHostProcess(host, latest.metadata) ||
    (await getPublishedProcessIdentityVerdict(pid, processStartIdentity)) !==
      "current" ||
    status.sessions == null ||
    shells == null ||
    status.busySessionCount == null
  )
    return { kind: "unknown" };
  const { agents, terminals } = status.sessions;
  // A chat that is only waiting for its next scheduled wake can survive a stop.
  return {
    kind: "running",
    hostId,
    shells,
    busy: status.busy,
    sessions: {
      terminals,
      agents: agents.filter((agent) => agent.working),
    },
  };
}

export const hostRemovalCheckCommand: CommandFn = async ({ runtime }) => {
  const data = await checkLocalWork(runtime.environment).catch(
    (error: unknown): TraycerRemovalCheck => ({
      kind:
        error instanceof HostMethodVersionUnsatisfiedError
          ? "older"
          : "unknown",
    }),
  );
  return { data, human: null, exitCode: 0 };
};
