"use strict";
const { app, BrowserWindow, ipcMain, webContents } = require("electron");
const { execFileSync } = require("node:child_process");
const { join } = require("node:path");
const { setTimeout: delay } = require("node:timers/promises");
const prod = require("./main-bundle.cjs");
const { MenuController, registerMenuIpc, RunnerHostInvoke } = prod;
const WINDOW_ID = "fixture";
const REG = "reg-1";

app.setPath("userData", join(__dirname, "fixture-userdata"));
app.on("window-all-closed", () => {});
const expected = 20;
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
      if (channel === RunnerHostInvoke.menuGetSnapshot && current.beforeTrigger.length > 0) {
        const frame = pageIn(current.host);
        current.snapshots.push(frame === current.guest ? "guest" : frame === current.host ? "app" : "none");
      }
      if (channel === RunnerHostInvoke.menuExecuteItem) {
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
ipcMain.handle(RunnerHostInvoke.browserViewAgentFocusReport, (event, report) => {
  if (event.sender !== current?.host) throw new Error("Unknown viewer fixture document");
  return current.focus.report(WINDOW_ID, report);
});
function makeEntry(contents) {
  const key = { hostId: "host-1", sessionId: "session-1", tabId: "tab-1" };
  const lifecycle = new prod.NativeBrowserViewLifecycle();
  lifecycle.completeProvisioning({ ...key, registrationId: REG }, null);
  lifecycle.accept();
  const created = {
    surface: null,
    surfaceBindingId: null,
    guestKey: "guest-1",
    identity: { key, registrationId: REG, lifecycleWindowId: WINDOW_ID, ensuredOnConnectionId: null, lifecycle },
    profile: "primary",
    webContents: contents,
    listeners: {},
    desiredVisible: true,
    requestedUrl: "",
    currentUrl: "",
    currentTitle: "",
    status: "ready",
    statusReason: null,
    navigationAttempt: 0,
    findState: { appRequestId: 0, query: "", matchCase: false, sessionsByElectronRequestId: new Map() },
    certificateError: null,
    debugSession: null,
    seedLease: null,
    agentCdpLease: null,
    annotationSession: null,
    devToolsWindow: null,
    rendererResetPending: false,
    internalNavigation: false,
    succeededByReplacement: false,
    closePromise: null,
  };
  return created;
}

function wireGuest(e, focus) {
  const c = e.webContents;
  c.on("before-input-event", (event, input) => {
    if (focus.redirectStrayKey(e, input)) {
      event.preventDefault();
      return;
    }
    if (input.type !== "keyDown") return;
    const persons = focus.takePersonsKey(c, input);
    c.setIgnoreMenuShortcuts(!persons);
  });
  c.on("before-mouse-event", (event, mouse) => {
    if (focus.handleGuestMouse(e, mouse)) {
      event.preventDefault();
      return;
    }
    if (mouse.type !== "mouseDown" || Reflect.get(mouse, "button") === "none") return;
    focus.takePress(e);
  });
  c.on("input-event", (_event, input) => focus.handleGuestInput(e, input));
  c.on("did-frame-navigate", (_e, _u, _c, _s, isMainFrame, processId, routingId) =>
    focus.frameCommitted(e, { processId, routingId }, isMainFrame),
  );
  c.on("did-stop-loading", () => focus.loadingStopped(e));
  c.on(prod.READY_TO_COMMIT_EVENT, (_e, _u, isSameDocument, _m, processId, routingId) => {
    if (!isSameDocument) focus.frameReadyToCommit(e, { processId, routingId });
  });
  c.on("did-start-navigation", (_e, _u, isInPlace, isMainFrame) => {
    if (isMainFrame && !isInPlace) focus.navigationStarted(e);
  });

}
async function viewerTap(entry, focus, debugSessions) {
  const session = debugSessions.ensure(entry);
  entry.agentCdpLease ??= session.acquire();
  await entry.agentCdpLease.ready().catch(() => undefined);
  for (const type of ["mousePressed", "mouseReleased"]) {
    const command = {
      kind: "cdpDispatchPointerEvent",
      type,
      x: 400,
      y: 120,
      button: "left",
      buttons: type === "mousePressed" ? 1 : 0,
      modifiers: 0,
      clickCount: 1,
      deltaX: null,
      deltaY: null,
      frameDocument: null,
    };
    const result = await focus.dispatchInput(entry, session, { kind: "root" }, command, session.inputResetCount(), () => null);
    if (!result.ok) throw new Error("Viewer input was refused: " + result.reason);
  }

}

function xclick(x, y) {
  execFileSync("xdotool", ["mousemove", String(Math.round(x)), String(Math.round(y)), "click", "1"]);
}

async function verify(trial) {
  const win = new BrowserWindow({
    x: 40, y: 40, width: 760, height: 510, frame: false,
    webPreferences: { webviewTag: true, preload: join(__dirname, "preload.cjs") },
  });
  const host = win.webContents;
  const state = { snapshots: [], viewPress: [], host, guest: null, execute: [], reload: [], beforeTrigger: [], guestMouseDown: 0 };
  const debugSessions = new prod.BrowserViewDebugSessions({ onDetached() {}, isOnScreen: () => true });
  const registry = new prod.BrowserViewEntryRegistry();
  const focus = new prod.BrowserViewAgentFocus({
    entries: registry,
    debugSessions,
    getWindow: () => win,
    isRemoteDebuggingOn: () => false,
    send: (_windowId, channel, payload) => {
      if (win.isDestroyed()) return false;
      host.send(channel, payload);
      return true;
    },
  });
  state.focus = focus;
  current = state;
  let entry = null;
  const scenario = trial <= expected ? "viewer tap before Force Reload" : "Force Reload, another viewer tap, Force Reload";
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
    host.on("console-message", (event, _level, message) => {
      const text = String(event.message ?? message);
      if (text.startsWith("FIXTURE_VIEW_PRESS ")) state.viewPress.push(text.slice("FIXTURE_VIEW_PRESS ".length));
    });
    host.on("did-navigate", () => { appNavigations += 1; });
    host.on("before-mouse-event", (_event, mouse) => {
      if (mouse.type !== "mouseDown") return;
      const focused = pageIn(host);
      state.beforeTrigger.push(focused === state.guest ? "guest" : focused === host ? "app" : "none");
    });
    const attached = new Promise((resolve) => {
      host.once("did-attach-webview", (_event, guest) => {
        state.guest = guest;
        entry = makeEntry(guest);
        registry.register(entry);
        wireGuest(entry, focus);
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
      const owned = focus.windows.get(WINDOW_ID)?.owner;
      const justBeforeMenu = { frame: pageIn(host) === guest ? "guest" : "app", owner: owned === entry ? "guest" : owned === "app" ? "app" : "none" };
      xclick(contentsRect.x + trigger[0], contentsRect.y + trigger[1]);
      const force = await waitFor(() => host.executeJavaScript('(() => { const el = [...document.querySelectorAll("[role=menuitem]")].find(item => item.textContent?.startsWith("Force Reload") && !item.hasAttribute("data-disabled") && item.getBoundingClientRect().width > 0); if (!el) return null; const r = el.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; })()'), "Force Reload was not selectable");
      xclick(contentsRect.x + force[0], contentsRect.y + force[1]);
      await waitFor(() => state.execute.length > before.execute && state.reload.length > before.reload && (appNavigations > before.appNavigations || guestNavigations > before.guestNavigations), "The selected item did not navigate a page");
      const target = state.reload[before.reload]?.name;
      const reloads = { app: appNavigations - before.appNavigations, guest: guestNavigations - before.guestNavigations };
      if (state.execute.length !== before.execute + 1 || state.reload.length !== before.reload + 1 ||
          state.reload[before.reload].method !== "reloadIgnoringCache" ||
          (target === "app" ? reloads.app !== 1 || reloads.guest !== 0 : reloads.guest !== 1 || reloads.app !== 0)) {
        throw new Error("Unexpected dispatch or navigation evidence");
      }
      return { trial, scenario, target, justBeforeMenu, reloads, route: state.execute[before.execute], beforeTrigger: state.beforeTrigger[before.mouse] ?? null };
    };
    await viewerTap(entry, focus, debugSessions);
    const first = { ...await chooseForce(), rendererFocusAtViewPress: state.viewPress, framesAtSnapshot: state.snapshots };
    if (trial <= expected || first.target === "app") return { ...first, phase: "first selection" };
    await waitFor(() => !guest.isLoading(), "Guest did not finish reloading");
    await viewerTap(entry, focus, debugSessions);
    return { ...await chooseForce(), phase: "second selection", first };

  } catch (error) {
    return { trial, scenario, target: "invalid", error: String(error), execute: state.execute, reload: state.reload, beforeTrigger: state.beforeTrigger, guestMouseDown: state.guestMouseDown, focused: host.isDestroyed() ? null : pageIn(host)?.id };
  } finally {
    controller.dispose();
    if (entry !== null) {
      registry.remove(entry);
      focus.forget(entry);
      entry.debugSession?.dispose();
    }
    focus.dispose();
    win.destroy();
    current = null;
  }
}

app.whenReady().then(async () => {
  console.log(JSON.stringify({ electron: process.versions.electron, pin: process.argv.at(-1), platform: process.platform, trials: expected }));
  const results = [];
  for (let i = 1; i <= expected; i++) {
    const result = await verify(i);
    console.log(JSON.stringify(result));
    results.push(result);
    
  }
  const totals = Object.fromEntries(["guest", "app", "invalid"].map(target => [target, results.filter(result => result.target === target).length]));
  console.log("RESULT", JSON.stringify(totals));
  app.exit(totals.invalid === 0 && results.length === expected ? 0 : 2);
}).catch(error => { console.error(error); app.exit(2); });
