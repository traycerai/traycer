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
import { verifyArchivedCliFeed } from "../cli-versions";
import { readSignedFeed } from "../signed-feed";
import { loadTrustedKeys } from "../trusted-keys";
import {
  MALFORMED_OBJECTS,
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
let originalEnvironment: string;
let originalHostFloor: string | null;
let originalPubkeys: readonly string[];
let originalMldsaPubkeys: readonly string[];

beforeEach(() => {
  paths.cliHome = mkdtempSync(join(tmpdir(), "traycer-mldsa-feed-"));
  minisignKey = createFeedSigningKey();
  mldsaKey = makeMldsaKey();
  originalEnvironment = config.environment;
  originalHostFloor = config.hostFeedFloor;
  originalPubkeys = config.hostTrustedPubkeys;
  originalMldsaPubkeys = config.hostTrustedMldsaPubkeys;
  config.environment = "production";
  config.hostFeedFloor = null;
  config.hostTrustedPubkeys = [minisignKey.publicKeyText];
  config.hostTrustedMldsaPubkeys = [mldsaKey.publicKeyText];
});

afterEach(() => {
  config.environment = originalEnvironment;
  config.hostFeedFloor = originalHostFloor;
  config.hostTrustedPubkeys = originalPubkeys;
  config.hostTrustedMldsaPubkeys = originalMldsaPubkeys;
  rmSync(paths.cliHome, { recursive: true, force: true });
});

interface SignedEnvelope {
  readonly payload: string;
  readonly keyId: string;
  readonly signature: string;
}

function signedEnvelope(overrides: Record<string, unknown>): SignedEnvelope {
  return JSON.parse(
    signFeedPayload(JSON.stringify(feedPayload(overrides)), minisignKey),
  );
}

function countersign(
  envelope: SignedEnvelope,
  key: MldsaKey,
): MldsaSignatureObject {
  return mldsaSignature(Buffer.from(envelope.payload), envelope.signature, key);
}

async function readHostFeed(body: string): Promise<Record<string, unknown>> {
  return readSignedFeed({
    feed: "host",
    trustedKeySet: await loadTrustedKeys(),
    urls: ["https://feed.example.invalid/versions.signed.json"],
    fetchDocument: async () => body,
    signal: null,
    onHeartbeat: null,
  });
}

function cliEnvelope(): SignedEnvelope {
  return signedEnvelope({
    feed: "cli",
    latest: "1.5.0",
    versions: [
      {
        version: "1.5.0",
        releaseNotesUrl: "https://example.com/notes/1.5.0",
        platforms: {},
      },
    ],
  });
}

// `undefined` is dropped by JSON.stringify, which models an absent field.
const BAD_FIELDS: ReadonlyArray<
  readonly [string, (envelope: SignedEnvelope) => unknown]
> = [
  ["is missing", () => undefined],
  ["is not an object", () => "not a signature"],
  ...MALFORMED_OBJECTS.map(
    ([name, spoil]) =>
      [
        `has ${name}`,
        (envelope: SignedEnvelope) => spoil(countersign(envelope, mldsaKey)),
      ] as const,
  ),
  [
    "names an untrusted key",
    (envelope) => countersign(envelope, makeMldsaKey()),
  ],
  [
    "was signed by another key under the trusted key id",
    (envelope) =>
      countersign(envelope, { ...makeMldsaKey(), keyId: mldsaKey.keyId }),
  ],
  [
    "covers a different minisign signature string",
    (envelope) =>
      countersign(
        { ...envelope, signature: `${envelope.signature}\n` },
        mldsaKey,
      ),
  ],
];

describe("signed feed countersignature", () => {
  it("accepts a valid mldsa field from both feed readers", async () => {
    const host = signedEnvelope({});
    const cli = cliEnvelope();

    await expect(
      readHostFeed(
        JSON.stringify({ ...host, mldsa: countersign(host, mldsaKey) }),
      ),
    ).resolves.toMatchObject({ latest: "1.5.0" });
    await expect(
      verifyArchivedCliFeed(
        JSON.stringify({ ...cli, mldsa: countersign(cli, mldsaKey) }),
      ),
    ).resolves.toMatchObject({ version: "1.5.0" });
  });

  it.each(BAD_FIELDS)(
    "refuses a live feed whose mldsa field %s",
    async (_name, build) => {
      const envelope = signedEnvelope({});

      await expect(
        readHostFeed(JSON.stringify({ ...envelope, mldsa: build(envelope) })),
      ).rejects.toThrow("release feed: FEED_SIGNATURE_INVALID");
    },
  );

  it("refuses an archived CLI feed with no mldsa field", async () => {
    await expect(
      verifyArchivedCliFeed(JSON.stringify(cliEnvelope())),
    ).rejects.toThrow("release feed: FEED_SIGNATURE_INVALID");
  });

  it("ignores a garbage mldsa field in a build that bakes no key", async () => {
    config.hostTrustedMldsaPubkeys = [];

    await expect(
      readHostFeed(JSON.stringify({ ...signedEnvelope({}), mldsa: "garbage" })),
    ).resolves.toMatchObject({ latest: "1.5.0" });
  });
});

describe("ML-DSA key overlay", () => {
  function writeOverlay(lines: readonly string[]): void {
    writeFileSync(
      join(paths.cliHome, "host-trusted-mldsa-pubkeys"),
      `${lines.join("\n")}\n`,
    );
  }

  function readSignedBy(key: MldsaKey): Promise<Record<string, unknown>> {
    const envelope = signedEnvelope({});
    return readHostFeed(
      JSON.stringify({ ...envelope, mldsa: countersign(envelope, key) }),
    );
  }

  it("adds a key to a build that bakes one", async () => {
    const operatorKey = makeMldsaKey();
    writeOverlay([operatorKey.publicKeyText]);

    await expect(readSignedBy(operatorKey)).resolves.toMatchObject({
      latest: "1.5.0",
    });
  });

  it("switches nothing on in a build that bakes none", async () => {
    config.hostTrustedMldsaPubkeys = [];
    writeOverlay([makeMldsaKey().publicKeyText]);

    await expect(
      readHostFeed(JSON.stringify(signedEnvelope({}))),
    ).resolves.toMatchObject({ latest: "1.5.0" });
  });

  it("skips a malformed line and keeps the baked and later keys", async () => {
    const operatorKey = makeMldsaKey();
    writeOverlay(["not-a-key", operatorKey.publicKeyText]);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);

    try {
      await expect(readSignedBy(mldsaKey)).resolves.toMatchObject({
        latest: "1.5.0",
      });
      const trusted = await loadTrustedKeys();
      expect(trusted.mldsaKeys?.map((key) => key.keyId)).toEqual([
        mldsaKey.keyId,
        operatorKey.keyId,
      ]);
    } finally {
      warn.mockRestore();
    }
  });

  it.each([
    ["a malformed entry", ["not-a-key"], false],
    ["a blank entry alone", [""], false],
    ["a comment entry alone", ["#comment"], false],
    ["a blank entry beside a key", [""], true],
    ["a comment entry beside a key", ["#comment"], true],
  ])("refuses to load %s in the baked list", async (_name, bad, withKey) => {
    config.hostTrustedMldsaPubkeys = withKey
      ? [mldsaKey.publicKeyText, ...bad]
      : bad;

    await expect(loadTrustedKeys()).rejects.toMatchObject({
      code: "E_CONFIG_INVALID",
    });
  });
});
