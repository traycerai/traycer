/** Turns what failed into one short line: what it is, then where. */

const framesKept = 6;
// "    at name (address at …/main.jsbundle:1:234)"; the name can be missing.
const frame = /^\s+at\s+(?:(.+?)\s+\()?.*:(\d+:\d+)\)?$/;
// Fields that can hold what a person wrote or what they are called.
const personal =
  /address|avatar|body|branch|content|cwd|^device$|email|handle|^host$|label|login$|message$|name$|path|phone|prompt|query|repo|search|stack|text|title|user$|value/i;

function isObject(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null;
}

/** A message with the stack under it, as `console.error` is often given. */
export function describeText(text: string): string {
  const said: string[] = [];
  const frames: string[] = [];
  for (const line of text.split("\n")) {
    if (!/^\s+at\s/.test(line)) {
      said.push(line.trim());
      continue;
    }
    const found = frame.exec(line);
    if (found !== null && frames.length < framesKept) {
      frames.push(`${found[1] ?? "?"} ${found[2]}`);
    }
  }
  const message = said.filter((line) => line !== "").join(" ");
  return frames.length === 0 ? message : `${message} @ ${frames.join(" < ")}`;
}

/** A schema's complaint lists what it was given, so only the places are kept. */
function schemaIssues(error: Error): string | null {
  const issues: unknown = Reflect.get(error, "issues");
  if (!Array.isArray(issues)) return null;
  return issues
    .slice(0, 4)
    .map((issue: unknown) =>
      isObject(issue)
        ? `${String(issue.code)} at ${Array.isArray(issue.path) ? issue.path.join(".") : "?"}`
        : "?",
    )
    .join(", ");
}

export function describeError(error: unknown): string {
  if (!(error instanceof Error)) {
    return typeof error === "string" ? describeText(error) : typeof error;
  }
  const code: unknown = Reflect.get(error, "code");
  const label =
    typeof code === "string" || typeof code === "number"
      ? `${error.name} ${code}`
      : error.name;
  const said = `${label}: ${schemaIssues(error) ?? error.message}`;
  const frames = (error.stack ?? "")
    .split("\n")
    .filter((line) => /^\s+at\s/.test(line));
  const because =
    error.cause instanceof Error
      ? ` (because ${error.cause.name}: ${schemaIssues(error.cause) ?? error.cause.message})`
      : "";
  return describeText([`${said}${because}`, ...frames].join("\n"));
}

function fieldsOf(value: unknown, name: string): string[] {
  if (isObject(value) && !Array.isArray(value)) {
    if (
      typeof value.name === "string" &&
      /Error$|Exception$/.test(value.name) &&
      typeof value.message === "string"
    ) {
      return [`${name}=${value.name}: ${value.message}`];
    }
    return Object.entries(value).flatMap(([key, entry]) =>
      personal.test(key) ? [] : fieldsOf(entry, key),
    );
  }
  if (value === null || typeof value === "object") return [];
  return [`${name}=${String(value)}`];
}

/** A line the shared logger wrote: its message, and its fields by name. */
export function describeLogged(
  json: string,
): { readonly level: string; readonly text: string } | null {
  let line: unknown;
  try {
    line = JSON.parse(json);
  } catch {
    return null;
  }
  if (!isObject(line)) return null;
  const { level, message, fields } = line;
  if (typeof level !== "string" || typeof message !== "string") return null;
  return { level, text: [message, ...fieldsOf(fields, "")].join(" ") };
}
