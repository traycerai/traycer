import { bearerFingerprint } from "../auth/bearer-fingerprint";
import {
  personalTakeoverFor,
  signInPairFingerprint,
} from "@traycer-clients/shared/auth/personal-takeover";
import type { PendingTakeover } from "../auth/pending-takeover";
import { randomUUID } from "node:crypto";
import {
  RunnerHostEvent,
  RunnerHostInvoke,
} from "../../ipc-contracts/ipc-channels";
import { assertString } from "./ipc-parsers";
import type { DesktopAuthSession } from "../auth/desktop-auth-session";
import {
  DeviceFlowController,
  type DeviceFlowResultPayload,
} from "../auth/device-flow-controller";
import { PROTOCOL_SCHEME } from "../auth/protocol-scheme";

export interface DeviceFlowInvokeEvent {
  readonly sender: {
    readonly id: number;
    isDestroyed(): boolean;
    once(
      event: "destroyed" | "did-navigate" | "render-process-gone",
      listener: () => void,
    ): unknown;
    removeListener(
      event: "destroyed" | "did-navigate" | "render-process-gone",
      listener: () => void,
    ): unknown;
  };
}

interface DeviceFlowIpcBridge {
  readonly options: {
    readonly authnBaseUrl: string;
    readonly host?: { readonly identityEnrollmentFile: string };
  };
  readonly authSession: Pick<
    DesktopAuthSession,
    "startAttempt" | "endAttempt" | "get" | "on" | "off"
  >;
  readonly authTokenStore?: {
    confirmTakeover?(
      approval: PendingTakeover,
      token: string,
      current: () => boolean,
    ): Promise<void>;
  };
  readonly disposeFns: Array<() => void>;
  handleInvoke(
    channel: string,
    handler: (event: DeviceFlowInvokeEvent, ...args: unknown[]) => unknown,
  ): void;
  resolveSenderWindowId(event: DeviceFlowInvokeEvent): string | null;
  fanOut(channel: string, payload: unknown): void;
  safeSendToWindow(
    windowId: string,
    channel: string,
    payload: unknown,
  ): boolean;
}

/**
 * Wires the renderer-facing device-flow IPC to the main-process
 * `DeviceFlowController`. `deviceFlowStart` authorizes + starts the poll loop
 * and returns the authorization; the terminal outcome is pushed on
 * `deviceFlowResult` keyed by `attemptId`. `deviceFlowPollNow` nudges the loop
 * to poll immediately (the browser-return deep link). `deviceFlowCancel` aborts
 * the loop.
 *
 * The poll loop is owned by the window that started it: when that window's
 * `webContents` is destroyed we cancel the attempt, so closing a window mid
 * device-flow never leaks a 10-minute poll.
 */
export function registerDeviceFlowIpc(bridge: DeviceFlowIpcBridge): void {
  // The registered scheme (environment- and slot-specific) rides the
  // verification URL so the browser's return deep link reopens THIS build,
  // never an installed sibling.
  const controller = new DeviceFlowController(
    bridge.options.authnBaseUrl,
    PROTOCOL_SCHEME,
  );
  const attempts = new Map<
    string,
    {
      readonly sender: DeviceFlowInvokeEvent["sender"];
      cancel(): void;
      accept(): Promise<void>;
    }
  >();

  bridge.handleInvoke(RunnerHostInvoke.deviceFlowStart, async (event) => {
    const sender = event.sender;
    if (sender.isDestroyed()) return { ok: false };
    const ownerWindowId = bridge.resolveSenderWindowId(event);
    for (const prior of attempts.values())
      if (prior.sender === sender) prior.cancel();
    const attemptId = randomUUID();
    const attempt = { ownerWindowId, attemptId };
    const authorization = new AbortController();

    // Poll delivery ends the presentation. Its scoped approval lives only
    // until this document accepts or abandons this particular attempt.
    let delivered = false;
    let approval: PendingTakeover | null = null;
    let accepted = false;
    let publishing = false;
    const live = () => attempts.has(attemptId) && !sender.isDestroyed();
    const release = () => {
      attempts.delete(attemptId);
      sender.removeListener("destroyed", cancel);
      sender.removeListener("did-navigate", cancel);
      sender.removeListener("render-process-gone", cancel);
      bridge.authSession.off("change", changed);
    };
    const finish = (): boolean => {
      if (!attempts.has(attemptId) || delivered) return false;
      delivered = true;
      if (!approval) release();
      if (bridge.authSession.endAttempt(attempt)) {
        bridge.fanOut(RunnerHostEvent.authPresentation, {
          ...attempt,
          kind: "idle",
        });
      }
      return true;
    };
    const cancel = (): void => {
      authorization.abort();
      controller.cancel(attemptId);
      finish();
      release();
    };
    const publish = async () => {
      if (!approval || !accepted || publishing || !live()) return;
      const { token, verified } = bridge.authSession.get();
      if (!verified || !token || bearerFingerprint(token) !== fingerprint)
        return;
      publishing = true;
      try {
        await bridge.authTokenStore?.confirmTakeover?.(approval, token, () => {
          const current = bridge.authSession.get();
          return live() && current.verified && current.token === token;
        });
      } finally {
        release();
      }
    };
    const changed = () => {
      void publish().catch(() => undefined);
    };
    let fingerprint: string | null = null;
    attempts.set(attemptId, {
      sender,
      cancel,
      async accept() {
        if (!delivered || !approval || accepted) return;
        accepted = true;
        bridge.authSession.on("change", changed);
        await publish();
      },
    });
    sender.once("destroyed", cancel);
    sender.once("did-navigate", cancel);
    sender.once("render-process-gone", cancel);
    bridge.authSession.startAttempt(attempt);
    bridge.fanOut(RunnerHostEvent.authPresentation, {
      ...attempt,
      kind: "signing-in",
    });

    const deliver = (id: string, result: DeviceFlowResultPayload): void => {
      if (!finish()) return;
      const payload = { attemptId: id, result };
      if (
        ownerWindowId === null ||
        !bridge.safeSendToWindow(
          ownerWindowId,
          RunnerHostEvent.deviceFlowResult,
          payload,
        )
      ) {
        bridge.fanOut(RunnerHostEvent.deviceFlowResult, payload);
      }
    };

    try {
      const scope = bridge.options.host
        ? await personalTakeoverFor(bridge.options.host.identityEnrollmentFile)
        : null;
      if (authorization.signal.aborted) return { ok: false };
      const outcome = await controller.start({
        ...(scope && {
          takeover: scope.request,
          onApproval: (
            token: string,
            intentId: string,
            refreshToken: string,
          ) => {
            if (!live()) return;
            fingerprint = bearerFingerprint(token);
            approval = {
              scope,
              intentId,
              pair: signInPairFingerprint({ token, refreshToken }),
            };
          },
        }),
        attemptId,
        signal: authorization.signal,
        onResult: deliver,
      });
      if (!outcome.ok) finish();
      return outcome;
    } catch (error) {
      finish();
      throw error;
    }
  });

  bridge.handleInvoke(
    RunnerHostInvoke.deviceFlowPollNow,
    (event, attemptId: unknown) => {
      assertString(attemptId, "deviceFlowPollNow");
      if (attempts.get(attemptId)?.sender === event.sender) {
        controller.pollNow(attemptId);
      }
    },
  );

  bridge.handleInvoke(
    RunnerHostInvoke.deviceFlowAccepted,
    async (event, attemptId: unknown) => {
      assertString(attemptId, "deviceFlowAccepted");
      const attempt = attempts.get(attemptId);
      if (attempt?.sender === event.sender) await attempt.accept();
    },
  );
  bridge.handleInvoke(
    RunnerHostInvoke.deviceFlowCancel,
    (event, attemptId: unknown) => {
      assertString(attemptId, "deviceFlowCancel");
      const attempt = attempts.get(attemptId);
      if (attempt?.sender === event.sender) attempt.cancel();
    },
  );

  bridge.disposeFns.push(() => {
    for (const attempt of attempts.values()) attempt.cancel();
    controller.disposeAll();
  });
}
