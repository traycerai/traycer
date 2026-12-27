/**
 * Longest the first render waits for the app's font. The files are bundled with
 * the app, so this is reached only when one is broken or missing.
 */
export const APP_FONT_WAIT_LIMIT_MS = 1000;

/**
 * One character from each `@font-face` range of the app's font: Latin and Latin
 * Extended. A load without a sample asks for the Latin file alone.
 */
const APP_FONT_SAMPLE = "A\u0141";

/**
 * Resolves once the app's font is ready, or after `limitMs`. A chat drawn
 * before its font arrives wraps in the fallback font, and its newest reply
 * moves when the font lands. Never rejects: a missing font must not keep the
 * app from opening.
 */
export function waitForAppFonts(
  fonts: Pick<FontFaceSet, "load">,
  limitMs: number,
): Promise<void> {
  return new Promise((resolve) => {
    const limit = setTimeout(resolve, limitMs);
    const done = (): void => {
      clearTimeout(limit);
      resolve();
    };
    // Called from a callback, so a load that throws at once ends the wait too.
    void Promise.resolve()
      .then(() => fonts.load('1em "Figtree Variable"', APP_FONT_SAMPLE))
      .then(done, done);
  });
}
