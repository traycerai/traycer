import { spawnSync } from "node:child_process";
import { listSpooledCrashReports } from "@traycer/protocol/config/crash-report-spool";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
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
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { LOCAL_CLI_VERSION } from "../cli-version";
import { config } from "../config";
import type { Environment } from "../runner/environment";
import { hostHomeDir } from "../store/paths";
import {
  startLocalIngest,
  type LocalIngest,
} from "./support/sentry-local-ingest";

interface CapturedInitOptions {
  beforeSend?: (
    event: ClientSentryEvent,
    hint: { originalException?: unknown },
  ) => ClientSentryEvent | null;
  transport?: NodeOptions["transport"];
  tracesSampleRate?: number;
  profileSessionSampleRate?: number;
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

const sdk = vi.hoisted(() => ({ startsClient: false }));

// The real module with only `init` replaced, so the captured `transport`
// factory is the one the CLI would hand the client. A case that needs the
// client itself has `init` start it too.
vi.mock("@sentry/node", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@sentry/node")>();
  return {
    ...actual,
    init: (options: CapturedInitOptions & NodeOptions) => {
      captured.push(options);
      if (sdk.startsClient) actual.init(options);
    },
  };
});

// Calls the build with no reporting address must not make, seen through the
// real functions: `vi.resetModules()` gives each import fresh copies, so the
// counts live outside them.
const reads = vi.hoisted(() => ({
  hostHomeDir: vi.fn<(environment: string) => void>(),
  spoolSentryEnvelopesTo: vi.fn<(dir: string | null) => void>(),
}));

vi.mock("../store/paths", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../store/paths")>();
  return {
    ...actual,
    hostHomeDir: (environment: Environment) => {
      reads.hostHomeDir(environment);
      return actual.hostHomeDir(environment);
    },
  };
});

vi.mock("../sentry-transport", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../sentry-transport")>();
  return {
    ...actual,
    spoolSentryEnvelopesTo: (dir: string | null) => {
      reads.spoolSentryEnvelopesTo(dir);
      actual.spoolSentryEnvelopesTo(dir);
    },
  };
});

const ENDPOINT = "https://o1.ingest.sentry.invalid/api/2/envelope/";
const SPOOL_DIRNAME = "crash-spool";

let ingest: LocalIngest;

async function sendThroughCapturedTransport(): Promise<void> {
  const factory = captured[0]?.transport;
  if (factory === undefined) throw new Error("the client has no transport");
  await factory({
    url: ENDPOINT,
    recordDroppedEvent: () => undefined,
    httpModule: ingest.httpModule,
  }).send([
    { event_id: "0".repeat(32), sent_at: new Date(0).toISOString() },
    [[{ type: "event" }, { message: "boom", level: "error" }]],
  ]);
}

const spoolFolder = (): string =>
  join(hostHomeDir(config.environment), SPOOL_DIRNAME);

const MARKER = (): string => join(hostHomeDir(config.environment), "host-kind");

function eventIdIn(envelopeLine: string | undefined): string {
  const parsed: unknown = JSON.parse(envelopeLine ?? "null");
  if (
    typeof parsed !== "object" ||
    parsed === null ||
    !("event_id" in parsed) ||
    typeof parsed.event_id !== "string"
  ) {
    throw new Error("the envelope line carries no event_id");
  }
  return parsed.event_id;
}

beforeAll(async () => {
  ingest = await startLocalIngest();
});

beforeEach(() => {
  ingest.reset();
  // Any worker can be a sandbox's own: the cases choose it explicitly.
  vi.stubEnv("TRAYCER_SANDBOX", undefined);
});

afterAll(async () => {
  await ingest.close();
  rmSync(osHome.dir, { recursive: true, force: true });
});

afterEach(() => {
  captured.length = 0;
  sdk.startsClient = false;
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
  it("tags a local build and leaves release discovery alone outside npm", async () => {
    vi.stubEnv("TRAYCER_CLI_SENTRY_DSN", "https://public@sentry.invalid/1");
    vi.stubEnv("TRAYCER_CLI_DISTRIBUTION", undefined);
    vi.stubEnv("TRAYCER_CLI_VERSION", undefined);
    await import("../sentry");

    expect(captured[0]).toMatchObject({
      initialScope: { tags: { cli_version: LOCAL_CLI_VERSION } },
    });
    expect(captured[0]).not.toHaveProperty("release");
  });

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
    const result = beforeSend?.(event, {});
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
    const result = captured[0]?.beforeSend?.(
      {
        exception: {
          values: [
            {
              value: `Cannot find module '${path}'`,
              stacktrace: { frames: [{ filename: path, abs_path: path }] },
            },
          ],
        },
      },
      {},
    );
    const redacted = "C:\\Users\\<redacted>\\.traycer\\cli\\main.js";
    expect(result?.exception?.values?.[0]).toEqual({
      value: `Cannot find module '${redacted}'`,
      stacktrace: { frames: [{ filename: redacted, abs_path: redacted }] },
    });
  });

  it.each([
    "/home/synthetic-user/.traycer/worktrees/sample__private-repo/private-branch",
    "/Users/synthetic-user/.traycer/worktrees/local__private-repo__123/private-branch",
    String.raw`C:\Users\Synthetic User\.traycer\worktrees\sample__private-repo\private-branch`,
    "/custom data/worktrees/private-repo with spaces/private-branch",
  ])("keeps the worktree cursor in the terminal only (%s)", async (cursor) => {
    vi.stubEnv("TRAYCER_CLI_SENTRY_DSN", "https://public@sentry.invalid/1");
    await import("../sentry");
    const message = `Partial worktree rows are available; resume with --cursor ${cursor}.`;
    const error = new Error(message);
    const result = captured[0]?.beforeSend?.(
      {
        exception: { values: [{ value: error.message }] },
        breadcrumbs: [{ message: `Reading ${cursor}/src/file.ts` }],
        extra: { resumeCursor: cursor },
      },
      { originalException: error },
    );
    expect(result?.exception?.values?.[0].value).toBe(
      "Partial worktree rows are available; resume with --cursor <redacted>",
    );
    expect(JSON.stringify(result)).not.toMatch(
      /private-repo|private-branch|file\.ts/u,
    );
    expect(error.message).toBe(message);
  });

  it("uploads a host's error by its code and length, never its text", async () => {
    vi.stubEnv("TRAYCER_CLI_SENTRY_DSN", "https://public@sentry.invalid/1");
    await import("../sentry");
    const failure = new HostRpcError({
      code: "RPC_ERROR",
      message: "could not open the secret plan for the launch",
      requestId: "req-77",
      method: "epic.get",
      fatalDetails: null,
    });

    const result = captured[0]?.beforeSend?.(
      { exception: { values: [{ value: failure.message }] } },
      { originalException: failure },
    );

    expect(result?.exception?.values).toEqual([
      {
        value: `code=RPC_ERROR method=epic.get requestId=req-77 <${failure.message.length} chars>`,
      },
    ]);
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
      expect(captured[0]?.tracesSampleRate).toBe(0);
      expect(captured[0]?.profileSessionSampleRate).toBeUndefined();
      const spool = await import("@traycer/protocol/config/crash-report-spool");
      sentry.selectSandboxReportSpool(config.environment);
      await sendThroughCapturedTransport();

      const folder = spool.crashReportSpoolDir(hostHomeDir(config.environment));
      const entries = await spool.listSpooledCrashReports(folder, Date.now());
      expect(entries).toHaveLength(1);
      expect(ingest.requestCount()).toBe(0);
    },
  );

  it("on a computer, sends through the native transport and creates no spool folder", async () => {
    vi.stubEnv("TRAYCER_CLI_SENTRY_DSN", "https://public@sentry.invalid/1");

    const sentry = await import("../sentry");

    expect(captured).toHaveLength(1);
    sentry.selectSandboxReportSpool(config.environment);
    await sendThroughCapturedTransport();
    expect(ingest.requestCount()).toBe(1);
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
    expect(ingest.requestCount()).toBe(0);
  });

  it("with no reporting address starts no client and reads no file", async () => {
    vi.stubEnv("TRAYCER_CLI_SENTRY_DSN", undefined);
    mkdirSync(hostHomeDir(config.environment), { recursive: true });
    writeFileSync(MARKER(), "sandbox");
    reads.hostHomeDir.mockClear();
    reads.spoolSentryEnvelopesTo.mockClear();

    const sentry = await import("../sentry");
    sentry.selectSandboxReportSpool(config.environment);

    expect(captured).toHaveLength(0);
    expect(reads.hostHomeDir).not.toHaveBeenCalled();
    expect(reads.spoolSentryEnvelopesTo).not.toHaveBeenCalled();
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

  it("gives two reports that enter with one event_id two different ids", async () => {
    const dsn = "https://public@sentry.invalid/1";
    vi.stubEnv("TRAYCER_CLI_SENTRY_DSN", dsn);
    vi.stubEnv("TRAYCER_SANDBOX", "1");
    sdk.startsClient = true;
    const sentry = await import("../sentry");
    const client = await import("@sentry/node");
    sentry.selectSandboxReportSpool(config.environment);
    const repeated = "a".repeat(32);

    try {
      expect(
        client.getClient()?.getIntegrationByName("Modules"),
      ).toBeUndefined();
      expect(
        client.getClient()?.getIntegrationByName("Dedupe"),
      ).toBeUndefined();
      for (let i = 0; i < 2; i++) {
        client.captureEvent({ event_id: repeated, message: "same failure" });
      }
      await client.flush(5_000);
    } finally {
      await client.close(2_000);
    }

    const spool = await import("@traycer/protocol/config/crash-report-spool");
    const folder = spool.crashReportSpoolDir(hostHomeDir(config.environment));
    const entries = await spool.listSpooledCrashReports(folder, Date.now());
    const ids = await Promise.all(
      entries.map(async (entry) => {
        const record = await spool.readSpooledCrashReport(folder, entry, [dsn]);
        if (record?.kind !== "deliver") {
          throw new Error("expected a record the host would deliver");
        }
        const [header, , payload] = Buffer.from(record.body)
          .toString("utf8")
          .split("\n");
        const id = eventIdIn(header);
        expect(eventIdIn(payload)).toBe(id);
        expect(id).toMatch(/^[0-9a-f]{32}$/);
        return id;
      }),
    );
    expect(ids).toHaveLength(2);
    expect(new Set(ids).size).toBe(2);
  });
});

it.each(["ENOSPC", "EIO"])(
  "filters unhandled %s rejections through the SDK listener",
  async (code) => {
    const dir = join(osHome.dir, "rejections", code);
    const child = spawnSync(
      "bun",
      [
        "-e",
        `
    import "./sentry";
    import { spoolSentryEnvelopesTo } from "./sentry-transport";
    spoolSentryEnvelopesTo(process.env.TEST_SPOOL);
    void Promise.reject(Object.assign(new Error("write failed"), { code: process.env.TEST_CODE }));
  `,
      ],
      {
        cwd: dirname(import.meta.dirname),
        timeout: 15000,
        env: {
          ...process.env,
          HOME: osHome.dir, // home-use HOME child isolated CLI worker
          USERPROFILE: osHome.dir, // home-use USERPROFILE child isolated CLI worker
          TRAYCER_SANDBOX: "1",
          TRAYCER_CLI_SENTRY_DSN: "https://public@sentry.invalid/1",
          TEST_SPOOL: dir,
          TEST_CODE: code,
        },
      },
    );
    expect(child.error).toBeUndefined();
    expect(child.status).toBe(1);
    expect(await listSpooledCrashReports(dir, Date.now())).toHaveLength(
      code === "ENOSPC" ? 0 : 1,
    );
  },
);
