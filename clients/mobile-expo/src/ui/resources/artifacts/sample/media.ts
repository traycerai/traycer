import { zlibSync } from "fflate";
import { crcAfter } from "../zip";

const encoder = new TextEncoder();

export interface PdfPage {
  readonly title: string;
  readonly lines: readonly string[];
}

const plain = (text: string): string => text.replace(/[\\()]/g, "\\$&");

/** A PDF of text pages whose outline names each of them. */
export function pdfFile(pages: readonly PdfPage[]): Uint8Array {
  const objects: string[] = [];
  const add = (body: string): number => objects.push(body);
  const count = pages.length;
  // The catalog, the page tree, the font and the outline, then for each page
  // itself, its text and its entry in the outline.
  const page = (index: number): number => 5 + index * 3;
  add(
    "<< /Type /Catalog /Pages 2 0 R /Outlines 4 0 R /PageMode /UseOutlines >>",
  );
  add(
    `<< /Type /Pages /Count ${count} /Kids [${pages.map((_, index) => `${page(index)} 0 R`).join(" ")}] >>`,
  );
  add("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>");
  add(
    `<< /Type /Outlines /First ${page(0) + 2} 0 R /Last ${page(count - 1) + 2} 0 R /Count ${count} >>`,
  );
  pages.forEach(({ title, lines }, index) => {
    const text = [
      `BT /F1 22 Tf 56 770 Td (${plain(title)}) Tj ET`,
      ...lines.map(
        (line, row) =>
          `BT /F1 12 Tf 56 ${730 - row * 20} Td (${plain(line)}) Tj ET`,
      ),
      `BT /F1 10 Tf 280 40 Td (${index + 1} of ${count}) Tj ET`,
    ].join("\n");
    add(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 3 0 R >> >> /Contents ${page(index) + 1} 0 R >>`,
    );
    add(`<< /Length ${text.length} >>\nstream\n${text}\nendstream`);
    add(
      [
        `<< /Title (${plain(title)}) /Parent 4 0 R /Dest [${page(index)} 0 R /XYZ 0 842 0]`,
        index > 0 ? ` /Prev ${page(index - 1) + 2} 0 R` : "",
        index < count - 1 ? ` /Next ${page(index + 1) + 2} 0 R` : "",
        " >>",
      ].join(""),
    );
  });
  let file = "%PDF-1.4\n";
  const places = objects.map((body, index) => {
    const at = file.length;
    file += `${index + 1} 0 obj\n${body}\nendobj\n`;
    return `${String(at).padStart(10, "0")} 00000 n \n`;
  });
  const table = file.length;
  file += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${places.join("")}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${table}\n%%EOF\n`;
  return encoder.encode(file);
}

export type Box = readonly [
  left: number,
  top: number,
  width: number,
  height: number,
  color: number,
];

/** A PNG of filled boxes, each over the ones before it. */
export function pictureFile(
  width: number,
  height: number,
  boxes: readonly Box[],
): Uint8Array {
  const row = 1 + width * 3;
  const raw = new Uint8Array(row * height);
  for (const [left, top, wide, high, color] of boxes)
    for (let y = top; y < Math.min(height, top + high); y += 1)
      for (let x = left; x < Math.min(width, left + wide); x += 1) {
        const at = y * row + 1 + x * 3;
        raw[at] = color >>> 16;
        raw[at + 1] = color >>> 8;
        raw[at + 2] = color;
      }
  const header = new Uint8Array(13);
  const view = new DataView(header.buffer);
  view.setUint32(0, width);
  view.setUint32(4, height);
  header.set([8, 2], 8);
  const parts = [
    Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("IDAT", zlibSync(raw)),
    chunk("IEND", new Uint8Array()),
  ];
  const file = new Uint8Array(
    parts.reduce((sum, part) => sum + part.length, 0),
  );
  let at = 0;
  for (const part of parts) {
    file.set(part, at);
    at += part.length;
  }
  return file;
}

function chunk(name: string, data: Uint8Array): Uint8Array {
  const bytes = new Uint8Array(12 + data.length);
  const view = new DataView(bytes.buffer);
  view.setUint32(0, data.length);
  bytes.set(encoder.encode(name), 4);
  bytes.set(data, 8);
  const crc = crcAfter(0xffffffff, bytes.subarray(4, 8 + data.length));
  view.setUint32(8 + data.length, (crc ^ 0xffffffff) >>> 0);
  return bytes;
}

/** Notes of half a second each, as a mono WAV. */
export function soundFile(notes: readonly number[]): Uint8Array {
  const rate = 8000;
  const length = rate / 2;
  const file = new Uint8Array(44 + notes.length * length);
  const view = new DataView(file.buffer);
  file.set(encoder.encode("RIFF"), 0);
  view.setUint32(4, file.length - 8, true);
  file.set(encoder.encode("WAVEfmt "), 8);
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, rate, true);
  view.setUint32(28, rate, true);
  view.setUint16(32, 1, true);
  view.setUint16(34, 8, true);
  file.set(encoder.encode("data"), 36);
  view.setUint32(40, notes.length * length, true);
  notes.forEach((pitch, index) => {
    for (let step = 0; step < length; step += 1)
      file[44 + index * length + step] =
        128 +
        60 *
          (1 - step / length) *
          Math.sin((2 * Math.PI * pitch * step) / rate);
  });
  return file;
}
