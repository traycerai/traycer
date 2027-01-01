// Keep CLI identity free of imports from this package. The registry needs
// the client version, and importing index.ts would cycle through commands.

import {
  CURRENT_CLIENT_COMPATIBILITY_EPOCH,
  type FirstPartyClientIdentity,
} from "@traycer/protocol/framework/index";
import { resolveCliVersion } from "./resolve-cli-version";

export { LOCAL_CLI_VERSION, resolveCliVersion } from "./resolve-cli-version";

/**
 * THE CLI's client identity, sent on every connection this process opens
 * (unary `/rpc` and long-lived `/stream`).
 *
 * Resolved ONCE at module load rather than per connection: the injected
 * version is set by the bootstrap before imports and the epoch is a
 * source-level constant, so every member is a process constant - which is
 * what lets each transport serialize it at construction.
 *
 * The epoch comes from the protocol package's single reviewed source, NOT
 * from the version string above. The two answer different questions and
 * deriving one from the other is precisely the coupling this whole mechanism
 * exists to avoid: a backported CLI can carry a low SemVer and a current
 * epoch, and a version bump that changes no architectural guarantee must not
 * move the epoch.
 */
export const CLI_CLIENT_IDENTITY: FirstPartyClientIdentity = {
  kind: "cli",
  compatibilityEpoch: CURRENT_CLIENT_COMPATIBILITY_EPOCH,
  appVersion: resolveCliVersion(process.env),
};
