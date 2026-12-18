import type { ClientRequest, IncomingMessage, RequestOptions } from "node:http";
import * as http from "node:http";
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

const ENDPOINT = "https://o1.ingest.sentry.io/api/2/envelope/";

interface NetworkRequest {
  readonly url: string;
  readonly body: Buffer;
}

// What the native transport sends, received by a local server: the fake
// module keeps the request's method, path and headers, records the host it
// was asked for, and sends it there over plain HTTP.
let ingest: http.Server;
let ingestPort = 0;
let received: NetworkRequest[] = [];
const requestedHosts: string[] = [];

beforeAll(async () => {
  ingest = http.createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      received.push({
        url: `https://${requestedHosts.shift() ?? ""}${request.url ?? ""}`,
        body: Buffer.concat(chunks),
      });
      response.writeHead(200).end();
    });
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

afterAll(async () => {
  await new Promise<void>((resolve) => ingest.close(() => resolve()));
});

const localIngestModule = {
  request(
    options: RequestOptions | string | URL,
    callback: ((res: IncomingMessage) => void) | undefined,
  ): ClientRequest {
    if (typeof options === "string" || options instanceof URL) {
      throw new Error("the transport passes request options");
    }
    requestedHosts.push(options.hostname ?? "");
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
    httpModule: localIngestModule,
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
  received = [];
  spoolSentryEnvelopesTo(null);
  await rm(spoolDir, { recursive: true, force: true });
});

describe("sandboxSentryTransport", () => {
  it("writes the exact request the native transport sends, and dials nothing", async () => {
    await sendEnvelope("native", "event");
    const [sent, ...more] = received;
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
    const record = await readSpooledCrashReport(spoolDir, entry);
    expect(record?.url).toBe(sent.url);
    expect(Buffer.from(record?.body ?? [])).toEqual(sent.body);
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
});
