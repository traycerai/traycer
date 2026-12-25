import { zlibSync } from "fflate";
import { expect, it } from "vitest";
import { decodePng, encodeEnlargedPng } from "../app/png";

function pixels(width: number, colors: readonly (readonly number[])[]) {
  return {
    width,
    height: colors.length / width,
    data: Uint8ClampedArray.from(colors.flatMap((color) => [...color, 255])),
    colorSpace: "srgb" as const,
  };
}

const noPause = () => Promise.resolve();

/** Replaces the picture data of a PNG this module wrote with filtered rows. */
function withRows(
  png: Uint8Array,
  rows: readonly (readonly number[])[],
): Uint8Array {
  const body = zlibSync(Uint8Array.from(rows.flat()));
  const head = png.slice(0, 33);
  const file = new Uint8Array(head.length + body.length + 12);
  file.set(head);
  new DataView(file.buffer).setUint32(33, body.length);
  file.set([0x49, 0x44, 0x41, 0x54], 37);
  file.set(body, 41);
  return file;
}

it("draws every pixel as a square block of the same color", async () => {
  const source = pixels(2, [
    [10, 20, 30],
    [200, 150, 100],
    [0, 255, 0],
    [255, 0, 255],
  ]);
  const enlarged = decodePng(await encodeEnlargedPng(source, 3, noPause));
  expect([enlarged.width, enlarged.height]).toEqual([6, 6]);
  const at = (x: number, y: number) =>
    Array.from(enlarged.data.slice((y * 6 + x) * 4, (y * 6 + x) * 4 + 3));
  expect(at(0, 0)).toEqual([10, 20, 30]);
  expect(at(2, 2)).toEqual([10, 20, 30]);
  expect(at(3, 0)).toEqual([200, 150, 100]);
  expect(at(2, 3)).toEqual([0, 255, 0]);
  expect(at(5, 5)).toEqual([255, 0, 255]);
});

it("draws a tall picture in parts, with a pause between them", async () => {
  const colors = Array.from({ length: 60 }, (_, index) => [index, 255, 0]);
  let pauses = 0;
  const enlarged = decodePng(
    await encodeEnlargedPng(pixels(2, colors), 2, async () => {
      pauses += 1;
    }),
  );
  expect(pauses).toBe(3);
  const reds = Array.from({ length: 30 }, (_, y) => enlarged.data[y * 2 * 16]);
  expect(reds).toEqual(Array.from({ length: 30 }, (_, y) => y * 2));
});

it("undoes each of PNG's row filters", async () => {
  const blank = await encodeEnlargedPng(
    pixels(
      2,
      Array.from({ length: 10 }, () => [0, 0, 0]),
    ),
    1,
    noPause,
  );
  const decoded = decodePng(
    withRows(blank, [
      [0, 10, 20, 30, 40, 50, 60],
      [1, 10, 20, 30, 30, 30, 30],
      [2, 1, 1, 1, 2, 2, 2],
      [3, 5, 5, 5, 10, 10, 10],
      [4, 1, 1, 1, 250, 250, 250],
    ]),
  );
  const row = (y: number) =>
    Array.from(decoded.data.slice(y * 8, y * 8 + 8)).filter(
      (_, index) => index % 4 !== 3,
    );
  expect(row(0)).toEqual([10, 20, 30, 40, 50, 60]);
  expect(row(1)).toEqual([10, 20, 30, 40, 50, 60]);
  expect(row(2)).toEqual([11, 21, 31, 42, 52, 62]);
  expect(row(3)).toEqual([10, 15, 20, 36, 43, 51]);
  expect(row(4)).toEqual([11, 16, 21, 30, 37, 45]);
});
