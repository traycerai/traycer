import { CLI_CLIENT_IDENTITY } from "../cli-version";
import { mldsaCountersignatureRequired } from "../registry/trusted-keys";
import type { CommandFn } from "../runner/runner";

// `traycer cli identity` - the client identity this binary declares on every
// connection it opens: kind, compatibility epoch and version.
//
// A host reads it from the standalone CLI it runs, to learn whether that CLI
// is a generation its floor fully admits. Run with `--json`, the terminal
// `result` event's `data` is the identity object plus
// `hostUpdateRequiresMldsa65`: whether this build refuses a host release that
// carries no ML-DSA-65 countersignature. A CLI that predates this command
// fails it, and the host reads that as a CLI below its floor.
export const cliIdentityCommand: CommandFn = () =>
  Promise.resolve({
    data: {
      ...CLI_CLIENT_IDENTITY,
      hostUpdateRequiresMldsa65: mldsaCountersignatureRequired(),
    },
    human:
      `kind: ${CLI_CLIENT_IDENTITY.kind}\n` +
      `compatibility epoch: ${String(CLI_CLIENT_IDENTITY.compatibilityEpoch)}\n` +
      `version: ${CLI_CLIENT_IDENTITY.appVersion ?? "unknown"}`,
    exitCode: 0,
  });
