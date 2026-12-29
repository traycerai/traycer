import {
  offeredStreamVersion,
  type ServedStreamVersionsByMethod,
  type ServedStreamLines,
} from "@traycer/protocol/framework/capability-manifest";
import { buildStreamManifest } from "@traycer/protocol/framework/stream-compat";
import {
  hostStreamRpcRegistry,
  type HostStreamRpcRegistry,
} from "@traycer/protocol/host/registry";

/**
 * The stream majors THIS CLIENT can actually serve, per method.
 *
 * Both peers import the same `@traycer/protocol` registry, so without this a
 * client advertises every major the registry INSTALLS - including majors whose
 * client half has not been written. The handshake then selects the highest
 * shared major, the host serves it, and the client cannot read the frames.
 * Installing a contract would be, by itself, a breaking behaviour change.
 *
 * The host has the mirror-image concept one level coarser in
 * `ws-connection-handler.ts`'s `deriveHostManifest`, which advertises only the
 * methods it has a resolver for, and for exactly this reason.
 *
 * ## How to keep this honest
 *
 * An entry names the majors the client constructs. Widen the offer in the
 * change that wires up a major's implementation.
 *
 * A method omitted here advertises every installed major, which is the right
 * default: the overwhelmingly common case is one client implementation
 * covering the whole line.
 */
export const CLIENT_SERVED_STREAM_MAJORS: ServedStreamVersionsByMethod = {
  /**
   * This client reads the released state/index pair, through status 1.6, and
   * the place of a comment from a shared page: the words beside its quote in
   * state 1.10, and the board it is on in 1.11.
   */
  "epic.state.subscribe": { latestMinorByMajor: { 1: 11, 2: 0 } },
  "epic.status.subscribe": { latestMinorByMajor: { 1: 6 } },
  /**
   * `@2` only: this client has no `@1` half. The registry still installs `@1`
   * because the host keeps serving it, so without these an endpoint that
   * offered only `@1` would negotiate it and be sent `@2`'s scope-shaped open
   * request, which the strict `@1` schemas refuse. Pinned, that endpoint reads
   * as not serving the method.
   */
  "browser.sessions": [2],
  "browser.screencast": [2],
  // `satisfies` pins every key to a REGISTRY stream method name: a registry
  // rename would otherwise leave a stale key behind, `buildStreamManifest`
  // would look the renamed method up as absent, and the restriction this
  // file exists for would silently lift - every installed major advertised.
} satisfies Partial<
  Readonly<
    Record<keyof HostStreamRpcRegistry, readonly number[] | ServedStreamLines>
  >
>;

const stateStreamOffer = buildStreamManifest(
  hostStreamRpcRegistry,
  CLIENT_SERVED_STREAM_MAJORS,
)["epic.state.subscribe"];

export const TASK_STATE_SELECTION_SUPPORTED =
  offeredStreamVersion(stateStreamOffer, 2) !== null;
