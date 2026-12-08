import type { IRunnerHost } from "@traycer-clients/shared/platform/runner-host";

export type ReturnPauseHost = Pick<
  IRunnerHost,
  "onSystemSuspended" | "onSystemResumed"
>;

export interface ReturnPauseLifecycle {
  canPause(): boolean;
  subscribe(listener: () => void): () => void;
}

/** Page and shell edges belong to the renderer, including between return attempts. */
export function createReturnPauseLifecycle(): ReturnPauseLifecycle & {
  install(host: ReturnPauseHost | undefined): void;
  dispose(): void;
} {
  const listeners = new Set<() => void>();
  let pageHidden = false;
  let systemSuspended = false;
  let host: ReturnPauseHost | undefined;
  let detachHost: (() => void) | undefined;

  function changed(): void {
    for (const listener of listeners) listener();
  }
  function hide(): void {
    pageHidden = true;
    changed();
  }
  function show(): void {
    pageHidden = false;
    changed();
  }
  return {
    canPause: () =>
      !pageHidden && !systemSuspended && document.visibilityState !== "hidden",
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    install(nextHost) {
      document.addEventListener("visibilitychange", changed);
      window.addEventListener("pagehide", hide);
      window.addEventListener("pageshow", show);
      if (host === nextHost) return;
      detachHost?.();
      host = nextHost;
      const suspended = host?.onSystemSuspended((cause) => {
        if (cause === "interrupted") return; // Only the audio session stopped.
        systemSuspended = true;
        changed();
      });
      const resumed = host?.onSystemResumed(({ screenLocked }) => {
        systemSuspended = screenLocked;
        changed();
      });
      detachHost = () => {
        suspended?.dispose();
        resumed?.dispose();
      };
    },
    dispose() {
      document.removeEventListener("visibilitychange", changed);
      window.removeEventListener("pagehide", hide);
      window.removeEventListener("pageshow", show);
      detachHost?.();
      detachHost = undefined;
      host = undefined;
      pageHidden = false;
      systemSuspended = false;
    },
  };
}
