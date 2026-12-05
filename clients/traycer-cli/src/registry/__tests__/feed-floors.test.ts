import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import type { Server } from "node:http";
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

let minisignKey: FeedSigningKey;
let mldsaKey: MldsaKey;
let keysFile: string;
let originalEnvironment: string;
let originalCdnBaseUrl: string;
let originalPubkeys: readonly string[];
let originalHostFloor: string | null;
let originalCliFloor: string | null;
const servers: Server[] = [];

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
  // A refused feed is retried at the public fallback origin: answer it as
  // absent, and let only the local origin through.
  const localFetch = globalThis.fetch;
  vi.stubGlobal(
    "fetch",
    (input: string | URL | Request, init: RequestInit | undefined) =>
      new URL(input instanceof Request ? input.url : input).hostname ===
      "127.0.0.1"
        ? localFetch(input, init)
        : Promise.resolve(new Response(null, { status: 404 })),
  );
});

afterEach(async () => {
  vi.unstubAllGlobals();
  config.environment = originalEnvironment;
  config.releaseCdnBaseUrl = originalCdnBaseUrl;
  config.hostTrustedPubkeys = originalPubkeys;
  config.hostFeedFloor = originalHostFloor;
  config.cliFeedFloor = originalCliFloor;
  await Promise.all(servers.splice(0).map(closeFaultServer));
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

// Serves both feeds, the host's countersignature as `hostMldsa` makes it.
async function serveFeeds(
  signer: FeedSigningKey,
  hostMldsa: (envelope: Envelope) => unknown,
): Promise<void> {
  const body = (
    feed: string,
    policyRevision: number,
    mldsa: (envelope: Envelope) => unknown,
  ): string => {
    const envelope: Envelope = JSON.parse(
      signFeedPayload(
        JSON.stringify(feedPayload({ feed, policyRevision })),
        signer,
      ),
    );
    return JSON.stringify({ ...envelope, mldsa: mldsa(envelope) });
  };
  const host = body("host", 17, hostMldsa);
  const cli = body("cli", 23, (envelope) => countersign(envelope, mldsaKey));
  config.releaseCdnBaseUrl = await startFaultServer((request, response) => {
    response.end(request.url?.startsWith("/host/") === true ? host : cli);
  }, servers);
}

describe("readFeedFloors", () => {
  it("returns each feed's verified policy revision", async () => {
    await serveFeeds(minisignKey, (envelope) =>
      countersign(envelope, mldsaKey),
    );

    await expect(readFeedFloors(keysFile)).resolves.toEqual({
      hostFeedFloor: "17",
      cliFeedFloor: "23",
    });
  });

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
    await serveFeeds(minisignKey, mldsa);

    await expect(readFeedFloors(keysFile)).rejects.toThrow(
      "FEED_SIGNATURE_INVALID",
    );
  });

  it("refuses a feed signed by an untrusted minisign key", async () => {
    await serveFeeds(createFeedSigningKey(), (envelope) =>
      countersign(envelope, mldsaKey),
    );

    await expect(readFeedFloors(keysFile)).rejects.toThrow(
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

    await expect(readFeedFloors(keysFile)).rejects.toThrow(message);
  });
});
