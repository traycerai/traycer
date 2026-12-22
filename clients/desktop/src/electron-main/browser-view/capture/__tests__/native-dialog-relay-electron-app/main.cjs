const http = require("node:http");
const path = require("node:path");
const { app, BrowserWindow, dialog } = require("electron");

let totalBoxesShown = 0;
const boxQueue = [];
let waitingBox = null;

function nextBox() {
  if (boxQueue.length > 0) {
    return Promise.resolve(boxQueue.shift());
  }
  return new Promise((resolve) => {
    waitingBox = resolve;
  });
}

dialog.showMessageBox = (...args) => {
  totalBoxesShown += 1;
  const options = args.length === 2 ? args[1] : args[0];
  const signal =
    options !== null && typeof options === "object" && "signal" in options
      ? options.signal
      : undefined;
  let resolveBox;
  const promise = new Promise((resolve) => {
    resolveBox = resolve;
  });
  const entry = {
    hasParentWindow: args.length === 2,
    hasSignal: signal instanceof AbortSignal,
    abortedAtCall: signal instanceof AbortSignal ? signal.aborted : null,
    signal: signal instanceof AbortSignal ? signal : null,
    defaultId:
      options !== null &&
      typeof options === "object" &&
      typeof options.defaultId === "number"
        ? options.defaultId
        : null,
    cancelId:
      options !== null &&
      typeof options === "object" &&
      typeof options.cancelId === "number"
        ? options.cancelId
        : null,
    resolve: resolveBox,
  };
  if (waitingBox !== null) {
    const notify = waitingBox;
    waitingBox = null;
    notify(entry);
  } else {
    boxQueue.push(entry);
  }
  return promise;
};

function readInfoFields(info) {
  if (info === null || typeof info !== "object") {
    return {
      dialogType: null,
      messageText: null,
      defaultPromptText: null,
    };
  }
  return {
    dialogType: typeof info.dialogType === "string" ? info.dialogType : null,
    messageText: typeof info.messageText === "string" ? info.messageText : null,
    defaultPromptText:
      typeof info.defaultPromptText === "string"
        ? info.defaultPromptText
        : null,
  };
}

function isPromiseLike(value) {
  return (
    value !== null &&
    typeof value === "object" &&
    "then" in value &&
    typeof value.then === "function"
  );
}

async function run() {
  const server = http.createServer((request, response) => {
    response.setHeader("content-type", "text/html");
    response.setHeader("cache-control", "no-store");
    response.end(`<!doctype html><h1>${request.url}</h1>`);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;

  await app.whenReady();
  const win = new BrowserWindow({
    show: false,
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true,
    },
  });
  const wc = win.webContents;

  const initialListeners = wc.listeners("-run-dialog");
  const initialRunDialogListenerCount = initialListeners.length;
  const builtin = initialListeners[0];
  const builtinIsFunction = typeof builtin === "function";
  if (!builtinIsFunction) {
    throw new Error("fresh WebContents has no -run-dialog listener");
  }

  await win.loadURL(`${origin}/page1`);

  wc.removeListener("-run-dialog", builtin);
  const dialogQueue = [];
  let waitingDialog = null;
  function nextRunDialog() {
    if (dialogQueue.length > 0) {
      return Promise.resolve(dialogQueue.shift());
    }
    return new Promise((resolve) => {
      waitingDialog = resolve;
    });
  }
  wc.on("-run-dialog", (...args) => {
    const [info, callback] = args;
    const entry = {
      argCount: args.length,
      callbackIsFunction: typeof callback === "function",
      infoFields: readInfoFields(info),
      info,
      callback,
    };
    if (waitingDialog !== null) {
      const notify = waitingDialog;
      waitingDialog = null;
      notify(entry);
    } else {
      dialogQueue.push(entry);
    }
  });

  async function runConfirm(message, useCancelButton) {
    const boxesBefore = totalBoxesShown;
    const dialogPromise = nextRunDialog();
    const pagePromise = wc.executeJavaScript(
      `window.confirm(${JSON.stringify(message)})`,
    );
    const captured = await dialogPromise;
    const callbackAnswers = [];
    const boxPromise = nextBox();
    const listenerResult = builtin(captured.info, (...cbArgs) => {
      callbackAnswers.push(cbArgs);
      captured.callback(...cbArgs);
    });
    const box = await boxPromise;
    if (box.defaultId === null || box.cancelId === null) {
      throw new Error("missing defaultId or cancelId on confirm dialog");
    }
    const response = useCancelButton ? box.cancelId : box.defaultId;
    box.resolve({ response, checkboxChecked: false });
    await listenerResult;
    const pageResult = await pagePromise;
    return {
      argCount: captured.argCount,
      callbackIsFunction: captured.callbackIsFunction,
      infoFields: captured.infoFields,
      boxesShown: totalBoxesShown - boxesBefore,
      hasParentWindow: box.hasParentWindow,
      hasSignal: box.hasSignal,
      abortedAtCall: box.abortedAtCall,
      listenerIsPromise: isPromiseLike(listenerResult),
      callbackAnswers,
      pageResult,
    };
  }

  const confirmAccept = await runConfirm("Accept confirm?", false);
  const confirmDecline = await runConfirm("Decline confirm?", true);

  async function runCancelledConfirm() {
    const dialogPromise = nextRunDialog();
    const pagePromise = wc.executeJavaScript(
      'window.confirm("Cancel confirm?")',
    );
    const captured = await dialogPromise;
    const callbackAnswers = [];
    const boxPromise = nextBox();
    const listenerResult = builtin(captured.info, (...cbArgs) => {
      callbackAnswers.push(cbArgs);
    });
    const box = await boxPromise;
    let abortEvents = 0;
    if (box.signal !== null) {
      box.signal.addEventListener("abort", () => {
        abortEvents += 1;
      });
    }
    wc.emit("-cancel-dialogs");
    const abortedAfterCancel = box.signal !== null ? box.signal.aborted : false;
    if (box.defaultId === null) {
      throw new Error("missing defaultId on cancel confirm dialog");
    }
    box.resolve({ response: box.defaultId, checkboxChecked: false });
    await listenerResult;
    const callbackAnswersAfterAbort = [...callbackAnswers];
    // Unblock the page cleanly after verifying the listener ignored the late answer.
    captured.callback(false, "");
    await pagePromise;
    return {
      hasSignal: box.hasSignal,
      abortedAtCall: box.abortedAtCall,
      abortedAfterCancel,
      abortEvents,
      listenerIsPromise: isPromiseLike(listenerResult),
      listenerSettled: true,
      callbackAnswersAfterAbort,
    };
  }

  const cancel = await runCancelledConfirm();

  const mainWorldPrompt = await wc.executeJavaScript(`(() => {
    try {
      window.prompt("Main prompt?", "default");
      return { threw: false, message: "" };
    } catch (error) {
      return {
        threw: true,
        message: error instanceof Error ? error.message : String(error),
      };
    }
  })()`);

  const boxesBeforePrompt = totalBoxesShown;
  const promptDialogPromise = nextRunDialog();
  const isoPromptPromise = wc.executeJavaScript(
    'window.__runIsolatedPrompt("Ask prompt?", "defVal")',
  );
  const capturedPrompt = await promptDialogPromise;
  const promptCallbackAnswers = [];
  const promptListenerResult = builtin(capturedPrompt.info, (...cbArgs) => {
    promptCallbackAnswers.push(cbArgs);
    capturedPrompt.callback(...cbArgs);
  });
  await promptListenerResult;
  const isolatedPromptReturn = await isoPromptPromise;
  const prompt = {
    argCount: capturedPrompt.argCount,
    callbackIsFunction: capturedPrompt.callbackIsFunction,
    infoFields: capturedPrompt.infoFields,
    boxesShown: totalBoxesShown - boxesBeforePrompt,
    listenerIsPromise: isPromiseLike(promptListenerResult),
    callbackAnswers: promptCallbackAnswers,
    returnValue: isolatedPromptReturn,
  };

  const navEvents = [];
  let readyToCommitArgs = null;
  let resolveReadyToCommit;
  const readyToCommitPromise = new Promise((resolve) => {
    resolveReadyToCommit = resolve;
  });
  const didFinishLoadPromise = new Promise((resolve) => {
    wc.once("did-finish-load", resolve);
  });
  wc.on("did-start-navigation", (...args) => {
    navEvents.push("did-start-navigation");
    void args;
  });
  wc.on("-ready-to-commit-navigation", (...args) => {
    navEvents.push("-ready-to-commit-navigation");
    readyToCommitArgs = {
      url: typeof args[1] === "string" ? args[1].slice(origin.length) : null,
      isInPlace: args[2],
      isMainFrame: args[3],
    };
    resolveReadyToCommit();
  });
  wc.on("-cancel-dialogs", () => {
    navEvents.push("-cancel-dialogs");
  });
  wc.on("did-navigate", () => {
    navEvents.push("did-navigate");
  });

  const navDialogPromise = nextRunDialog();
  const navConfirmPromise = wc.executeJavaScript(
    'window.confirm("Leave page?")',
  );
  const navDialog = await navDialogPromise;

  const loadPage2 = win.loadURL(`${origin}/page2`);
  await readyToCommitPromise;
  navDialog.callback(false, "");
  await Promise.all([loadPage2, didFinishLoadPromise, navConfirmPromise]);

  process.stdout.write(
    `${JSON.stringify({
      result: {
        initialRunDialogListenerCount,
        builtinIsFunction,
        confirmAccept,
        confirmDecline,
        cancel,
        mainWorldPrompt,
        prompt,
        navigation: {
          events: navEvents,
          readyToCommitArgs,
          finalUrl: wc.getURL().slice(origin.length),
        },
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
