import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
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
const GENERATION = { "x-goog-generation": "1" };

interface Answer {
  readonly status: number;
  readonly headers: Record<string, string>;
  readonly body: string;
}

let answers: Map<string, Answer>;
let requests: Array<{ url: string; cache: RequestCache | undefined }>;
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
  // The whole network: what is not in `answers` is absent.
  vi.stubGlobal(
    "fetch",
    (input: string | URL | Request, init: RequestInit | undefined) => {
      const url = input instanceof Request ? input.url : String(input);
      requests.push({ url, cache: init?.cache });
      const answer = answers.get(url);
      return Promise.resolve(
        answer === undefined
          ? new Response(null, { status: 404 })
          : new Response(answer.body, answer),
      );
    },
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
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

function feedBody(
  feed: string,
  policyRevision: number,
  signer: FeedSigningKey,
  mldsa: (envelope: Envelope) => unknown,
): string {
  const envelope: Envelope = JSON.parse(
    signFeedPayload(
      JSON.stringify(feedPayload({ feed, policyRevision })),
      signer,
    ),
  );
  return JSON.stringify({ ...envelope, mldsa: mldsa(envelope) });
}

const valid = (envelope: Envelope) => countersign(envelope, mldsaKey);

function url(origin: string, feed: string): string {
  return `${origin}/${feed}/versions.signed.json`;
}

// Serves both feeds at the authority, the host's countersignature as
// `hostMldsa` makes it.
function serveFeeds(
  signer: FeedSigningKey,
  hostMldsa: (envelope: Envelope) => unknown,
): void {
  for (const [feed, revision, mldsa] of [
    ["host", 17, hostMldsa],
    ["cli", 23, valid],
  ] as const) {
    answers.set(url(AUTHORITY, feed), {
      status: 200,
      headers: GENERATION,
      body: feedBody(feed, revision, signer, mldsa),
    });
  }
}

function serveHost(change: (served: Answer) => Answer): void {
  serveFeeds(minisignKey, valid);
  const served = answers.get(url(AUTHORITY, "host"));
  if (served === undefined) throw new Error("no host feed to change");
  answers.set(url(AUTHORITY, "host"), change(served));
}

describe("readFeedFloors", () => {
  it("returns the authority's revisions, read uncached from it alone", async () => {
    serveFeeds(minisignKey, valid);
    // A delivery origin that serves other, equally well signed, revisions.
    config.releaseCdnBaseUrl = "https://delivery.example";
    for (const feed of ["host", "cli"]) {
      answers.set(url(config.releaseCdnBaseUrl, feed), {
        status: 200,
        headers: GENERATION,
        body: feedBody(feed, 5, minisignKey, valid),
      });
    }

    await expect(readFeedFloors(keysFile, BUCKET)).resolves.toEqual({
      hostFeedFloor: "17",
      cliFeedFloor: "23",
    });
    expect(requests).toEqual([
      { url: url(AUTHORITY, "host"), cache: "no-store" },
      { url: url(AUTHORITY, "cli"), cache: "no-store" },
    ]);
  });

  // Each answer still carries the validly signed feed, so only the named
  // property can refuse it.
  it.each<readonly [string, (served: Answer) => Answer, RegExp]>([
    [
      "names no generation",
      (served) => ({ ...served, headers: {} }),
      /names no object generation/,
    ],
    ["is a 404", (served) => ({ ...served, status: 404 }), /HTTP 404/],
    ["is a 500", (served) => ({ ...served, status: 500 }), /HTTP 500/],
    [
      "is over 8 MiB",
      (served) => ({
        ...served,
        body: served.body + " ".repeat(8 * 1024 * 1024),
      }),
      /exceeds the 8388608-byte feed bound/,
    ],
  ])(
    "refuses an authority answer that %s",
    async (_name, change, message) => {
      serveHost(change);

      await expect(readFeedFloors(keysFile, BUCKET)).rejects.toThrow(message);
    },
    30_000,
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
