/// <reference types="node" />

import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * A source guard, because the placement lives in `TraycerApp`'s own JSX, where
 * no component can render it in isolation. The behaviour it protects - a
 * clear with no page or route mounted still reads - is pinned by the
 * settings suite's row that mounts only `DoorClearStatusRead`.
 */
const SRC_DIR = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
  "..",
);

const MOUNT = "<DoorClearStatusRead />";

describe("DoorClearStatusRead mount point", () => {
  it("mounts the door-clear status read inside the host runtime and above the root error boundary and the router", () => {
    const source = readFileSync(path.join(SRC_DIR, "traycer-app.tsx"), "utf8");
    const runtimeOpensAt = source.indexOf("<HostRuntimeProvider");
    const runtimeClosesAt = source.indexOf("</HostRuntimeProvider>");
    const boundaryOpensAt = source.indexOf("<RootErrorBoundary");
    const mountAt = source.indexOf(MOUNT);

    expect(source.split(MOUNT)).toHaveLength(2);
    expect(runtimeOpensAt).toBeGreaterThanOrEqual(0);
    expect(mountAt).toBeGreaterThan(runtimeOpensAt);
    expect(mountAt).toBeLessThan(runtimeClosesAt);
    // Before the boundary's open tag, so outside it, and with it the router.
    expect(boundaryOpensAt).toBeGreaterThan(runtimeOpensAt);
    expect(mountAt).toBeLessThan(boundaryOpensAt);
  });
});
