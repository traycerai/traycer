const http = require("node:http");
const { app, BrowserWindow } = require("electron");

// argv: <app dir> <bundle path>. The bundle exports the real BrowserDebugSession.
const bundlePath = process.argv.at(-1);
const { BrowserDebugSession } = require(bundlePath);

const WAIT_TIMEOUT_MS = 20_000;

// Every document stamps its own marker, so a reload (a new document at the
// same URL) is told apart from no load at all.
function documentPage(title, body) {
  return `<!doctype html><title>${title}</title>${body}<script>window.documentMarker = crypto.randomUUID();</script>`;
}

function serve(request, response) {
  response.setHeader("content-type", "text/html");
  response.setHeader("cache-control", "no-store");
  if (request.url === "/host") {
    response.end(
      documentPage(
        "host",
        '<webview src="/a" style="width:400px;height:300px"></webview>',
      ),
    );
  } else if (request.url === "/a" || request.url === "/b") {
    response.end(documentPage(request.url.slice(1), `<p>${request.url}</p>`));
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
  await session.acquire().ready();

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

  const hostMarkerAfter = await readMarker(host);
  const hostNavigationsBeforeControl = hostNavigations.length;

  // The raw command the fix replaced: it reloads the outermost page.
  const hostStarted = once(
    host,
    "did-start-navigation",
    "the app window to start a navigation",
  );
  await guest.debugger.sendCommand("Page.reload", {});
  await hostStarted;

  process.stdout.write(
    `${JSON.stringify({
      result: {
        origin,
        steps,
        host: { markerBefore: hostMarkerBefore, markerAfter: hostMarkerAfter },
        hostNavigationsBeforeControl,
        hostNavigationsAfterControl: hostNavigations.length,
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
