import {
  browserSessionIntegration,
  init,
  makeFetchTransport,
  webWorkerIntegration,
} from "@sentry/browser";
import {
  approveContext,
  approveTag,
  pageSentryInitOptions,
  type SentryBakedConfig,
} from "@traycer-clients/shared/crash-reports/page-crash-reports";

/** Where the build puts its files (`assetsDir` in `vite.config.ts`). */
const BUNDLE_FOLDER = "/app-assets/";

interface WebCrashReportConfig extends SentryBakedConfig {
  /** The open-source commit the bundle was built from, or `""`. */
  readonly buildCommit: string;
}

/** Sentry's spelling. An unknown system is left out. */
const OS_NAMES = {
  android: "Android",
  ios: "iOS",
  linux: "Linux",
  macos: "macOS",
  windows: "Windows",
  other: null,
} as const;

/**
 * Crash reports from a tab, under the rules the phone's reports follow
 * (`pageSentryInitOptions`). Off without a baked address.
 *
 * `allowUrls` drops an error whose innermost file is not ours, such as a
 * browser extension's. It is a first sieve only: the shared transport still
 * rebuilds every report that passes it.
 */
export function startCrashReports(
  config: WebCrashReportConfig,
  system: keyof typeof OS_NAMES,
): void {
  const options = pageSentryInitOptions(config, makeFetchTransport, true, {
    bundleFolder: BUNDLE_FOLDER,
    ownTags: {},
  });
  if (options === null) return;
  init({
    ...options,
    allowUrls: [`${location.origin}${BUNDLE_FOLDER}`],
    // Beside the SDK's defaults.
    integrations: [
      // One run per page load. The default counts a new run, and sends it, at
      // every change of the page's address.
      browserSessionIntegration({ lifecycle: "page" }),
      // Asks gui-app to report its background worker's failures.
      webWorkerIntegration({ worker: [] }),
    ],
  });

  if (config.buildCommit.length > 0) approveTag("commit", config.buildCommit);
  const osName = OS_NAMES[system];
  if (osName !== null) approveContext("os", { name: osName });
  const browser = browserOf(navigator.userAgent);
  if (browser !== null) approveContext("browser", browser);
}

/** In this order: Edge also names Chrome, and all of them name Safari. */
const BROWSERS = [
  ["Edge", /\bEdg(?:A|iOS)?\/(\d+(?:\.\d+)?)/u],
  ["Firefox", /\b(?:Firefox|FxiOS)\/(\d+(?:\.\d+)?)/u],
  ["Chrome", /\b(?:Chrome|CriOS)\/(\d+(?:\.\d+)?)/u],
  ["Safari", /\bVersion\/(\d+(?:\.\d+)?).*\bSafari\//u],
] as const;

/**
 * The browser's name and version, all a report says of it: the user agent
 * itself never leaves.
 */
function browserOf(
  userAgent: string,
): { readonly name: string; readonly version: string } | null {
  for (const [name, pattern] of BROWSERS) {
    const version = pattern.exec(userAgent)?.[1];
    if (version !== undefined) return { name, version };
  }
  return null;
}
