import { personalTakeoverFor } from "@traycer-clients/shared/auth/personal-takeover";
import { rememberTakeover } from "../auth/pending-takeover";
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
import { PROTOCOL_SCHEME } from "../auth/deep-link";

export interface DeviceFlowInvokeEvent {
  readonly sender: {
    readonly id: number;
    isDestroyed(): boolean;
    once(event: "destroyed", listener: () => void): unknown;
    removeListener(event: "destroyed", listener: () => void): unknown;
  };
}

interface DeviceFlowIpcBridge {
  readonly options: {
    readonly authnBaseUrl: string;
    readonly host?: { readonly identityEnrollmentFile: string };
  };
  readonly authSession: Pick<DesktopAuthSession, "startAttempt" | "endAttempt">;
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
    { readonly senderId: number; cancel(): void }
  >();

  bridge.handleInvoke(RunnerHostInvoke.deviceFlowStart, async (event) => {
    const sender = event.sender;
    if (sender.isDestroyed()) return { ok: false };
    const ownerWindowId = bridge.resolveSenderWindowId(event);
    rememberTakeover(sender, null, "");
    const attemptId = randomUUID();
    const attempt = { ownerWindowId, attemptId };
    const authorization = new AbortController();

    const finish = (): boolean => {
      if (!attempts.delete(attemptId)) return false;
      sender.removeListener("destroyed", cancel);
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
    };
    attempts.set(attemptId, { senderId: sender.id, cancel });
    sender.once("destroyed", cancel);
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
          onApproval: (token: string, intentId: string) => {
            if (!authorization.signal.aborted)
              rememberTakeover(sender, { scope, intentId }, token);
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
      if (attempts.get(attemptId)?.senderId === event.sender.id) {
        controller.pollNow(attemptId);
      }
    },
  );

  bridge.handleInvoke(
    RunnerHostInvoke.deviceFlowCancel,
    (event, attemptId: unknown) => {
      assertString(attemptId, "deviceFlowCancel");
      const attempt = attempts.get(attemptId);
      if (attempt?.senderId === event.sender.id) attempt.cancel();
    },
  );

  bridge.disposeFns.push(() => {
    for (const attempt of attempts.values()) attempt.cancel();
    controller.disposeAll();
  });
}
