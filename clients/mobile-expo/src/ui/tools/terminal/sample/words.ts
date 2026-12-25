import { ESC } from "./screen";

const styled = (code: string) => (text: string) =>
  `${ESC}[${code}m${text}${ESC}[0m`;
export const bold = styled("1");
export const dim = styled("2");
export const inverse = styled("7");
export const red = styled("31");
export const green = styled("32");
export const yellow = styled("33");
export const blue = styled("34");
export const cyan = styled("36");

const folders = ["cart", "checkout", "search", "account", "shared"];
const files = [
  "index.ts",
  "total.ts",
  "Address.tsx",
  "store.ts",
  "Summary.tsx",
];

/** One line of a build log. Every 40th warns, and every 250th fails. */
export function buildLine(index: number): string {
  const file = `src/${folders[index % 5]}/${files[(index * 3) % 5]}`;
  const took = dim(`${3 + ((index * 7) % 48)} ms`);
  const place = dim(String(index + 1).padStart(5));
  if (index % 250 === 249)
    return `${place} ${red("error")} ${file}:${index % 90}:7 Expected a number.`;
  if (index % 40 === 39)
    return `${place} ${yellow("warn")}  ${file} has no tests.`;
  return `${place} ${green("ok")}    ${file} ${took}`;
}

const routes = ["/checkout", "/cart", "/api/address", "/search?q=lamp", "/"];

/** One line of a web server's log, `at` when its request came. */
export function requestLine(index: number, at: number): string {
  const time = new Date(at).toTimeString().slice(0, 8);
  const failed = index % 17 === 16;
  return `${dim(time)} ${bold("GET")} ${routes[index % 5]} ${
    failed ? red("500") : green("200")
  } ${dim(`${4 + ((index * 13) % 80)} ms`)}`;
}

/** Every kind of colour and style a terminal draws. */
export function palette(): string {
  const cell = (code: string) => `${ESC}[${code}m  ${ESC}[0m`;
  const row = (codes: readonly string[]) => codes.map(cell).join("");
  const upTo = (count: number) => Array.from({ length: count }, (_, n) => n);
  return [
    row(upTo(8).map((n) => String(40 + n))),
    row(upTo(8).map((n) => String(100 + n))),
    ...upTo(12).map((line) =>
      row(upTo(18).map((n) => `48;5;${16 + line * 18 + n}`)),
    ),
    row(upTo(18).map((n) => `48;2;${n * 15};${120 - n * 5};${255 - n * 14}`)),
    [
      bold("bold"),
      dim("dim"),
      styled("3")("italic"),
      styled("4")("underlined"),
      inverse("inverse"),
      styled("9")("struck"),
    ].join(" "),
    "Wide: 日本語 한국어 🎉👩‍💻",
  ].join("\r\n");
}
