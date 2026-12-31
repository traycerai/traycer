// @vitest-environment node
import { execFileSync } from "node:child_process";
import { expect, it } from "vitest";

it("releases previous file buffers after 60 whole-document refreshes", () => {
  // Measure one live document in its own heap. Separate flat strings prevent
  // shared slices from hiding the append buffer's retained file contents.
  const growth = execFileSync(
    process.execPath,
    [
      "--expose-gc",
      "--input-type=module",
      "--eval",
      `
      import { TextDocument } from "@pierre/diffs/edit";
      import assert from "node:assert/strict";
      const file = i => Buffer.alloc(995000, 65 + i % 26).toString("ascii");
      const document = new TextDocument("example.txt", file(0));
      global.gc();
      const initial = process.memoryUsage().heapUsed;
      for (let i = 1; i <= 60; i++) {
        document.replaceText(file(i));
        document.commitReset();
      }
      global.gc();
      const retained = process.memoryUsage().heapUsed - initial;
      assert.equal(document.getText(), file(60));
      console.log(retained);
    `,
    ],
    { encoding: "utf8" },
  );
  // A retained copy per refresh costs about 57 MiB.
  expect(Number(growth)).toBeLessThan(12 * 1024 * 1024);
});
