import { nativeImage, nativeTheme, type NativeImage } from "electron";
import type { NotificationSenderMark } from "@traycer-clients/shared/notifications/feed-delivery";
import { log } from "../app/logger";
import { resolveDesktopConfig } from "../config/desktop-config";
import { decodePng, encodePng, type RgbaRaster } from "./png-rgba";
import {
  NOTIFICATION_PICTURE_SIZE,
  senderMarkRaster,
  withCornerBadge,
} from "./sender-mark-raster";

/** The app icon's side on a Linux picture's corner, in pixels. */
const BADGE_SIZE = 44;
const MAX_CACHED_PICTURES = 64;
const pictures = new Map<string, NativeImage>();
let linuxBadge: RgbaRaster | null | undefined;

/**
 * The app icon at badge size, read once. Linux notification servers show a
 * notification's picture without the app's icon beside it, so the picture
 * carries it; Windows puts the icon in the toast's header and macOS beside
 * the banner, so theirs do not.
 */
function cornerBadge(): RgbaRaster | null {
  if (process.platform !== "linux") return null;
  if (linuxBadge !== undefined) return linuxBadge;
  linuxBadge = null;
  try {
    const icon = nativeImage.createFromPath(resolveDesktopConfig().iconPath);
    if (!icon.isEmpty()) {
      linuxBadge = decodePng(
        icon
          .resize({ width: BADGE_SIZE, height: BADGE_SIZE, quality: "best" })
          .toPNG(),
      );
    }
  } catch (error) {
    // The picture still shows, without the icon on its corner.
    log.warn("[notifications] could not read the app icon for pictures", {
      error: error instanceof Error ? error.message : String(error),
    });
  }
  return linuxBadge;
}

/**
 * The picture a system notification about a chat with `mark` shows, or
 * `null` when it cannot be drawn: the notification then shows none, as it
 * did before pictures.
 */
export function notificationPicture(
  mark: NotificationSenderMark,
): NativeImage | null {
  const ink = nativeTheme.shouldUseDarkColors ? "#ffffff" : "#000000";
  const key = JSON.stringify([mark, ink]);
  const cached = pictures.get(key);
  if (cached !== undefined) return cached;
  try {
    const raster = senderMarkRaster(mark, ink);
    const badge = cornerBadge();
    const image = nativeImage.createFromBuffer(
      encodePng(badge === null ? raster : withCornerBadge(raster, badge)),
      { width: NOTIFICATION_PICTURE_SIZE, height: NOTIFICATION_PICTURE_SIZE },
    );
    // An empty image would reach macOS as an attachment with no file.
    if (image.isEmpty()) return null;
    pictures.set(key, image);
    while (pictures.size > MAX_CACHED_PICTURES) {
      const oldest = pictures.keys().next();
      if (oldest.done) break;
      pictures.delete(oldest.value);
    }
    return image;
  } catch (error) {
    log.warn("[notifications] could not draw the sender picture", {
      kind: mark.kind,
      error: error instanceof Error ? error.message : String(error),
    });
    return null;
  }
}
