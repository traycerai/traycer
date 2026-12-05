import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import type { Server, ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createRegistryClient } from "../client";
import { fetchBytes, fetchText } from "../fetch-resource";
import {
  closeFaultServer,
  startFaultServer,
} from "./fault-server-test-helpers";

const manifestUrlMock = vi.hoisted(() => ({ url: "" }));

vi.mock("../../logger", () => ({
  createCliLogger: () => ({
    debug: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
  }),
  errorFromUnknown: (value: unknown) =>
    value instanceof Error ? value : new Error(String(value)),
}));

vi.mock("../manifest-url", () => ({
  resolveManifestUrl: () => ({ url: manifestUrlMock.url }),
}));

// The 1.5.x host feed outgrew the single 1 MiB cap every registry text used to
// share. Feeds (`fetchText`) have their own, larger cap; signatures
// (`fetchBytes`) keep 1 MiB. Every case reads through the real reader, against
// a real local HTTP server or a real file.
const MIB = 1024 * 1024;
const OPTIONS = { signal: null, onHeartbeat: null } as const;
const FIXTURE_PATH = join(
  __dirname,
  "..",
  "..",
  "..",
  "..",
  "..",
  "scripts",
  "native-packaging",
  "fixtures",
  "versions-example.json",
);

let workDir: string;
const servers: Server[] = [];
const openResponses: ServerResponse[] = [];

beforeEach(() => {
  workDir = mkdtempSync(join(tmpdir(), "traycer-feed-read-cap-"));
});

afterEach(async () => {
  // A response the origin never ended is closed first, so no connection
  // outlives the case.
  openResponses.splice(0).forEach((response) => response.end());
  await Promise.all(servers.splice(0).map(closeFaultServer));
  rmSync(workDir, { recursive: true, force: true });
});

// A JSON document of exactly `size` bytes, so a JSON reader accepts it.
function jsonOfSize(size: number): Buffer {
  const prefix = '{"pad":"';
  const suffix = '"}';
  const padding = size - prefix.length - suffix.length;
  return Buffer.from(`${prefix}${"x".repeat(padding)}${suffix}`);
}

// Serves `body` to every request and counts the requests it saw.
async function serve(
  body: Buffer,
): Promise<{ readonly url: string; readonly requests: () => number }> {
  let requests = 0;
  const base = await startFaultServer((_request, response) => {
    requests += 1;
    response.writeHead(200);
    response.end(body);
  }, servers);
  return { url: `${base}/feed.json`, requests: () => requests };
}

// Writes `body` to the first request and never ends the response, so the
// reader can only refuse it while the origin is still withholding EOF.
async function serveWithoutEnding(
  body: Buffer,
): Promise<{ readonly url: string; readonly requests: () => number }> {
  let requests = 0;
  const base = await startFaultServer((_request, response) => {
    requests += 1;
    openResponses.push(response);
    response.writeHead(200);
    response.write(body);
  }, servers);
  return { url: `${base}/feed.json`, requests: () => requests };
}

function writeFeedFile(name: string, body: Buffer): string {
  const path = join(workDir, name);
  writeFileSync(path, body);
  return pathToFileURL(path).href;
}

describe("fetchText reads a registry feed", () => {
  const AT_FEED_CAP = 8 * MIB;
  const OVER_FEED_CAP = AT_FEED_CAP + 1;

  it("returns a feed of exactly 8 MiB whole and unchanged over HTTP", async () => {
    const body = jsonOfSize(AT_FEED_CAP);
    const origin = await serve(body);

    const text = await fetchText(origin.url, OPTIONS);

    expect(text).toBe(body.toString("utf8"));
    expect(origin.requests()).toBe(1);
  });

  it("refuses a feed over 8 MiB before the origin ends the response, without retrying", async () => {
    const origin = await serveWithoutEnding(
      Buffer.alloc(OVER_FEED_CAP + MIB, "x"),
    );

    await expect(fetchText(origin.url, OPTIONS)).rejects.toMatchObject({
      code: "E_REGISTRY_UNAVAILABLE",
      message: expect.stringContaining("exceeded 8388608-byte cap"),
    });
    expect(openResponses.map((response) => response.writableEnded)).toEqual([
      false,
    ]);
    expect(origin.requests()).toBe(1);
  });

  it("returns a file:// feed of exactly 8 MiB whole and unchanged", async () => {
    const body = jsonOfSize(AT_FEED_CAP);

    const text = await fetchText(writeFeedFile("feed.json", body), OPTIONS);

    expect(text).toBe(body.toString("utf8"));
  });

  it("refuses a file:// feed over 8 MiB", async () => {
    const url = writeFeedFile("big.json", Buffer.alloc(OVER_FEED_CAP, "x"));

    await expect(fetchText(url, OPTIONS)).rejects.toMatchObject({
      code: "E_REGISTRY_UNAVAILABLE",
      message: expect.stringContaining("exceeded 8388608-byte cap"),
    });
  });
});

describe("fetchBytes keeps the signature cap", () => {
  it("refuses a body over 1 MiB over HTTP, without retrying", async () => {
    const origin = await serve(Buffer.alloc(MIB + 1, "x"));

    await expect(fetchBytes(origin.url, OPTIONS)).rejects.toMatchObject({
      code: "E_REGISTRY_UNAVAILABLE",
      message: expect.stringContaining("exceeded 1048576-byte cap"),
    });
    expect(origin.requests()).toBe(1);
  });

  it("reads a body of exactly 1 MiB", async () => {
    const body = Buffer.alloc(MIB, "x");
    const origin = await serve(body);

    const bytes = await fetchBytes(origin.url, OPTIONS);

    expect(bytes.equals(body)).toBe(true);
  });

  it("refuses a file:// body over 1 MiB", async () => {
    const url = writeFeedFile("big.minisig", Buffer.alloc(MIB + 1, "x"));

    await expect(fetchBytes(url, OPTIONS)).rejects.toMatchObject({
      code: "E_REGISTRY_UNAVAILABLE",
      message: expect.stringContaining("exceeded 1048576-byte cap"),
    });
  });
});

describe("the registry client reads a host feed over 1 MiB", () => {
  it("parses every version of a feed served over HTTP", async () => {
    const fixture = JSON.parse(readFileSync(FIXTURE_PATH, "utf8"));
    const template = fixture.versions[0];
    const bytesPerEntry = Buffer.byteLength(JSON.stringify(template));
    const entryCount = Math.ceil((MIB + 64 * 1024) / bytesPerEntry);
    const older = Array.from({ length: entryCount }, (_unused, index) => ({
      ...template,
      version: `0.${index + 1}.0`,
    }));
    const body = Buffer.from(
      JSON.stringify({ ...fixture, versions: [template, ...older] }),
    );
    expect(body.byteLength).toBeGreaterThan(MIB);
    const origin = await serve(body);
    manifestUrlMock.url = origin.url;
    const client = await createRegistryClient({
      environment: "production",
      transport: null,
      onProgress: () => undefined,
      requireTrustedKeys: false,
    });

    const manifest = await client.fetchManifest();

    expect(manifest.versions).toHaveLength(entryCount + 1);
    expect(manifest.latest).toBe(template.version);
    expect(origin.requests()).toBe(1);
  });
});
