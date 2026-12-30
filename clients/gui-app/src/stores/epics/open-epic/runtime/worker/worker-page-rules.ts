/**
 * The website's page rules allow no `'unsafe-eval'`, so zod's probe for it is
 * refused and reported. Jitless mode skips the probe; each schema reads the
 * setting as it is built, so this is the worker entry's first import. Only the
 * website's build sets the constant: the installed phone app, with no such rule,
 * keeps zod's compiled parsers.
 */
import { config } from "zod";

declare const __TRAYCER_JITLESS_ZOD__: boolean | undefined;

if (typeof __TRAYCER_JITLESS_ZOD__ !== "undefined") {
  config({ jitless: true });
}
