import { PressLegs, type WritePress } from "@/hooks/use-write-press";

/** A scripted host requester that handles both caller entry points. */
export function withDraftTestRequestMethods<
  Client extends { readonly request: unknown },
>(client: Client): Client & { readonly requestAsVersion: Client["request"] } {
  return { ...client, requestAsVersion: client.request };
}

/** An explicit test gesture for inventory operations that carry a press. */
export function draftTestWritePress(): WritePress {
  return {
    signIn: null,
    notice: { shows: () => false, hold: () => undefined },
    legs: new PressLegs(),
  };
}
