import type { ClientRequest } from "node:http";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as Sentry from "@sentry/node";
import {
  listSpooledCrashReports,
  readSpooledCrashReport,
} from "@traycer/protocol/config/crash-report-spool";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from "vitest";
import {
  sandboxSentryTransport,
  spoolSentryEnvelopesTo,
} from "../sentry-transport";
import {
  startLocalIngest,
  type LocalIngest,
} from "./support/sentry-local-ingest";

const ENDPOINT =
  "https://o1.ingest.sentry.io/api/2/envelope/?sentry_version=7&sentry_key=public";
const DSN = "https://public@o1.ingest.sentry.io/2";

let ingest: LocalIngest;

beforeAll(async () => {
  ingest = await startLocalIngest();
});

afterAll(async () => {
  await ingest.close();
});

let dials = 0;
const recordingModule = {
  request(): ClientRequest {
    dials += 1;
    throw new Error("the sandbox transport must not dial");
  },
};

const sandboxTransport = () =>
  sandboxSentryTransport({
    url: ENDPOINT,
    recordDroppedEvent: () => undefined,
    httpModule: recordingModule,
  });

const nativeTransport = () =>
  Sentry.makeNodeTransport({
    url: ENDPOINT,
    recordDroppedEvent: () => undefined,
    httpModule: ingest.httpModule,
  });

const ENVELOPE_HEADERS = {
  event_id: "0".repeat(32),
  sent_at: new Date(0).toISOString(),
};

const sendEnvelope = (
  transport: "native" | "sandbox",
  itemType: "event" | "transaction" | "session",
): PromiseLike<unknown> => {
  const target =
    transport === "native" ? nativeTransport() : sandboxTransport();
  switch (itemType) {
    case "event":
      return target.send([
        ENVELOPE_HEADERS,
        [[{ type: "event" }, { message: "boom", level: "error" }]],
      ]);
    case "transaction":
      return target.send([
        ENVELOPE_HEADERS,
        [
          [
            { type: "transaction" },
            { type: "transaction", transaction: "boom" },
          ],
        ],
      ]);
    case "session":
      return target.send([
        ENVELOPE_HEADERS,
        [
          [
            { type: "session" },
            {
              sid: "0".repeat(32),
              init: true,
              started: ENVELOPE_HEADERS.sent_at,
              timestamp: ENVELOPE_HEADERS.sent_at,
              status: "ok",
              errors: 0,
            },
          ],
        ],
      ]);
  }
};

let spoolDir: string;

beforeEach(async () => {
  dials = 0;
  spoolDir = await mkdtemp(join(tmpdir(), "cli-sentry-spool-"));
});

afterEach(async () => {
  ingest.reset();
  spoolSentryEnvelopesTo(null);
  await rm(spoolDir, { recursive: true, force: true });
});

describe("sandboxSentryTransport", () => {
  it("writes the exact request the native transport sends, and dials nothing", async () => {
    await sendEnvelope("native", "event");
    const [sent, ...more] = ingest.received;
    if (sent === undefined) throw new Error("expected one network request");
    expect(more).toEqual([]);

    spoolSentryEnvelopesTo(spoolDir);
    await sendEnvelope("sandbox", "event");

    const [entry, ...others] = await listSpooledCrashReports(
      spoolDir,
      Date.now(),
    );
    if (entry === undefined) throw new Error("expected one spooled record");
    expect(others).toEqual([]);
    const record = await readSpooledCrashReport(spoolDir, entry, [DSN]);
    if (record?.kind !== "deliver") {
      throw new Error("expected a record the host would deliver");
    }
    expect(record.url).toBe(sent.url);
    expect(Buffer.from(record.body)).toEqual(sent.body);
    expect(dials).toBe(0);
  });

  it("writes nothing and dials nothing while no spool is selected", async () => {
    await sendEnvelope("sandbox", "event");

    expect(dials).toBe(0);
    expect(await readdir(spoolDir)).toEqual([]);
  });

  it.each(["transaction", "session"] as const)(
    "neither spools nor sends an envelope with only a %s item",
    async (itemType) => {
      spoolSentryEnvelopesTo(spoolDir);
      await sendEnvelope("sandbox", itemType);

      expect(dials).toBe(0);
      expect(await readdir(spoolDir)).toEqual([]);
    },
  );

  it.each([
    "https://clikey@o1.ingest.sentry.io/5",
    "https://clikey@o1.ingest.sentry.io:8443/5",
    "https://clikey@o1.ingest.sentry.io/prefix/5",
    "https://clikey@o1.ingest.sentry.io/5\n",
    "https://clikey@o1.ingest.sentry.io/5?x=1",
    "https://clikey@o1.ingest.sentry.io/5#f",
    "https://clikey@o1.ingest.sentry.io/5abc",
  ])(
    "keeps what the SDK builds for %j deliverable as rebuilt by the reader",
    async (cliDsn) => {
      const urls: string[] = [];
      Sentry.init({
        dsn: cliDsn,
        defaultIntegrations: false,
        integrations: [],
        tracesSampleRate: 0,
        transport: (options) => {
          urls.push(options.url);
          return sandboxSentryTransport(options);
        },
      });
      try {
        spoolSentryEnvelopesTo(spoolDir);
        Sentry.captureMessage("parity probe");
        await Sentry.flush(5_000);
      } finally {
        await Sentry.close(2_000);
      }

      const [sdkUrl, ...otherUrls] = urls;
      if (sdkUrl === undefined) throw new Error("the SDK built no URL");
      expect(otherUrls).toEqual([]);
      const [entry, ...others] = await listSpooledCrashReports(
        spoolDir,
        Date.now(),
      );
      if (entry === undefined) throw new Error("expected one spooled record");
      expect(others).toEqual([]);
      const record = await readSpooledCrashReport(spoolDir, entry, [
        "https://hostkey@o1.ingest.sentry.io/2",
        cliDsn,
      ]);
      expect(record).toMatchObject({ kind: "deliver", url: sdkUrl });
    },
  );
});
