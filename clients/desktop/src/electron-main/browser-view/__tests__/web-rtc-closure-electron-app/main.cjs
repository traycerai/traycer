const http = require("node:http");
const path = require("node:path");
const { app, BrowserWindow } = require("electron");

// argv: <app dir> <bundle dir>. `main/index.js` there exports the real
// session, guest birth and closure; `preload/` holds the real preloads.
const bundleDir = process.argv.at(-1);
const {
  closeWebRtc,
  ensureBrowserViewSessionForPartition,
  installWebviewAttachGuards,
  mintAttachmentGrant,
} = require(path.join(bundleDir, "main", "index.js"));

/** How long a case may take before it is reported as it stands. */
const WAIT_TIMEOUT_MS = 12_000;
const MAIN_ORIGIN = "http://main.test";
const CROSS_ORIGIN = "http://cross.test";

// No name leaves the machine.
app.commandLine.appendSwitch("host-resolver-rules", "MAP *.test 127.0.0.1");
// Service workers and prerendering need a secure context.
app.commandLine.appendSwitch(
  "unsafely-treat-insecure-origin-as-secure",
  MAIN_ORIGIN,
);

// The body of an async function: what WebRTC with a turns: server does where it
// runs. A gathering that has completed has finished with the server, so by then
// its CONNECT either reached the proxy or never will.
const USE_WEB_RTC = `
  const Peer = view.RTCPeerConnection ?? view.webkitRTCPeerConnection;
  if (Peer === undefined) return "absent";
  const peer = new Peer({ iceServers: [{ urls: "turns:" + name + ".test:443?transport=tcp", username: "u", credential: "c" }] });
  peer.createDataChannel("x");
  const gathered = new Promise((resolve) => {
    peer.addEventListener("icegatheringstatechange", () => {
      if (peer.iceGatheringState === "complete") resolve();
    });
  });
  await peer.setLocalDescription(await peer.createOffer());
  await gathered;
  peer.close();
  return "present";
`;

const PAGE_LIBRARY = `
  const say = (name, value) =>
    fetch("${MAIN_ORIGIN}/say/" + name + "/" + encodeURIComponent(value), { mode: "no-cors" });
  const use = async (name, view) => { ${USE_WEB_RTC} };
  const tryIt = (name, view) =>
    use(name, view).then((value) => say(name, value), (error) => say(name, "error " + error.name));
  const addFrame = (src) => {
    const frame = document.createElement("iframe");
    if (src !== null) frame.src = src;
    document.body.append(frame);
    return frame;
  };
  const installWorker = async (script, scope) => {
    const registration = await navigator.serviceWorker.register(script, { scope });
    const worker = registration.installing ?? registration.waiting ?? registration.active;
    if (worker.state === "activated") return;
    await new Promise((resolve) => worker.addEventListener("statechange", () => {
      if (worker.state === "activated") resolve();
    }));
  };
`;

function page(script) {
  return `<!doctype html><body><script>${PAGE_LIBRARY}\n${script}</script>`;
}

const selfPage = (name) => page(`tryIt("${name}", window);`);

const routedPage = (from) =>
  page(`say("staticroute-from", "${from}"); tryIt("staticroute", window);`);

/** What each case's tab loads first. */
const CASES = {
  top: `tryIt("top", window);`,
  frame: `addFrame("/self/frame");`,
  crossframe: `addFrame("${CROSS_ORIGIN}/self/crossframe");`,
  blank: `tryIt("blank", addFrame(null).contentWindow);`,
  blankdocument: `tryIt("blankdocument", addFrame(null).contentDocument.defaultView);`,
  popup: `window.open("/self/popup");`,
  worker: `
    installWorker("/sw.js", "/made/").then(() => { location.href = "/made/worker"; });
  `,
  // The cache holds the page under the address the tab then visits.
  staticroute: `
    (async () => {
      const cache = await caches.open("routed");
      await cache.put("/routed/staticroute", new Response(${JSON.stringify(routedPage("cache")).replaceAll("</", "<\\/")}, { headers: { "content-type": "text/html" } }));
      await installWorker("/sw-route.js", "/routed/");
      location.href = "/routed/staticroute";
    })();
  `,
  // The worker passes on a redirect, which the browser follows itself.
  redirect: `
    installWorker("/sw-pass.js", "/passed/").then(() => { location.href = "/passed/redirect"; });
  `,
  prerender: `
    const rules = document.createElement("script");
    rules.type = "speculationrules";
    rules.textContent = JSON.stringify({ prerender: [{ urls: ["/prerendered"], eagerness: "immediate" }] });
    document.head.append(rules);
    say("prerender-started", "yes");
  `,
};

const SERVICE_WORKER = `
  self.addEventListener("fetch", (event) => {
    if (!event.request.url.includes("/made/")) return;
    event.respondWith(new Response(${JSON.stringify(selfPage("worker"))}, { headers: { "content-type": "text/html" } }));
  });
`;

const ROUTING_SERVICE_WORKER = `
  self.addEventListener("install", (event) => {
    if (!event.addRoutes) return;
    event.waitUntil(event.addRoutes({
      condition: { urlPattern: new URLPattern({ pathname: "/routed/*" }) },
      source: { cacheName: "routed" },
    }));
  });
  self.addEventListener("fetch", () => {});
`;

const PASSING_SERVICE_WORKER = `
  self.addEventListener("fetch", (event) => event.respondWith(fetch(event.request)));
`;

const SERVICE_WORKERS = {
  "sw.js": SERVICE_WORKER,
  "sw-route.js": ROUTING_SERVICE_WORKER,
  "sw-pass.js": PASSING_SERVICE_WORKER,
};

/** Told whenever a page says something or the proxy is asked to connect. */
const watchers = new Set();

function until(predicate) {
  return new Promise((resolve) => {
    const settle = () => {
      clearTimeout(timer);
      watchers.delete(check);
      resolve();
    };
    const check = () => {
      if (predicate()) settle();
    };
    const timer = setTimeout(settle, WAIT_TIMEOUT_MS);
    watchers.add(check);
    check();
  });
}

function changed() {
  for (const check of [...watchers]) check();
}

/** One session's fixed proxy: it serves every page and opens no tunnel. */
async function startProxy() {
  const said = new Map();
  const connects = new Set();
  /** The `Sec-Purpose` of each request for the page a tab asks Chromium to prerender. */
  const prerenderedAsks = [];
  const server = http.createServer((request, response) => {
    const { pathname } = new URL(request.url, MAIN_ORIGIN);
    const [, route, name, value] = pathname.split("/");
    response.setHeader("content-type", "text/html");
    response.setHeader("cache-control", "no-store");
    if (route === "say") {
      said.set(name, decodeURIComponent(value));
      response.end();
      changed();
    } else if (route === "case") {
      response.end(page(CASES[name]));
    } else if (route === "self") {
      response.end(selfPage(name));
    } else if (route === "prerendered") {
      const purpose = request.headers["sec-purpose"] ?? "none";
      response.end(selfPage("prerender"), () => {
        prerenderedAsks.push(purpose);
        changed();
      });
    } else if (Object.hasOwn(SERVICE_WORKERS, route)) {
      response.setHeader("content-type", "text/javascript");
      response.end(SERVICE_WORKERS[route]);
    } else if (route === "routed") {
      response.end(routedPage("network"));
    } else if (route === "passed") {
      response.writeHead(302, { location: `/self/${name}` });
      response.end();
    } else {
      response.statusCode = 404;
      response.end();
    }
  });
  server.on("connect", (request, socket) => {
    connects.add(request.url);
    socket.on("error", () => undefined);
    socket.end("HTTP/1.1 502 Bad Gateway\r\n\r\n");
    changed();
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    port: server.address().port,
    said,
    prerenderedAsks,
    connected: (name) => connects.has(`${name}.test:443`),
  };
}

/** Popups are adopted as the app adopts them, through `createWindow`. */
function allowPopups(contents, windows) {
  contents.setWindowOpenHandler(() => ({
    action: "allow",
    outlivesOpener: false,
    overrideBrowserWindowOptions: { show: false },
    createWindow: (options) => {
      windows.push(
        new BrowserWindow({ show: false, webContents: options.webContents }),
      );
      return options.webContents;
    },
  }));
}

/** A tab: a real `<webview>` guest born under the real attach guards. */
async function openTab(partition, windows, onGone) {
  const host = new BrowserWindow({
    show: false,
    webPreferences: { webviewTag: true, sandbox: true },
  });
  windows.push(host);
  const windowId = String(host.id);
  installWebviewAttachGuards(host.webContents, windowId);
  await host.loadURL("data:text/html,<body></body>");
  let attached;
  const guest = new Promise((resolve) => {
    attached = resolve;
  });
  const grant = mintAttachmentGrant({
    windowId,
    partition,
    onExpired: null,
    onAttached: async (contents) => attached(contents),
  });
  const attributes = {
    src: `about:blank#${grant.mount.registrationId}`,
    partition,
    allowpopups: "",
    style: "width:400px;height:300px",
  };
  await host.webContents.executeJavaScript(`{
    const view = document.createElement("webview");
    for (const [name, value] of Object.entries(${JSON.stringify(attributes)})) view.setAttribute(name, value);
    document.body.append(view);
  }`);
  await grant.ready;
  const contents = await guest;
  contents.on("render-process-gone", (_event, details) =>
    onGone(details.reason),
  );
  allowPopups(contents, windows);
  return contents;
}

/** WebRTC from an isolated world, where the constructor is still there. */
function useFromIsolatedWorld(contents, name) {
  return contents.executeJavaScriptInIsolatedWorld(1_000, [
    {
      code: `(async (name, view) => { ${USE_WEB_RTC} })(${JSON.stringify(name)}, window)`,
    },
  ]);
}

/** The pages whose header alone is also tried, once they have reported. */
const HEADER_CASES = ["top", "worker", "staticroute", "prerender"];

async function openSession(partition, closed) {
  const proxy = await startProxy();
  const target = ensureBrowserViewSessionForPartition(partition);
  await target.setProxy({
    mode: "fixed_servers",
    proxyRules: `127.0.0.1:${proxy.port}`,
    proxyBypassRules: "<-loopback>",
  });
  if (closed) closeWebRtc(target);
  const windows = [];
  const tabs = new Map();
  await Promise.all(
    Object.keys(CASES).map(async (name) => {
      const contents = await openTab(partition, windows, (reason) => {
        proxy.said.set(name, `tab closed: ${reason}`);
        changed();
      });
      tabs.set(name, contents);
      await contents.loadURL(`${MAIN_ORIGIN}/case/${name}`);
    }),
  );
  return { proxy, tabs };
}

async function run() {
  await app.whenReady();
  const open = await openSession("persist:web-rtc-open", false);
  const closed = await openSession("persist:web-rtc-closed", true);
  const sessions = [open, closed];

  // Visited once the open session has been served the page ahead: both tabs
  // asked Chromium for it, so the closed one has had its time too. Chromium
  // does not run a `<webview>` guest's page ahead; the visit uses the response.
  await until(
    () =>
      open.proxy.prerenderedAsks.length > 0 &&
      closed.proxy.said.has("prerender-started"),
  );
  await Promise.all(
    sessions.map(({ tabs }) =>
      tabs.get("prerender").executeJavaScript(`location.href = "/prerendered"`),
    ),
  );

  const names = Object.keys(CASES);
  await until(
    () =>
      sessions.every(({ proxy }) =>
        names.every((name) => proxy.said.has(name)),
      ) && names.every((name) => open.proxy.connected(name)),
  );

  const headerAlone = new Map();
  for (const session of sessions) {
    const results = await Promise.all(
      HEADER_CASES.map(async (name) => [
        name,
        await useFromIsolatedWorld(session.tabs.get(name), `${name}-header`),
      ]),
    );
    headerAlone.set(session, results);
  }
  await until(() =>
    HEADER_CASES.every((name) => open.proxy.connected(`${name}-header`)),
  );

  const report = (session) => ({
    prerenderedAsks: session.proxy.prerenderedAsks,
    routedFrom: session.proxy.said.get("staticroute-from") ?? null,
    pages: Object.fromEntries(
      names.map((name) => [
        name,
        {
          said: session.proxy.said.get(name) ?? null,
          connected: session.proxy.connected(name),
        },
      ]),
    ),
    headerAlone: Object.fromEntries(
      headerAlone
        .get(session)
        .map(([name, said]) => [
          name,
          { said, connected: session.proxy.connected(`${name}-header`) },
        ]),
    ),
  });
  process.stdout.write(
    `${JSON.stringify({ result: { open: report(open), closed: report(closed) } })}\n`,
  );
  app.exit(0);
}

app.on("window-all-closed", () => undefined);
run().catch((error) => {
  process.stderr.write(`${error.stack ?? error}\n`);
  app.exit(1);
});
