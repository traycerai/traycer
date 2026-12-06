import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import type { Server, ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const paths = vi.hoisted(() => ({ cliHome: "" }));

vi.mock("../../store/paths", async (importActual) => {
  const actual = await importActual<typeof import("../../store/paths")>();
  return { ...actual, cliSharedHomeDir: () => paths.cliHome };
});

import { config } from "../../config";
import { readFeedFloors } from "../feed-floors";
import {
  closeFaultServer,
  startFaultServer,
} from "./fault-server-test-helpers";
import { archiveManifestData } from "./manifest-test-helpers";
import {
  makeMldsaKey,
  mldsaSignature,
  type MldsaKey,
  type MldsaSignatureObject,
} from "./mldsa-test-helpers";
import {
  createFeedSigningKey,
  feedPayload,
  signFeedPayload,
  type FeedSigningKey,
} from "./signed-feed-test-helpers";

const BUCKET = "test-feed-authority";
const AUTHORITY = `https://storage.googleapis.com/${BUCKET}`;
const GENERATIONS = { host: "1700000000000001", cli: "1700000000000002" };

interface Answer {
  readonly status: number;
  readonly body: string;
}

let answers: Map<string, Answer>;
let requests: string[];
// Pinned reads that go to a real local origin instead of `answers`.
let streamed: Map<string, string>;
const servers: Server[] = [];
let minisignKey: FeedSigningKey;
let mldsaKey: MldsaKey;
let keysFile: string;
let originalEnvironment: string;
let originalCdnBaseUrl: string;
let originalPubkeys: readonly string[];
let originalHostFloor: string | null;
let originalCliFloor: string | null;

beforeEach(() => {
  paths.cliHome = mkdtempSync(join(tmpdir(), "traycer-feed-floors-"));
  keysFile = join(paths.cliHome, "mldsa-public-keys.json");
  minisignKey = createFeedSigningKey();
  mldsaKey = makeMldsaKey();
  originalEnvironment = config.environment;
  originalCdnBaseUrl = config.releaseCdnBaseUrl;
  originalPubkeys = config.hostTrustedPubkeys;
  originalHostFloor = config.hostFeedFloor;
  originalCliFloor = config.cliFeedFloor;
  config.environment = "production";
  config.hostTrustedPubkeys = [minisignKey.publicKeyText];
  config.hostFeedFloor = null;
  config.cliFeedFloor = null;
  writeKeys({ production: [mldsaKey.publicKeyText] });
  answers = new Map();
  requests = [];
  streamed = new Map();
  const localFetch = globalThis.fetch;
  // The whole network: what is not in `answers` is absent.
  vi.stubGlobal(
    "fetch",
    (input: string | URL | Request, init: RequestInit | undefined) => {
      const url = input instanceof Request ? input.url : String(input);
      requests.push(url);
      const local = streamed.get(url);
      if (local !== undefined) return localFetch(local, init);
      const answer = answers.get(url);
      return Promise.resolve(
        answer === undefined
          ? new Response(null, { status: 404 })
          : new Response(answer.body, answer),
      );
    },
  );
});

afterEach(async () => {
  vi.unstubAllGlobals();
  await Promise.all(servers.splice(0).map(closeFaultServer));
  config.environment = originalEnvironment;
  config.releaseCdnBaseUrl = originalCdnBaseUrl;
  config.hostTrustedPubkeys = originalPubkeys;
  config.hostFeedFloor = originalHostFloor;
  config.cliFeedFloor = originalCliFloor;
  rmSync(paths.cliHome, { recursive: true, force: true });
});

function writeKeys(document: unknown): void {
  writeFileSync(keysFile, JSON.stringify(document), "utf8");
}

interface Envelope {
  readonly payload: string;
  readonly signature: string;
}

function countersign(envelope: Envelope, key: MldsaKey): MldsaSignatureObject {
  return mldsaSignature(Buffer.from(envelope.payload), envelope.signature, key);
}

// A payload the runtime accepts for either feed: one version, named `latest`.
const RELEASES = archiveManifestData(
  "https://example.invalid",
  "0".repeat(16),
  [],
);

function feedBody(
  feed: string,
  policyRevision: number,
  signer: FeedSigningKey,
  mldsa: (envelope: Envelope) => unknown,
  releases: Record<string, unknown>,
): string {
  const envelope: Envelope = JSON.parse(
    signFeedPayload(
      JSON.stringify(feedPayload({ ...releases, feed, policyRevision })),
      signer,
    ),
  );
  return JSON.stringify({ ...envelope, mldsa: mldsa(envelope) });
}

const valid = (envelope: Envelope) => countersign(envelope, mldsaKey);

type Feed = keyof typeof GENERATIONS;

function metadataUrl(feed: Feed): string {
  return `https://storage.googleapis.com/storage/v1/b/${BUCKET}/o/${feed}%2Fversions.signed.json?fields=generation`;
}

function objectUrl(feed: Feed): string {
  return `${AUTHORITY}/${feed}/versions.signed.json`;
}

function pinnedUrl(feed: Feed, generation: string): string {
  return `${objectUrl(feed)}?generation=${generation}`;
}

function serve(url: string, body: string): void {
  answers.set(url, { status: 200, body });
}

// Serves both feeds' live generation and the object pinned to it, the host's
// countersignature as `hostMldsa` makes it.
function serveFeeds(
  signer: FeedSigningKey,
  hostMldsa: (envelope: Envelope) => unknown,
): void {
  for (const [feed, revision, mldsa] of [
    ["host", 17, hostMldsa],
    ["cli", 23, valid],
  ] as const) {
    const generation = GENERATIONS[feed];
    serve(metadataUrl(feed), JSON.stringify({ generation }));
    serve(
      pinnedUrl(feed, generation),
      feedBody(feed, revision, signer, mldsa, RELEASES),
    );
  }
}

describe("readFeedFloors", () => {
  it("reads each feed's live generation, then exactly that generation", async () => {
    serveFeeds(minisignKey, valid);
    // A delivery origin that serves other, equally well signed, revisions.
    config.releaseCdnBaseUrl = "https://delivery.example";
    for (const feed of ["host", "cli"] as const) {
      serve(
        `${config.releaseCdnBaseUrl}/${feed}/versions.signed.json`,
        feedBody(feed, 5, minisignKey, valid, RELEASES),
      );
    }

    await expect(readFeedFloors(keysFile, BUCKET)).resolves.toEqual({
      hostFeedFloor: "17",
      cliFeedFloor: "23",
    });
    expect(requests).toEqual([
      metadataUrl("host"),
      pinnedUrl("host", GENERATIONS.host),
      metadataUrl("cli"),
      pinnedUrl("cli", GENERATIONS.cli),
    ]);
  });

  it("takes the live generation's revision over older copies", async () => {
    serveFeeds(minisignKey, valid);
    // What a cached public read, or an older generation, would still return.
    const older = feedBody("host", 16, minisignKey, valid, RELEASES);
    serve(objectUrl("host"), older);
    serve(pinnedUrl("host", "1600000000000000"), older);

    await expect(readFeedFloors(keysFile, BUCKET)).resolves.toMatchObject({
      hostFeedFloor: "17",
    });
  });

  it("refuses when the live generation cannot be read, despite older copies", async () => {
    serveFeeds(minisignKey, valid);
    const older = feedBody("host", 16, minisignKey, valid, RELEASES);
    serve(objectUrl("host"), older);
    serve(pinnedUrl("host", "1600000000000000"), older);
    answers.delete(pinnedUrl("host", GENERATIONS.host));

    await expect(readFeedFloors(keysFile, BUCKET)).rejects.toThrow("404");
    expect(requests).toContain(pinnedUrl("host", GENERATIONS.host));
  });

  it("refuses a pinned read that answers 500", async () => {
    serveFeeds(minisignKey, valid);
    const url = pinnedUrl("host", GENERATIONS.host);
    answers.set(url, { status: 500, body: answers.get(url)?.body ?? "" });

    await expect(readFeedFloors(keysFile, BUCKET)).rejects.toThrow("500");
  }, 30_000);

  const noGeneration = "the response names no object generation";

  it.each<readonly [string, number, string, string]>([
    ["is JSON null", 200, "null", noGeneration],
    ["is an array", 200, "[]", noGeneration],
    ["is not JSON", 200, "not json", noGeneration],
    ["names no generation", 200, "{}", noGeneration],
    ["gives a numeric generation", 200, '{"generation":7}', noGeneration],
    ["gives generation 0", 200, '{"generation":"0"}', noGeneration],
    ["gives a non-decimal one", 200, '{"generation":"7a"}', noGeneration],
    ["is a 404", 404, '{"generation":"7"}', "404"],
    ["is a 401", 401, '{"generation":"7"}', "401"],
  ])(
    "refuses metadata that %s, reading no object",
    async (_name, status, body, message) => {
      serveFeeds(minisignKey, valid);
      answers.set(metadataUrl("host"), { status, body });

      await expect(readFeedFloors(keysFile, BUCKET)).rejects.toThrow(message);
      expect(requests.filter((url) => url !== metadataUrl("host"))).toEqual([]);
    },
    30_000,
  );

  it("stops reading an object that runs past the feed bound", async () => {
    serveFeeds(minisignKey, valid);
    const url = pinnedUrl("host", GENERATIONS.host);
    // A valid envelope, then padding: only the bound can refuse it.
    const head = answers.get(url)?.body ?? "";
    const chunk = Buffer.alloc(64 * 1024, " ");
    const total = 16 * 1024 * 1024;
    const written: Array<Promise<number>> = [];
    const stream = async (response: ServerResponse): Promise<number> => {
      const closed = new Promise<void>((resolve) => {
        response.once("close", resolve);
      });
      let bytes = 0;
      response.write(head);
      while (bytes < total && !response.destroyed) {
        bytes += chunk.length;
        if (!response.write(chunk)) {
          await Promise.race([
            closed,
            new Promise((resolve) => response.once("drain", resolve)),
          ]);
        }
      }
      response.end();
      await closed;
      return bytes;
    };
    const origin = await startFaultServer((_request, response) => {
      written.push(stream(response));
    }, servers);
    streamed.set(url, origin);

    await expect(readFeedFloors(keysFile, BUCKET)).rejects.toThrow(/8388608/);
    expect(written.length).toBeGreaterThan(0);
    for (const bytes of await Promise.all(written)) {
      expect(bytes).toBeLessThan(total);
    }
  }, 60_000);

  // Signed in full under both keys, so only the payload can refuse it.
  it.each<readonly [Feed, string, Record<string, unknown>, RegExp]>([
    [
      "host",
      "names a latest it does not list",
      { latest: "1.5.0", versions: [] },
      /host registry manifest .* does not appear in versions/,
    ],
    [
      "cli",
      "lists two versions",
      {
        ...RELEASES,
        versions: [RELEASES.versions, RELEASES.versions].flat(),
      },
      /cli registry: manifest .* has invalid shape/,
    ],
  ])(
    "gives no floor from a signed %s feed that %s",
    async (feed, _name, releases, message) => {
      serveFeeds(minisignKey, valid);
      serve(
        pinnedUrl(feed, GENERATIONS[feed]),
        feedBody(feed, 30, minisignKey, valid, releases),
      );

      await expect(readFeedFloors(keysFile, BUCKET)).rejects.toMatchObject({
        code: "E_REGISTRY_UNAVAILABLE",
        message: expect.stringMatching(message),
      });
    },
  );

  it.each(["Bad_Bucket", ""])(
    "refuses the bucket name '%s' before any fetch",
    async (bucket) => {
      await expect(readFeedFloors(keysFile, bucket)).rejects.toThrow(
        "is not a bucket name",
      );
      expect(requests).toEqual([]);
    },
  );

  // `undefined` is dropped by JSON.stringify: the field is absent.
  it.each<readonly [string, (envelope: Envelope) => unknown]>([
    ["no mldsa field", () => undefined],
    [
      "a countersignature by another key",
      (envelope) =>
        countersign(envelope, { ...makeMldsaKey(), keyId: mldsaKey.keyId }),
    ],
    [
      "a flipped signature byte",
      (envelope) => {
        const valid = countersign(envelope, mldsaKey);
        const bytes = Buffer.from(valid.sig, "base64");
        bytes[100] ^= 1;
        return { ...valid, sig: bytes.toString("base64") };
      },
    ],
  ])("refuses a feed with %s", async (_name, mldsa) => {
    serveFeeds(minisignKey, mldsa);

    await expect(readFeedFloors(keysFile, BUCKET)).rejects.toThrow(
      "FEED_SIGNATURE_INVALID",
    );
  });

  it("refuses a feed signed by an untrusted minisign key", async () => {
    serveFeeds(createFeedSigningKey(), valid);

    await expect(readFeedFloors(keysFile, BUCKET)).rejects.toThrow(
      "FEED_SIGNATURE_INVALID",
    );
  });

  it.each([
    ["an empty list", { production: [] }, /lists no production/],
    ["no production list", { staging: ["x"] }, /lists no production/],
    ["an array document", ["x"], /lists no production/],
    ["a non-string entry", { production: [7] }, /not a string/],
    [
      "a key that is not 1952 bytes",
      { production: [Buffer.alloc(1951, 1).toString("base64")] },
      /1952-byte/,
    ],
  ])("refuses a key file with %s", async (_name, document, message) => {
    writeKeys(document);

    await expect(readFeedFloors(keysFile, BUCKET)).rejects.toThrow(message);
  });
});
