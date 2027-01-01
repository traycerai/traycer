import { resolveCliVersion } from "../cli-version";
import { createCliLogger } from "../logger";
import type { Environment } from "../runner/environment";
import { CLI_ERROR_CODES, cliError } from "../runner/errors";
import { installedAppEpoch } from "./app-epoch";
import {
  evaluateHostClientFloor,
  hostClientFloorRefusalMessage,
  isHostClientFloorRefusal,
} from "./client-floor";
import type { HostVersionEntry } from "./types";

/** Throws when this CLI, or the Traycer app beside it, is too old for `entry`. */
export async function requireHostClientFloor(
  environment: Environment,
  entry: HostVersionEntry,
): Promise<void> {
  const logger = createCliLogger(environment);
  const cliVersion = resolveCliVersion(process.env);
  const resolvedVersion = entry.version;
  const floor = evaluateHostClientFloor({
    cliVersion,
    requiredCliVersion: entry.requiredCliVersion,
    minimumEpoch: entry.minimumEpoch,
    appEpoch: await installedAppEpoch(environment),
  });
  if (floor.kind === "unreleased-cli") {
    // Named exemption, and loud on purpose: a dev build IS below every
    // floor by SemVer, and refusing it would leave `make dev-desktop`
    // unable to install a floored host at all. The machine that hits this
    // is the one best placed to understand the consequence.
    logger.warn("Registry client floor waived for an unreleased CLI", {
      environment,
      resolvedVersion,
      requiredCliVersion: floor.requiredCliVersion,
    });
  }
  if (!isHostClientFloorRefusal(floor)) return;
  const { kind: verdict, ...requirement } = floor;
  logger.warn("Registry refused a version this computer cannot use", {
    environment,
    resolvedVersion,
    ...requirement,
    verdict,
  });
  throw cliError({
    code: CLI_ERROR_CODES.HOST_CLIENT_FLOOR_UNMET,
    message: hostClientFloorRefusalMessage(floor, resolvedVersion),
    details: { resolvedVersion, ...requirement, cliVersion },
    exitCode: 1,
  });
}
