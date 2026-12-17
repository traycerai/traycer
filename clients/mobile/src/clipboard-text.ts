/**
 * Reads the clipboard's text natively for gui-app's Paste on a remote browser
 * field. Android's WebView refuses every page clipboard read, so
 * `navigator.clipboard.readText()` always rejects there.
 *
 * Only the Android app project carries the plugin:
 * `android/app/src/main/java/com/traycer/app/ClipboardTextPlugin.java`.
 * Where it is absent, nothing is installed and gui-app reads through
 * `navigator.clipboard`: on iOS WebKit asks the person with its own Paste
 * callout, and an Android shell built before the plugin (a development shell
 * loading a newer bundle) fails the read as it always has, with Paste's
 * "Could not read the clipboard." toast.
 */
import { registerPlugin } from "@capacitor/core";
import { setNativeClipboardTextRead } from "@traycer-clients/gui-app";

/** The native plugin's surface. Tests fake this boundary. */
export interface ClipboardTextPluginSlice {
  read(): Promise<{ readonly text: string }>;
}

export const ClipboardText =
  registerPlugin<ClipboardTextPluginSlice>("ClipboardText");

export function installNativeClipboardTextRead(
  plugin: ClipboardTextPluginSlice | null,
): void {
  if (plugin === null) return;
  setNativeClipboardTextRead(async () => (await plugin.read()).text);
}
