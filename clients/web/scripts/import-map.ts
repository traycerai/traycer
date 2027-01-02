/** What loads the app, as Vite writes it into the page's head. */
const LOADS_APP =
  /[ \t]*(?:<script type="(?:importmap|module)"[^>]*>[^<]*<\/script>|<link rel="modulepreload"[^>]*>)\n?/g;

/**
 * Moves the import map, and what loads the app after it, behind the loading
 * screen: the map is most of the page's size, and a browser draws what has
 * arrived before it.
 */
export function loadingScreenFirst(page: string): string {
  const moved = page.match(LOADS_APP) ?? [];
  return page
    .replace(LOADS_APP, "")
    .replace("</body>", () => `${moved.join("")}</body>`);
}

/**
 * The text of the one import map in a built page, exactly as the browser
 * hashes it for the page rules. A page with none, or with two, stops the build:
 * the browser would refuse the map and no file of the app would load.
 */
export function importMapOf(page: string): string {
  const maps = Array.from(
    page.matchAll(/<script type="importmap"[^>]*>([^<]*)<\/script>/g),
  );
  if (maps.length !== 1) {
    throw new Error(`The built page has ${maps.length} import maps, not 1`);
  }
  return maps[0][1];
}
