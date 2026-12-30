import type { IRunnerHost } from "@traycer-clients/shared/platform/runner-host";
import type {
  SandboxArtifactBridge,
  SandboxArtifactCancel,
  SandboxArtifactReply,
  SandboxArtifactRequest,
} from "@traycer-clients/shared/platform/sandbox-artifacts";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";

interface FakeBridge extends SandboxArtifactBridge {
  readonly registered: string[];
  readonly unregistered: string[];
  readonly responses: SandboxArtifactReply[];
  /** How many times `onRequest` itself was called - one call per live subscription. */
  readonly onRequestCalls: number;
  /** How many of those subscriptions are still live right now. */
  readonly activeListeners: number;
  /** How many times `onCancel` itself was called - mirrors `onRequestCalls`. */
  readonly onCancelCalls: number;
  readonly activeCancelListeners: number;
  emit(request: SandboxArtifactRequest): void;
  emitCancel(cancel: SandboxArtifactCancel): void;
}

export function createFakeBridge(): FakeBridge {
  const handlers = new Set<(request: SandboxArtifactRequest) => void>();
  const cancelHandlers = new Set<(cancel: SandboxArtifactCancel) => void>();
  const registered: string[] = [];
  const unregistered: string[] = [];
  const responses: SandboxArtifactReply[] = [];
  let onRequestCalls = 0;
  let onCancelCalls = 0;
  return {
    policySource: "traycer-sandbox:",
    workerServing: null,
    artifactOrigin: ({ artifactId }) =>
      `traycer-sandbox://artifact-${artifactId}`,
    registered,
    unregistered,
    responses,
    get onRequestCalls() {
      return onRequestCalls;
    },
    get activeListeners() {
      return handlers.size;
    },
    get onCancelCalls() {
      return onCancelCalls;
    },
    get activeCancelListeners() {
      return cancelHandlers.size;
    },
    register: (mountId) => {
      registered.push(mountId);
      return Promise.resolve();
    },
    unregister: (mountId) => {
      unregistered.push(mountId);
      return Promise.resolve();
    },
    onRequest: (handler) => {
      onRequestCalls += 1;
      handlers.add(handler);
      return { dispose: () => handlers.delete(handler) };
    },
    onCancel: (handler) => {
      onCancelCalls += 1;
      cancelHandlers.add(handler);
      return { dispose: () => cancelHandlers.delete(handler) };
    },
    respond: (reply) => {
      responses.push(reply);
      return Promise.resolve();
    },
    emit: (request) => {
      for (const handler of handlers) handler(request);
    },
    emitCancel: (cancel) => {
      for (const handler of cancelHandlers) handler(cancel);
    },
  };
}

export function hostWith(bridge: SandboxArtifactBridge | null): IRunnerHost {
  const host = new MockRunnerHost({
    signInUrl: "https://example.invalid/signin",
    authnBaseUrl: "https://example.invalid",
    localHost: null,
    hosts: [],
    workspaceFolderPickerPaths: undefined,
    hasLocalHost: undefined,
    traycerCli: undefined,
  });
  // MockRunnerHost always hardcodes `sandboxArtifacts` to null; these tests
  // need a runner host that actually carries a (fake) bridge.
  const proto = Object.getPrototypeOf(host) as object;
  return Object.assign(Object.create(proto) as IRunnerHost, host, {
    sandboxArtifacts: bridge,
  });
}
