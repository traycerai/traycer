/**
 * Notes how signing in and the first connection went, step by step, and
 * forgets it when the account leaves.
 */
import {
  readyRemoteSessionHostIds,
  subscribeRemoteSessionReadiness,
} from "@traycer-clients/shared/host-transport/remote/active-remote-sessions";
import { useAuthStore } from "@/stores/auth/auth-store";
import { onAccountLeft } from "../../ui/auth/account-scope";
import { authService } from "../../ui/auth/session";
import { clearRecord, recordFailure, recordStep } from "./record";
import { noteEveryRequest } from "./requests";

useAuthStore.subscribe((state, before) => {
  if (state.status === before.status) return;
  const why = [
    state.signingInAttempt,
    state.signedOutCause,
    state.status === "unverified" ? state.cloudVerdictLoss : null,
  ].filter((reason) => reason !== null);
  recordStep("Sign-in", [state.status, ...why].join(", "));
});

authService.onErrorChange((error) => {
  if (error !== null) recordFailure("Sign-in", error);
});

function phases(name: string): (phase: string | null) => void {
  let last: string | null = null;
  return (phase) => {
    if (phase === last) return;
    last = phase;
    if (phase !== null) recordStep("Sign-in", `${name} ${phase}`);
  };
}

const browser = phases("in the browser:");
authService.onDeviceProgressChange((progress) =>
  browser(progress === null ? null : progress.phase),
);
const link = phases("with a link code:");
authService.onLinkLoginProgressChange((progress) => {
  if (progress === null) link(null);
  else link(progress.phase === "finalizing" ? "finalizing" : "waiting");
});

let ready: ReadonlySet<string> = new Set();
subscribeRemoteSessionReadiness(() => {
  const now = readyRemoteSessionHostIds();
  for (const host of now) {
    if (!ready.has(host)) recordStep("Connection", `computer ${host} ready`);
  }
  for (const host of ready) {
    if (!now.has(host)) recordStep("Connection", `computer ${host} not ready`);
  }
  ready = now;
  if (now.size > 0) noteEveryRequest(false);
});

onAccountLeft(() => {
  clearRecord();
  noteEveryRequest(true);
});
