import type { HostClientChangeEvent } from "@traycer-clients/shared/host-client/host-client";

/**
 * WHICH `HostClient` change events tear down the runtime messenger's binding.
 *
 * Another host's heartbeat recovery must not reset the messenger or
 * retire the sessions carrying that recovery.
 *
 * A credential identity transition is what the reset and the sweep were
 * always for: it invalidates the messenger's binding and retires sessions
 * held under the outgoing context. A recovery is not an identity event and
 * must change no bindings at all.
 */
export function buildRuntimeChangeScopeHandler(deps: {
  /** `RuntimeHostMessengerBinding.reset` — no-op when no runtime messenger. */
  readonly resetMessenger: () => void;
  /** The retired-context session sweep. */
  readonly sweepRetiredSessions: () => void;
}): (event: HostClientChangeEvent) => void {
  return (event) => {
    if (event.reason !== "auth-changed") {
      return;
    }
    deps.resetMessenger();
    deps.sweepRetiredSessions();
  };
}
