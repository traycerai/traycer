import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { readLines, withLines } from "../change-lines";
import {
  LANDING_SENDS_CHANGES_FILE_NAME,
  LANDING_SENDS_FILE_NAME,
} from "../landing-send-store";

/**
 * The list of sends as a start at this moment reads it: its file and the
 * changes behind it, in one go, so that no save of the app falls in between.
 */
export function savedLandingSends(directory: string): string {
  const textOf = (name: string): string =>
    readFileSync(join(directory, name), "utf8");
  const text = textOf(LANDING_SENDS_FILE_NAME);
  const read = readLines(
    readdirSync(directory).includes(LANDING_SENDS_CHANGES_FILE_NAME)
      ? textOf(LANDING_SENDS_CHANGES_FILE_NAME)
      : null,
    text,
  );
  if (read.kind !== "continued" || read.lines.length === 0) return text;
  return JSON.stringify(withLines(JSON.parse(text), read.lines));
}
