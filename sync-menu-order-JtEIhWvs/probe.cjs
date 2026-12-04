"use strict";
const { app, BrowserWindow, dialog, ipcMain } = require("electron");
const { execFileSync } = require("node:child_process");
const { appendFileSync } = require("node:fs");
const { join } = require("node:path");
const { setTimeout: delay } = require("node:timers/promises");
const core = require("./main-bundle.cjs");
const { MenuController, RunnerHostEvent, RunnerHostInvoke } = core;

app.setPath("userData", join(__dirname, "probe-userdata"));
app.on("window-all-closed", () => {});
let current = null;
const modes = ["clean", "renderer-dirty", "native-dirty", "stale", "non-reload"];
const write = (state, name, extras) => state.events.push({
  name, time: performance.timeOrigin + performance.now(), insideSync: state.insideSync, ...extras,
});
const trusted = (event, state) =>
  event.sender === state?.window.webContents && event.senderFrame !== null && event.senderFrame.parent === null;
const xclick = (point) => execFileSync("xdotool", [
  "mousemove", String(point.x), String(point.y), "mousedown", "1", "mouseup", "1",
]);
function waitFor(check, reason, timeout = 5000) {
  const stop = Date.now() + timeout;
  return (async () => {
    while (Date.now() < stop) {
      const value = await check();
      if (value) return value;
      await delay(15);
    }
    throw new Error(reason);
  })();
}

core.registerMenuIpc({
  handleSync(channel, compute) {
    ipcMain.on(channel, (event, fact) => {
      const state = current;
      if (!trusted(event, state)) {
        event.returnValue = null;
        return;
      }
      if (!fact || fact.kind !== "fixtureSyncSelection") {
        event.returnValue = compute(event, fact);
        return;
      }
      state.insideSync = true;
      write(state, "sync-enter", { item: fact.itemId });
      let reply;
      try {
        if (fact.modality !== "mouse" ||
            !Number.isSafeInteger(fact.revision) ||
            (fact.itemId !== "view/0" && fact.itemId !== "view/1")) {
          throw new Error("Not an eligible mouse View reload");
        }
        // Submit the second physical press while the original renderer's
        // sendSync is outstanding, before the real action and possible dialog.
        // xdotool flushes its XTEST requests before exiting.
        xclick(state.followup);
        write(state, "x11-followup-submitted");
        core.executeApplicationMenuItem(event.sender, fact.revision, fact.itemId);
        write(state, "production-action-return");
        reply = { ok: true };
      } catch (error) {
        reply = { ok: false, message: String(error.message) };
      } finally {
        write(state, "sync-reply", { reply });
        event.returnValue = reply;
        state.insideSync = false;
      }
    });
  },
  handleInvoke(channel, handler) {
    ipcMain.handle(channel, (event, ...args) => {
      const state = current;
      if (!trusted(event, state)) throw new Error("Unexpected fixture sender");
      if (args[0]?.kind === "windowReloadDecision") {
        write(state, "main-renderer-decision", { decision: args[0].decision });
      }
      return handler(event, ...args);
    });
  },
  resolveSenderWindowId() { return "fixture"; },
});

const show = dialog.showMessageBox;
dialog.showMessageBox = (owner, options) => {
  const state = current;
  write(state, "native-dialog-enter");
  const answer = show(owner, { ...options, signal: state.abort.signal });
  write(state, "native-dialog-return");
  void answer.then(({ response }) => write(state, "native-dialog-settled", { response }),
    () => write(state, "native-dialog-rejected"));
  return answer;
};

async function trial(mode, item) {
  const window = new BrowserWindow({
    x: 35, y: 45, width: 600, height: 380, frame: false,
    webPreferences: { preload: join(__dirname, "preload.cjs") },
  });
  const observer = new BrowserWindow({ x: 720, y: 45, width: 300, height: 260, frame: false });
  const host = window.webContents;
  const state = { window, observer, events: [], insideSync: false, abort: new AbortController(), followup: null };
  current = state;
  const inert = { on() {}, off() {} };
  const controller = new MenuController({
    appName: "Traycer", platform: process.platform,
    windowRegistry: { ...inert, records: () => [{ windowId: "fixture", window }], list: () => [], mostRecentlyFocusedId: () => "fixture" },
    host: { ...inert, getSnapshot: () => null },
    authSession: { ...inert, get: () => ({ status: "signed-out" }) },
    perWindowState: { ...inert, get: () => ({ activeTabId: null, landingDrafts: [] }) },
    tray: null,
    localHostLanes: { localHostLanesActive: () => false, onChange: () => () => {} },
  });
  const send = host.send;
  host.send = function (channel, ...args) {
    if (channel === RunnerHostEvent.menuCommand) {
      write(state, "main-send-prompt", { command: args[0]?.command });
    }
    return send.call(this, channel, ...args);
  };
  for (const method of ["reload", "reloadIgnoringCache"]) {
    const perform = host[method];
    host[method] = function () {
      write(state, "main-reload", { method });
      if (mode !== "clean") throw new Error("Unexpected immediate reload from " + mode);
      return perform.call(this);
    };
  }
  host.on("console-message", (event, _level, message) => {
    const text = String(event.message ?? message);
    if (text.startsWith("SYNC_FIXTURE ")) state.events.push(JSON.parse(text.slice("SYNC_FIXTURE ".length)));
  });
  for (const [name, contents] of [["main", host], ["observer", observer.webContents]]) {
    contents.on("before-mouse-event", (_event, mouse) => {
      if (mouse.type === "mouseDown" && mouse.button === "left") {
        write(state, "native-mousedown", { window: name, x: mouse.x, y: mouse.y });
      }
    });
  }
  const find = (name) => state.events.find((event) => event.name === name);
  const follows = () => state.events.find((event) => event.name === "native-mousedown" &&
    ((event.window === "observer") || (event.window === "main" && event.x > 400)));
  try {
    controller.install();
    await observer.loadFile(join(__dirname, "observer.html"));
    await window.loadFile(join(__dirname, "app.html"), { query: { mode, item } });
    window.focus();
    const bounds = window.getContentBounds();
    const other = observer.getContentBounds();
    state.followup = mode === "clean" || mode === "native-dirty"
      ? { x: other.x + 135, y: other.y + 130 } : { x: bounds.x + 475, y: bounds.y + 165 };
    const center = (id) => host.executeJavaScript(
      "(() => { const el = document.getElementById(" + JSON.stringify(id) +
      "); if (el?.disabled) return null; const r = el.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()"
    );
    const button = await waitFor(() => center("select"), "Missing ready selection button");
    xclick({ x: bounds.x + Math.round(button.x), y: bounds.y + Math.round(button.y) });
    await waitFor(() => find("renderer-select-return"), "Synchronous renderer did not return");
    const reply = find("renderer-select-return").reply;
    const valid = !["stale", "non-reload"].includes(mode);
    if (reply.ok !== valid || !find("renderer-select-enter").trusted ||
        find("renderer-select-enter").detail === 0) throw new Error("Wrong selection verdict");
    if (mode !== "non-reload") {
      await waitFor(follows, "Second accepted X11 press was not observed");
      if (follows().insideSync || follows().time < find("sync-reply").time) {
        throw new Error("Follow-up native press interleaved with sync selection");
      }
    }
    if (mode === "renderer-dirty") {
      const prompt = await waitFor(() => find("renderer-prompt"), "Renderer confirmation was not received");
      if (prompt.inSelection || prompt.time < find("renderer-select-return").time) {
        throw new Error("Renderer confirmation callback interleaved with sync selection");
      }
      const close = await waitFor(() => center("cancel"), "Cancel button did not enable");
      xclick({ x: bounds.x + Math.round(close.x), y: bounds.y + Math.round(close.y) });
      await waitFor(() => find("main-renderer-decision"), "Renderer did not send confirmation decision");
    }
    if (mode === "native-dirty") {
      if (!find("native-dialog-enter") || !find("native-dialog-return") || find("native-dialog-settled")) {
        throw new Error("Native dialog did not remain pending after selection returned");
      }
      state.abort.abort();
      await waitFor(() => find("native-dialog-settled"), "Native prompt did not finish after cancellation");
    }
    if (mode === "clean" && find("main-reload")?.method !== (item === "Reload" ? "reload" : "reloadIgnoringCache")) {
      throw new Error("Clean path did not dispatch its real reload");
    }
    return { valid: true, mode, item, reply, events: state.events };
  } catch (error) {
    return { valid: false, mode, item, error: String(error), events: state.events };
  } finally {
    state.abort.abort();
    controller.dispose();
    window.destroy();
    observer.destroy();
    current = null;
  }
}

app.whenReady().then(async () => {
  const header = { pin: process.argv.at(-1), electron: process.versions.electron, chrome: process.versions.chrome };
  console.log(JSON.stringify(header));
  const results = [];
  for (const mode of modes) {
    const items = mode === "non-reload" ? ["Zoom In"] : mode === "stale" ? ["Force Reload"] : ["Reload", "Force Reload"];
    for (const item of items) {
      const result = await trial(mode, item);
      appendFileSync(join(__dirname, "events.jsonl"), JSON.stringify(result) + "\n");
      results.push(result);
      const names = result.events.map(event => event.name + (event.insideSync ? "[sync]" : ""));
      console.log(JSON.stringify({ valid: result.valid, mode, item, error: result.error, order: names }));
    }
  }
  const passed = results.filter(result => result.valid).length;
  console.log("RESULT", JSON.stringify({ passed, total: results.length }));
  app.exit(passed === results.length ? 0 : 2);
}).catch(error => { console.error(error); app.exit(2); });
