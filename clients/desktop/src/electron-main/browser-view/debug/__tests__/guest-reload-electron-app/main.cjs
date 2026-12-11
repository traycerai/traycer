const http = require("node:http");
const { app, BrowserWindow } = require("electron");

// argv: <app dir> <bundle path>. The bundle exports the real BrowserDebugSession.
const bundlePath = process.argv.at(-1);
const { BrowserDebugSession } = require(bundlePath);

const WAIT_TIMEOUT_MS = 20_000;
/** How long a reload of a form page may take to load before it reads as none. */
const FORM_RELOAD_TIMEOUT_MS = 5_000;

// Every document stamps its own marker, so a reload (a new document at the
// same URL) is told apart from no load at all.
function documentPage(title, body) {
  return `<!doctype html><title>${title}</title>${body}<script>window.documentMarker = crypto.randomUUID();</script>`;
}

/** Each form page, and the method and action of its one form. */
const FORMS = {
  "/form": 'method="post" action="/result"',
  "/form-fragment": 'method="post" action="/result#top"',
  "/form-redirect": 'method="post" action="/redirect"',
  "/form-get": 'method="get" action="/search"',
  "/form-slow": 'method="get" action="/slow"',
};
/** The requests a form's result pages and their cached script drew, in order. */
const formRequests = [];
let slowRequests = 0;

function serve(request, response) {
  response.setHeader("content-type", "text/html");
  response.setHeader("cache-control", "no-store");
  if (request.url === "/redirect") {
    formRequests.push(`${request.method} ${request.url}`);
    response.statusCode = 303;
    response.setHeader("location", "/done");
    response.end();
    return;
  }
  if (request.url === "/host") {
    response.end(
      documentPage(
        "host",
        '<webview src="/a" style="width:400px;height:300px"></webview>',
      ),
    );
  } else if (request.url === "/frame-host") {
    formRequests.push(`${request.method} ${request.url}`);
    response.end(documentPage("frame-host", '<iframe src="/form"></iframe>'));
  } else if (request.url === "/a" || request.url === "/b") {
    response.end(documentPage(request.url.slice(1), `<p>${request.url}</p>`));
  } else if (Object.hasOwn(FORMS, request.url)) {
    formRequests.push(`${request.method} ${request.url}`);
    response.end(
      documentPage(
        "form",
        `<form ${FORMS[request.url]}><button>Send</button></form>`,
      ),
    );
  } else if (["/result", "/done", "/other", "/search?"].includes(request.url)) {
    formRequests.push(`${request.method} ${request.url}`);
    response.end(
      documentPage(
        "result",
        '<div style="height:3000px"></div><a id="self" href="/result">again</a><a id="next" href="/other">next</a><script src="/asset.js"></script>',
      ),
    );
  } else if (request.url === "/slow?") {
    formRequests.push(`${request.method} ${request.url}`);
    slowRequests += 1;
    // The first answer never ends, so its page stays loading.
    if (slowRequests === 1) response.write("<p>partial</p>".repeat(200));
    else response.end(documentPage("slow", "<p>done</p>"));
  } else if (request.url === "/asset.js") {
    formRequests.push(`${request.method} ${request.url}`);
    response.setHeader("content-type", "text/javascript");
    response.setHeader("cache-control", "max-age=3600");
    response.end("");
  } else {
    response.statusCode = 404;
    response.end();
  }
}

function withTimeout(promise, label) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(
      () => reject(new Error(`timed out waiting for ${label}`)),
      WAIT_TIMEOUT_MS,
    );
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

function once(emitter, event, label) {
  return withTimeout(
    new Promise((resolve) => emitter.once(event, resolve)),
    label,
  );
}

async function run() {
  const server = http.createServer(serve);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;

  await app.whenReady();
  const win = new BrowserWindow({
    show: false,
    webPreferences: { webviewTag: true },
  });
  const host = win.webContents;
  const attached = new Promise((resolve) => {
    host.once("did-attach-webview", (_event, guestContents) =>
      resolve(guestContents),
    );
  });
  await win.loadURL(`${origin}/host`);
  const guest = await withTimeout(attached, "the guest to attach");

  if (guest.isLoading())
    await once(guest, "did-finish-load", "the guest's first load");

  const hostNavigations = [];
  host.on("did-start-navigation", (details) => {
    if (details.isMainFrame && !details.isSameDocument)
      hostNavigations.push(details.url);
  });

  const session = new BrowserDebugSession({
    webContents: guest,
    onDetached: () => undefined,
    interceptFileChooser: () => false,
  });
  const lease = session.acquire();
  await lease.ready();

  const readMarker = (contents) =>
    contents.executeJavaScript("window.documentMarker");
  const hostMarkerBefore = await readMarker(host);

  // Runs one command and reports how the guest's document changed.
  async function guestStep(command) {
    const urlBefore = guest.getURL();
    const markerBefore = await readMarker(guest);
    const loaded = once(
      guest,
      "did-finish-load",
      `the guest to load after ${command.kind}`,
    );
    const result = await session.dispatch({ kind: "root" }, command);
    await loaded;
    return {
      result,
      urlBefore,
      urlAfter: guest.getURL(),
      markerBefore,
      markerAfter: await readMarker(guest),
    };
  }

  const steps = {};
  steps.reload = await guestStep({ kind: "cdpReload", ignoreCache: false });
  steps.reloadIgnoringCache = await guestStep({
    kind: "cdpReload",
    ignoreCache: true,
  });
  steps.navigate = await guestStep({ kind: "cdpNavigate", url: `${origin}/b` });

  const history = await session.dispatch(
    { kind: "root" },
    { kind: "cdpGetNavigationHistory" },
  );
  const first = history.entries[0];
  steps.back = await guestStep({
    kind: "cdpNavigateToHistoryEntry",
    entryId: first.id,
  });

  // Reads the current history entry, attaching only if nothing else has.
  async function currentEntry() {
    const mine = !guest.debugger.isAttached();
    if (mine) guest.debugger.attach("1.3");
    const { currentIndex, entries } = await guest.debugger.sendCommand(
      "Page.getNavigationHistory",
    );
    if (mine) guest.debugger.detach();
    const entry = entries[currentIndex];
    return {
      entries: entries.length,
      current: `${entry.transitionType} ${entry.url.slice(origin.length)}`,
    };
  }

  // Submits `form`, and settles at `event` of its result page.
  async function submit(form, event) {
    await guest.loadURL(`${origin}${form}`);
    const submitted = once(guest, event, "the form's result page");
    // A user gesture, or Chromium skips the form's entry on the way back.
    await guest.executeJavaScript(
      "document.querySelector('button').click()",
      true,
    );
    await submitted;
  }

  // Submits `form`, runs `then` in its result page, and reports what one
  // reload of that page did.
  async function formStep(form, then, reload) {
    await submit(form, "did-finish-load");
    if (then !== null) {
      const moved = once(guest, "did-navigate-in-page", then);
      await guest.executeJavaScript(then, true);
      await moved;
    }
    await guest.executeJavaScript("scrollTo(0, 500)");
    return {
      ...(await reloadReport(reload, "did-finish-load")),
      scrollY: await guest.executeJavaScript("scrollY"),
    };
  }

  // `event` of the guest is where the reloaded page counts as having arrived.
  async function reloadReport(reload, event) {
    const before = await currentEntry();
    formRequests.length = 0;
    let onLoad;
    const loaded = new Promise((resolve) => {
      onLoad = resolve;
      guest.once(event, onLoad);
    });
    await reload();
    // A cancelled reload loads nothing, so the report has to give up on it.
    let timer;
    await Promise.race([
      loaded,
      new Promise((resolve) => {
        timer = setTimeout(resolve, FORM_RELOAD_TIMEOUT_MS);
      }),
    ]);
    clearTimeout(timer);
    guest.off(event, onLoad);
    return {
      requests: [...formRequests],
      before,
      after: await currentEntry(),
    };
  }

  const reloadGuest = () => session.reloadGuest(false);
  const hardReloadGuest = () => session.reloadGuest(true);
  // Nobody else holds the debugger until the curated reload.
  lease.release();
  const formSteps = {
    reload: await formStep("/form", null, reloadGuest),
    hardReload: await formStep("/form", null, hardReloadGuest),
    fragmentAction: await formStep("/form-fragment", null, reloadGuest),
    anchor: await formStep("/form", "location.hash = 'a'", reloadGuest),
    pushState: await formStep(
      "/form",
      "history.pushState(null, '', '/other')",
      reloadGuest,
    ),
    replaceState: await formStep(
      "/form",
      "history.replaceState(null, '', '/other')",
      reloadGuest,
    ),
    redirect303: await formStep("/form-redirect", null, reloadGuest),
    getFormHardReload: await formStep("/form-get", null, hardReloadGuest),
  };

  // M2: POST -> link to same URL -> hard reload runs real reloadIgnoringCache.
  await submit("/form", "did-finish-load");
  const selfLinked = once(guest, "did-finish-load", "link back to /result");
  await guest.executeJavaScript(
    "document.getElementById('self').click()",
    true,
  );
  await selfLinked;
  formSteps.linkAfterSubmit = await reloadReport(
    hardReloadGuest,
    "did-finish-load",
  );

  // P1: POST -> link /other -> Back to POST result -> reload keeps forward /other.
  await submit("/form", "did-finish-load");
  const nextLinked = once(guest, "did-finish-load", "link to /other");
  await guest.executeJavaScript(
    "document.getElementById('next').click()",
    true,
  );
  await nextLinked;
  const backed = once(guest, "did-finish-load", "back to POST /result");
  guest.navigationHistory.goBack();
  await backed;
  const backStep = await reloadReport(reloadGuest, "did-finish-load");
  const canGoForwardAfterReload = guest.navigationHistory.canGoForward();
  const forwardNavigated = once(guest, "did-finish-load", "forward to /other");
  guest.navigationHistory.goForward();
  await forwardNavigated;
  formSteps.backWithForward = {
    ...backStep,
    forwardUrl: guest.getURL().slice(origin.length),
    canGoForwardAfterReload,
  };

  // P2: form submitted inside an iframe; reloading top page does not repost it.
  const frameHostLoaded = once(guest, "did-finish-load", "frame-host");
  await guest.loadURL(`${origin}/frame-host`);
  await frameHostLoaded;
  const iframeSubmitted = new Promise((resolve) => {
    guest.once("did-frame-finish-load", resolve);
  });
  await guest.executeJavaScript(
    "document.querySelector('iframe').contentDocument.querySelector('button').click()",
    true,
  );
  await withTimeout(iframeSubmitted, "iframe form submit");
  formSteps.iframeForm = await reloadReport(reloadGuest, "did-finish-load");
  await session.acquire().ready();
  formSteps.curatedReload = await formStep("/form", null, () =>
    session.dispatch(
      { kind: "root" },
      { kind: "cdpReload", ignoreCache: false },
    ),
  );

  // Last: a reload that waits for this page's load would still be pending.
  await submit("/form-slow", "did-navigate");
  // The abandoned page may still finish; only the new one's commit is its answer.
  formSteps.stillLoading = await reloadReport(reloadGuest, "did-navigate");
  guest.stop();

  const hostMarkerAfter = await readMarker(host);

  process.stdout.write(
    `${JSON.stringify({
      result: {
        origin,
        steps,
        formSteps,
        host: { markerBefore: hostMarkerBefore, markerAfter: hostMarkerAfter },
        hostNavigations: hostNavigations.length,
      },
    })}\n`,
  );
  server.close();
}

run()
  .then(() => app.exit(0))
  .catch((error) => {
    console.error(error);
    app.exit(1);
  });
