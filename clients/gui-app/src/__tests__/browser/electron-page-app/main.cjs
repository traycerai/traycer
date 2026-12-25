const { app, BrowserWindow } = require("electron");

const pageUrl = process.argv.at(-1);
if (pageUrl === undefined || !pageUrl.startsWith("http")) {
  throw new Error("The Electron page app requires a page URL");
}

(async () => {
  await app.whenReady();
  const window = new BrowserWindow({
    show: false,
    webPreferences: {
      sandbox: true,
    },
  });
  // Without a display a window keeps a page of 1 x 1 pixel until its size
  // changes, and only a change before the first load reaches the page.
  window.setSize(1000, 800);
  await window.loadURL(pageUrl);

  let input = "";
  let pending = Promise.resolve();
  process.stdin.setEncoding("utf8");
  // The test process holds the other end: without this the app outlives one
  // that is killed.
  process.stdin.on("end", () => {
    app.exit(0);
  });
  process.stdin.on("data", (chunk) => {
    input += chunk;
    const lines = input.split("\n");
    input = lines.pop() ?? "";
    for (const line of lines) {
      if (line === "") continue;
      pending = pending.then(async () => {
        const command = JSON.parse(line);
        if (command.quit === true) {
          app.quit();
          return;
        }
        if (
          typeof command.id !== "string" ||
          typeof command.zoom !== "number"
        ) {
          throw new Error(`Invalid zoom command: ${line}`);
        }
        window.webContents.setZoomFactor(command.zoom);
        await window.webContents.executeJavaScript(
          "new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))",
        );
        process.stdout.write(
          `${JSON.stringify({
            id: command.id,
            zoom: window.webContents.getZoomFactor(),
          })}\n`,
        );
      });
    }
  });
})().catch((error) => {
  console.error(error);
  app.exit(1);
});
