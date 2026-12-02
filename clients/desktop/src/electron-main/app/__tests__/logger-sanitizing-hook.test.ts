/**
 * Redaction used to be per-call-site opt-in, which is the wrong shape for a
 * guarantee: it holds only where someone remembered, and the log line that
 * carries a token is written by the site that did NOT remember. `initLogger`
 * installs one `electron-log` hook instead, so a new call site inherits it.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("electron", () => ({
  app: {
    getPath: (_key: string): string => "/tmp/traycer-desktop-logger-test",
  },
}));

type LogHook = (message: { level: string; data: unknown[] }) => {
  level: string;
  data: unknown[];
};

// `vi.mock` is hoisted above every top-level binding, so the array (and the
// mutable transport levels the S2 threshold-helper tests flip) the test and
// the factory share has to be hoisted with it.
const { hooks, transports } = vi.hoisted(() => ({
  hooks: [] as LogHook[],
  transports: {
    file: {
      level: "info" as string | false,
      resolvePathFn: (): string => "",
    },
    console: { level: "info" as string | false },
  },
}));

vi.mock("electron-log", () => ({
  default: {
    hooks,
    transports,
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  },
}));

vi.mock("../desktop-log-level", () => ({
  applyDesktopLogLevel: vi.fn(),
  readDesktopLogLevelSync: (): string => "info",
}));

import { scrubLogTail } from "@traycer/protocol/utils/text/support-scrub";
import { initLogger, isDebugEnabled, log } from "../logger";

/** What every installed hook does to one log call's arguments. */
function throughHooks(data: unknown[]): unknown[] {
  return hooks.reduce((message, hook) => hook(message), { level: "info", data })
    .data;
}

describe("electron-log sanitizing hook", () => {
  beforeEach(() => {
    hooks.length = 0;
    vi.mocked(log.info).mockClear();
    transports.file.level = "info";
    transports.console.level = "info";
    initLogger();
  });

  it("is installed by initLogger", () => {
    expect(hooks).toHaveLength(1);
  });

  it("keeps the log destination on the transport and gives the startup line only its basename", () => {
    const call = vi.mocked(log.info).mock.calls[0];
    if (call === undefined) throw new Error("Logger did not report startup");
    expect(throughHooks(call)).toEqual([
      "[desktop] logger initialised",
      { file: "traycer-desktop.log" },
    ]);
    expect(transports.file.resolvePathFn()).toBe(
      "/tmp/traycer-desktop-logger-test/traycer-desktop.log",
    );
  });

  it("removes unfamiliar roots, file URLs and paths with lowercase spaces before transport", () => {
    const uncPath = "\\\\server\\share name\\private\\settings.json";
    const data = throughHooks([
      "failed to open /projects/private-folder/desktop state.json",
      {
        url: "file:///projects/private-folder/settings.json",
        stack: "at /Volumes/foo bar/private/settings.json:20:4",
        escaped: `open ${JSON.stringify(uncPath).slice(1, -1)}`,
      },
    ]);
    expect(data).toEqual([
      "failed to open <path-1>",
      { url: "<path-1>", stack: "at <path-1>", escaped: "open <path-1>" },
    ]);
  });

  it.each([
    "//fileserver/private-team/job/credentials",
    "/mnt/Customer (Internal)/settings",
    "/Volumes/customer legal files",
    "/opt/Ada's Research/private.settings",
    "/mnt/[customer]/credentials",
    "/mnt/Acme, Inc/private/credentials",
    "/mnt/client.json private contract.txt",
    "/mnt/customer;private/designs/credentials",
    "/mnt/customer; private/designs/credentials",
  ])("removes the complete path from logger text and fields (%s)", (path) => {
    expect(
      throughHooks([
        `[desktop] could not read ${path}`,
        `[desktop] could not read '${path}'`,
        { path },
      ]),
    ).toEqual([
      "[desktop] could not read <path-1>",
      "[desktop] could not read '<path-1>'",
      { path: "<path-1>" },
    ]);
  });

  it("only logs code and class for a Node filesystem error", () => {
    const path = "/projects/private-folder/settings.json";
    const error = Object.assign(new Error(`EACCES: open '${path}'`), {
      path,
      code: "EACCES",
    });
    expect(throughHooks([error])).toEqual([{ name: "Error", code: "EACCES" }]);
  });

  it("scrubs paths from text, object keys, values, and errors before transport", () => {
    const path = "/home/alice/.config/Traycer Staging/traycer-desktop.log";
    const data = throughHooks([
      `[desktop] could not read '${path}'`,
      { args: [`--state=${path}`], [path]: new Error(`open '${path}'`) },
    ]);
    expect(JSON.stringify(data)).not.toContain("/home/alice");
    expect(data).toMatchObject([
      "[desktop] could not read '<path-1>'",
      {
        args: ["--state=<path-1>"],
        "<path-1>": { message: "open '<path-1>'" },
      },
    ]);
  });

  it("redacts a secret inside an object argument no call site remembered to scrub", () => {
    const [message, fields] = throughHooks([
      "[desktop] host attach failed",
      { url: "https://x.com/attach?token=SECRET123", attempt: 2 },
    ]);

    // The developer's own message keeps its wording: the string path redacts
    // but never truncates.
    expect(message).toBe("[desktop] host attach failed");
    expect(JSON.stringify(fields)).not.toContain("SECRET123");
    expect(JSON.stringify(fields)).toContain("<redacted>");
    expect(fields).toMatchObject({ attempt: 2 });
  });

  it("reaches a secret nested under an array and an Error", () => {
    const [, fields] = throughHooks([
      "boom",
      {
        attempts: [{ authorization: "Bearer abcdef123456" }],
        cause: new Error("failed for password: hunter2"),
      },
    ]);

    const rendered = JSON.stringify(fields);
    expect(rendered).not.toContain("abcdef123456");
    expect(rendered).not.toContain("hunter2");
  });

  it("redacts a session cookie in a structured field, which no key pattern matched", () => {
    // `SENSITIVE_KEY_PATTERN` keys on the word "cookie"; the field below is
    // named neither that nor "token", and its value is a full account takeover.
    const [, fields] = throughHooks([
      "boom",
      { requestHeader: "sessionid=9f8e7d6c5b4a; theme=dark" },
    ]);

    const rendered = JSON.stringify(fields);
    expect(rendered).not.toContain("9f8e7d6c5b4a");
    expect(rendered).toContain("<redacted>");
    expect(rendered).toContain("theme=dark");
  });

  it("is idempotent, so a site that already sanitizes is unaffected", () => {
    const once = throughHooks([{ token: "SECRET123" }]);
    const twice = throughHooks(once);

    expect(twice).toEqual(once);
  });

  it("redacts a secret interpolated into the message string itself", () => {
    // The common leak shape: a template literal, not a fields object. Leaving
    // strings alone would exempt exactly the argument that leaks most.
    const [message] = throughHooks([
      "[desktop] attach failed for Cookie: sessionid=abc123def456; theme=dark",
    ]);

    expect(message).not.toContain("abc123def456");
    expect(message).toContain("[desktop] attach failed");
    expect(message).toContain("<redacted>");
  });

  it("indents a string's continuation lines so none can forge an entry header", () => {
    const [message] = throughHooks([
      "user lookup\n[2026-11-03 10:00:00.000] [info] account=alice\r\nnext",
    ]);

    expect(message).toBe(
      "user lookup\n  [2026-11-03 10:00:00.000] [info] account=alice\n  next",
    );
    // What electron-log's file format writes for that call at DEBUG, and what
    // the support scrubber keeps of it: nothing.
    const fileText = `[2026-11-03 10:00:00.000] [debug] ${String(message)}\n[2026-11-03 10:00:01.000] [info] after`;
    expect(scrubLogTail(fileText)).toBe(
      "[2026-11-03 10:00:01.000] [info] after",
    );
  });

  it("does not truncate a long string argument", () => {
    // The 1,000-char cap is `redactLogText`'s policy for a structured field,
    // not something a hook may do to a developer's own message.
    const [message] = throughHooks([`x${"y".repeat(4_000)}`]);

    expect(message).toBe(`x${"y".repeat(4_000)}`);
  });

  it("passes primitive arguments through untouched", () => {
    expect(throughHooks([1, true, null])).toEqual([1, true, null]);
  });
});

describe("isDebugEnabled (S2 threshold helper)", () => {
  beforeEach(() => {
    transports.file.level = "info";
    transports.console.level = "info";
  });

  it("is false at the default info level on both transports", () => {
    expect(isDebugEnabled()).toBe(false);
  });

  it("is true once either transport is at debug or silly", () => {
    transports.file.level = "debug";
    expect(isDebugEnabled()).toBe(true);
    transports.file.level = "info";
    transports.console.level = "silly";
    expect(isDebugEnabled()).toBe(true);
  });

  it("is false when neither transport is at debug or silly, for non-default levels on both", () => {
    transports.file.level = "warn";
    transports.console.level = "error";
    expect(isDebugEnabled()).toBe(false);
  });

  it("is true with the file transport at info and the console transport at debug, and its converse", () => {
    transports.file.level = "info";
    transports.console.level = "debug";
    expect(isDebugEnabled()).toBe(true);

    transports.file.level = "debug";
    transports.console.level = "info";
    expect(isDebugEnabled()).toBe(true);
  });

  it("is false when one transport is fully disabled (level: false) and the other is at info, and its converse", () => {
    transports.file.level = false;
    transports.console.level = "info";
    expect(isDebugEnabled()).toBe(false);

    transports.file.level = "info";
    transports.console.level = false;
    expect(isDebugEnabled()).toBe(false);
  });

  it("is false when both transports are fully disabled (level: false)", () => {
    transports.file.level = false;
    transports.console.level = false;
    expect(isDebugEnabled()).toBe(false);
  });
});
