import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { noSourceMapsLeft } from "../scripts/no-source-maps";

let outDir = "";

afterEach(() => {
  rmSync(outDir, { recursive: true, force: true });
});

function finishBuild(files: readonly string[]): () => void {
  outDir = mkdtempSync(join(tmpdir(), "no-source-maps-"));
  mkdirSync(join(outDir, "app-assets"));
  for (const file of files) writeFileSync(join(outDir, file), "");
  const hook = noSourceMapsLeft(outDir).writeBundle;
  if (typeof hook !== "object") throw new Error("expected an object hook");
  return () => {
    Reflect.apply(hook.handler, undefined, []);
  };
}

describe("noSourceMapsLeft", () => {
  it("stops the build when a map is left in any folder", () => {
    expect(finishBuild(["app-assets/index-BE1HAKFl.js.map"])).toThrow(
      /index-BE1HAKFl\.js\.map/,
    );
  });

  it("lets a build without maps through", () => {
    expect(finishBuild(["app-assets/index-BE1HAKFl.js"])).not.toThrow();
  });
});
