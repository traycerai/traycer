import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

let directory: string | null = null;

afterEach(() => {
  if (directory !== null) rmSync(directory, { recursive: true, force: true });
  directory = null;
});

function writeSurface(
  name: string,
  clientCompatibilityEpoch: number | undefined,
): string {
  directory ??= mkdtempSync(join(tmpdir(), "protocol-compat-"));
  const path = join(directory, name);
  const surface = {
    formatVersion: 1,
    unary: {},
    optionalUnary: {},
    stream: {},
    ...(clientCompatibilityEpoch === undefined
      ? {}
      : { clientCompatibilityEpoch }),
  };
  writeFileSync(path, JSON.stringify(surface));
  return path;
}

function runCheck(
  baseline: string,
  epoch: number,
): { status: number; output: string } {
  const cwd = join(import.meta.dirname, "../../..");
  try {
    const output = execFileSync(
      "bun",
      [
        "run",
        "protocol/scripts/compat/check-protocol-compat.ts",
        "--mine",
        writeSurface("mine.json", undefined),
        "--baseline",
        `fixture=${baseline}`,
        "--baseline-epoch",
        `fixture=${epoch}`,
      ],
      { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
    );
    return { status: 0, output };
  } catch (error) {
    if (!(error instanceof Error) || !("status" in error)) throw error;
    const status = error.status;
    const stderr = "stderr" in error ? error.stderr : "";
    return {
      status: typeof status === "number" ? status : 1,
      output: String(stderr),
    };
  }
}

describe("check-protocol-compat baseline epoch binding", () => {
  it("rejects a baseline surface whose recorded epoch differs from its argument", () => {
    const baseline = writeSurface("baseline-mismatch.json", 5);
    const result = runCheck(baseline, 4);

    expect(result.status).not.toBe(0);
    expect(result.output).toContain("records client epoch 5");
  });

  it("uses the supplied epoch when an older baseline surface has no epoch field", () => {
    const baseline = writeSurface("baseline-legacy.json", undefined);
    const result = runCheck(baseline, 4);

    expect(result.status).toBe(0);
    expect(result.output).not.toContain("no --baseline-epoch");
  });
});
