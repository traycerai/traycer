import { a2aReviewMethodsSupported } from "@/lib/a2a-review/a2a-review-queue-view";
import { getNegotiatedHostMethods } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import type { ComputerClient } from "../../client";
import {
  call,
  type Answer,
  type HostMethod,
  type Params,
} from "../../live/directory/rpc";
import { connectionOf } from "../../live/sample/host/connection";

const METHODS = [
  "a2aReview.list",
  "a2aReview.read",
  "a2aReview.decide",
] as const satisfies readonly HostMethod[];

type Ask<M extends HostMethod> = (
  params: Params<M>,
  signal: AbortSignal,
) => Promise<Answer<M>>;

/** Where one person's review queues are read and decided. */
export interface ReviewQueue {
  readonly viewerId: string;
  readonly connected: () => boolean;
  /** Null until the computer says what it serves. */
  readonly supported: () => boolean | null;
  readonly list: Ask<"a2aReview.list">;
  readonly read: Ask<"a2aReview.read">;
  readonly decide: Ask<"a2aReview.decide">;
}

export function queueOf(computer: ComputerClient): ReviewQueue {
  const remote = connectionOf(computer);
  if (remote === null) throw new Error("This computer isn’t connected.");
  return {
    viewerId: remote.userId,
    connected: () => !remote.signal.aborted,
    supported: () => {
      const served = getNegotiatedHostMethods(remote.hostId);
      return a2aReviewMethodsSupported(
        METHODS.map((method) => served && served.has(method)),
      );
    },
    list: (params, signal) => call(remote, "a2aReview.list", params, signal),
    read: (params, signal) => call(remote, "a2aReview.read", params, signal),
    decide: (params, signal) =>
      call(remote, "a2aReview.decide", params, signal),
  };
}
