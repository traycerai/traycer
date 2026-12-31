/** A process-local timing tap. No request parameters, response bodies or wire changes. */
type DeliveryMethod =
  | "environment.status"
  | "providers.list"
  | "epic.createChat";
export type DeliveryTransportMark =
  | { event: "dial" | "open" | "lost" }
  | {
      event:
        | "enqueue"
        | "reuse"
        | "write"
        | "reply"
        | "error"
        | "cancel"
        | "reject";
      method: DeliveryMethod;
      requestId: string;
    };

type Observer = (
  hostId: string,
  session: object,
  generation: number,
  mark: DeliveryTransportMark,
) => void;
let observe: Observer | undefined;

export function observeDeliveryTransport(observer: Observer): void {
  observe = observer;
}

export function markConnection(
  hostId: string,
  session: object,
  generation: number,
  event: "dial" | "open" | "lost",
): void {
  observe?.(hostId, session, generation, { event });
}

export function markUnary(
  hostId: string,
  session: object,
  generation: number,
  event:
    | "enqueue"
    | "reuse"
    | "write"
    | "reply"
    | "error"
    | "cancel"
    | "reject",
  method: string,
  requestId: string,
): void {
  if (
    method === "environment.status" ||
    method === "providers.list" ||
    method === "epic.createChat"
  )
    observe?.(hostId, session, generation, { event, method, requestId });
}

// Follow the caller through the coordinator's combined signal without touching
// the request, adding an abort listener, or inferring order from concurrent RPCs.
type AccountWire = { requestId: string | null };
export type AccountLink = { joined: boolean; wire: AccountWire };
const accountLinks = new WeakMap<object, AccountLink>();

export function accountRequestLink(signal: AbortSignal): AccountLink {
  const link = { joined: false, wire: { requestId: null } };
  accountLinks.set(signal, link);
  return link;
}

export function carryAccountRequest(
  from: object | undefined,
  to: object,
  joined: boolean,
): void {
  const link = from && accountLinks.get(from);
  if (!link) return;
  const existing = accountLinks.get(to);
  if (joined) link.joined = true;
  if (existing) link.wire = existing.wire;
  else accountLinks.set(to, link);
}

export function accountRequestWritten(
  signal: AbortSignal | null,
  requestId: string,
): void {
  const link = signal && accountLinks.get(signal);
  if (link) link.wire.requestId = requestId;
}
