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
