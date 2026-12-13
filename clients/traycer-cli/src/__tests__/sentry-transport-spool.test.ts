import type { ClientRequest, IncomingMessage, RequestOptions } from "node:http";
import * as http from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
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
  cliSentryTransport,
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

const transport = () =>
  cliSentryTransport({
    url: ENDPOINT,
    recordDroppedEvent: () => undefined,
    httpModule: localIngestModule,
  });

const sendEvent = () =>
  transport().send([
    { event_id: "0".repeat(32), sent_at: new Date(0).toISOString() },
    [[{ type: "event" }, { message: "boom", level: "error" }]],
  ]);

let spoolDir: string;

beforeEach(async () => {
  spoolDir = await mkdtemp(join(tmpdir(), "cli-sentry-spool-"));
});

afterEach(async () => {
  received = [];
  spoolSentryEnvelopesTo(null);
  await rm(spoolDir, { recursive: true, force: true });
});

describe("cliSentryTransport", () => {
  it("sends over the network while no spool is armed and writes nothing", async () => {
    await sendEvent();
    expect(received).toHaveLength(1);
    expect(await listSpooledCrashReports(spoolDir, Date.now())).toEqual([]);
  });

  it("writes the exact network request to the spool while armed and skips the network", async () => {
    await sendEvent();
    const network = received;
    received = [];

    spoolSentryEnvelopesTo(spoolDir);
    await sendEvent();

    expect(received).toEqual([]);
    const [entry, ...others] = await listSpooledCrashReports(
      spoolDir,
      Date.now(),
    );
    const [sent, ...more] = network;
    if (entry === undefined || sent === undefined) {
      throw new Error("expected one spooled record and one network request");
    }
    expect([others, more]).toEqual([[], []]);
    const record = await readSpooledCrashReport(spoolDir, entry);
    expect(sent.url).toBe(ENDPOINT);
    expect(record?.url).toBe(ENDPOINT);
    expect(Buffer.from(record?.body ?? [])).toEqual(sent.body);
  });
});
