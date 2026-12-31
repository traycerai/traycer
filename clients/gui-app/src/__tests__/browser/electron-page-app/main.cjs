const { createHash } = require("node:crypto");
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
        const capture = Array.isArray(command.regions);
        if (
          typeof command.id !== "string" ||
          (!capture && typeof command.zoom !== "number")
        ) {
          throw new Error(`Invalid Electron command: ${line}`);
        }
        const contents = window.webContents;
        if (capture) contents.invalidate();
        else contents.setZoomFactor(command.zoom);
        await contents.executeJavaScript(
          "new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))",
        );
        const zoom = contents.getZoomFactor();
        if (capture) {
          const frame = await contents.capturePage(undefined, {
            stayHidden: true,
          });
          // NativeImage crops in device-independent pixels, before page zoom.
          const hashes = command.regions.map(({ x, y, width, height }) => {
            const crop = frame.crop({
              x: Math.round(x * zoom),
              y: Math.round(y * zoom),
              width: Math.round(width * zoom),
              height: Math.round(height * zoom),
            });
            if (crop.isEmpty()) throw new Error("Empty Electron capture");
            return createHash("sha256").update(crop.toBitmap()).digest("hex");
          });
          process.stdout.write(
            `${JSON.stringify({ id: command.id, hashes })}\n`,
          );
          return;
        }
        process.stdout.write(
          `${JSON.stringify({
            id: command.id,
            zoom,
          })}\n`,
        );
      });
    }
  });
})().catch((error) => {
  console.error(error);
  app.exit(1);
});
