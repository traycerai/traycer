/**
 * A picture file as heavy as a photo: a PNG of one pixel, which still decodes
 * with this many zeros after its end.
 */
export function photo(zeros: number): Buffer {
  return Buffer.concat([
    Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
      "base64",
    ),
    Buffer.alloc(zeros),
  ]);
}
