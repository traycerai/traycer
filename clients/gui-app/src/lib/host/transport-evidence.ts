import { observeRelayDial } from "@/stores/host/relay-link";
import { poolSessionPresence } from "@traycer-clients/shared/host-transport/remote/pool-session-presence";
import { clearDialInitiator } from "@traycer-clients/shared/host-transport/remote/dial-initiator";
import { TransportEvidenceRelay } from "@traycer-clients/shared/host-selection/transport-evidence";

/**
 * This window's one transport-evidence relay (redesign P1.3).
 *
 * Module-scoped DELIBERATELY, and the reason is a scope-matching rule rather
 * than convenience: the relay's lifetime must equal the lifetime of the
 * transports that report through it, and the remote-session pool
 * (`host-transport/remote/active-remote-sessions.ts`) is itself module-scoped.
 * A session built by one host-runtime generation is handed to the next one
 * straight out of that cache without its factory re-running, so a relay owned
 * by the runtime effect would leave every warm session reporting into a
 * disposed kernel - whose evidence the authority drops at the incarnation
 * gate. Silent evidence loss, in exactly the window (a remount, an account
 * switch) where the engine most needs to hear from the sockets.
 *
 * The renderer owns the relay. `acquireRendererSelectionKernel` binds it
 * to a replacement kernel when the client changes. Binding replays live
 * sessions, retained restart intents and pending final stops before attach.
 */
export const transportEvidenceRelay = new TransportEvidenceRelay();

// Desktop combines evidence from multiple renderers into one lease. Share
// only the link outcome, never a host id or a second report to the kernel.
export function shareRelayLink(channel: BroadcastChannel): () => void {
  channel.onmessage = ({ data }: MessageEvent<unknown>) => {
    if (data === "before-open" || data === "opened") observeRelayDial(data);
  };
  const unsubscribe = transportEvidenceRelay.subscribeRemoteDialAttempt(
    (_, outcome) => {
      if (outcome !== "indeterminate") {
        channel.postMessage(
          outcome === "before-open" ? "before-open" : "opened",
        );
      }
    },
  );
  return () => {
    unsubscribe();
    channel.close();
  };
}

// `explicit-open` has no component lifetime: the selection call returns
// before the session dials. The note names that open until a dial reaches
// the computer, and only if this owner still holds the note. A failed
// attempt leaves it: the session writes that attempt's failure line on
// either side of its report, and the retries that follow are the same open.
// An open that never succeeds stops being named by the note's own age.
transportEvidenceRelay.subscribeRemoteDialAttempt((hostId, outcome) => {
  observeRelayDial(outcome);
  if (outcome === "succeeded") clearDialInitiator(hostId, "explicit-open");
});

// The pool's sessions report through the same relay, at the same scope: the
// authority derives the serving peer from them.
poolSessionPresence.bindReporter(transportEvidenceRelay);
