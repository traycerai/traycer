"use strict";

/**
 * Real-Electron diagnostic for remote pointer routing into out-of-process
 * iframes on a desktop-hosted `<webview>` guest (draw-held, parked, and
 * presented postures).
 *
 * Proves BEFORE (unaimed root `Input.dispatchMouseEvent`, which hits the
 * parent's `<iframe>` element and delivers 0 events to the child frame) vs
 * AFTER (production `BrowserDebugSession` routing through
 * `BrowserPointerFrames`) across every arrangement: cross-origin, same-site
 * isolated, nested two-deep, shadow-hosted, scrolled, same-process, CSS
 * transformed, zoomed, parent overlay, `pointer-events: none`, border/content
 * box, wheel chaining, drag capture, frame removal/navigation mid-press, and
 * OOPIF field focus + typing.
 *
 *   electron scripts/dev/frame-tap-diagnostic.cjs
 *   # Linux headless: xvfb-run -a electron --no-sandbox scripts/dev/frame-tap-diagnostic.cjs
 */
const fs = require("node:fs");
const http = require("node:http");
const { registerHooks } = require("node:module");
const os = require("node:os");
const path = require("node:path");
const { app, BrowserWindow } = require("electron");

const DESKTOP_ROOT = path.resolve(__dirname, "..", "..");
const OSS_ROOT = path.resolve(DESKTOP_ROOT, "..", "..");

const profile = fs.mkdtempSync(path.join(os.tmpdir(), "traycer-frame-tap-"));
app.setPath("userData", profile);
app.commandLine.appendSwitch(
  "host-resolver-rules",
  "MAP *.test 127.0.0.1, MAP *.other 127.0.0.1, MAP *.zz 127.0.0.1",
);
app.commandLine.appendSwitch("no-proxy-server");
app.commandLine.appendSwitch("isolate-origins", "http://sub.top.test");
app.commandLine.appendSwitch(
  "disable-features",
  "Translate,MediaRouter,OptimizationHints,OptimizationGuideModelDownloading,InterestFeedContentSuggestions,AutofillServerCommunication,IntensiveWakeUpThrottling,AllowAggressiveThrottlingWithWebSocket",
);

function installTsLoader() {
  const esbuild = require(path.join(OSS_ROOT, "node_modules/esbuild"));
  const aliases = [
    [
      /^@traycer\/protocol\/utils\/(.*)$/,
      (m) => path.join(OSS_ROOT, "protocol/utils", m[1]),
    ],
    [
      /^@traycer\/protocol\/(.*)$/,
      (m) => path.join(OSS_ROOT, "protocol/src", m[1]),
    ],
    [
      /^@traycer-clients\/shared\/(.*)$/,
      (m) => path.join(OSS_ROOT, "clients/shared", m[1]),
    ],
  ];
  const resolveFile = (base) => {
    for (const candidate of [base, `${base}.ts`, path.join(base, "index.ts")]) {
      if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
        return candidate;
      }
    }
    return null;
  };
  registerHooks({
    load(url, context, next) {
      if (url.startsWith("file://") && url.endsWith(".ts")) {
        const file = new URL(url).pathname;
        const transformed = esbuild.transformSync(
          fs.readFileSync(file, "utf8"),
          {
            loader: "ts",
            format: "esm",
            target: "es2023",
            sourcefile: file,
          },
        );
        return {
          format: "module",
          source: transformed.code,
          shortCircuit: true,
        };
      }
      return next(url, context);
    },
    resolve(specifier, context, next) {
      for (const [pattern, target] of aliases) {
        const match = specifier.match(pattern);
        if (match) {
          const file = resolveFile(target(match));
          if (file) return { url: `file://${file}`, shortCircuit: true };
        }
      }
      if (
        (specifier.startsWith("./") || specifier.startsWith("../")) &&
        context.parentURL &&
        context.parentURL.endsWith(".ts")
      ) {
        const file = resolveFile(
          path.resolve(
            path.dirname(new URL(context.parentURL).pathname),
            specifier,
          ),
        );
        if (file) return { url: `file://${file}`, shortCircuit: true };
      }
      return next(specifier, context);
    },
  });
}

const TILE = { left: 300, top: 120, width: 412, height: 718 };

function embedderPage() {
  return `<!doctype html><meta charset=utf-8><title>app</title>
<style>html,body{margin:0;width:100%;height:100%;overflow:hidden;font:12px sans-serif}
#app{position:absolute;inset:0;background:#f4f4f4}</style>
<div id=app>APP UI</div>
<script>
const TILE = ${JSON.stringify(TILE)};
const PARKED = ["position: fixed","inset-inline-start: -10000px","inset-block-start: 0","width: 1280px","height: 800px","opacity: 0","pointer-events: none","display: block"].join(";");
const DRAW_HELD = ["position: fixed","inset-inline-start: 0","inset-block-start: 0","width: 1280px","height: 800px","transform-origin: top left","filter: opacity(0)","pointer-events: none","display: block"].join(";");
const PRESENTED = ["position: fixed","left: " + TILE.left + "px","top: " + TILE.top + "px","width: " + TILE.width + "px","height: " + TILE.height + "px","opacity: 1","pointer-events: auto","display: block","overflow: hidden"].join(";");
const host = document.createElement("div");
host.style.cssText = "position: fixed; inset: 0px; pointer-events: none; z-index: 0";
const clipper = document.createElement("div");
clipper.style.cssText = "position: fixed; top: 0px; left: 0px; width: 100%; height: 100%; pointer-events: none";
const wrapper = document.createElement("div");
const webview = document.createElement("webview");
webview.setAttribute("partition", "frame-tap-diag");
webview.setAttribute("src", "about:blank");
webview.style.cssText = "display:flex;border:none;width:" + TILE.width + "px;height:" + TILE.height + "px;transform-origin:top left;transform:scale(1)";
wrapper.appendChild(webview);
clipper.appendChild(wrapper);
host.appendChild(clipper);
document.body.appendChild(host);
function fitDrawHeld() {
  const w = TILE.width, h = TILE.height;
  const horizontal = "max(0, calc(1px / max(1px, 100vw - 1px) - 1 / " + w + "))";
  const vertical = "max(0, calc(1px / max(1px, 100vh - 1px) - 1 / " + h + "))";
  wrapper.style.width = w + "px";
  wrapper.style.height = h + "px";
  wrapper.style.transform = "matrix3d(1, 0, 0, " + horizontal + ", 0, 1, 0, " + vertical + ", 0, 0, 1, 0, 0, 0, 0, 1)";
}
window.__posture = (name) => {
  if (name === "presented") {
    wrapper.style.cssText = PRESENTED;
    wrapper.inert = false;
    clipper.style.clipPath = "inset(0)";
  } else if (name === "parked") {
    wrapper.style.cssText = PARKED;
    wrapper.inert = true;
    clipper.style.clipPath = "none";
  } else if (name === "drawheld") {
    wrapper.style.cssText = DRAW_HELD;
    wrapper.inert = true;
    clipper.style.clipPath = "none";
    fitDrawHeld();
  } else {
    throw new Error("unknown posture " + name);
  }
  return new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))));
};
</script>`;
}

function loggerSource(doc) {
  return `
const DOC = ${JSON.stringify(doc)};
function ev(e) {
  console.log("EV " + JSON.stringify({
    doc: DOC,
    type: e.type,
    x: typeof e.clientX === "number" ? Math.round(e.clientX) : null,
    y: typeof e.clientY === "number" ? Math.round(e.clientY) : null,
    target: e.target && (e.target.id || e.target.nodeName),
    trusted: e.isTrusted,
    key: e.key || null,
  }));
}
for (const t of ["pointerdown","mousedown","pointerup","mouseup","click","mousemove","mouseover","mouseout","wheel","keydown","input"]) {
  window.addEventListener(t, ev, true);
}
`;
}

function framePage(name, tall) {
  return `<!doctype html><meta charset=utf-8><title>frame ${name}</title>
<style>
html,body{margin:0;height:100%}
body{background:#cde;${tall ? "height:1400px;" : ""}}
#b{position:absolute;left:0;top:${tall ? "500px" : "0"};width:100%;height:${tall ? "200px" : "50%"};font-size:20px}
#i{position:absolute;left:0;top:${tall ? "720px" : "50%"};width:100%;height:${tall ? "200px" : "50%"};font-size:20px;box-sizing:border-box}
</style>
<button id=b>frame ${name}</button><input id=i>
<script>
${loggerSource(name)}
document.getElementById("i").addEventListener("focus", () => console.log("EV " + JSON.stringify({ doc: DOC, type: "field-focus" })));
function report() {
  ${tall ? "window.scrollTo(0, 400);" : ""}
  const b = document.getElementById("b").getBoundingClientRect();
  const i = document.getElementById("i").getBoundingClientRect();
  parent.postMessage({
    probe: "ready",
    name: DOC,
    button: { x: b.left + b.width / 2, y: Math.max(b.top, 0) + Math.min(b.height, innerHeight - Math.max(b.top, 0)) / 2 },
    field: { x: i.left + i.width / 2, y: i.top + Math.min(i.height, innerHeight - i.top) / 2 },
  }, "*");
}
addEventListener("load", () => requestAnimationFrame(() => requestAnimationFrame(report)));
</script>`;
}

function midPage(port) {
  return `<!doctype html><meta charset=utf-8><title>mid</title>
<style>html,body{margin:0;height:100%;background:#eed}
#f{position:absolute;left:60px;top:60px;width:260px;height:160px;border:0}</style>
<iframe id=f src="http://deep.zz:${port}/frame?name=nested"></iframe>
<script>
${loggerSource("mid")}
addEventListener("message", (m) => {
  if (!m.data || m.data.probe !== "ready") return;
  const r = document.getElementById("f").getBoundingClientRect();
  const shift = (p) => ({ x: p.x + r.left, y: p.y + r.top });
  parent.postMessage({ ...m.data, button: shift(m.data.button), field: shift(m.data.field) }, "*");
});
</script>`;
}

function topPage(port, arr) {
  const src = {
    cross: `http://frame.other:${port}/frame?name=cross`,
    same: `http://sub.top.test:${port}/frame?name=same`,
    inproc: `http://top.test:${port}/frame?name=inproc`,
    nested: `http://frame.other:${port}/mid`,
    shadow: `http://frame.other:${port}/frame?name=shadow`,
    scrolled: `http://frame.other:${port}/frame?name=scrolled&tall=1`,
    transformed: `http://frame.other:${port}/frame?name=transformed`,
    overlay: `http://frame.other:${port}/frame?name=overlay`,
    penone: `http://frame.other:${port}/frame?name=penone`,
    border: `http://frame.other:${port}/frame?name=border`,
    scrollbar: `http://frame.other:${port}/frame?name=scrollbar&tall=1`,
  }[arr];
  const frameTop = arr === "scrolled" ? 1200 : 200;
  const frameH = arr === "nested" ? 280 : arr === "scrolled" ? 300 : 200;
  return `<!doctype html><meta charset=utf-8><title>top ${arr}</title>
<style>html,body{margin:0}
body{height:${arr === "scrolled" ? 3000 : 1000}px;background:#fff;font:14px sans-serif}
#host{position:absolute;left:40px;top:${frameTop}px;width:340px;height:${frameH}px}
iframe{border:0;width:340px;height:${frameH}px;display:block}
${arr === "transformed" ? "#host{transform:scale(0.75) rotate(4deg);transform-origin:0 0}" : ""}
${arr === "penone" ? "iframe{pointer-events:none}" : ""}
${arr === "border" ? "iframe{border:12px solid #a33;padding:6px}" : ""}
#overlay{position:absolute;left:40px;top:${frameTop}px;width:170px;height:60px;background:#fc8;z-index:1;display:${arr === "overlay" ? "block" : "none"}}
#own{position:absolute;left:40px;top:40px;width:200px;height:60px}</style>
<button id=own>top button</button>
<div id=host></div><div id=overlay>parent overlay</div>
<script>
${loggerSource("top")}
const ARR = ${JSON.stringify(arr)};
const iframe = document.createElement("iframe");
iframe.src = ${JSON.stringify(src)};
iframe.id = "frame";
const host = document.getElementById("host");
if (ARR === "shadow") host.attachShadow({ mode: "closed" }).appendChild(iframe);
else host.appendChild(iframe);
if (ARR === "scrolled") window.scrollTo(0, 1000);
addEventListener("message", (m) => {
  if (!m.data || m.data.probe !== "ready") return;
  if (ARR === "scrolled") window.scrollTo(0, 1000);
  const r = iframe.getBoundingClientRect();
  let shift = (p) => ({ x: Math.round(p.x + r.left), y: Math.round(p.y + r.top) });
  if (ARR === "border") {
    shift = (p) => ({ x: Math.round(p.x + r.left + 18), y: Math.round(p.y + r.top + 18) });
  } else if (ARR === "transformed") {
    const matrix = new DOMMatrix(getComputedStyle(host).transform);
    shift = (p) => {
      const q = matrix.transformPoint(new DOMPoint(p.x, p.y));
      return { x: Math.round(40 + q.x), y: Math.round(200 + q.y) };
    };
  }
  const payload = {
    name: m.data.name,
    button: shift(m.data.button),
    field: shift(m.data.field),
    own: { x: 140, y: 70 },
    overlayPoint: { x: 100, y: Math.round(r.top + 30) },
    borderPoint: { x: Math.round(r.left + 5), y: Math.round(r.top + 60) },
  };
  console.log("READY " + JSON.stringify(payload));
});
</script>`;
}

const settle = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const ALLOWED_ARRANGEMENTS = new Map([
  ["cross", "cross"],
  ["same", "same"],
  ["inproc", "inproc"],
  ["nested", "nested"],
  ["shadow", "shadow"],
  ["scrolled", "scrolled"],
  ["transformed", "transformed"],
  ["overlay", "overlay"],
  ["penone", "penone"],
  ["border", "border"],
  ["scrollbar", "scrollbar"],
]);

const ALLOWED_FRAME_NAMES = new Map([
  ["cross", "cross"],
  ["same", "same"],
  ["inproc", "inproc"],
  ["nested", "nested"],
  ["shadow", "shadow"],
  ["scrolled", "scrolled"],
  ["transformed", "transformed"],
  ["overlay", "overlay"],
  ["penone", "penone"],
  ["border", "border"],
  ["scrollbar", "scrollbar"],
  ["swapped", "swapped"],
]);

async function run() {
  installTsLoader();
  const { BrowserDebugSession } = await import(
    path.join(
      DESKTOP_ROOT,
      "src/electron-main/browser-view/debug/browser-debug-session.ts",
    )
  );
  const {
    BROWSER_DOCUMENT_MARKED_END_BINDING,
    BROWSER_DOCUMENT_OBSERVER_SOURCE,
    BROWSER_DOCUMENT_SCOPE_BINDING,
    READ_TAP_TEXT_FOCUS,
  } = await import(
    path.join(OSS_ROOT, "protocol/src/host/browser/document-observer.ts")
  );

  let port = 0;
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, `http://${req.headers.host}`);
    let body;
    if (url.pathname === "/embedder") {
      body = embedderPage();
    } else if (url.pathname === "/top") {
      const rawArr = url.searchParams.get("arr");
      const arr =
        rawArr === null ? undefined : ALLOWED_ARRANGEMENTS.get(rawArr);
      if (arr === undefined) {
        res.writeHead(400);
        res.end();
        return;
      }
      body = topPage(port, arr);
    } else if (url.pathname === "/mid") {
      body = midPage(port);
    } else if (url.pathname === "/frame") {
      const rawName = url.searchParams.get("name");
      const frameName =
        rawName === null ? undefined : ALLOWED_FRAME_NAMES.get(rawName);
      if (frameName === undefined) {
        res.writeHead(400);
        res.end();
        return;
      }
      body = framePage(frameName, url.searchParams.get("tall") === "1");
    } else {
      res.writeHead(404);
      res.end();
      return;
    }
    res.writeHead(200, {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store",
    });
    res.end(body);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  port = server.address().port;

  await app.whenReady();
  const win = new BrowserWindow({
    x: 0,
    y: 0,
    width: 1280,
    height: 900,
    frame: false,
    show: true,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webviewTag: true,
      backgroundThrottling: true,
    },
  });

  const guestReady = new Promise((resolve) =>
    win.webContents.on("did-attach-webview", (_e, wc) => resolve(wc)),
  );
  await win.loadURL(`http://app.test:${port}/embedder`);
  const guest = await guestReady;

  const events = [];
  const waiters = new Set();
  const onEvent = (record) => {
    events.push(record);
    for (const waiter of Array.from(waiters)) {
      if (waiter.pred(record)) {
        waiters.delete(waiter);
        waiter.resolve(record);
      }
    }
  };
  const waitFor = (pred, ms) =>
    new Promise((resolve) => {
      const waiter = { pred, resolve };
      waiters.add(waiter);
      setTimeout(() => {
        if (waiters.delete(waiter)) resolve(null);
      }, ms);
    });

  guest.on("console-message", (e) => {
    const text = e.message;
    if (text.startsWith("EV ")) onEvent(JSON.parse(text.slice(3)));
    else if (text.startsWith("READY "))
      onEvent({ type: "READY", ready: JSON.parse(text.slice(6)) });
  });

  const session = new BrowserDebugSession({
    webContents: guest,
    onDetached: () => undefined,
    interceptFileChooser: () => false,
  });
  const lease = session.acquire();
  await lease.ready();

  console.log(
    `electron ${process.versions.electron} chrome ${process.versions.chrome}`,
  );

  const sendProd = async (type, at, extra) => {
    const result = await session.dispatch(
      { kind: "root" },
      {
        kind: "cdpDispatchPointerEvent",
        type,
        x: at.x,
        y: at.y,
        button: extra.button ?? null,
        buttons: extra.buttons ?? null,
        modifiers: 0,
        clickCount: extra.clickCount ?? null,
        deltaX: extra.deltaX ?? null,
        deltaY: extra.deltaY ?? null,
        frameDocument: null,
      },
    );
    if (!result.ok)
      throw new Error(`dispatch ${type} failed: ${result.error.message}`);
  };

  const sendUnaimedRoot = (type, at, extra) =>
    session.sendCommand(
      "Input.dispatchMouseEvent",
      { type, x: at.x, y: at.y, modifiers: 0, ...extra },
      undefined,
    );

  const loadCase = async (arr, posture, zoom) => {
    await win.webContents.executeJavaScript(`__posture("presented")`);
    guest.setZoomFactor(1);
    const readyP = waitFor((e) => e.type === "READY", 10_000);
    await guest.loadURL(`http://top.test:${port}/top?arr=${arr}`);
    const ready = await readyP;
    if (ready === null) throw new Error(`no READY for ${arr}`);
    if (zoom) {
      guest.setZoomFactor(zoom);
      await settle(250);
    }
    await win.webContents.executeJavaScript(
      `__posture(${JSON.stringify(posture)})`,
    );
    return ready.ready;
  };

  const failures = [];
  const assertCase = (label, ok, detail) => {
    console.log(`${ok ? "PASS" : "FAIL"} ${label} · ${detail}`);
    if (!ok) failures.push(`${label}: ${detail}`);
  };

  // 1. BEFORE control: unaimed root Input.dispatchMouseEvent on drawheld cross-origin OOPIF.
  {
    const target = await loadCase("cross", "drawheld", null);
    const start = events.length;
    const clicked = waitFor((e) => e.type === "click", 2500);
    await sendUnaimedRoot("mouseMoved", target.button, {
      button: "none",
      buttons: 0,
    });
    await sendUnaimedRoot("mousePressed", target.button, {
      button: "left",
      buttons: 1,
      clickCount: 1,
    });
    await sendUnaimedRoot("mouseReleased", target.button, {
      button: "left",
      buttons: 0,
      clickCount: 1,
    });
    await clicked;
    await settle(150);
    const got = events.slice(start);
    const topClicks = got.filter((e) => e.doc === "top" && e.type === "click");
    const childEvents = got.filter((e) => e.doc === "cross");
    assertCase(
      "BEFORE unaimed-root drawheld cross",
      topClicks.length === 1 && childEvents.length === 0,
      `topClicks=${topClicks.length}[${topClicks[0]?.target ?? "-"}] childEvents=${childEvents.length}`,
    );
  }

  // 2. AFTER matrix: every arrangement and posture through production BrowserDebugSession.
  const pressMatrix = [
    {
      label: "AFTER drawheld cross",
      arr: "cross",
      posture: "drawheld",
      point: "button",
      zoom: null,
      wantDoc: "cross",
      wantTarget: "b",
      wantX: 170,
      wantY: 50,
      tol: 1,
    },
    {
      label: "AFTER parked cross",
      arr: "cross",
      posture: "parked",
      point: "button",
      zoom: null,
      wantDoc: "cross",
      wantTarget: "b",
      wantX: 170,
      wantY: 50,
      tol: 1,
    },
    {
      label: "AFTER presented cross",
      arr: "cross",
      posture: "presented",
      point: "button",
      zoom: null,
      wantDoc: "cross",
      wantTarget: "b",
      wantX: 170,
      wantY: 50,
      tol: 1,
    },
    {
      label: "AFTER drawheld same-site-oopif",
      arr: "same",
      posture: "drawheld",
      point: "button",
      zoom: null,
      wantDoc: "same",
      wantTarget: "b",
      wantX: 170,
      wantY: 50,
      tol: 1,
    },
    {
      label: "AFTER drawheld nested-2deep",
      arr: "nested",
      posture: "drawheld",
      point: "button",
      zoom: null,
      wantDoc: "nested",
      wantTarget: "b",
      wantX: 130,
      wantY: 40,
      tol: 1,
    },
    {
      label: "AFTER parked nested-2deep",
      arr: "nested",
      posture: "parked",
      point: "button",
      zoom: null,
      wantDoc: "nested",
      wantTarget: "b",
      wantX: 130,
      wantY: 40,
      tol: 1,
    },
    {
      label: "AFTER drawheld shadow-oopif",
      arr: "shadow",
      posture: "drawheld",
      point: "button",
      zoom: null,
      wantDoc: "shadow",
      wantTarget: "b",
      wantX: 148,
      wantY: 36,
      tol: 2,
    },
    {
      label: "AFTER drawheld scrolled",
      arr: "scrolled",
      posture: "drawheld",
      point: "button",
      zoom: null,
      wantDoc: "scrolled",
      wantTarget: "b",
      wantX: 163,
      wantY: 200,
      tol: 2,
    },
    {
      label: "AFTER drawheld in-process",
      arr: "inproc",
      posture: "drawheld",
      point: "button",
      zoom: null,
      wantDoc: "inproc",
      wantTarget: "b",
      wantX: 170,
      wantY: 50,
      tol: 1,
    },
    {
      label: "AFTER drawheld transformed",
      arr: "transformed",
      posture: "drawheld",
      point: "button",
      zoom: null,
      wantDoc: "transformed",
      wantTarget: "b",
      wantX: 170,
      wantY: 50,
      tol: 2,
    },
    {
      label: "AFTER drawheld zoom-1.5",
      arr: "cross",
      posture: "drawheld",
      point: "button",
      zoom: 1.5,
      wantDoc: "cross",
      wantTarget: "b",
      wantX: 170,
      wantY: 50,
      tol: 1,
    },
    {
      label: "AFTER drawheld overlay-hit-parent",
      arr: "overlay",
      posture: "drawheld",
      point: "overlayPoint",
      zoom: null,
      wantDoc: "top",
      wantTarget: "overlay",
      wantX: 100,
      wantY: 230,
      tol: 1,
    },
    {
      label: "AFTER drawheld overlay-hit-frame",
      arr: "overlay",
      posture: "drawheld",
      point: "button",
      zoom: null,
      wantDoc: "overlay",
      wantTarget: "b",
      wantX: 170,
      wantY: 50,
      tol: 1,
    },
    {
      label: "AFTER drawheld pointer-events-none",
      arr: "penone",
      posture: "drawheld",
      point: "button",
      zoom: null,
      wantDoc: "top",
      wantTarget: "host",
      wantX: 210,
      wantY: 250,
      tol: 1,
    },
    {
      label: "AFTER drawheld border-hit-parent",
      arr: "border",
      posture: "drawheld",
      point: "borderPoint",
      zoom: null,
      wantDoc: "top",
      wantTarget: "frame",
      wantX: 45,
      wantY: 260,
      tol: 1,
    },
    {
      label: "AFTER drawheld border-hit-content",
      arr: "border",
      posture: "drawheld",
      point: "button",
      zoom: null,
      wantDoc: "border",
      wantTarget: "b",
      wantX: 170,
      wantY: 50,
      tol: 1,
    },
    {
      label: "AFTER drawheld top-own-button",
      arr: "cross",
      posture: "drawheld",
      point: "own",
      zoom: null,
      wantDoc: "top",
      wantTarget: "own",
      wantX: 140,
      wantY: 70,
      tol: 1,
    },
  ];

  for (const row of pressMatrix) {
    const target = await loadCase(row.arr, row.posture, row.zoom);
    const pt = target[row.point];
    const start = events.length;
    const t0 = Date.now();
    const clicked = waitFor((e) => e.type === "click", 2500);
    await sendProd("mouseMoved", pt, { button: "none", buttons: 0 });
    await sendProd("mousePressed", pt, {
      button: "left",
      buttons: 1,
      clickCount: 1,
    });
    await sendProd("mouseReleased", pt, {
      button: "left",
      buttons: 0,
      clickCount: 1,
    });
    await clicked;
    const elapsedMs = Date.now() - t0;
    await settle(100);
    const clicks = events.slice(start).filter((e) => e.type === "click");
    const click = clicks[0];
    const ok =
      clicks.length === 1 &&
      click !== undefined &&
      click.doc === row.wantDoc &&
      click.target === row.wantTarget &&
      Math.abs(click.x - row.wantX) <= row.tol &&
      Math.abs(click.y - row.wantY) <= row.tol;
    assertCase(
      row.label,
      ok,
      `want=1x ${row.wantDoc}@${row.wantX},${row.wantY}[${row.wantTarget}] got=${clicks.length}x ${click?.doc ?? "none"}@${click?.x ?? "-"},${click?.y ?? "-"}[${click?.target ?? "-"}] (${elapsedMs}ms)`,
    );
  }

  // 3. Drag press-owner kept when pointer moves out of OOPIF over parent.
  {
    const target = await loadCase("cross", "drawheld", null);
    const start = events.length;
    const up = waitFor((e) => e.type === "mouseup", 2500);
    await sendProd("mouseMoved", target.button, { button: "none", buttons: 0 });
    await sendProd("mousePressed", target.button, {
      button: "left",
      buttons: 1,
      clickCount: 1,
    });
    await sendProd("mouseMoved", target.own, { button: "left", buttons: 1 });
    await sendProd("mouseReleased", target.own, {
      button: "left",
      buttons: 0,
      clickCount: 1,
    });
    await up;
    await settle(120);
    const got = events.slice(start);
    const downDocs = got
      .filter((e) => e.type === "mousedown")
      .map((e) => e.doc);
    const upDocs = got.filter((e) => e.type === "mouseup").map((e) => e.doc);
    assertCase(
      "AFTER drag-out keeps press owner",
      downDocs.join(",") === "cross" && upDocs.join(",") === "cross",
      `down=${downDocs.join(",")} up=${upDocs.join(",")}`,
    );
  }

  // 4. Frame removed mid-press -> release lands once on top, next press clicks top.
  {
    const target = await loadCase("cross", "drawheld", null);
    const start = events.length;
    const pressed = waitFor(
      (e) => e.type === "mousedown" && e.doc === "cross",
      2500,
    );
    await sendProd("mouseMoved", target.button, { button: "none", buttons: 0 });
    await sendProd("mousePressed", target.button, {
      button: "left",
      buttons: 1,
      clickCount: 1,
    });
    await pressed;
    await guest.executeJavaScript(`document.getElementById("frame").remove()`);
    await settle(100);
    const up = waitFor((e) => e.type === "mouseup" && e.doc === "top", 2500);
    await sendProd("mouseReleased", target.button, {
      button: "left",
      buttons: 0,
      clickCount: 1,
    });
    await up;
    const nextClick = waitFor(
      (e) => e.type === "click" && e.doc === "top",
      2500,
    );
    await sendProd("mousePressed", target.own, {
      button: "left",
      buttons: 1,
      clickCount: 1,
    });
    await sendProd("mouseReleased", target.own, {
      button: "left",
      buttons: 0,
      clickCount: 1,
    });
    const c2 = await nextClick;
    await settle(100);
    const got = events.slice(start);
    const ups = got.filter((e) => e.type === "mouseup").map((e) => e.doc);
    assertCase(
      "AFTER lost-remove mid-press",
      ups.length === 2 && ups[0] === "top" && c2?.doc === "top",
      `mouseups=${ups.join(",")} nextClick=${c2?.doc ?? "none"}`,
    );
  }

  // 5. Frame swapped cross-origin mid-press -> release lands on top (never swapped), next press clicks swapped.
  {
    const target = await loadCase("cross", "drawheld", null);
    const start = events.length;
    const pressed = waitFor(
      (e) => e.type === "mousedown" && e.doc === "cross",
      2500,
    );
    await sendProd("mouseMoved", target.button, { button: "none", buttons: 0 });
    await sendProd("mousePressed", target.button, {
      button: "left",
      buttons: 1,
      clickCount: 1,
    });
    await pressed;
    const readySwapped = waitFor((e) => e.type === "READY", 10_000);
    await guest.executeJavaScript(
      `document.getElementById("frame").src = "http://deep.zz:${port}/frame?name=swapped"`,
    );
    await readySwapped;
    const up = waitFor((e) => e.type === "mouseup", 2500);
    await sendProd("mouseReleased", target.button, {
      button: "left",
      buttons: 0,
      clickCount: 1,
    });
    const firstUp = await up;
    await settle(100);
    const nextClick = waitFor(
      (e) => e.type === "click" && e.doc === "swapped",
      2500,
    );
    await sendProd("mousePressed", target.button, {
      button: "left",
      buttons: 1,
      clickCount: 1,
    });
    await sendProd("mouseReleased", target.button, {
      button: "left",
      buttons: 0,
      clickCount: 1,
    });
    const c2 = await nextClick;
    await settle(100);
    assertCase(
      "AFTER lost-nav process-swap mid-press",
      firstUp?.doc === "top" && c2?.doc === "swapped",
      `releaseDoc=${firstUp?.doc ?? "none"} nextClick=${c2?.doc ?? "none"}`,
    );
  }

  // 6. Wheel over scrolled-to-bottom OOPIF chains scroll to parent.
  {
    const target = await loadCase("scrollbar", "drawheld", null);
    const inner = guest.mainFrame.framesInSubtree.find(
      (f) => f !== guest.mainFrame && f.url.includes("name=scrollbar"),
    );
    await inner.executeJavaScript("scrollTo(0, 1e6)");
    const beforeTop = await guest.executeJavaScript("scrollY");
    const wheeled = waitFor(
      (e) => e.type === "wheel" && e.doc === "scrollbar",
      2500,
    );
    await sendProd("mouseWheel", target.button, {
      button: "none",
      buttons: 0,
      deltaX: 0,
      deltaY: 120,
    });
    await sendProd("mouseWheel", target.button, {
      button: "none",
      buttons: 0,
      deltaX: 0,
      deltaY: 120,
    });
    const w = await wheeled;
    await settle(400);
    const afterTop = await guest.executeJavaScript("scrollY");
    assertCase(
      "AFTER wheel-chain over OOPIF",
      w !== null && afterTop > beforeTop,
      `childWheel=${w !== null} topScroll=${beforeTop}->${afterTop}`,
    );
  }

  // 7. Tap OOPIF field -> top observer reports editable=true (inputType=iframe) and root typing lands in OOPIF.
  {
    const target = await loadCase("cross", "drawheld", null);
    const inner = guest.mainFrame.framesInSubtree.find(
      (f) => f !== guest.mainFrame && f.url.includes("name=cross"),
    );
    for (const name of [
      BROWSER_DOCUMENT_SCOPE_BINDING,
      BROWSER_DOCUMENT_MARKED_END_BINDING,
    ]) {
      await session.sendCommand(
        "Runtime.addBinding",
        { name, executionContextName: "traycerMarkedComposition" },
        undefined,
      );
    }
    const tree = await session.sendCommand("Page.getFrameTree", {}, undefined);
    const world = await session.sendCommand(
      "Page.createIsolatedWorld",
      {
        frameId: tree.frameTree.frame.id,
        worldName: "traycerMarkedComposition",
      },
      undefined,
    );
    await session.sendCommand(
      "Runtime.evaluate",
      {
        contextId: world.executionContextId,
        expression: BROWSER_DOCUMENT_OBSERVER_SOURCE,
      },
      undefined,
    );
    const focused = waitFor(
      (e) => e.type === "field-focus" && e.doc === "cross",
      2500,
    );
    await sendProd("mouseMoved", target.field, { button: "none", buttons: 0 });
    await sendProd("mousePressed", target.field, {
      button: "left",
      buttons: 1,
      clickCount: 1,
    });
    await sendProd("mouseReleased", target.field, {
      button: "left",
      buttons: 0,
      clickCount: 1,
    });
    const gotFocus = await focused;
    const tapRead = await session.sendCommand(
      "Runtime.evaluate",
      {
        contextId: world.executionContextId,
        expression: READ_TAP_TEXT_FOCUS,
        returnByValue: true,
      },
      undefined,
    );
    const readVal = tapRead.result.value;
    await session.sendCommand(
      "Input.dispatchKeyEvent",
      {
        type: "keyDown",
        key: "a",
        code: "KeyA",
        text: "a",
        unmodifiedText: "a",
        windowsVirtualKeyCode: 65,
        nativeVirtualKeyCode: 65,
      },
      undefined,
    );
    await session.sendCommand(
      "Input.dispatchKeyEvent",
      {
        type: "keyUp",
        key: "a",
        code: "KeyA",
        windowsVirtualKeyCode: 65,
        nativeVirtualKeyCode: 65,
      },
      undefined,
    );
    await session.sendCommand("Input.insertText", { text: "bc" }, undefined);
    await settle(150);
    const fieldVal = await inner.executeJavaScript(
      `document.getElementById("i").value`,
    );
    assertCase(
      "AFTER oopif field focus + typing",
      gotFocus !== null &&
        readVal?.editable === true &&
        readVal?.field?.inputType === "iframe" &&
        fieldVal === "abc",
      `focused=${gotFocus !== null} editable=${readVal?.editable} inputType=${readVal?.field?.inputType} value=${JSON.stringify(fieldVal)}`,
    );
  }

  lease.release();
  session.dispose();
  win.destroy();
  server.close();
  fs.rmSync(profile, { recursive: true, force: true });

  if (failures.length > 0) {
    console.error(`FAILED (${failures.length}):\n- ${failures.join("\n- ")}`);
    app.exit(1);
    return;
  }
  console.log("ALL REAL-ELECTRON CHECKS PASSED");
  app.quit();
}

run().catch((err) => {
  console.error(err && err.stack ? err.stack : err);
  app.exit(1);
});
