import { scrubSupportText } from "@traycer/protocol/utils/text/support-scrub";

const lineLimit = 500;
const uuid = /[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}/i;
// Up to a space: an address may hold brackets and quotes after its `?`.
const address =
  /\b(?!file:)([a-z][a-z0-9+.-]*:\/\/|www\.)(?:[^\s/@"<>]*@)?([^\s/?#"<>]*)([^\s?#"<>]*)[^\s"<>]*/gi;
const ownHost = /(?:^|[.-])traycer(?:[.-]|$)/i;
const route = /^(?:[a-z]+(?:[._-][a-z]+)*|v\d+|)$/;
const query = /[?&][\w.%[\]-]+=\S*/g;
const password =
  /\b(pass(?:word|code|phrase)|pwd|pin|otp)\b\W{0,3}(?:is\W{1,2})?\S+/gi;
// An email address, or an account on a computer.
const account =
  /(?<![^\s"'`<>()[\]{},;=])[^\s@"'`<>()[\]{},;=]+(?:@|%40)[^\s@"'`<>()[\]{},;]+/gi;
const computer = /\b[\w-]+\.(?:home|internal|lan|local)\b/gi;
const branch = /\b(branch|worktree) (?!not\b|is\b|was\b|has\b)[\w./@%+-]+/gi;
const phone = /\+\d[\d ().-]{6,}\d|\b\d{3}[ .-]\d{3}[ .-]\d{4}\b/g;
const network =
  /\b\d{1,3}(?:\.\d{1,3}){3}\b|\b[0-9a-f]{1,4}:(?:[0-9a-f]{0,4}:){2,}[0-9a-f]{0,4}/gi;
// A UUID, a long number, or any other long run that mixes letters and digits,
// as keys do.
const id = new RegExp(
  String.raw`\b${uuid.source}\b|\b\d{12,}\b|\b(?=[\w-]*\d)(?=[\w-]*[a-z])[\w-]{20,}\b`,
  "gi",
);
const signInCode =
  /\b[A-Z0-9]{4}-[A-Z0-9]{4}\b|\b(?=[a-z-]*\d)[a-z0-9]{4}-[a-z0-9]{4}\b|\b(?=[A-Z]*\d)(?=\d*[A-Z])[A-Z0-9]{8}\b/g;
// In pairs from the left. An apostrophe inside a word closes nothing. A quote
// that is never closed runs to the end, or to the places in the code.
const quoted =
  /"(?:\\.|[^"\\])*"|[“„][^“”]*[“”]|«[^»]*»|「[^」]*」|`[^`]*`|(?<!\w)['‘](?:[^'’]|(?<=\w)['’](?=\w))*['’](?!\w)|(?:["“„«「`]|(?<!\w)['‘]).*?(?= @ \S+ \d+:\d+|$)/g;
/** A name from the code, such as `foo`, "not_found" or `TypeError`. */
const codeWord = /^(?:[a-z_$][A-Za-z_$.-]{0,31}|(?:[A-Z][a-z]+){2,5})$/;
/** What the engine puts before a name from the code, whatever its case. */
const namesCode = /(?:property|reading|setting|variable) $/;
// A branch, a worktree or a file under one. Addresses are matched to be kept.
const slashed = /\b[a-z][a-z0-9+.-]*:\/\/\S+|[\w@.%+-]+(?:\/[\w@.%+-]+)+/gi;
const harmless =
  /:\/\/|^(?:application|audio|image|multipart|text|video)\/|^\d+\/\d+$/;

const numbers = new Map<string, number>();

/** The same id reads the same through one run, so lines can be matched up. */
function numbered(found: string): string {
  const key = found.toLowerCase();
  const number = numbers.get(key) ?? numbers.size + 1;
  if (numbers.size < 1000) numbers.set(key, number);
  return `<id-${number}>`;
}

/** The server, and on ours the route. A part that is not a plain word is a name. */
function reduceAddress(
  _found: string,
  scheme: string,
  host: string,
  path: string,
): string {
  // An unescaped slash in a password puts the rest of it in the path.
  if (path.includes("@")) return `${scheme}_`;
  if (!ownHost.test(host)) return `${scheme}${host}`;
  const parts = path
    .split("/")
    .map((part) => (route.test(part) || uuid.test(part) ? part : "_"));
  return `${scheme}${host}${parts.join("/")}`;
}

/**
 * One line that names no one and unlocks nothing: without credentials, sign-in
 * codes, email addresses, phone numbers, ids, file paths, branches, what
 * follows `?` in an address, or words in quotes. A plain lowercase name with
 * nothing around it to mark it stays.
 */
export function scrubLine(text: string): string {
  const flat = text.replace(/\\\//g, "/").replace(/\s+/g, " ").trim();
  const read =
    flat.length > 4 * lineLimit
      ? flat.slice(0, 4 * lineLimit).replace(/\S*$/, "")
      : flat;
  const clean = scrubSupportText(read.replace(address, reduceAddress))
    .replace(query, "?_")
    .replace(password, "$1 <removed>")
    .replace(account, "<email>")
    .replace(id, numbered)
    .replace(phone, "<phone>")
    .replace(network, "<ip>")
    .replace(computer, "<computer>")
    .replace(signInCode, "<code>")
    .replace(branch, "$1 <name>")
    .replace(quoted, (found, at: number, line: string) =>
      codeWord.test(found.slice(1, -1)) || namesCode.test(line.slice(0, at))
        ? found
        : "“…”",
    )
    .replace(slashed, (found) => (harmless.test(found) ? found : "<name>"));
  return clean.length > lineLimit ? `${clean.slice(0, lineLimit)}…` : clean;
}
