import { arch as osArch, platform as osPlatform } from "node:os";
import type {
  HostInstallArch,
  HostInstallPlatform,
} from "../manifest/host-install";
import { CLI_ERROR_CODES, cliError } from "../runner/errors";

// This pure resolver must not pull installation or store-survey code into
// the adoption/recovery graph imported by Desktop tests.
export function currentInstallPlatform(): HostInstallPlatform {
  const platform = osPlatform();
  if (platform === "darwin" || platform === "linux" || platform === "win32") {
    return platform;
  }
  throw cliError({
    code: CLI_ERROR_CODES.SERVICE_UNSUPPORTED_PLATFORM,
    message: `host install: unsupported platform '${platform}'`,
    details: { platform },
    exitCode: 1,
  });
}

export function currentInstallArch(): HostInstallArch {
  const arch = osArch();
  if (arch === "arm64" || arch === "x64") return arch;
  throw cliError({
    code: CLI_ERROR_CODES.SERVICE_UNSUPPORTED_PLATFORM,
    message: `host install: unsupported arch '${arch}' (expected arm64|x64)`,
    details: { arch },
    exitCode: 1,
  });
}
