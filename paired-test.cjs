"use strict";
const { app, BrowserWindow, ipcMain, webContents } = require("electron");
const { execFileSync } = require("node:child_process");
const { join } = require("node:path");
const { setTimeout: delay } = require("node:timers/promises");
const { MenuController, registerMenuIpc, RunnerHostInvoke } = require("./main-bundle.cjs");

app.setPath("userData", join(__dirname, "fixture-userdata"));
app.on("window-all-closed", () => {});
const expected = 15;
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
function xclick(x, y) {
  execFileSync("xdotool", ["mousemove", String(Math.round(x)), String(Math.round(y)), "click", "1"]);
}

async function verify(trial) {
  const win = new BrowserWindow({
    x: 40, y: 40, width: 760, height: 510, frame: false,
    webPreferences: { webviewTag: true, preload: join(__dirname, "preload.cjs") },
  });
  const host = win.webContents;
  const state = { host, guest: null, execute: [], reload: [], beforeTrigger: [], guestMouseDown: 0 };
  current = state;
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
    const before = { appNavigations, guestNavigations };
    xclick(contentsRect.x + trigger[0], contentsRect.y + trigger[1]);
    const force = await waitFor(() => host.executeJavaScript('(() => { const el = [...document.querySelectorAll("[role=menuitem]")].find(item => item.textContent?.startsWith("Force Reload") && !item.hasAttribute("data-disabled") && item.getBoundingClientRect().width > 0); if (!el) return null; const r = el.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; })()'), "Force Reload was not selectable");
    xclick(contentsRect.x + force[0], contentsRect.y + force[1]);
    await waitFor(() => state.execute.length && state.reload.length && (appNavigations > before.appNavigations || guestNavigations > before.guestNavigations), "The selected item did not navigate a page");
    const target = state.reload[0]?.name;
    const reloads = { app: appNavigations - before.appNavigations, guest: guestNavigations - before.guestNavigations };
    if (state.execute.length !== 1 || state.reload.length !== 1 ||
        state.reload[0].method !== "reloadIgnoringCache" ||
        (target === "app" ? reloads.app !== 1 || reloads.guest !== 0 : reloads.guest !== 1 || reloads.app !== 0)) {
      throw new Error("Unexpected dispatch or navigation evidence");
    }
    return { trial, target, reloads, route: state.execute[0], beforeTrigger: state.beforeTrigger[0] ?? null };
  } catch (error) {
    return { trial, target: "invalid", error: String(error), execute: state.execute, reload: state.reload, beforeTrigger: state.beforeTrigger, guestMouseDown: state.guestMouseDown, focused: host.isDestroyed() ? null : pageIn(host)?.id };
  } finally {
    controller.dispose();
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
