const { app, session } = require("electron");

// argv: <app dir> <phase> <bundle path>. The bundle exports the real
// BrowserCookieChangeObserver. Both phases run against the same
// `--user-data-dir`, so the second one loads the store the first one wrote.
const [phase, bundlePath] = process.argv.slice(-2);

const PARTITION = "persist:first-load";
const SITE_URL = "https://first-load.test/";
/** How long `stale` lives once written: it has expired ON DISK by the load. */
const STALE_LIFETIME_MS = 1_500;
const EVENT_TIMEOUT_MS = 5_000;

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
    monotonicNow: () => performance.now(),
    coalesceWindowMs: 50,
    includeSessionCookieRemovals: true,
    startupRemovalGrace: false,
    onLocalCookieWrite: () => undefined,
  });
  observer.attach();

  // The first access loads the store, and the load is what sweeps `stale`.
  const loaded = (await cookies.get({})).map((cookie) => cookie.name).sort();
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

app.whenReady().then(async () => {
  try {
    await (phase === "write" ? write() : load());
    app.exit(0);
  } catch (error) {
    process.stderr.write(
      `${error instanceof Error ? error.stack : String(error)}\n`,
    );
    app.exit(1);
  }
});
