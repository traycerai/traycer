const { BrowserWindow, app, session } = require("electron");
const http = require("node:http");

// argv: <app dir> <phase> <bundle path>. The bundle exports the real
// BrowserCookieChangeObserver and clearBrowserSite, and its timers never fire
// (`held-timers.mjs`), so an observer's window closes only on `flush()`.
// `write` then `load`, and `session-quit` then `session-launch`, run against
// one `--user-data-dir`, so the second of each pair loads the store the first
// one wrote. `site-clear` and `session-signout` run alone, on in-memory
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
const RESTART_PARTITION = "persist:session-restart";
const SIGNOUT_PARTITION = "session-signout";
/**
 * A site that signs in with one cookie of each lifetime, as the e2e site does:
 * `local_persist` lasts a day and never changes, `local_session` has no expiry
 * and is new at each sign-in. Its logout expires both in one response.
 */
const SITE_ROUTES = {
  "/login": [
    "local_persist=owner; Path=/; Max-Age=86400; SameSite=Lax",
    "local_session=sess-login; Path=/; HttpOnly; SameSite=Lax",
  ],
  "/logout": [
    "local_persist=; Path=/; Max-Age=0; SameSite=Lax",
    "local_session=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax",
  ],
};
/** The two cookies as a home's seed put them in a tab: `local_session` #5005. */
const SEEDED_SIGN_IN = [
  { name: "local_persist", value: "owner", persistent: true },
  { name: "local_session", value: "sess-5005", persistent: false },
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

/** Every `changed` event of a jar, in the order the jar sent them. */
function recordEvents(cookies) {
  const events = [];
  cookies.on("changed", (_event, cookie, cause, removed) => {
    events.push({ name: cookie.name, cause, removed });
  });
  return events;
}

/**
 * Waits until every event the jar sent before now has arrived. Events ride one
 * pipe in order, so once a fresh cookie's insert lands, nothing earlier is
 * still in flight. The marker is a session cookie on its own site, and is left
 * out of what a phase reports.
 */
async function drainEvents(cookies, events, marker) {
  await cookies.set({ url: "https://marker.test/", name: marker, value: "1" });
  await waitFor(() => events.some((event) => event.name === marker));
}

function withoutMarkers(events) {
  return events.filter((event) => !event.name.startsWith("marker_"));
}

/**
 * As `browser-session.ts` builds the observer of the account's own jar. Each
 * delta is recorded with the names of the removals the observer said ended a
 * session cookie, as `sessionCookieRemovals`.
 */
function primaryObserver(BrowserCookieChangeObserver, cookies, deltas) {
  const observer = new BrowserCookieChangeObserver({
    cookies,
    emit: (delta, sessionCookieRemovals) =>
      deltas.push({
        ...delta,
        sessionCookieRemovals: names(sessionCookieRemovals),
      }),
    isJustUsed: () => false,
    now: () => Date.now(),
    removalGraceClock: null,
    coalesceWindowMs: 50,
    singleHome: false,
    onLocalCookieWrite: () => undefined,
    onSiteRemoval: () => undefined,
  });
  observer.attach();
  return observer;
}

function serveSite() {
  const server = http.createServer((request, response) => {
    const setCookie = SITE_ROUTES[request.url];
    response.writeHead(200, {
      "Content-Type": "text/html",
      ...(setCookie === undefined ? {} : { "Set-Cookie": setCookie }),
    });
    response.end("<!doctype html><title>site</title>");
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      resolve(`http://127.0.0.1:${server.address().port}`);
    });
  });
}

/** A tab on `partition`, loaded. */
async function openTab(partition, url) {
  const tab = new BrowserWindow({ show: false, webPreferences: { partition } });
  await tab.loadURL(url);
  return tab;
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
    isJustUsed: () => false,
    now: () => Date.now(),
    removalGraceClock: null,
    coalesceWindowMs: 50,
    singleHome: true,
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

  // A page signs in on `www`, and another refreshes a `www` cookie, inside one
  // window.
  const deltas = [];
  const observer = primaryObserver(
    BrowserCookieChangeObserver,
    cookies,
    deltas,
  );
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

/**
 * A page signs in, its tab is torn down, and the app quits, with the account
 * jar's observer listening throughout. Reported once `will-quit` fires: every
 * event the jar sent from the sign-in on, and what the observer named.
 */
async function sessionQuit() {
  const { BrowserCookieChangeObserver } = require(bundlePath);
  const { cookies } = session.fromPartition(RESTART_PARTITION);
  const events = recordEvents(cookies);
  const deltas = [];
  const observer = primaryObserver(
    BrowserCookieChangeObserver,
    cookies,
    deltas,
  );
  const site = await serveSite();
  const tab = await openTab(RESTART_PARTITION, `${site}/login`);
  await waitFor(() => events.length >= 2);
  const signedIn = events.length;
  tab.destroy();
  await drainEvents(cookies, events, "marker_teardown");
  await observer.flush();
  await cookies.flushStore();
  const quitting = new Promise((resolve) => app.once("will-quit", resolve));
  app.quit();
  await quitting;
  report({
    signedIn: names(events.slice(0, signedIn)),
    afterSignIn: withoutMarkers(events.slice(signedIn)),
    removedKeys: deltas.flatMap((delta) => names(delta.removedKeys)),
  });
}

/** The same jar at the next launch, its observer attached before the load. */
async function sessionLaunch() {
  const { BrowserCookieChangeObserver } = require(bundlePath);
  const { cookies } = session.fromPartition(RESTART_PARTITION);
  const events = recordEvents(cookies);
  const deltas = [];
  const observer = primaryObserver(
    BrowserCookieChangeObserver,
    cookies,
    deltas,
  );
  const jar = names(await cookies.get({}));
  await drainEvents(cookies, events, "marker_load");
  await observer.flush();
  observer.dispose();
  report({
    jar,
    events: withoutMarkers(events),
    removedKeys: deltas.flatMap((delta) => names(delta.removedKeys)),
  });
}

/**
 * A home's seed puts both cookies in a tab, announced to the observer as the
 * applier announces it, and the site's logout then expires both.
 */
async function sessionSignout() {
  const { BrowserCookieChangeObserver } = require(bundlePath);
  const { cookies } = session.fromPartition(SIGNOUT_PARTITION);
  const events = recordEvents(cookies);
  const deltas = [];
  const observer = primaryObserver(
    BrowserCookieChangeObserver,
    cookies,
    deltas,
  );
  const site = await serveSite();
  observer.noteAppliedKeys(
    SEEDED_SIGN_IN.map(({ name }) => ({
      domain: "127.0.0.1",
      name,
      path: "/",
    })),
  );
  for (const { name, value, persistent } of SEEDED_SIGN_IN) {
    await cookies.set({
      url: site,
      name,
      value,
      ...(persistent ? { expirationDate: Date.now() / 1000 + 3600 } : {}),
    });
  }
  await waitFor(() => events.length >= SEEDED_SIGN_IN.length);
  await observer.flush();
  const seeded = deltas.length;
  const tab = await openTab(SIGNOUT_PARTITION, `${site}/logout`);
  await waitFor(
    () =>
      events.filter((event) => event.removed).length >= SEEDED_SIGN_IN.length,
  );
  await observer.flush();
  observer.dispose();
  tab.destroy();
  report({
    removals: events
      .filter((event) => event.removed)
      .sort((a, b) => a.name.localeCompare(b.name)),
    slices: deltas.slice(seeded).map((delta) => ({
      cookies: names(delta.cookies),
      removedKeys: delta.removedKeys
        .map(({ name, valueDigest }) => ({ name, valueDigest }))
        .sort((a, b) => a.name.localeCompare(b.name)),
      sessionCookieRemovals: delta.sessionCookieRemovals,
    })),
  });
}

const PHASES = {
  write,
  load,
  "site-clear": siteClear,
  "session-quit": sessionQuit,
  "session-launch": sessionLaunch,
  "session-signout": sessionSignout,
};

// Electron quits once its last window closes; a phase closes its tabs itself.
app.on("window-all-closed", () => undefined);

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
