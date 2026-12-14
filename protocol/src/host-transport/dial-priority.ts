/**
 * Which host sockets the dial gate lets through first.
 *
 * An opening dial uses a foreground slot. A shared transport still
 * distinguishes its ordinary owners from permit-limited background ones.
 *
 * The TYPE lives here because it parameterizes `IWebSocketFactory` and
 * `IStreamWebSocketFactory` (`./websocket.ts`, `./stream-websocket.ts`), which
 * the runtime-neutral remote session core dials through. The POLICY - which
 * method names are background, and the gate that acts on the answer - is a
 * renderer-boot concern and stays in `clients/shared/host-transport`
 * (`dial-priority.ts`, `ws-dial-gate.ts`), which is also the only side that
 * may grow a table of client method names.
 */
export type DialPriority = "opening" | "interactive" | "background";

/** Current owners of a shared relay connection. A waiting owner has no dial permit. */
export interface RemoteDialInterest {
  readonly read: () => "interactive" | "background" | "waiting";
  readonly subscribe: (listener: () => void) => () => void;
  /** An attempt is ready to start, or needs a permit after its last ordinary caller left. */
  readonly request?: () => void;
  /** This attempt became ready, ended, or was adopted by an ordinary caller. */
  readonly release?: () => void;
}
