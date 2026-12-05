import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const paths = vi.hoisted(() => ({ cliHome: "" }));

vi.mock("../../store/paths", async (importActual) => {
  const actual = await importActual<typeof import("../../store/paths")>();
  return { ...actual, cliSharedHomeDir: () => paths.cliHome };
});

import { config } from "../../config";
import { currentHostPlatformKey } from "../../registry/platform-key";
import {
  makeKey,
  makeSignatureFile,
  type GeneratedKey,
} from "../../registry/__tests__/minisign-test-helpers";
import {
  MALFORMED_OBJECTS,
  makeMldsaKey,
  mldsaSidecar,
  mldsaSignature,
  withNonUtf8Comment,
  type MldsaKey,
} from "../../registry/__tests__/mldsa-test-helpers";
import {
  readBundledHostDescriptor,
  verifyBundledHostArchive,
} from "../bundled-descriptor";

const ARCHIVE = Buffer.from("throwaway signed host archive");

let root: string;
let archivePath: string;
let descriptorPath: string;
let minisignKey: GeneratedKey;
let mldsaKey: MldsaKey;
let originalPin: string | null;
let originalPubkeys: readonly string[];
let originalMldsaPubkeys: readonly string[];

function minisign(content: Uint8Array, prehashed: boolean): string {
  return makeSignatureFile({
    message: content,
    key: minisignKey,
    trustedComment: "traycer-host fixture",
    prehashed,
  });
}

// Writes `path.minisig` and its countersignature over the file's bytes.
function signFile(path: string, prehashed: boolean): string {
  const content = readFileSync(path);
  const signature = minisign(content, prehashed);
  writeFileSync(`${path}.minisig`, signature);
  writeFileSync(
    `${path}.minisig.mldsa`,
    mldsaSidecar(content, signature, mldsaKey),
  );
  return signature;
}

async function verifyBundle(): Promise<string> {
  const descriptor = await readBundledHostDescriptor(archivePath);
  const verified = await verifyBundledHostArchive(archivePath, descriptor);
  return verified.archiveSha256;
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "traycer-bundled-mldsa-"));
  paths.cliHome = root;
  archivePath = join(root, "host-runtime.tar.gz");
  descriptorPath = join(
    root,
    `host-runtime-${currentHostPlatformKey()}.descriptor.json`,
  );
  minisignKey = makeKey();
  mldsaKey = makeMldsaKey();
  originalPin = config.supportedHostVersion;
  originalPubkeys = config.hostTrustedPubkeys;
  originalMldsaPubkeys = config.hostTrustedMldsaPubkeys;
  config.supportedHostVersion = null;
  config.hostTrustedPubkeys = [minisignKey.trustedPublicKey.raw];
  config.hostTrustedMldsaPubkeys = [mldsaKey.publicKeyText];
  writeFileSync(archivePath, ARCHIVE);
  writeFileSync(
    descriptorPath,
    JSON.stringify({
      version: "1.5.3",
      platformKey: currentHostPlatformKey(),
      sha256: createHash("sha256").update(ARCHIVE).digest("hex"),
      sizeBytes: ARCHIVE.byteLength,
      publicKeyId: minisignKey.trustedPublicKey.keyId,
      requiredCliVersion: null,
      minimumEpoch: 2,
      storeFormats: { chatDb: 22 },
      canonicalUrl: "https://releases.example.invalid/host/runtime.tar.gz",
    }),
  );
  signFile(descriptorPath, true);
  signFile(archivePath, true);
});

afterEach(() => {
  config.supportedHostVersion = originalPin;
  config.hostTrustedPubkeys = originalPubkeys;
  config.hostTrustedMldsaPubkeys = originalMldsaPubkeys;
  rmSync(root, { recursive: true, force: true });
});

describe("bundled host countersignature", () => {
  it.each([
    ["prehashed", true],
    ["pure", false],
  ])("accepts sidecars over %s minisign signatures", async (_name, mode) => {
    signFile(descriptorPath, mode);
    signFile(archivePath, mode);

    await expect(verifyBundle()).resolves.toBe(
      createHash("sha256").update(ARCHIVE).digest("hex"),
    );
  });

  it("covers each minisig's exact bytes, not its decoded text", async () => {
    for (const path of [descriptorPath, archivePath]) {
      const content = readFileSync(path);
      const signature = withNonUtf8Comment(minisign(content, true));
      writeFileSync(`${path}.minisig`, signature);
      writeFileSync(
        `${path}.minisig.mldsa`,
        mldsaSidecar(content, signature, mldsaKey),
      );
    }

    await expect(verifyBundle()).resolves.toMatch(/^[0-9a-f]{64}$/);
  });

  it("refuses a descriptor without its sidecar", async () => {
    rmSync(`${descriptorPath}.minisig.mldsa`);

    await expect(readBundledHostDescriptor(archivePath)).rejects.toMatchObject({
      code: "E_HOST_VERIFY_FAILED",
    });
  });

  const archiveSidecarCases: ReadonlyArray<
    readonly [string, (signature: string) => string | null]
  > = [
    ["is missing", () => null],
    ["is not JSON", () => "not json\n"],
    [
      "spans two lines",
      (signature) =>
        JSON.stringify(mldsaSignature(ARCHIVE, signature, mldsaKey), null, 1),
    ],
    ...MALFORMED_OBJECTS.map(
      ([name, spoil]) =>
        [
          `has ${name}`,
          (signature: string) =>
            JSON.stringify(spoil(mldsaSignature(ARCHIVE, signature, mldsaKey))),
        ] as const,
    ),
    [
      "names an untrusted key",
      (signature) => mldsaSidecar(ARCHIVE, signature, makeMldsaKey()),
    ],
    [
      "was signed by another key under the trusted key id",
      (signature) =>
        mldsaSidecar(ARCHIVE, signature, {
          ...makeMldsaKey(),
          keyId: mldsaKey.keyId,
        }),
    ],
    [
      "covers different content",
      (signature) =>
        mldsaSidecar(Buffer.from("other bytes"), signature, mldsaKey),
    ],
    [
      "covers another valid minisig of the same file",
      () =>
        mldsaSidecar(
          ARCHIVE,
          makeSignatureFile({
            message: ARCHIVE,
            key: minisignKey,
            trustedComment: "another trusted comment",
            prehashed: true,
          }),
          mldsaKey,
        ),
    ],
  ];

  it.each(archiveSidecarCases)(
    "refuses an archive whose sidecar %s",
    async (_name, build) => {
      const descriptor = await readBundledHostDescriptor(archivePath);
      const sidecarPath = `${archivePath}.minisig.mldsa`;
      const sidecar = build(readFileSync(`${archivePath}.minisig`, "utf8"));
      if (sidecar === null) rmSync(sidecarPath);
      else writeFileSync(sidecarPath, sidecar);

      await expect(
        verifyBundledHostArchive(archivePath, descriptor),
      ).rejects.toMatchObject({ code: "E_HOST_VERIFY_FAILED" });
    },
  );

  it("needs no sidecars in a build that bakes no ML-DSA key", async () => {
    config.hostTrustedMldsaPubkeys = [];
    rmSync(`${descriptorPath}.minisig.mldsa`);
    rmSync(`${archivePath}.minisig.mldsa`);

    await expect(verifyBundle()).resolves.toMatch(/^[0-9a-f]{64}$/);
  });
});
