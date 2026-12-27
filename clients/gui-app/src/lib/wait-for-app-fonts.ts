/**
 * Longest the first render waits for the app's font. The files are bundled with
 * the app, so this is reached only when one is broken or missing.
 */
export const APP_FONT_WAIT_LIMIT_MS = 1000;

/**
 * One character from each `@font-face` range of the app's font: Latin and Latin
 * Extended. Each is loaded on its own, so one file that fails does not end the
 * wait while the other is still on its way.
 */
const APP_FONT_SAMPLES: readonly string[] = ["A", "\u0141"];

/**
 * Resolves once every file of the app's font has loaded or failed, or after
 * `limitMs`. A chat drawn before its font arrives wraps in the fallback font,
 * and its newest reply moves when the font lands. Never rejects: a missing font
 * must not keep the app from opening.
 */
export function waitForAppFonts(
  fonts: Pick<FontFaceSet, "load">,
  limitMs: number,
): Promise<void> {
  return new Promise((resolve) => {
    const limit = setTimeout(resolve, limitMs);
    // Loaded from a callback, so a load that throws at once settles too.
    const loads = APP_FONT_SAMPLES.map((sample) =>
      Promise.resolve().then(() =>
        fonts.load('1em "Figtree Variable"', sample),
      ),
    );
    void Promise.allSettled(loads).then(() => {
      clearTimeout(limit);
      resolve();
    });
  });
}
