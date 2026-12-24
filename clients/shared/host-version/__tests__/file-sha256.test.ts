import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import type { PathLike } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { executableState } from "../file-sha256";

// The code every read is refused with; null lets it through. By a mock, since
// file modes refuse root nothing.
const disk = vi.hoisted(() => ({ refusal: null as string | null }));

vi.mock("node:fs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs")>();
  return {
    ...actual,
    createReadStream: (path: PathLike) => {
      const stream = actual.createReadStream(path);
      if (disk.refusal !== null) {
        stream.destroy(
          Object.assign(new Error("simulated read refusal"), {
            code: disk.refusal,
          }),
        );
      }
      return stream;
    },
  };
});

const ATTESTED = createHash("sha256").update("the whole host").digest("hex");
let root = "";
let executable = "";

beforeEach(() => {
  disk.refusal = null;
  root = mkdtempSync(join(tmpdir(), "traycer-executable-state-test-"));
  executable = join(root, "traycer-host");
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe("executableState", () => {
  it.each([
    ["the attested bytes", "whole", () => "the whole host"],
    ["other bytes", "damaged", () => "another host!!"],
    ["half a file", "damaged", () => "the who"],
  ])("answers for %s: %s", async (_label, state, content) => {
    writeFileSync(executable, content());

    await expect(executableState(executable, ATTESTED)).resolves.toBe(state);
  });

  it("is damaged with no file, a folder in its place, or a file where its folder was", async () => {
    await expect(executableState(executable, ATTESTED)).resolves.toBe(
      "damaged",
    );
    mkdirSync(executable);
    await expect(executableState(executable, ATTESTED)).resolves.toBe(
      "damaged",
    );
    writeFileSync(join(root, "file"), "");
    await expect(
      executableState(join(root, "file", "traycer-host"), ATTESTED),
    ).resolves.toBe("damaged");
  });

  it.each(["EACCES", "EBUSY", "EIO"])(
    "is unread, not damaged, where the read is refused with %s",
    async (code) => {
      writeFileSync(executable, "the whole host");
      disk.refusal = code;

      await expect(executableState(executable, ATTESTED)).resolves.toBe(
        "unread",
      );
    },
  );

  it("asks only for a file where nothing was attested", async () => {
    await expect(executableState(executable, null)).resolves.toBe("damaged");
    writeFileSync(executable, "any bytes");
    await expect(executableState(executable, null)).resolves.toBe("whole");
  });
});
