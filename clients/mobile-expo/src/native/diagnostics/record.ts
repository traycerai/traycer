import { File } from "expo-file-system";
import { privateFolder } from "../private-folder";
import { describeError } from "./describe";
import { scrubLine } from "./scrub";

/**
 * What went wrong on this phone, and how signing in and connecting went. It
 * stays on the phone until the person copies or shares it.
 */
export type EntryKind = "launch" | "step" | "warning" | "failure";

export interface Entry {
  readonly at: string;
  readonly kind: EntryKind;
  readonly text: string;
}

const linesKept = 300;
const lineRoom = 2 * linesKept;
const bytesKept = 128 * 1024;
const writeDelay = 1000;

const folder = privateFolder("diagnostics");
const file = new File(folder, "record.txt");

interface Waiting {
  readonly at: number;
  readonly kind: EntryKind;
  readonly text: string;
}

let waiting: Waiting[] = [];
let timer: ReturnType<typeof setTimeout> | null = null;
/** Lines in the file, once it has been read. */
let lines: number | null = null;
const seen = new Map<string, number>();

/** The first three of a kind, then every tenth, hundredth and so on. */
function worthWriting(count: number): boolean {
  return count <= 3 || /^10+$/.test(String(count));
}

function stored(): string[] {
  return file.exists
    ? file
        .textSync()
        .split("\n")
        .filter((line) => line !== "")
    : [];
}

export function flushRecord(): void {
  if (timer !== null) clearTimeout(timer);
  timer = null;
  if (waiting.length === 0) return;
  const added = waiting.map(
    ({ at, kind, text }) =>
      `${new Date(at).toISOString()} ${kind} ${scrubLine(text)}`,
  );
  waiting = [];
  try {
    folder.create({ intermediates: true, idempotent: true });
    lines ??= stored().length;
    if (lines + added.length > lineRoom || file.size > bytesKept) {
      const kept = [...stored(), ...added].slice(-linesKept);
      file.writeSync(`${kept.join("\n")}\n`);
      lines = kept.length;
    } else {
      file.writeSync(`${added.join("\n")}\n`, { append: true });
      lines += added.length;
    }
  } catch {
    // Nothing to tell anyone: this is where failures are told.
  }
}

export function record(kind: EntryKind, text: string): void {
  const key = `${kind}${text.slice(0, 200).replace(/\d+/g, "#")}`;
  const count = (seen.get(key) ?? 0) + 1;
  if (seen.size > 500) seen.clear();
  seen.set(key, count);
  if (!worthWriting(count)) return;
  waiting.push({
    at: Date.now(),
    kind,
    text: count > 3 ? `(${count} times) ${text}` : text,
  });
  // The app may be about to close.
  if (kind === "failure") flushRecord();
  else timer ??= setTimeout(flushRecord, writeDelay);
}

/** One step on the way in, and how it went. */
export function recordStep(area: string, what: string): void {
  record("step", `${area}: ${what}`);
}

export function recordFailure(area: string, error: unknown): void {
  record("failure", `${area}: ${describeError(error)}`);
}

const kinds: readonly EntryKind[] = ["launch", "step", "warning", "failure"];

function parsed(line: string): Entry[] {
  const [at, word] = line.split(" ", 2);
  const kind = kinds.find((known) => known === word);
  if (kind === undefined) return [];
  return [{ at, kind, text: line.slice(at.length + kind.length + 2) }];
}

/** Oldest first. */
export function readRecord(): readonly Entry[] {
  flushRecord();
  try {
    return stored().flatMap(parsed);
  } catch {
    return [];
  }
}

export function clearRecord(): void {
  if (timer !== null) clearTimeout(timer);
  timer = null;
  waiting = [];
  lines = null;
  seen.clear();
  if (file.exists) file.delete();
}
