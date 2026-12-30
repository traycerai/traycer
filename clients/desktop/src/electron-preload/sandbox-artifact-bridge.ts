import { invokeRunnerHost } from "./runner-host-invoke";
import {
  RunnerHostEvent,
  RunnerHostInvoke,
} from "../ipc-contracts/ipc-channels";
import type {
  SandboxArtifactBridge,
  SandboxArtifactCancel,
  SandboxArtifactRequest,
} from "../ipc-contracts/sandbox-artifact-types";
import { subscribe } from "./subscribe";

export function buildSandboxArtifactBridge(): SandboxArtifactBridge {
  return {
    policySource: "traycer-sandbox:",
    workerServing: null,
    // One site per artifact, so all of a canvas's boards share one renderer
    // process; the page URL names the mount in its path. An id holding "--"
    // would read back as `<artifact>--<mount>`, so it keeps a site per mount.
    artifactOrigin: ({ artifactId, mountId }) =>
      artifactId.includes("--")
        ? `traycer-sandbox://artifact-${artifactId}--${mountId}`
        : `traycer-sandbox://artifact-${artifactId}`,
    register: (mountId) =>
      invokeRunnerHost(
        RunnerHostInvoke.sandboxArtifactRegister,
        mountId,
      ) as Promise<void>,
    unregister: (mountId) =>
      invokeRunnerHost(
        RunnerHostInvoke.sandboxArtifactUnregister,
        mountId,
      ) as Promise<void>,
    onRequest: (handler) =>
      subscribe<SandboxArtifactRequest>(
        RunnerHostEvent.sandboxArtifactRequest,
        handler,
      ),
    onCancel: (handler) =>
      subscribe<SandboxArtifactCancel>(
        RunnerHostEvent.sandboxArtifactCancel,
        handler,
      ),
    respond: (reply) =>
      invokeRunnerHost(
        RunnerHostInvoke.sandboxArtifactRespond,
        reply,
      ) as Promise<void>,
  };
}
