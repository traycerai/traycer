import type {
  SchemaVersion,
  StreamMethodVersionRegistry,
  VersionedStreamRpcRegistry,
} from "../../framework/versioned-stream-rpc";
import { offeredStreamVersion } from "../../framework/capability-manifest";
import type {
  FatalErrorDetails,
  ManifestMethodEntry,
} from "../../framework/ws-protocol";

const EPIC_STATE_STREAM = "epic.state.subscribe";
export const STATE_STREAM_VERSION_UNAVAILABLE =
  "STATE_STREAM_VERSION_UNAVAILABLE";

interface StateSubscribeLine {
  readonly client: SchemaVersion;
  readonly host: SchemaVersion;
}

/**
 * Chooses the line of an explicit state subscribe from the effective offers.
 * Both maxima must be attested, and the lesser minor must be installed.
 */
export function selectStateSubscribeLine(
  registry: VersionedStreamRpcRegistry,
  clientOffer: ManifestMethodEntry | undefined,
  hostOffer: ManifestMethodEntry | undefined,
  required: SchemaVersion,
): StateSubscribeLine | null {
  if (clientOffer === undefined || hostOffer === undefined) return null;
  const client = offeredStreamVersion(clientOffer, required.major);
  const host = offeredStreamVersion(hostOffer, required.major);
  if (client === null || host === null) return null;
  const minor = Math.min(client.minor, host.minor);
  const line = registry[EPIC_STATE_STREAM]?.[required.major];
  if (
    minor < required.minor ||
    line === undefined ||
    !Object.hasOwn(line.versions, minor)
  )
    return null;
  return { client, host };
}

export type ParamsOf<
  Registry extends VersionedStreamRpcRegistry,
  Method extends keyof Registry & string,
> = ExtractOpenRequest<Registry[Method]>;

type ExtractOpenRequest<MethodRegistry> =
  MethodRegistry extends Readonly<Record<number, infer Line>>
    ? Line extends {
        readonly versions: Readonly<Record<number, infer Entry>>;
      }
      ? Entry extends {
          readonly contract: {
            readonly openRequestSchema: infer OpenSchema;
          };
        }
        ? OpenSchema extends { readonly _output: infer Output }
          ? Output
          : unknown
        : unknown
      : unknown
    : unknown;

/**
 * What `subscribeWithParamsProvider` re-reads before every wire subscribe.
 *
 * The argument is the version the params are about to be DECLARED at, so a
 * method served on more than one major can shape its open request for the
 * major that was actually negotiated - which is knowable only here, after the
 * open-ack selection and before the subscribe frame is written. A provider
 * that serves one line ignores it, so widening this cost existing providers
 * nothing.
 *
 * `null` means the transport cannot report a version. The runtime worker
 * proxy uses it for single-major methods whose provider is evaluated before
 * main negotiates. For multi-major state opens it sends candidates for both
 * majors, and main picks by the actual negotiated version.
 */
export type StreamParamsProvider<
  Registry extends VersionedStreamRpcRegistry,
  Method extends keyof Registry & string,
> = {
  (onWireVersion: SchemaVersion | null): ParamsOf<Registry, Method>;
  /**
   * A task authorization can license one SUBSCRIBE. The transport claims
   * it immediately before a declaration, across every retry or delegate
   * that uses this provider. Continuing a held subscription needs no claim.
   */
  readonly claimDeclaration?: () => boolean;
  /** Rechecks an admitted declaration at the socket write without spending a claim. */
  readonly declarationStillAuthorized?: () => boolean;
};

export const STREAM_DECLARATION_REQUIRES_SELECTION =
  "STREAM_DECLARATION_REQUIRES_SELECTION";

export function stateStreamNeedsSelection(): FatalErrorDetails {
  return {
    code: STREAM_DECLARATION_REQUIRES_SELECTION,
    reason: "A fresh state subscription requires a current task selection",
    incompatibleMethods: null,
    upgradeGuidance: null,
  };
}

/**
 * Which version {@link prepareStreamSubscribeRequest} will declare, decided
 * from the two manifests alone - so a caller can know it BEFORE it has the
 * params, which is what lets a params provider shape its open request for the
 * major that was actually negotiated (see {@link StreamParamsProvider}).
 *
 * Extracted rather than duplicated at the call sites precisely because those
 * two answers must never diverge: a provider told `@1` whose payload is then
 * declared as `@2` writes a frame the peer's strict schema drops, silently and
 * on the open. Both transports read it through this function and then hand the
 * same pair to `prepareStreamSubscribeRequest`.
 */
export function selectStreamSubscribeVersion(
  myCanonical: SchemaVersion,
  theirCanonical: SchemaVersion,
): SchemaVersion {
  if (
    myCanonical.major !== theirCanonical.major ||
    myCanonical.minor <= theirCanonical.minor
  ) {
    return myCanonical;
  }
  return theirCanonical;
}

export interface PreparedStreamSubscribeRequest {
  readonly onWireVersion: SchemaVersion;
  readonly onWirePayload: unknown;
}

export function prepareStreamSubscribeRequest(
  registry: VersionedStreamRpcRegistry,
  method: string,
  myCanonical: SchemaVersion,
  theirCanonical: SchemaVersion,
  params: unknown,
): PreparedStreamSubscribeRequest {
  if (
    myCanonical.major !== theirCanonical.major ||
    myCanonical.minor <= theirCanonical.minor
  ) {
    return { onWireVersion: myCanonical, onWirePayload: params };
  }
  const methodRegistry = registry[method] as StreamMethodVersionRegistry;
  const olderLine = methodRegistry[myCanonical.major];
  const olderEntry = olderLine.versions[theirCanonical.minor];
  const projected: unknown =
    olderEntry.contract.openRequestSchema.parse(params);
  // Before 1.76, 1.75 was a direct write. Keep the provider's ordering
  // while still stripping newer fields with the frozen peer schema.
  if (
    method === "chat.subscribe" &&
    theirCanonical.major === 1 &&
    theirCanonical.minor === 75 &&
    typeof projected === "object" &&
    projected !== null &&
    "expected" in projected
  ) {
    const { expected, ...fields } = projected;
    return {
      onWireVersion: theirCanonical,
      onWirePayload: { ...fields, expected },
    };
  }
  return { onWireVersion: theirCanonical, onWirePayload: projected };
}
