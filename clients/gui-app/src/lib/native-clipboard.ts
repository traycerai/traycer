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

/**
 * Puts text that is still on its way on the clipboard. Call it synchronously
 * from the press: WebKit spends the press's user activation at the first
 * `await`, so the write starts now, with the text as a promise-valued
 * `ClipboardItem` that fills in when it arrives. Where that write is missing
 * or refused, the text is written once it arrives.
 */
export async function writeClipboardTextWhenReady(
  text: Promise<string>,
): Promise<void> {
  const started = startPromisedTextWrite(text);
  if (started !== null) {
    try {
      await started;
      return;
    } catch {
      // Refused (no activation, an engine without promised items): the
      // plain write below is the other path.
    }
  }
  await navigator.clipboard.writeText(await text);
}

function startPromisedTextWrite(text: Promise<string>): Promise<void> | null {
  if (typeof ClipboardItem !== "function") return null;
  const blob = text.then((value) => new Blob([value], { type: "text/plain" }));
  // Its failure is the caller's, through the fallback's own read of `text`.
  blob.catch(() => undefined);
  try {
    return navigator.clipboard.write([
      new ClipboardItem({ "text/plain": blob }),
    ]);
  } catch {
    return null;
  }
}
