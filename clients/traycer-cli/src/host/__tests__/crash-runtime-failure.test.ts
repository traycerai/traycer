import { describe, expect, it } from "vitest";
import {
  classifyHostRuntimeFailure,
  StderrCaptureBuffer,
} from "../crash-diagnostics";

describe("classifyHostRuntimeFailure", () => {
  it("recognizes a missing Windows sibling even across chunks", () => {
    const capture = new StderrCaptureBuffer(64, 512);
    capture.append(
      Buffer.from(
        "Error: Cannot find module 'C:\\Users\\person\\install\\host-",
      ),
    );
    capture.append(Buffer.from("main.cjs'"));
    expect(capture.runtimeFailure()).toBe("missing");
  });

  it.each([
    {
      expected: "missing",
      stderr: "[host] runtime-load-failed sibling=host-main.cjs",
    },
    { expected: "none", stderr: "Cannot find module 'user-app'" },
    {
      expected: "none",
      stderr: "[host] runtime-load-failed attempt=a cause=invalid preferences",
    },
    {
      expected: "missing",
      stderr:
        "Error: Cannot find module '@appthreat/sqlite3'\nRequire stack:\n- /home/a/install/host-main.cjs\n  code: 'MODULE_NOT_FOUND'",
    },
    {
      expected: "missing",
      stderr:
        "Error: No native build was found for platform=linux arch=x64\n    loaded from: /home/a/install/node_modules/@appthreat/sqlite3",
    },
    {
      expected: "unloadable",
      stderr:
        "Error: /home/a/@appthreat+sqlite3.glibc.node: invalid ELF header\n  code: 'ERR_DLOPEN_FAILED'",
    },
    {
      expected: "unloadable",
      stderr:
        "Error: /lib/x86_64-linux-gnu/libc.so.6: version `GLIBC_2.38' not found (required by /home/a/@appthreat+sqlite3.glibc.node)",
    },
    {
      expected: "none",
      stderr: "FATAL ERROR: Reached heap limit - JavaScript heap out of memory",
    },
    { expected: "none", stderr: "" },
  ] as const)("reads $expected from $stderr", ({ expected, stderr }) => {
    expect(classifyHostRuntimeFailure(stderr)).toBe(expected);
  });
});
