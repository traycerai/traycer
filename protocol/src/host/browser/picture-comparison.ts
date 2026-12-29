/** Normalized crop of the content, excluding the letterbox. Both ends use
 * the viewer's CSS height, including when the two pictures differ in DPR. */
export function browserTouchStrip(
  y: number,
  displayHeight: number,
): {
  top: number;
  height: number;
  rows: number;
} {
  const height = Math.min(1, 200 / displayHeight);
  const top = Math.max(0, Math.min(1 - height, y - height / 2));
  return {
    top,
    height,
    rows: Math.max(1, Math.min(200, Math.round(displayHeight))),
  };
}

export function matchesMiniature(
  sample: Uint8Array,
  current: Uint8Array,
): boolean {
  if (sample.length !== 50 * 86 * 4 || current.length !== sample.length)
    return false;
  let delta = 0;
  for (let i = 0; i < sample.length; i += 4) {
    if (sample[i + 3] !== 255 || current[i + 3] !== 255) return false;
    delta += Math.abs(sample[i] - current[i]);
  }
  return delta <= 16 * 50 * 86;
}

// Both comparison functions also run in the isolated capture helper. Keep
// them self-contained so the frame data never crosses back into the host.
export function matchesTouchStrip(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== 400 * 200 * 4 || b.length !== a.length) return false;
  let total = 0;
  let darkest = 765;
  let lightest = 0;
  // Compare the mean color of each two-by-two patch. The same text
  // rasterized at different densities can put the edge of a stroke on
  // either side of a sample. Keep the local four-by-four error bound.
  const block = new Uint16Array(100);
  let count = 0;
  for (let y = 0; y < 200; y += 2) {
    if (y % 4 === 0) block.fill(0);
    for (let x = 0; x < 400; x += 2) {
      let red = 0,
        green = 0,
        blue = 0,
        pixels = 0;
      for (let dy = 0; dy < 2; dy++) {
        for (let dx = 0; dx < 2; dx++) {
          const i = 4 * (400 * (y + dy) + x + dx);
          if (a[i + 3] === 0 && b[i + 3] === 0) continue;
          if (a[i + 3] !== 255 || b[i + 3] !== 255) return false;
          red += a[i] - b[i];
          green += a[i + 1] - b[i + 1];
          blue += a[i + 2] - b[i + 2];
          const light = a[i] + a[i + 1] + a[i + 2];
          darkest = Math.min(darkest, light);
          lightest = Math.max(lightest, light);
          pixels++;
        }
      }
      const d = Math.max(Math.abs(red), Math.abs(green), Math.abs(blue));
      const index = Math.floor(x / 4);
      block[index] += d;
      if (block[index] > 80 * 16) return false;
      total += d;
      count += pixels;
    }
  }
  return lightest - darkest >= 24 * 3 && total <= count * 20;
}
