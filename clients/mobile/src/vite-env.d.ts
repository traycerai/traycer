/// <reference types="vite/client" />

/**
 * The dev loopback scaffolding, baked only when the config's environment is
 * `dev`: a 127.0.0.1 host entry plus the dev-server endpoint that re-reads its
 * CURRENT pid.json. Shipped (staging/production) builds carry `null` and use
 * real remote-host discovery instead.
 */
interface TraycerMobileDevHost {
  /** Dev-server endpoint returning the host's CURRENT pid.json contents. */
  readonly devHostPath: string;
  readonly host: {
    readonly hostId: string;
    readonly label: string;
    readonly kind: "local";
    readonly websocketUrl: string;
    readonly version: string;
    readonly status: "available";
  };
}

interface TraycerMobileBakedConfig {
  /**
   * Which backend set this bundle is baked against. Also decides APNs
   * addressing: only `dev` builds are debug-signed (`aps-environment:
   * development`, tokens valid on the sandbox gateway alone) - staging and
   * production both ship distribution-signed through TestFlight / the App
   * Store and register against the production gateway.
   */
  readonly environment: "dev" | "staging" | "production";
  readonly authnBaseUrl: string;
  /** traycer-server, which serves the sandbox control plane. */
  readonly serverBaseUrl: string;
  /**
   * The audience of the IAP proxy token every traycer-server call carries, or
   * `""` for a build not behind IAP. Set only for a staging release build,
   * which also packages the key beside the page (`src/iap-key.ts`); the key
   * itself is never baked here, because this config is inlined into a script.
   */
  readonly iapAudience: string;
  readonly signInUrl: string;
  /** The relay's WS attach endpoint, baked the way the desktop bakes its own. */
  readonly relayBaseUrl: string;
  /**
   * The server pool's session endpoint, or `""` for a build with no pool:
   * set for staging only, empty for production and the dev loop.
   */
  readonly poolBaseUrl: string;
  /** Device-flow display label authn shows on the sign-in approval page. */
  readonly hostLabel: string;
  /**
   * Custom URL scheme the OS routes back to THIS app after browser sign-in.
   * Must equal the scheme the native shell actually registers: the checked-in
   * Info.plist value for dev and production, the CI-stamped one for staging
   * (`vite.config.ts` SHIPPED_RETURN_SCHEMES has the pairing rules).
   */
  readonly returnScheme: string;
  /**
   * Sentry crash-reporting DSN, or `""` for reporting OFF. Read from
   * `TRAYCER_MOBILE_SENTRY_DSN` at build time and baked as a literal, the way
   * the desktop's deploy script stamps its `sentryRendererDsn`: an installed
   * app cannot be repointed by a runtime environment variable. Empty in every
   * local build by default; the release lanes export it. A DSN is public by
   * design (it ships inside the app and only permits SENDING events), so its
   * presence in the bundle is not a leak.
   */
  readonly sentryDsn: string;
  /**
   * The Sentry release, `traycer-mobile@<VITE_APP_VERSION>`, or `""` when the
   * build names no version (`scripts/sentry-upload.ts`). The page sets it
   * explicitly, and `cap sync` hands the same name to the native SDKs, so both
   * layers report under one release whether or not sourcemaps were uploaded.
   */
  readonly sentryRelease: string;
  /**
   * The HEAD commit of the checkout a shipped bundle was built from
   * (`scripts/checkout-commit.ts`), or `""` for a dev build or when git cannot
   * say. Tagged on every Sentry event, because many staging builds share one
   * version and so one release name.
   */
  readonly buildCommit: string;
  /** Dev host scaffolding, or `null` in shipped (staging/production) builds. */
  readonly devHost: TraycerMobileDevHost | null;
}

declare const __TRAYCER_MOBILE_CONFIG__: TraycerMobileBakedConfig;

/** What the share extension's script is built with (`vite.share.config.ts`). */
declare const __TRAYCER_SHARE_CONFIG__: {
  readonly authnBaseUrl: string;
  readonly relayBaseUrl: string;
  readonly appVersion: string | null;
};
