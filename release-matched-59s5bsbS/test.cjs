"use strict";
const { app, BrowserWindow, contentTracing, ipcMain, webContents } = require("electron");
const { execFileSync } = require("node:child_process");
const { join } = require("node:path");
const { setTimeout: delay } = require("node:timers/promises");
const prod = require("./main-bundle.cjs");
const { MenuController, registerMenuIpc, RunnerHostInvoke } = prod;

app.setPath("userData", join(__dirname, "fixture-userdata"));
app.on("window-all-closed", () => {});
const expected = 72;
const traceFile = join(__dirname, "events.jsonl");
const { appendFileSync } = require("node:fs");

function briefState(state) {
  const host = state.host;
  const framed = host.isDestroyed() ? null : pageIn(host);
  return { frame: framed === null ? null : framed === host ? "app" : framed === state.guest ? "guest" : "other" };
}
function note(state, kind, props) {
  state.history.push({ lane: "main", time: performance.timeOrigin + performance.now(), kind, mono: Number(process.hrtime.bigint() / 1000n), ...briefState(state), ...props });
}
function watchPage(contents, name, state) {
  const channel = contents.debugger;
  const send = channel.sendCommand;
  channel.sendCommand = function (method, params, session) {
    note(state, "cdp-start", { page: name, method, enabled: params?.enabled, type: params?.type, button: params?.button });
    state.inFlight += 1;
    let answer;
    try {
      answer = send.call(this, method, params, session);
    } catch (error) {
      state.inFlight -= 1;
      note(state, "cdp-throw", { page: name, method });
      throw error;
    }
    answer.then(() => {
      state.inFlight -= 1;
      note(state, "cdp-done", { page: name, method, enabled: params?.enabled, type: params?.type, button: params?.button });
    }, () => {
      state.inFlight -= 1;
      note(state, "cdp-error", { page: name, method });
    });
    return answer;
  };
  for (const method of ["attach", "detach"]) {
    const perform = channel[method];
    channel[method] = function (...args) {
      note(state, "cdp-" + method, { page: name });
      return perform.apply(this, args);
    };
  }
  channel.on("detach", () => note(state, "cdp-detach-event", { page: name }));
  for (const method of ["focus", "setBackgroundThrottling", "sendInputEvent", "capturePage"]) {
    const perform = contents[method];
    contents[method] = function (...args) {
      note(state, "wc-" + method, { page: name });
      return perform.apply(this, args);
    };
  }
  for (const nameOfEvent of ["focus", "blur"]) {
    contents.on(nameOfEvent, () => note(state, "wc-event", { page: name, event: nameOfEvent }));
  }
  const input = (phase) => (_event, ev) => {
    if (ev.type !== "mouseDown" && ev.type !== "mouseUp") return;
    note(state, phase, { page: name, type: ev.type, button: ev.button, x: ev.x, y: ev.y });
  };
  contents.prependListener("before-mouse-event", input("native-before"));
  contents.on("input-event", input("native-input"));
  contents.on("console-message", (event, _level, message) => {
    const text = String(event.message ?? message);
    if (text.startsWith("FIXTURE_TRACE ")) {
      state.history.push({ ...JSON.parse(text.slice("FIXTURE_TRACE ".length)),
        receipt: performance.timeOrigin + performance.now() });
    }
  });
  return input;
}
let current = null;
function pageIn(host) {
  const frame = host.focusedFrame;
  return frame === null ? null : webContents.fromFrame(frame);
}
registerMenuIpc({
  handleSync(channel, handler) {
    ipcMain.on(channel, (event, ...args) => {
      if (event.sender === current?.host) event.returnValue = handler(event, ...args);
    });
  },
  handleInvoke(channel, handler) {
    ipcMain.handle(channel, (event, ...args) => {
      if (event.sender !== current?.host) throw new Error("Unknown fixture document");
      if (channel === RunnerHostInvoke.menuGetSnapshot) note(current, "get-snapshot");
      if (channel === RunnerHostInvoke.menuExecuteItem) {
        note(current, "execute-item", { item: args[1] });
        const focused = pageIn(current.host);
        current.execute.push({ itemId: args[1], frame: focused === current.guest ? "guest" : focused === current.host ? "app" : "none" });
      }
      return handler(event, ...args);
    });
  },
  resolveSenderWindowId() { return "fixture"; },
});

async function waitFor(check, reason, timeout = 3000) {
  const started = Date.now();
  while (Date.now() - started < timeout) {
    const result = await check();
    if (result) return result;
    await delay(20);
  }
  throw new Error(reason);
}
function xclick(x, y) {
  execFileSync("xdotool", ["mousemove", String(Math.round(x)), String(Math.round(y)), "click", "1"]);
}

async function verify(trial) {
  const force = trial % 2 === 1;
  const scenario = force ? "Force Reload" : "Reload";
  const itemId = force ? "view/1" : "view/0";
  const method = force ? "reloadIgnoringCache" : "reload";
  const win = new BrowserWindow({
    x: 40, y: 40, width: 760, height: 510, frame: false,
    webPreferences: { webviewTag: true, preload: join(__dirname, "preload.cjs") },
  });
  const host = win.webContents;
  const state = { history: [], inFlight: 0, host, guest: null, execute: [], reload: [], beforeTrigger: [], guestMouseDown: 0 };
  current = state;
  watchPage(host, "app", state);
  const inert = { on() {}, off() {} };
  const controller = new MenuController({
    appName: "Traycer",
    platform: process.platform,
    windowRegistry: {
      ...inert, records: () => [{ windowId: "fixture", window: win }],
      list: () => [], mostRecentlyFocusedId: () => "fixture",
    },
    host: { ...inert, getSnapshot: () => null },
    authSession: { ...inert, get: () => ({ status: "signed-out" }) },
    perWindowState: { ...inert, get: () => ({ activeTabId: null, landingDrafts: [] }) },
    tray: null,
    localHostLanes: { localHostLanesActive: () => false, onChange: () => () => {} },
  });
  const trackReload = (contents, name) => {
    for (const method of ["reload", "reloadIgnoringCache"]) {
      const perform = contents[method];
      contents[method] = function () {
        state.reload.push({ name, method });
        return perform.call(this);
      };
    }
  };
  try {
    trackReload(host, "app");
    let appNavigations = 0;
    let guestNavigations = 0;
    host.on("did-navigate", () => { appNavigations += 1; });
    host.on("before-mouse-event", (_event, mouse) => {
      if (mouse.type !== "mouseDown") return;
      const focused = pageIn(host);
      state.beforeTrigger.push(focused === state.guest ? "guest" : focused === host ? "app" : "none");
    });
    const attached = new Promise((resolve) => {
      host.once("did-attach-webview", (_event, guest) => {
        state.guest = guest;
        watchPage(guest, "guest", state);
        trackReload(guest, "guest");
        guest.on("did-navigate", () => { guestNavigations += 1; });
        guest.on("before-mouse-event", (_event, mouse) => {
          if (mouse.type === "mouseDown") state.guestMouseDown += 1;
        });
        resolve(guest);
      });
    });
    controller.install();
    await win.loadFile(join(__dirname, "app.html"));
    const guest = await attached;
    win.focus();
    const trigger = await waitFor(() => host.executeJavaScript('(() => { const el = document.querySelector("button[aria-keyshortcuts=\\"Alt+V\\"]"); if (!el) return null; const r = el.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; })()'), "View trigger did not mount");
    const contentsRect = win.getContentBounds();
    const guestOffset = await host.executeJavaScript('(() => { const r = document.querySelector("webview").getBoundingClientRect(); return [r.x,r.y] })()');
    await waitFor(() => guestNavigations >= 1 && !guest.isLoading(), "Guest did not load");
    await waitFor(async () => {
      const pixel = await host.capturePage({
        x: guestOffset[0] + 330, y: guestOffset[1] + 60, width: 1, height: 1,
      });
      const bytes = pixel.toBitmap();
      return bytes.length >= 4 && bytes[0] === 166 && bytes[1] === 88 && bytes[2] === 21;
    }, "The guest was not painted inside the window");
    xclick(contentsRect.x + guestOffset[0] + 35, contentsRect.y + guestOffset[1] + 18);
    await waitFor(() => state.guestMouseDown >= 1 && pageIn(host) === guest, "Trusted click did not focus the guest");
    const chooseForce = async () => {
      const before = { appNavigations, guestNavigations, execute: state.execute.length, reload: state.reload.length, mouse: state.beforeTrigger.length };
      const justBeforeMenu = { frame: pageIn(host) === guest ? "guest" : "app" };
      xclick(contentsRect.x + trigger[0], contentsRect.y + trigger[1]);
      const menuItem = await waitFor(() => host.executeJavaScript(
        '(() => { const label = ' + JSON.stringify(scenario) +
        '; const el = [...document.querySelectorAll("[role=menuitem]")].find(item => item.textContent?.startsWith(label) && !item.hasAttribute("data-disabled") && item.getBoundingClientRect().width > 0); if (!el) return null; const r = el.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; })()'
      ), scenario + " was not selectable");
      xclick(contentsRect.x + menuItem[0], contentsRect.y + menuItem[1]);
      await waitFor(() => state.execute.length > before.execute && state.reload.length > before.reload && (appNavigations > before.appNavigations || guestNavigations > before.guestNavigations), "The selected item did not navigate a page");
      const target = state.reload[before.reload]?.name;
      const reloads = { app: appNavigations - before.appNavigations, guest: guestNavigations - before.guestNavigations };
      if (state.execute.length !== before.execute + 1 || state.reload.length !== before.reload + 1 ||
          state.reload[before.reload].method !== method || state.execute[before.execute].itemId !== itemId ||
          (target === "app" ? reloads.app !== 1 || reloads.guest !== 0 : reloads.guest !== 1 || reloads.app !== 0)) {
        throw new Error("Unexpected dispatch or navigation evidence");
      }
      return { trial, scenario, target, justBeforeMenu, reloads, route: state.execute[before.execute], beforeTrigger: state.beforeTrigger[before.mouse] ?? null };
    };
    note(state, "physical-equivalent-start");
    const priorGuestPresses = state.guestMouseDown;
    xclick(contentsRect.x + guestOffset[0] + 400, contentsRect.y + guestOffset[1] + 120);
    await waitFor(() => state.guestMouseDown > priorGuestPresses && pageIn(host) === guest, "Matching physical guest tap did not arrive");
    note(state, "physical-equivalent-complete");
    const guestFocus = await guest.executeJavaScript('({ active: document.activeElement?.tagName, focused: document.hasFocus() })');
    const appFocus = await host.executeJavaScript('({ active: document.activeElement?.tagName, focused: document.hasFocus() })');
    if (pageIn(host) !== guest || guestFocus.active !== "BODY" || appFocus.active !== "WEBVIEW") {
      throw new Error("The condition did not reach equivalent guest focus");
    }
    note(state, "equivalent-focus", { guestFocus, appFocus });
    note(state, "person-view-click-start");
    const result = await chooseForce();
    note(state, "reload-confirmed", { target: result.target });
    return { ...result, guestFocus, appFocus, trace: state.history.length };

  } catch (error) {
    return { trial, scenario, target: "invalid", error: String(error), execute: state.execute, reload: state.reload, beforeTrigger: state.beforeTrigger, guestMouseDown: state.guestMouseDown, focused: host.isDestroyed() ? null : pageIn(host)?.id };
  } finally {
    appendFileSync(traceFile, JSON.stringify({ trial, scenario, events: state.history }) + "\n");
    controller.dispose();
    win.destroy();
    current = null;
  }
}

app.whenReady().then(async () => {
  console.log(JSON.stringify({ electron: process.versions.electron, pin: process.argv.at(-1), chrome: process.versions.chrome, platform: process.platform, trials: expected }));
  await contentTracing.startRecording({
    included_categories: ["input", "content", "blink", "devtools.timeline"],
    recording_mode: "record-until-full",
    trace_buffer_size_in_kb: 65536,
  });
  const results = [];
  for (let i = 1; i <= expected; i++) {
    const result = await verify(i);
    console.log(JSON.stringify(result));
    results.push(result);
    
  }
  const totals = Object.fromEntries(["guest", "app", "invalid"].map(target => [target, results.filter(result => result.target === target).length]));
  const byItem = Object.fromEntries(["Force Reload","Reload"].map(item => [item,
    Object.fromEntries(["guest", "app", "invalid"].map(target => [target,
      results.filter(result => result.scenario === item && result.target === target).length]))]));
  console.log("RESULT", JSON.stringify(byItem));
  await contentTracing.stopRecording(join(__dirname, "chromium.json"));
  app.exit(totals.invalid === 0 && results.length === expected ? 0 : 2);
}).catch(error => { console.error(error); app.exit(2); });
