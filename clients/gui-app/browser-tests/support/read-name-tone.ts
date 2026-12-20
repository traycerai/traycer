import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Page } from "@playwright/test";

const sourcePath = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../src/components/layout/tabs/side-strip/side-strip-tokens.ts",
);
const source = readFileSync(sourcePath, "utf8");
const toneMatch = /READ_NAME_TONE_CLASS\s*=\s*"([^"]+)"/.exec(source);
if (toneMatch === null) {
  throw new Error("side-strip-tokens.ts: missing READ_NAME_TONE_CLASS");
}
const READ_NAME_TONE_CLASS = toneMatch[1];

export async function readNameToneColor(page: Page): Promise<string> {
  return page.evaluate((className) => {
    const probe = document.createElement("span");
    probe.className = className;
    document.body.append(probe);
    const color = getComputedStyle(probe).color;
    probe.remove();
    return color;
  }, READ_NAME_TONE_CLASS);
}
