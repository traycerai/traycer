/** The most image tiles a shelf draws; more end in a "+N" tile in the last place. */
const MOST_TILES = 6;

/** How many of `count` images a shelf draws as tiles of their own. */
export function shownImageTiles(count: number): number {
  return count > MOST_TILES ? MOST_TILES - 1 : count;
}
