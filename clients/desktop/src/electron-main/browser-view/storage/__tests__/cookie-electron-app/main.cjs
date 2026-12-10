const { app, session } = require("electron");

// argv: <app dir> <phase> <bundle path>. The bundle exports the real
// BrowserCookieChangeObserver and clearBrowserSite, and its timers never fire
// (`held-timers.mjs`), so an observer's window closes only on `flush()`.
// `write` and `load` run against the same `--user-data-dir`, so the second one
// loads the store the first one wrote. `site-clear` runs alone, on in-memory
// partitions.
const [phase, bundlePath] = process.argv.slice(-2);

const PARTITION = "persist:first-load";
const SITE_URL = "https://first-load.test/";
/** How long `stale` lives once written: it has expired ON DISK by the load. */
const STALE_LIFETIME_MS = 1_500;
const EVENT_TIMEOUT_MS = 5_000;

/** One site's cookies on each kind of host under it, and two that are not its. */
const SITE_CLEAR_SEEDS = [
  { url: "https://site.test/", name: "apex_host_only" },
  { url: "https://site.test/", name: "apex_domain", domain: "site.test" },
  { url: "https://www.site.test/", name: "www_host_only" },
  {
    url: "https://www.site.test/",
    name: "www_domain",
    domain: "www.site.test",
  },
  { url: "https://a.b.site.test/", name: "deep_host_only" },
  // A host-only cookie on a subdomain, set by a page on a port.
  { url: "http://ls-site.rt-e2e.localhost:5174/", name: "rt_ls_marker" },
  { url: "https://notsite.test/", name: "lookalike" },
  { url: "https://other.test/", name: "unrelated" },
];
const DOMAIN_FILTERS = [
  "site.test",
  ".site.test",
  "www.site.test",
  "rt-e2e.localhost",
];
/** One cookie of one name on each kind of host around `www.site.test`. */
const REMOVE_SEED_DOMAINS = [
  "site.test",
  ".site.test",
  "www.site.test",
  ".www.site.test",
  "a.www.site.test",
];

function report(result) {
  process.stdout.write(`${JSON.stringify({ result })}\n`);
}

/** Change events ride their own pipe, so they can land after the call that caused them resolves. */
async function waitFor(predicate) {
  const deadline = Date.now() + EVENT_TIMEOUT_MS;
  while (!predicate() && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

function names(cookies) {
  return cookies.map((cookie) => cookie.name).sort();
}

async function write() {
  const { cookies } = session.fromPartition(PARTITION);
  const expiresAtMs = Date.now() + STALE_LIFETIME_MS;
  await cookies.set({
    url: SITE_URL,
    name: "stale",
    value: "1",
    expirationDate: expiresAtMs / 1000,
  });
  await cookies.set({
    url: SITE_URL,
    name: "kept",
    value: "1",
    expirationDate: Date.now() / 1000 + 3600,
  });
  await cookies.flushStore();
  report({ expiresAtMs });
}

async function load() {
  const { BrowserCookieChangeObserver } = require(bundlePath);
  const { cookies } = session.fromPartition(PARTITION);
  const events = [];
  cookies.on("changed", (_event, cookie, cause, removed) => {
    events.push({ name: cookie.name, cause, removed });
  });
  const deltas = [];
  // As RemoteNetworks builds a persisted personal partition's observer.
  const observer = new BrowserCookieChangeObserver({
    cookies,
    emit: (delta) => deltas.push(delta),
    now: () => Date.now(),
    removalGraceClock: null,
    coalesceWindowMs: 50,
    includeSessionCookieRemovals: true,
    onLocalCookieWrite: () => undefined,
    onSiteRemoval: () => undefined,
  });
  observer.attach();

  // The first access loads the store, and the load is what sweeps `stale`.
  const loaded = names(await cookies.get({}));
  await waitFor(() =>
    events.some((event) => event.name === "stale" && event.removed),
  );
  await observer.flush();

  // A page's sign-out straight after the load.
  await cookies.remove(SITE_URL, "kept");
  await waitFor(() =>
    events.some((event) => event.name === "kept" && event.removed),
  );
  await observer.flush();
  observer.dispose();

  report({
    loaded,
    events,
    removedKeys: deltas.flatMap((delta) =>
      delta.removedKeys.map((key) => key.name),
    ),
  });
}

async function siteClear() {
  const { BrowserCookieChangeObserver, clearBrowserSite } = require(bundlePath);
  const siteSession = session.fromPartition("site-clear");
  const { cookies } = siteSession;
  const expirationDate = Date.now() / 1000 + 3600;
  const events = [];
  cookies.on("changed", (_event, cookie, _cause, removed) => {
    events.push({ name: cookie.name, removed });
  });
  for (const seed of SITE_CLEAR_SEEDS) {
    await cookies.set({ ...seed, value: "1", expirationDate });
  }
  await waitFor(() => events.length >= SITE_CLEAR_SEEDS.length);
  const jar = (await cookies.get({})).map((cookie) => ({
    name: cookie.name,
    domain: cookie.domain,
  }));
  const filtered = {};
  for (const domain of DOMAIN_FILTERS) {
    filtered[domain] = names(await cookies.get({ domain }));
  }

  // As the shared primary jar's observer. A page signs in on `www`, and
  // another refreshes a `www` cookie, inside one window.
  const deltas = [];
  const observer = new BrowserCookieChangeObserver({
    cookies,
    emit: (delta) => deltas.push(delta),
    now: () => Date.now(),
    removalGraceClock: null,
    coalesceWindowMs: 50,
    includeSessionCookieRemovals: false,
    onLocalCookieWrite: () => undefined,
    onSiteRemoval: () => undefined,
  });
  observer.attach();
  const www = "https://www.site.test/";
  await cookies.set({
    url: www,
    name: "www_signin",
    value: "1",
    expirationDate,
  });
  await cookies.remove(www, "www_host_only");
  await cookies.set({
    url: www,
    name: "www_host_only",
    value: "2",
    expirationDate,
  });
  await waitFor(
    () =>
      events.some((event) => event.name === "www_signin") &&
      events.filter((event) => event.name === "www_host_only").length >= 3,
  );
  await observer.flush();
  observer.dispose();

  await clearBrowserSite("site.test", siteSession, () => []);
  await clearBrowserSite("rt-e2e.localhost", siteSession, () => []);
  const afterClear = names(await cookies.get({}));

  const removeJar = session.fromPartition("cookie-remove").cookies;
  for (const domain of REMOVE_SEED_DOMAINS) {
    const host = domain.replace(/^\./, "");
    await removeJar.set({
      url: `https://${host}/`,
      ...(domain.startsWith(".") ? { domain: host } : {}),
      name: "x",
      value: "1",
      expirationDate,
    });
  }
  await removeJar.remove("https://www.site.test/", "x");
  const afterRemove = (await removeJar.get({}))
    .map((cookie) => cookie.domain)
    .sort();

  report({
    jar,
    filtered,
    slices: deltas
      .filter((delta) => delta.domain === "site.test")
      .map((delta) => ({
        cookies: names(delta.cookies),
        removedKeys: names(delta.removedKeys),
      })),
    afterClear,
    afterRemove,
  });
}

const PHASES = { write, load, "site-clear": siteClear };

app.whenReady().then(async () => {
  try {
    await PHASES[phase]();
    app.exit(0);
  } catch (error) {
    process.stderr.write(
      `${error instanceof Error ? error.stack : String(error)}\n`,
    );
    app.exit(1);
  }
});
