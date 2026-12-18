/**
 * The native shell's way to read the clipboard's text, installed by the
 * Capacitor entry point before the first render - the same setter pattern as
 * `setNativeCompositionEnd`. Browser-safe: nothing here imports Capacitor.
 * Only the Android shell installs one, because Android's WebView refuses every
 * page clipboard read; iOS, desktop and the web read through
 * `navigator.clipboard`, which there asks the person or the permission it
 * needs.
 */
let readNative: (() => Promise<string>) | null = null;

/** Fed exclusively by the native shell. */
export function setNativeClipboardTextRead(read: () => Promise<string>): void {
  readNative = read;
}

export function readClipboardText(): Promise<string> {
  return readNative === null ? navigator.clipboard.readText() : readNative();
}
