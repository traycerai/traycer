import { isDiskFullError } from "@traycer/protocol/config/disk-full";
import { existsSync } from "node:fs";
import { join } from "node:path";
import * as Sentry from "@sentry/node";
import {
  SANDBOX_HOST_KIND_MARKER_FILENAME,
  crashReportSpoolDir,
} from "@traycer/protocol/config/crash-report-spool";
import { cutHostErrorTextInPlace } from "@traycer-clients/shared/platform/host-error-report";
import {
  scrubSentryEventInPlace,
  clientSentryPrivacy,
  scrubSentrySpanInPlace,
  scrubSentryTransactionInPlace,
} from "@traycer-clients/shared/platform/sentry-scrub";
import { resolveCliVersion } from "./resolve-cli-version";
import { config } from "./config";
import type { Environment } from "./runner/environment";
import {
  sandboxSentryTransport,
  spoolSentryEnvelopesTo,
  trackingHttpModule,
} from "./sentry-transport";
import { hostHomeDir } from "./store/paths";
import { kernelUuid } from "./util/kernel-uuid";

const dsn = process.env.TRAYCER_CLI_SENTRY_DSN;
// A sandbox's network policy would judge this client's own dial. The host
// marks the programs it starts there, and the image marks the host home.
function inSandbox(): boolean {
  if (process.env.TRAYCER_SANDBOX === "1") return true;
  try {
    return existsSync(
      join(hostHomeDir(config.environment), SANDBOX_HOST_KIND_MARKER_FILENAME),
    );
  } catch {
    // An unusable location record is `traycer data`'s to report, and this
    // import must not throw. Counted as a computer: a sandbox in that state
    // is caught only by the variable above.
    return false;
  }
}
// A build without a reporting address reads no file.
const sandbox = dsn ? inSandbox() : false;
if (dsn) {
  const isProd = config.environment === "production";
  // Inside a sandbox the transport keeps only error and message events, so
  // traces and profiles would be recorded only to be dropped.
  const samplingRate = sandbox ? 0 : isProd ? 0.1 : 1.0;

  // The npm shim sets the distribution before imports. An empty release
  // suppresses the SDK's SENTRY_RELEASE fallback without changing the shell
  // environment. A SEA can inherit the shim's marker and has its own release.
  const npm =
    process.env.TRAYCER_CLI_DISTRIBUTION === "npm" &&
    !process.getBuiltinModule?.("node:sea")?.isSea();
  Sentry.init({
    ...(npm ? { release: "" } : {}),
    initialScope: { tags: { cli_version: resolveCliVersion(process.env) } },
    dsn,
    environment: config.environment,
    serverName: "traycer-cli",
    sampleRate: 1.0,
    // The CLI must be able to END. Sentry's transport keeps no handle we can
    // reach and installs no request timeout, so a stalled DSN endpoint holds
    // the event loop open past `Sentry.close()`. This hands it a module that
    // tracks its requests; see sentry-transport.ts and runner/exit.ts.
    transportOptions: { httpModule: trackingHttpModule },
    // Inside a sandbox the client dials nothing: its reports wait in the
    // host's spool for the host to deliver.
    transport: sandbox ? sandboxSentryTransport : Sentry.makeNodeTransport,
    // Left unset, the SDK reads `SENTRY_SPOTLIGHT` and posts every envelope to
    // that address ahead of the transport: a dial of its own.
    spotlight: sandbox ? false : undefined,
    tracesSampleRate: samplingRate,
    attachStacktrace: true,
    ...clientSentryPrivacy,
    enableRuntimeChannelInjection: false,
    // The client scrubber every other Traycer client runs. The CLI's frames
    // and the SDK's child-process breadcrumbs name absolute paths under the
    // person's home folder, and an error message carries whatever it quotes.
    beforeSend: (event, hint) => {
      // The SDK's process listeners capture independently of the CLI runner.
      if (isDiskFullError(hint.originalException)) return null;
      cutHostErrorTextInPlace(event, hint.originalException);
      scrubSentryEventInPlace(event);
      // The SDK's own id could repeat in a copy of this process, and Sentry
      // keeps one report for each id.
      event.event_id = kernelUuid().replaceAll("-", "");
      return event;
    },
    // `beforeSend` never sees a transaction, and child spans travel outside
    // the transaction event.
    beforeSendTransaction: (event) => {
      scrubSentryTransactionInPlace(event);
      return event;
    },
    beforeSendSpan: Sentry.withStaticSpan((span) => {
      scrubSentrySpanInPlace(span);
      return span;
    }),
    integrations: (defaults) => [
      // Modules searches for a package.json above the user's working
      // directory. Dedupe drops independent reports with the same stack.
      ...defaults.filter(({ name }) => name !== "Modules" && name !== "Dedupe"),
      Sentry.onUncaughtExceptionIntegration({
        exitEvenIfOtherHandlersAreRegistered: false,
      }),
      Sentry.onUnhandledRejectionIntegration({ mode: "strict" }),
    ],
  });
}

/**
 * Once this invocation is admitted to the data root: inside a sandbox, send
 * its reports to the host's spool there. Elsewhere, and in a build without a
 * reporting address, it does nothing. Never throws.
 */
export function selectSandboxReportSpool(environment: Environment): void {
  if (!sandbox) return;
  try {
    spoolSentryEnvelopesTo(crashReportSpoolDir(hostHomeDir(environment)));
  } catch {
    // An unusable location record: the reports stay dropped.
  }
}
