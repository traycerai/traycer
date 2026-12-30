/**
 * The web app's two addresses and the website beside each.
 *
 * The hint is a cookie on the website's parent domain that says the web app was opened
 * signed in on this browser, so that the website can offer the app. A hint,
 * never a credential: no server reads it, and it holds nothing about the
 * person.
 *
 * Off the two app addresses nothing is written. The website keeps its own copy
 * of these names to read it.
 */
const WEB_APPS: Readonly<
  Partial<
    Record<
      string,
      {
        readonly hintName: string;
        /** Where the website is, and the domain the hint is shared on. */
        readonly siteHost: string;
      }
    >
  >
> = {
  "app.traycer.ai": { hintName: "traycer_web_app", siteHost: "traycer.ai" },
  "app.dev.traycer.ai": {
    hintName: "traycer_web_app_dev",
    siteHost: "dev.traycer.ai",
  },
};

/** Thirty days, the sign-in's own life. */
const MAX_AGE_SECONDS = 2_592_000;

export function setWebAppHint(): void {
  writeWebAppHint("1", MAX_AGE_SECONDS);
}

export function removeWebAppHint(): void {
  writeWebAppHint("", 0);
}

/**
 * The website, by an address it does not send back to the app; `null` anywhere
 * but on the two app addresses.
 */
export function webAppSiteUrl(): string | null {
  const app = WEB_APPS[window.location.hostname];
  return app === undefined ? null : `https://${app.siteHost}/?from=app`;
}

function writeWebAppHint(value: string, maxAgeSeconds: number): void {
  const app = WEB_APPS[window.location.hostname];
  if (app === undefined) return;
  document.cookie = `${app.hintName}=${value}; Domain=${app.siteHost}; Path=/; Secure; SameSite=Lax; Max-Age=${maxAgeSeconds}`;
}
