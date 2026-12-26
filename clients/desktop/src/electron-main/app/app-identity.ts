import { readFile } from "node:fs/promises";
import { loggableError } from "@traycer-clients/shared/platform/desktop-state-fault";
import { app, nativeImage } from "electron";
import type { DesktopConfig } from "../config/desktop-config";
import { configureNativeAboutPanel } from "./about";
import { log } from "./logger";

export async function configureAppIdentity(
  config: Pick<DesktopConfig, "iconPath" | "dockIconPath">,
): Promise<void> {
  configureNativeAboutPanel(app.getName(), config.iconPath);
  if (process.platform !== "darwin") {
    return;
  }
  let buffer: Buffer;
  try {
    buffer = await readFile(config.dockIconPath);
  } catch (err) {
    log.warn("[desktop] app icon missing or unreadable", {
      error: loggableError(err),
    });
    return;
  }
  const image = nativeImage.createFromBuffer(buffer);
  if (image.isEmpty()) {
    log.warn("[desktop] app icon decoded empty");
    return;
  }
  app.dock?.setIcon(image);
  log.debug("[desktop] configured app identity", {
    appName: app.getName(),
  });
}
