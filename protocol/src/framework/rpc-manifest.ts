import type {
  ConnectionManifest,
  VersionedRpcRegistry,
} from "@traycer/protocol/framework/index";
import {
  buildConnectionManifest,
  SERVES_EVERY_INSTALLED_MAJOR,
} from "@traycer/protocol/framework/capability-manifest";

/**
 * scripts/snapshot-support-matrix.ts uses this projection to freeze unary
 * versions for the two-sided release test. The test builds its current
 * manifest by merging the floor and optional manifests. The runtime RPC
 * client uses splitConnectionManifest.
 *
 * Deliberately unrestricted: this answers "what does the registry install",
 * which is the question release tooling asks. Narrowing it to what some peer
 * can serve would make the frozen support matrix a statement about one
 * client's implementation rather than about the contract set.
 */
export function buildManifestFromRegistry(
  registry: VersionedRpcRegistry,
): ConnectionManifest {
  return buildConnectionManifest(registry, SERVES_EVERY_INSTALLED_MAJOR);
}
