import { arch as osArch, platform as osPlatform } from "node:os";
import {
  hostPlatformKeyFor,
  type HostPlatformKey,
} from "@traycer-clients/shared/release-verify/platform-key";
import { CLI_ERROR_CODES, cliError } from "../runner/errors";

// Resolve the current OS/arch to the host registry's platform key.
// Throws SERVICE_UNSUPPORTED_PLATFORM for combinations we don't ship a
// host archive for - callers should surface the message verbatim
// rather than guessing a fallback platform.
export function currentHostPlatformKey(): HostPlatformKey {
  const platform = osPlatform();
  const arch = osArch();
  const key = hostPlatformKeyFor(platform, arch);
  if (key !== null) return key;
  throw cliError({
    code: CLI_ERROR_CODES.SERVICE_UNSUPPORTED_PLATFORM,
    message: `traycer does not ship a host for ${platform}/${arch} (expected darwin|linux|win32 × arm64|x64)`,
    details: { platform, arch },
    exitCode: 1,
  });
}
