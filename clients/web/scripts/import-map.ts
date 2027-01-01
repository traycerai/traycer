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
