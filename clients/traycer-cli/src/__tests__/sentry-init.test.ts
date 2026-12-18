import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import * as http from "node:http";
import type { ClientRequest, IncomingMessage, RequestOptions } from "node:http";
import { dirname, join } from "node:path";
import type { NodeOptions } from "@sentry/node";
import {
  afterAll,
  afterEach,
  beforeAll,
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
  transport?: NodeOptions["transport"];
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

// The real module with only `init` replaced, so the captured `transport`
// factory is the one the CLI would hand the client.
vi.mock("@sentry/node", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@sentry/node")>();
  return {
    ...actual,
    init: (options: CapturedInitOptions) => {
      captured.push(options);
    },
  };
});

const ENDPOINT = "https://o1.ingest.sentry.invalid/api/2/envelope/";
const SPOOL_DIRNAME = "crash-spool";

// Counts the requests a transport makes and answers each from a local server.
let ingest: http.Server;
let ingestPort = 0;
let requests = 0;
const recordingModule = {
  request(
    options: RequestOptions | string | URL,
    callback: ((res: IncomingMessage) => void) | undefined,
  ): ClientRequest {
    if (typeof options === "string" || options instanceof URL) {
      throw new Error("the transport passes request options");
    }
    requests += 1;
    return http.request(
      {
        method: options.method,
        path: options.path,
        headers: options.headers,
        hostname: "127.0.0.1",
        port: ingestPort,
      },
      callback,
    );
  },
};

async function sendThroughCapturedTransport(): Promise<void> {
  const factory = captured[0]?.transport;
  if (factory === undefined) throw new Error("the client has no transport");
  await factory({
    url: ENDPOINT,
    recordDroppedEvent: () => undefined,
    httpModule: recordingModule,
  }).send([
    { event_id: "0".repeat(32), sent_at: new Date(0).toISOString() },
    [[{ type: "event" }, { message: "boom", level: "error" }]],
  ]);
}

const spoolFolder = (): string =>
  join(hostHomeDir(config.environment), SPOOL_DIRNAME);

const MARKER = (): string => join(hostHomeDir(config.environment), "host-kind");

beforeAll(async () => {
  ingest = http.createServer((_request, response) => {
    response.writeHead(200).end();
  });
  await new Promise<void>((resolve) => {
    ingest.listen(0, "127.0.0.1", resolve);
  });
  const address = ingest.address();
  if (address === null || typeof address === "string") {
    throw new Error("the local ingest has no TCP address");
  }
  ingestPort = address.port;
});

beforeEach(() => {
  requests = 0;
  // Any worker can be a sandbox's own: the cases choose it explicitly.
  vi.stubEnv("TRAYCER_SANDBOX", undefined);
});

afterAll(async () => {
  await new Promise<void>((resolve) => ingest.close(() => resolve()));
  rmSync(osHome.dir, { recursive: true, force: true });
});

afterEach(() => {
  captured.length = 0;
  rmSync(dirname(dataLocationRecordPath(osHome.dir)), {
    recursive: true,
    force: true,
  });
  rmSync(MARKER(), { force: true });
  rmSync(spoolFolder(), { recursive: true, force: true });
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

  it.each([
    {
      name: "a process the host marked as a sandbox's own",
      mark: (): void => {
        vi.stubEnv("TRAYCER_SANDBOX", "1");
      },
    },
    {
      name: "a host home the image marked",
      mark: (): void => {
        mkdirSync(hostHomeDir(config.environment), { recursive: true });
        writeFileSync(MARKER(), "sandbox");
      },
    },
  ])(
    "in $name, starts one client whose reports go to the host's spool and are never sent",
    async ({ mark }) => {
      vi.stubEnv("TRAYCER_CLI_SENTRY_DSN", "https://public@sentry.invalid/1");
      mark();

      const sentry = await import("../sentry");

      expect(captured).toHaveLength(1);
      const spool = await import("@traycer/protocol/config/crash-report-spool");
      sentry.selectSandboxReportSpool(config.environment);
      await sendThroughCapturedTransport();

      const folder = spool.crashReportSpoolDir(hostHomeDir(config.environment));
      const entries = await spool.listSpooledCrashReports(folder, Date.now());
      expect(entries).toHaveLength(1);
      expect(requests).toBe(0);
    },
  );

  it("on a computer, sends through the native transport and creates no spool folder", async () => {
    vi.stubEnv("TRAYCER_CLI_SENTRY_DSN", "https://public@sentry.invalid/1");

    const sentry = await import("../sentry");

    expect(captured).toHaveLength(1);
    sentry.selectSandboxReportSpool(config.environment);
    await sendThroughCapturedTransport();
    expect(requests).toBe(1);
    expect(existsSync(spoolFolder())).toBe(false);
  });

  it("with TRAYCER_SANDBOX=1 and an unusable location record, still starts the client and sends nothing", async () => {
    vi.stubEnv("TRAYCER_CLI_SENTRY_DSN", "https://public@sentry.invalid/1");
    vi.stubEnv("TRAYCER_SANDBOX", "1");
    const record = dataLocationRecordPath(osHome.dir);
    mkdirSync(dirname(record), { recursive: true });
    writeFileSync(record, "{ not json");

    const sentry = await import("../sentry");

    expect(captured).toHaveLength(1);
    expect(() => {
      sentry.selectSandboxReportSpool(config.environment);
    }).not.toThrow();
    await sendThroughCapturedTransport();
    expect(requests).toBe(0);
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
