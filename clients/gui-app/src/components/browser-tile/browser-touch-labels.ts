import type { ScreencastTouchMenuAction } from "@/lib/browser-view/sessions/screencast-controller";
import { getMobileAppPlatform } from "@/lib/mobile-app";

export type TouchUiPlatform = "ios" | "android";

/** The actions a menu or bar offers by name; Back clears a selection unseen. */
export type ShownTouchAction = Exclude<
  ScreencastTouchMenuAction,
  "clearSelection"
>;

/**
 * The phone's own look: the tile follows the platform it runs on, and the
 * page's engine (Blink, so Android) where there is none.
 */
export function touchUiPlatform(): TouchUiPlatform {
  return getMobileAppPlatform() === "ios" ? "ios" : "android";
}

/** Each platform's own words for its selection bar and long-press menus. */
export const TOUCH_ACTION_LABELS: Record<
  TouchUiPlatform,
  Record<ShownTouchAction, string>
> = {
  android: {
    cut: "Cut",
    copy: "Copy",
    paste: "Paste",
    selectAll: "Select all",
    openInNewTab: "Open in new tab",
    copyLinkAddress: "Copy link address",
    copyLinkText: "Copy link text",
    openImageInNewTab: "Open image in new tab",
    copyImageAddress: "Copy image address",
    openLink: "Open",
  },
  ios: {
    cut: "Cut",
    copy: "Copy",
    paste: "Paste",
    selectAll: "Select All",
    openInNewTab: "Open in New Tab",
    copyLinkAddress: "Copy link",
    copyLinkText: "Copy Link Text",
    openImageInNewTab: "Open in New Tab",
    copyImageAddress: "Copy Image Address",
    openLink: "Open",
  },
};
