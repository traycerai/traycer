// A fake command for a child process, and a preload that records the waits the
// child would otherwise sleep.

import {
  chmodSync,
  existsSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";

function lines(file) {
  return existsSync(file) ? readFileSync(file, "utf8").trim().split("\n") : [];
}

/**
 * Writes `name` into `directory` as a node script, which Windows does not
 * execute. Each call records its arguments and takes the next of `answers`; the
 * last one repeats. `respond` is the script's body, with `args` and `answer` in
 * scope; the exit status is `answer.exit` unless it sets one. Returns a reader
 * of the recorded calls.
 */
export function writeFakeCommand(directory, name, answers, respond) {
  const record = join(directory, `${name}.calls`);
  const script = join(directory, name);
  writeFileSync(
    script,
    `#!${process.execPath}
const fs = require("node:fs");
const path = require("node:path");
const args = process.argv.slice(2);
const record = ${JSON.stringify(record)};
const seen = fs.existsSync(record)
  ? fs.readFileSync(record, "utf8").trim().split("\\n").length
  : 0;
fs.appendFileSync(record, JSON.stringify(args) + "\\n");
const answers = ${JSON.stringify(answers)};
const answer = answers[Math.min(seen, answers.length - 1)];
${respond}
process.exitCode ??= answer.exit;
`,
  );
  chmodSync(script, 0o755);
  return () => lines(record).map((line) => JSON.parse(line));
}

/** A `--require` preload that records each `Atomics.wait` and does not sleep. */
export function recordWaits(directory) {
  const record = join(directory, "waits");
  const preload = join(directory, "record-waits.cjs");
  rmSync(record, { force: true });
  writeFileSync(
    preload,
    `const fs = require("node:fs");
Atomics.wait = (_array, _index, _value, milliseconds) => {
  fs.appendFileSync(${JSON.stringify(record)}, milliseconds + "\\n");
  return "timed-out";
};
`,
  );
  return {
    preload,
    seconds: () =>
      lines(record).map((milliseconds) => Number(milliseconds) / 1000),
  };
}
