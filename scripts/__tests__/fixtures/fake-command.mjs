// A fake command for a child process, and a preload that records the waits the
// child would otherwise sleep.

import {
  existsSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const PROGRAM = fileURLToPath(
  new URL("./fake-command-bin.cjs", import.meta.url),
);

function lines(file) {
  return existsSync(file) ? readFileSync(file, "utf8").trim().split("\n") : [];
}

/**
 * Puts a fake `name` into `directory`, with the `node` that runs it, so the
 * directory can be the whole PATH. Windows does not execute it. Each call
 * records its arguments and takes the next of `answers`; the last one repeats.
 * `respond` is a function body with `args` and `answer` in scope; the exit
 * status is `answer.exit` unless it sets one. Returns a reader of the recorded
 * calls.
 *
 * It is a link to one committed program because macOS checks every new
 * executable on its first run, which took 0.3 s each.
 */
export function writeFakeCommand(directory, name, answers, respond) {
  const link = join(directory, name);
  symlinkSync(PROGRAM, link);
  symlinkSync(process.execPath, join(directory, "node"));
  writeFileSync(`${link}.answers.json`, JSON.stringify(answers));
  writeFileSync(
    `${link}.respond.cjs`,
    `const fs = require("node:fs");
const path = require("node:path");
module.exports = (args, answer) => {
${respond}
};
`,
  );
  return () => lines(`${link}.calls`).map((line) => JSON.parse(line));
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
