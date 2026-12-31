import type {
  SchemaVersion,
  VersionedStreamRpcRegistry,
} from "@traycer/protocol/framework/versioned-stream-rpc";
import {
  type ConnectionManifest,
  type IncompatibleMethodDetails,
  type FatalErrorDetails,
  type ManifestMethodEntry,
} from "@traycer/protocol/framework/ws-protocol";
import {
  buildConnectionManifest,
  type ServedStreamVersionsByMethod,
} from "@traycer/protocol/framework/capability-manifest";
import {
  buildIncompatibleReason,
  collectManifestMethods,
  deriveUpgradeGuidance,
  highestSharedMajor,
  missingMethodDetail,
  noBridgeDetail,
  readManifestVersion,
  type CompatibilityRole,
} from "@traycer/protocol/framework/compat-helpers";

/**
 * Version manifest for the combined stream registry. Same shape the unary
 * handshake produces: one canonical `{ major, minor }` plus every installed
 * major per method - narrowed to the majors `served` says this peer can
 * actually handle.
 *
 * Require the serving policy explicitly. Omitting a method from it offers all
 * installed majors for that method. Use {@link SERVES_EVERY_INSTALLED_MAJOR} to
 * do this for the whole registry.
 */
export function buildStreamManifest(
  registry: VersionedStreamRpcRegistry,
  served: ServedStreamVersionsByMethod,
): ConnectionManifest {
  return buildConnectionManifest(registry, served);
}

/**
 * Mirror compatibility check for a `/stream` connection.
 *
 * Structurally parallel to the unary `check` in
 * `@traycer/protocol/host/compatibility-checker`. A stream pair bridges a
 * canonical-major skew when their installed-major advertisements intersect;
 * the handshake then selects that shared major for the subscription. The
 * result shape matches the unary `FatalErrorDetails` so the client can emit
 * the existing `fatalError` frame schema unchanged.
 *
 * `selfRole` is required so the host side labels `clientCanonical` /
 * `hostCanonical` objectively instead of treating "mine" as "client".
 */
export type StreamCompatibilityResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly details: FatalErrorDetails };

export function checkStreamCompatibility(
  registry: VersionedStreamRpcRegistry,
  myManifest: ConnectionManifest,
  theirManifest: ConnectionManifest,
  selfRole: CompatibilityRole,
): StreamCompatibilityResult {
  const methodNames = collectManifestMethods(myManifest, theirManifest);
  return checkStreamCompatibilityForMethods(
    registry,
    myManifest,
    theirManifest,
    selfRole,
    methodNames,
  );
}

/**
 * A missing room stream means the client needs the split task lanes or
 * partitioned inbox. Updating the serving peer cannot restore that stream.
 * Keep this per subscription so a mixed manifest can still use other methods.
 */
export function unavailableRoomStreamError(
  method: string,
  version: SchemaVersion,
): FatalErrorDetails | null {
  if (version.major !== 1) return null;
  let reason: string;
  if (method === "epic.subscribe" && version.minor <= 6) {
    reason = "Update Traycer to open this task.";
  } else if (method === "notifications.subscribe" && version.minor <= 2) {
    reason = "Update Traycer to open your inbox.";
  } else {
    return null;
  }
  return {
    code: "INCOMPATIBLE",
    reason,
    incompatibleMethods: null,
    upgradeGuidance: { clientShouldUpgrade: true, hostShouldUpgrade: false },
  };
}

export function checkStreamMethodCompatibility(
  registry: VersionedStreamRpcRegistry,
  myManifest: ConnectionManifest,
  theirManifest: ConnectionManifest,
  selfRole: CompatibilityRole,
  method: string,
): StreamCompatibilityResult {
  const host = selfRole === "host" ? myManifest : theirManifest;
  if (readManifestVersion(host, method) === null) {
    const client = selfRole === "client" ? myManifest : theirManifest;
    const version = readManifestVersion(client, method);
    if (version !== null) {
      const details = unavailableRoomStreamError(method, version);
      if (details !== null) return { ok: false, details };
    }
  }
  return checkStreamCompatibilityForMethods(
    registry,
    myManifest,
    theirManifest,
    selfRole,
    [method],
  );
}

function checkStreamCompatibilityForMethods(
  registry: VersionedStreamRpcRegistry,
  myManifest: ConnectionManifest,
  theirManifest: ConnectionManifest,
  selfRole: CompatibilityRole,
  methodNames: readonly string[],
): StreamCompatibilityResult {
  const incompatibleMethods: IncompatibleMethodDetails[] = [];

  for (const method of methodNames) {
    const mine = readManifestVersion(myManifest, method);
    const theirs = readManifestVersion(theirManifest, method);

    if (mine === null) {
      incompatibleMethods.push(
        missingMethodDetail(method, selfRole, mine, theirs, "mine"),
      );
      continue;
    }
    if (theirs === null) {
      incompatibleMethods.push(
        missingMethodDetail(method, selfRole, mine, theirs, "theirs"),
      );
      continue;
    }
    if (canBridgeStream(registry, method, mine, theirs)) {
      continue;
    }
    incompatibleMethods.push(noBridgeDetail(method, selfRole, mine, theirs));
  }

  if (incompatibleMethods.length === 0) {
    return { ok: true };
  }

  return {
    ok: false,
    details: {
      code: "INCOMPATIBLE",
      reason: buildIncompatibleReason(incompatibleMethods),
      incompatibleMethods,
      upgradeGuidance: deriveUpgradeGuidance(incompatibleMethods),
    },
  };
}

/**
 * Whether our own registry installs `minor` on `method`'s `major` line.
 *
 * When bridging to the peer's canonical minor, check that exact contract. A
 * major alone cannot prove a released minor is still installed.
 */
function lineInstallsMinor(
  registry: VersionedStreamRpcRegistry,
  method: string,
  major: number,
  minor: number,
): boolean {
  if (!Object.prototype.hasOwnProperty.call(registry, method)) {
    return false;
  }
  const methodRegistry = registry[method];
  if (!Object.prototype.hasOwnProperty.call(methodRegistry, major)) {
    return false;
  }
  const line = methodRegistry[major];
  return Object.prototype.hasOwnProperty.call(line.versions, minor);
}

function canBridgeStream(
  registry: VersionedStreamRpcRegistry,
  method: string,
  mine: ManifestMethodEntry,
  theirs: ManifestMethodEntry,
): boolean {
  if (mine.major === theirs.major && mine.minor === theirs.minor) {
    return true;
  }
  if (mine.major !== theirs.major) {
    const shared = highestSharedMajor(mine, theirs);
    if (shared === null) return false;
    // Only canonical majors advertise a minor. If neither peer names this line
    // as canonical, neither can verify a concrete pairing.
    if (shared !== mine.major && shared !== theirs.major) return false;
    // The handshake selects a concrete minor even across majors.
    // When the shared line is THEIR canonical major, their canonical minor is
    // the one they will speak on it, so our line has to install exactly that.
    if (shared === theirs.major) {
      return lineInstallsMinor(registry, method, shared, theirs.minor);
    }
    // Our canonical frames project under additive minor changes. Only the peer
    // can check whether it still installs our advertised minor.
    return true;
  }
  if (mine.minor < theirs.minor) {
    // Older side never transforms; additive-minors guarantees the frames
    // we author still parse on their newer schemas.
    return true;
  }
  return lineInstallsMinor(registry, method, mine.major, theirs.minor);
}
