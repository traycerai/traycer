/**
 * A one-colour PNG of 3000 by 2000 pixels in about a kilobyte: small to carry
 * in a sample chat, and as large as a photo once the phone decodes it.
 */
export function largePicture(red: number, green: number, blue: number): string {
  const bytes = [
    ...[137, 80, 78, 71, 13, 10, 26, 10],
    ...part("IHDR", [...word(3000), ...word(2000), 1, 3, 0, 0, 0]),
    ...part("PLTE", [red, green, blue, 255, 255, 255]),
    ...part("IDAT", blank),
    ...part("IEND", []),
  ];
  return btoa(String.fromCharCode(...bytes));
}

/** Every pixel is the palette's first colour, compressed. */
const blank = Array.from(
  atob(`eNrtwQENAAAAwqD3T20ON6${"A".repeat(971)}ODXAHolAAE=`),
  (letter) => letter.charCodeAt(0),
);

function word(value: number): number[] {
  return [24, 16, 8, 0].map((shift) => (value >>> shift) & 255);
}

function part(name: string, data: readonly number[]): number[] {
  const body = [...Array.from(name, (letter) => letter.charCodeAt(0)), ...data];
  return [...word(data.length), ...body, ...word(checksum(body))];
}

function checksum(bytes: readonly number[]): number {
  let sum = 0xffffffff;
  for (const byte of bytes) {
    sum ^= byte;
    for (let bit = 0; bit < 8; bit++)
      sum = (sum >>> 1) ^ (sum & 1 ? 0xedb88320 : 0);
  }
  return (sum ^ 0xffffffff) >>> 0;
}
