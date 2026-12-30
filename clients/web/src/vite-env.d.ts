/// <reference types="vite/client" />

/** Baked into the bundle as a literal by `vite.config.ts`. */
interface TraycerWebBakedConfig {
  readonly environment: "dev" | "staging" | "production";
  readonly authnBaseUrl: string;
  /** traycer-server, at an address a browser can reach. */
  readonly serverBaseUrl: string;
  /**
   * The site's sign-in page. The phone QR code and the download link read
   * their site from this address too, so it is never the web app's own.
   */
  readonly signInUrl: string;
  /** The relay's WS attach endpoint. */
  readonly relayBaseUrl: string;
  /** The server pool's session endpoint, or `""` for a build with no pool. */
  readonly poolBaseUrl: string;
  /**
   * The address Traycer serves this build at, or `null` in dev. The page is
   * hosted when its own origin equals this. The build's name does not say it: a
   * contributor's copy uses the production servers from their own machine.
   */
  readonly webAppOrigin: string | null;
  /** A published stable release an older computer can install, when available. */
  readonly hostRepairVersion: string | null;
  /**
   * The address pattern of the folder pages' own site, or `null` where there
   * is none.
   */
  readonly artifactPages: string | null;
  /** Where crash reports go, or `""` for none. */
  readonly sentryDsn: string;
  /** The release crash reports name, or `""` for a build with no version. */
  readonly sentryRelease: string;
  /**
   * The open-source commit the bundle was built from, or `""` where the build
   * has no git checkout, as in an image build.
   */
  readonly buildCommit: string;
  /** Dev host scaffolding, or `null` in shipped (staging/production) builds. */
  readonly devHost:
    | import("@traycer-clients/shared/platform/dev-host").DevHost
    | null;
}

declare const __TRAYCER_WEB_CONFIG__: TraycerWebBakedConfig;
