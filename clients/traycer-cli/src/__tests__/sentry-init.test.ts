import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { dataLocationRecordPath } from "@traycer/protocol/config/data-root";
import type { ClientSentryEvent } from "@traycer-clients/shared/platform/sentry-scrub";
import { config } from "../config";
import { hostHomeDir } from "../store/paths";

interface CapturedInitOptions {
  beforeSend?: (event: ClientSentryEvent) => ClientSentryEvent | null;
}

const captured: CapturedInitOptions[] = [];
const osHome = vi.hoisted(() => ({ dir: "" }));

// The host home is derived from the user's home: point it at a private one.
vi.mock("node:os", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:os")>();
  const { mkdtempSync: makeDirectory } = await import("node:fs");
  const { join: joinPath } = await import("node:path");
  if (osHome.dir === "") {
    osHome.dir = makeDirectory(
      joinPath(actual.tmpdir(), "cli-sentry-init-home-"),
    );
  }
  return { ...actual, homedir: () => osHome.dir };
});

vi.mock("@sentry/node", () => ({
  init: (options: CapturedInitOptions) => {
    captured.push(options);
  },
  onUncaughtExceptionIntegration: () => ({ name: "stub-uncaught" }),
  onUnhandledRejectionIntegration: () => ({ name: "stub-rejection" }),
}));

const MARKER = (): string => join(hostHomeDir(config.environment), "host-kind");

beforeEach(() => {
  // Any worker can be a sandbox's own: the cases choose it explicitly.
  vi.stubEnv("TRAYCER_SANDBOX", undefined);
});

afterAll(() => {
  rmSync(osHome.dir, { recursive: true, force: true });
});

afterEach(() => {
  captured.length = 0;
  rmSync(dirname(dataLocationRecordPath(osHome.dir)), {
    recursive: true,
    force: true,
  });
  rmSync(MARKER(), { force: true });
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe("CLI Sentry init", () => {
  it("scrubs home-folder names from the events it uploads", async () => {
    vi.stubEnv("TRAYCER_CLI_SENTRY_DSN", "https://public@sentry.invalid/1");
    await import("../sentry");

    const beforeSend = captured[0]?.beforeSend;
    expect(beforeSend).toBeTypeOf("function");

    const event: ClientSentryEvent = {
      breadcrumbs: [
        {
          message:
            "Worker thread errored with 'Cannot find module '/home/synthetic-user/.traycer/x.cjs''",
        },
      ],
      exception: {
        values: [
          {
            stacktrace: {
              frames: [
                {
                  filename: "/Users/synthetic-user/.traycer/cli/main.js",
                  abs_path: "/Users/synthetic-user/.traycer/cli/main.js",
                },
              ],
            },
          },
        ],
      },
    };
    const result = beforeSend?.(event);
    expect(result?.breadcrumbs?.[0]?.message).toBe(
      "Worker thread errored with 'Cannot find module '/home/<redacted>/.traycer/x.cjs''",
    );
    expect(result?.exception?.values?.[0]?.stacktrace?.frames).toEqual([
      {
        filename: "/Users/<redacted>/.traycer/cli/main.js",
        abs_path: "/Users/<redacted>/.traycer/cli/main.js",
      },
    ]);
    expect(JSON.stringify(result)).not.toContain("synthetic-user");
  });

  it("scrubs a Windows home name with a space inside its parentheses", async () => {
    vi.stubEnv("TRAYCER_CLI_SENTRY_DSN", "https://public@sentry.invalid/1");
    await import("../sentry");

    const path = "C:\\Users\\Syn (Work Account)\\.traycer\\cli\\main.js";
    const result = captured[0]?.beforeSend?.({
      exception: {
        values: [
          {
            value: `Cannot find module '${path}'`,
            stacktrace: { frames: [{ filename: path, abs_path: path }] },
          },
        ],
      },
    });
    const redacted = "C:\\Users\\<redacted>\\.traycer\\cli\\main.js";
    expect(result?.exception?.values?.[0]).toEqual({
      value: `Cannot find module '${redacted}'`,
      stacktrace: { frames: [{ filename: redacted, abs_path: redacted }] },
    });
  });

  it("starts no client in a process the host marked as a sandbox's own", async () => {
    vi.stubEnv("TRAYCER_CLI_SENTRY_DSN", "https://public@sentry.invalid/1");
    vi.stubEnv("TRAYCER_SANDBOX", "1");

    await import("../sentry");

    expect(captured).toHaveLength(0);
  });

  it("starts no client where the image marked the host home", async () => {
    vi.stubEnv("TRAYCER_CLI_SENTRY_DSN", "https://public@sentry.invalid/1");
    mkdirSync(hostHomeDir(config.environment), { recursive: true });
    writeFileSync(MARKER(), "sandbox");

    await import("../sentry");

    expect(captured).toHaveLength(0);
  });

  it.each([
    {
      name: "a record that is not valid JSON",
      place: (record: string): void => {
        writeFileSync(record, "{ not json");
      },
    },
    {
      name: "a folder where the record should be a file",
      place: (record: string): void => {
        mkdirSync(record);
      },
    },
  ])(
    "loads and starts the client on a computer whose location record is unusable: $name",
    async ({ place }) => {
      vi.stubEnv("TRAYCER_CLI_SENTRY_DSN", "https://public@sentry.invalid/1");
      const record = dataLocationRecordPath(osHome.dir);
      mkdirSync(dirname(record), { recursive: true });
      place(record);

      await expect(import("../sentry")).resolves.toBeDefined();

      expect(captured).toHaveLength(1);
    },
  );

  it("starts the client once on a computer: no mark in the process and none in the host home", async () => {
    vi.stubEnv("TRAYCER_CLI_SENTRY_DSN", "https://public@sentry.invalid/1");

    await import("../sentry");

    expect(captured).toHaveLength(1);
  });
});
