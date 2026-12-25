import { AppState } from "react-native";
import type {
  HostRequestDispatchOptions,
  HostVersionedRequestOptions,
  VersionedHostRequester,
} from "@traycer-clients/shared/host-client/host-client";
import type { SchemaVersion } from "@traycer/protocol/framework/index";
import type { InstalledSchemaVersion } from "@traycer/protocol/framework/index";
import type {
  RequestOfMethodVersion,
  ResponseOfMethodVersion,
} from "@traycer/protocol/host-transport/remote/rpc-types";
import { hostDispatchIsCurrent } from "@traycer/protocol/host-transport/dispatch-lifetime";
import type { UnaryRequestVersionSelection } from "@traycer/protocol/host-transport/remote/rpc-types";
import {
  hostRpcRegistry,
  type HostRpcRegistry,
} from "@traycer/protocol/host/registry";
import {
  flushDraftMirrorSessions,
  holdDraftMirrorSession,
  readDraftMirrorAccountLifetime,
  subscribeDraftMirrorSessions,
} from "@/lib/drafts/draft-mirror-coordinator";
import { useAuthStore } from "@/stores/auth/auth-store";
import type { ComputerClient } from "../client";
import type { Answer, HostMethod, Params, Remote } from "../live/directory/rpc";

/** The computer as the shared draft code asks it: every call on its session. */
class DraftRequester implements VersionedHostRequester<HostRpcRegistry> {
  constructor(private readonly remote: Remote) {}

  getRegistry = () => hostRpcRegistry;
  getActiveHost = () => null;
  getActiveHostId = () => this.remote.hostId;
  getRequestContext = () => null;
  getRequestContextUserId = () =>
    this.remote.signal.aborted ? null : this.remote.userId;
  onChange = () => () => undefined;

  request = <M extends HostMethod>(method: M, params: Params<M>) =>
    this.send(method, params, plain, null);

  requestWithIdempotencyKey = <M extends HostMethod>(
    method: M,
    params: Params<M>,
    idempotencyKey: string | null,
  ) => this.send(method, params, { ...plain, idempotencyKey }, null);

  requestWithOptions = <M extends HostMethod>(
    method: M,
    params: Params<M>,
    options: HostRequestDispatchOptions,
  ) => this.send(method, params, options, options.requiredHostMethodVersion);

  requestWithSignal = <M extends HostMethod>(
    method: M,
    params: Params<M>,
    signal: AbortSignal | undefined,
  ) => this.send(method, params, { ...plain, signal }, null);

  requestWithSignalRequiringHostMethodVersion = <M extends HostMethod>(
    method: M,
    params: Params<M>,
    signal: AbortSignal | undefined,
    required: NonNullable<
      HostRequestDispatchOptions["requiredHostMethodVersion"]
    >,
  ) => this.send(method, params, { ...plain, signal }, required);

  requestWithResponseTimeout = <M extends HostMethod>(
    method: M,
    params: Params<M>,
    responseTimeoutMs: number,
  ) => this.send(method, params, { ...plain, responseTimeoutMs }, null);

  requestAsVersion<
    M extends HostMethod,
    const Version extends InstalledSchemaVersion<HostRpcRegistry[M]>,
  >(
    method: M,
    params: RequestOfMethodVersion<HostRpcRegistry[M], NoInfer<Version>>,
    options: HostVersionedRequestOptions<Version>,
  ): Promise<ResponseOfMethodVersion<HostRpcRegistry[M], Version>> {
    const answer: Promise<unknown> = this.send(
      method,
      params as Params<M>,
      options,
      {
        callerVersion: options.callerVersion as SchemaVersion,
        fallbackWireVersions: options.fallbackWireVersions,
        requiredHostMethodVersion: options.requiredHostMethodVersion,
      },
    );
    return answer as Promise<
      ResponseOfMethodVersion<HostRpcRegistry[M], Version>
    >;
  }

  private async send<M extends HostMethod>(
    method: M,
    params: Params<M>,
    options: HostRequestDispatchOptions,
    version: UnaryRequestVersionSelection,
  ): Promise<Answer<M>> {
    const { idempotencyKey, responseTimeoutMs, signal, dispatchSignal } =
      options;
    const guard = dispatchSignal ?? signal;
    if (guard !== undefined && !hostDispatchIsCurrent(guard))
      throw new DOMException("Draft request cancelled", "AbortError");
    return this.remote.session.sendUnary(
      method,
      params,
      idempotencyKey,
      guard === undefined
        ? this.remote.signal
        : AbortSignal.any([this.remote.signal, guard]),
      null,
      responseTimeoutMs ?? undefined,
      false,
      version,
    );
  }
}

/** This connection, as the shared draft code asks it. */
export function draftRequester(
  remote: Remote,
): VersionedHostRequester<HostRpcRegistry> {
  return new DraftRequester(remote);
}

const plain: HostRequestDispatchOptions = {
  idempotencyKey: null,
  responseTimeoutMs: null,
  requiredHostMethodVersion: null,
  signal: undefined,
};

let flushing = false;
function flush(): void {
  if (flushing) return;
  flushing = true;
  void flushDraftMirrorSessions(null).finally(() => {
    flushing = false;
  });
}

/**
 * Keeps this phone's drafts and the computer's stored copies in step until the
 * returned function is called. A computer that stores no drafts leaves them on
 * the phone.
 */
export function holdDraftMirror(computer: ComputerClient): () => void {
  const { remote } = computer;
  if (remote === null) return () => undefined;
  const client = new DraftRequester(remote);
  const lifetime = readDraftMirrorAccountLifetime();
  let release: (() => void) | null = null;
  const settle = () => {
    const wanted =
      !remote.signal.aborted &&
      remote.unaryVersion("drafts.upsert") !== null &&
      readDraftMirrorAccountLifetime() === lifetime &&
      useAuthStore.getState().contextMetadata?.userId === remote.userId;
    if (
      wanted &&
      release === null &&
      remote.connection.get().state === "connected"
    )
      release = holdDraftMirrorSession({
        hostId: remote.hostId,
        client,
        streamClient: remote.streamClient,
        timing: undefined,
      });
    else if (!wanted && release !== null) end();
  };
  const end = () => {
    release?.();
    release = null;
  };
  const stops = [
    remote.connection.subscribe(settle),
    useAuthStore.subscribe(settle),
    subscribeDraftMirrorSessions(settle),
  ];
  const leaving = AppState.addEventListener("change", (state) => {
    if (state !== "active") flush();
  });
  remote.signal.addEventListener("abort", settle);
  settle();
  return () => {
    for (const stop of stops) stop();
    leaving.remove();
    remote.signal.removeEventListener("abort", settle);
    end();
  };
}
