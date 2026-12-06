import { getTraycerStreamingHighlighter } from "@/markdown/traycer-streaming-highlighter";

/** Resolves once the shared streaming highlighter has a ready core and active
 * theme, so `highlight()` returns output synchronously. */
export async function waitForHighlighterReady(): Promise<void> {
  const hl = getTraycerStreamingHighlighter();
  await new Promise<void>((resolve, reject) => {
    const timeout = window.setTimeout(() => {
      unsub();
      reject(new Error("streaming highlighter readiness timed out"));
    }, 10_000);
    const unsub = hl.subscribe(() => {
      const sample = hl.highlight("const x = 1;", "ts");
      if (sample !== null) {
        window.clearTimeout(timeout);
        unsub();
        resolve();
      }
    });
    // Synchronous path if already ready.
    if (hl.highlight("const x = 1;", "ts") !== null) {
      window.clearTimeout(timeout);
      unsub();
      resolve();
    }
  });
}
