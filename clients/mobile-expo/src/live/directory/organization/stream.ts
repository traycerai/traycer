import { subscribeNegotiatedManifests } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import {
  organizationSubscribeV12,
  type OrganizationView,
} from "@traycer/protocol/host/organization/contracts";
import type { ComputerClient } from "../../../client";
import { openLane } from "../lane";
import { accountPeer, type Params, type Remote } from "../rpc";

export const REFRESH = "organization.refresh";
const SUBSCRIBE = "organization.subscribe";

/** Keeps the person's labels and orders for `request` arriving from `peer`. */
export function openOrganizationStream(
  peer: Remote,
  request: Params<typeof REFRESH>,
  accept: (view: OrganizationView) => void,
): () => void {
  return openLane(
    peer,
    ({ current, received, status }) => {
      const session = peer.streamClient.subscribe(SUBSCRIBE, request);
      session.onServerFrame((envelope) => {
        const { data } =
          organizationSubscribeV12.serverFrameSchema.safeParse(envelope);
        if (data === undefined || !current()) return;
        received();
        accept(data.view);
      });
      session.onStatusChange(status);
      return session;
    },
    () => undefined,
  );
}

/** Runs `open` with whoever answers for the account, again when that moves. */
export function followAccountPeer(
  computer: ComputerClient,
  open: (peer: Remote) => () => void,
): () => void {
  let peer = accountPeer(computer, REFRESH);
  let close = open(peer);
  let asked = false;
  let ended = false;

  function follow(): void {
    asked = false;
    const next = accountPeer(computer, REFRESH);
    if (ended || next === peer) return;
    close();
    peer = next;
    close = open(peer);
  }

  const stop = subscribeNegotiatedManifests(() => {
    if (asked) return;
    asked = true;
    // Never from inside the callback of a stream this may close.
    queueMicrotask(follow);
  });
  return () => {
    ended = true;
    stop();
    close();
  };
}
