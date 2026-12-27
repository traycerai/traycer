import {
  hostDirectoryEntryNeedsUpdate,
  MINIMUM_HOST_VERSION,
} from "@traycer-clients/shared/host-client/minimum-host-version";
import {
  remoteMcpLoginRequestSchema,
  remoteMcpServerFrameSchema,
  type RemoteMcpLoginRequest,
  type RemoteMcpLoginResult,
} from "@traycer/protocol/host/mcp-remote-login";
import type { IStreamSession } from "@traycer-clients/shared/host-transport/i-stream-session";
import { RunnerHostInvoke } from "../../ipc-contracts/ipc-channels";
import { safelyOpenExternal } from "../app/security";
import {
  openMcpLoginSession,
  type BrowserSessionsHostDirectory,
  type BrowserSessionsTransportDeps,
} from "../browser-sessions/browser-sessions-transport";
import type { RunnerIpcBridge } from "./runner-ipc-bridge";
import { listenForMcpReturn } from "./mcp-login-listener";

export function registerRemoteMcpLogin(
  bridge: {
    readonly authSession: Pick<RunnerIpcBridge["authSession"], "on" | "off">;
    readonly handleInvoke: (
      channel: string,
      handler: (
        event: RemoteMcpLoginInvokeEvent,
        payload: unknown,
      ) => RemoteMcpLoginResult | Promise<RemoteMcpLoginResult>,
    ) => void;
  },
  directory: Pick<
    BrowserSessionsHostDirectory,
    "confirmRows" | "peek" | "subscribe"
  >,
  transport: (hostId: string) => BrowserSessionsTransportDeps,
  user: () => string | null,
): void {
  bridge.handleInvoke(
    RunnerHostInvoke.remoteMcpLogin,
    async (event, payload): Promise<RemoteMcpLoginResult> => {
      const parsed = remoteMcpLoginRequestSchema.safeParse(payload);
      const userId = user();
      const sender = event.sender;
      if (!parsed.success || !userId || event.senderFrame !== sender.mainFrame)
        return "failed";
      const request = parsed.data;
      const { hostId } = request;
      const controller = new AbortController();
      const { signal } = controller;
      const ended = Promise.withResolvers<RemoteMcpLoginResult>();
      const finish = (result: RemoteMcpLoginResult) => {
        if (signal.aborted) return;
        controller.abort();
        ended.resolve(result);
      };
      const lost = () => finish("failed");
      const changed = () => {
        if (user() !== userId) lost();
      };
      const navigated = (
        details: Electron.Event<Electron.WebContentsDidStartNavigationEventParams>,
      ) => {
        if (details.isMainFrame && !details.isSameDocument) lost();
      };
      sender.once("destroyed", lost);
      sender.once("render-process-gone", lost);
      sender.on("did-start-navigation", navigated);
      bridge.authSession.on("change", changed);
      const timeout = setTimeout(() => finish("timeout"), 180_000);
      try {
        const fresh = await directory.confirmRows(
          () => !signal.aborted,
          ended.promise.then(() => undefined),
        );
        if (signal.aborted) return await ended.promise;
        const target = directory.peek(hostId);
        if (!fresh || !target) return "failed";
        if (target.owner?.kind !== "user" || target.owner.id !== userId)
          return "other";
        if (hostDirectoryEntryNeedsUpdate(target, MINIMUM_HOST_VERSION))
          return "oldHost";
        const session = openMcpLoginSession(target, userId, transport(hostId));
        if (!session) return "failed";
        const stop = directory.subscribe(() => {
          const owner = directory.peek(hostId)?.owner;
          if (owner?.kind !== "user" || owner.id !== userId) lost();
        });
        let stream: IStreamSession | null = null;
        const method = "providers.mcpRemoteLogin";
        const attach = () => {
          if (signal.aborted) return;
          if (session.isClosed() || (stream && !session.isHostAttached()))
            return lost();
          if (stream || !session.isHostAttached()) return;
          const support = session.getMethodSupport(method);
          if (support === "unknown") return;
          if (support === "unsupported") return finish("oldHost");
          stream = session.subscribe(method, {});
          runLogin(stream, request, signal, finish);
        };
        const releaseClose = session.onClosed(lost);
        const releaseAttach = session.subscribeHostAttached(attach);
        const releaseSupport = session.subscribeMethodSupport(attach);
        try {
          session.start();
          attach();
          return await ended.promise;
        } finally {
          releaseSupport();
          releaseAttach();
          releaseClose();
          stop();
          session.close();
        }
      } catch {
        return "failed";
      } finally {
        controller.abort();
        clearTimeout(timeout);
        sender.off("destroyed", lost);
        sender.off("render-process-gone", lost);
        sender.off("did-start-navigation", navigated);
        bridge.authSession.off("change", changed);
      }
    },
  );
}

interface RemoteMcpLoginInvokeEvent {
  readonly sender: {
    readonly mainFrame: object;
    once(
      event: "destroyed" | "render-process-gone",
      listener: () => void,
    ): void;
    on(
      event: "did-start-navigation",
      listener: (
        details: Electron.Event<Electron.WebContentsDidStartNavigationEventParams>,
      ) => void,
    ): void;
    off(event: "destroyed" | "render-process-gone", listener: () => void): void;
    off(
      event: "did-start-navigation",
      listener: (
        details: Electron.Event<Electron.WebContentsDidStartNavigationEventParams>,
      ) => void,
    ): void;
  };
  readonly senderFrame: object | null;
}

function runLogin(
  stream: IStreamSession,
  request: RemoteMcpLoginRequest,
  signal: AbortSignal,
  finish: (result: RemoteMcpLoginResult) => void,
): void {
  signal.addEventListener("abort", () => stream.close(), { once: true });
  let started = false;
  let approval = false;
  stream.onStatusChange((status) => {
    if (status === "reconnecting" || status === "closed") finish("failed");
  });
  stream.onServerFrame((envelope) => {
    if (signal.aborted) return;
    const parsed = remoteMcpServerFrameSchema.safeParse(envelope);
    if (!parsed.success) return finish("failed");
    const frame = parsed.data;
    if (frame.kind === "ready" && !started) {
      started = true;
      // A logical stream accepts client frames after dispatching its first response.
      queueMicrotask(() => {
        if (!signal.aborted)
          stream.sendClientFrame(
            { kind: "start", hasBinaryPayload: false, request },
            null,
          );
      });
    } else if (frame.kind === "finished" && started) finish(frame.result);
    else if (frame.kind === "approval" && started && !approval) {
      approval = true;
      void listenForMcpReturn(frame.url, signal, (result) => {
        if (!signal.aborted)
          stream.sendClientFrame(
            { kind: "return", hasBinaryPayload: false, result },
            null,
          );
      })
        .then(async (status) => {
          if (signal.aborted) return;
          if (status !== "ready") return finish(status);
          if (!(await safelyOpenExternal(frame.url))) finish("failed");
        })
        .catch(() => finish("failed"));
    } else finish("failed");
  });
}
