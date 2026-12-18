import { generateKeyPairSync } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  browserSessionsServerFrameSchema,
  browserSessionsClientFrameSchema,
  browserSessionsV27,
  browserSessionsV28,
  canonicalDesktopIdentityAttestBytes,
  canonicalHybridDesktopIdentityAttestBytes,
  projectBrowserSessionsClientFrameToV26,
  projectBrowserSessionsClientFrameToV27,
  projectBrowserSessionsServerFrameToV26,
  projectBrowserSessionsServerFrameToV27,
} from "@traycer/protocol/host/browser/contracts";
import { hostStreamRpcRegistry } from "@traycer/protocol/host/registry";
import {
  ML_DSA_65_PUBLIC_KEY_BYTES,
  ML_DSA_65_SIGNATURE_BYTES,
} from "@traycer/protocol/crypto/ml-dsa65";

const HOST_ID = "host-1";
const NONCE = Buffer.alloc(32, 7).toString("base64");
const ML_DSA_PUBLIC_KEY = Buffer.alloc(
  ML_DSA_65_PUBLIC_KEY_BYTES,
  0x11,
).toString("base64");
const ML_DSA_SIGNATURE = Buffer.alloc(ML_DSA_65_SIGNATURE_BYTES, 0x22).toString(
  "base64",
);

const legacyPair = generateKeyPairSync("ed25519");
const LEGACY_PUBLIC_KEY = legacyPair.publicKey
  .export({ format: "der", type: "spki" })
  .toString("base64");
const LEGACY_SIGNATURE = Buffer.alloc(64, 0x33).toString("base64");

const hybridChallenge = {
  kind: "desktopIdentityHybridChallenge",
  hasBinaryPayload: false,
  requestId: "request-1",
  nonce: NONCE,
} as const;

const hybridAttest = {
  kind: "desktopIdentityHybridAttest",
  hasBinaryPayload: false,
  requestId: "request-1",
  publicKey: LEGACY_PUBLIC_KEY,
  keystoreId: "slot-1",
  signature: LEGACY_SIGNATURE,
  mlDsaPublicKey: ML_DSA_PUBLIC_KEY,
  mlDsaSignature: ML_DSA_SIGNATURE,
  jarEligible: true,
} as const;

const EXISTING_MINORS = [0, 1, 2, 3, 4, 5, 6, 7] as const;

describe("browser.sessions@2.8 hybrid desktop identity contract", () => {
  it("registers 2.8 after every existing minor without changing older contracts", () => {
    const line = hostStreamRpcRegistry["browser.sessions"][2];
    expect(line.latestMinor).toBe(10);
    expect(line.versions[8]?.contract).toBe(browserSessionsV28);
    expect(browserSessionsV28.schemaVersion).toEqual({ major: 2, minor: 8 });
  });

  it("keeps the old challenge and proof on every existing minor and rejects the new frame kinds there", () => {
    const oldChallenge = {
      kind: "desktopIdentityChallenge",
      hasBinaryPayload: false,
      requestId: "request-1",
      nonce: NONCE,
    } as const;
    const oldAttest = {
      kind: "desktopIdentityAttest",
      hasBinaryPayload: false,
      requestId: "request-1",
      publicKey: LEGACY_PUBLIC_KEY,
      keystoreId: "slot-1",
      signature: LEGACY_SIGNATURE,
      jarEligible: true,
    } as const;

    for (const minor of EXISTING_MINORS) {
      const contract =
        hostStreamRpcRegistry["browser.sessions"][2].versions[minor].contract;
      expect(contract.serverFrameSchema.safeParse(oldChallenge).success).toBe(
        true,
      );
      expect(contract.clientFrameSchema.safeParse(oldAttest).success).toBe(
        true,
      );
      expect(
        contract.serverFrameSchema.safeParse(hybridChallenge).success,
      ).toBe(false);
      expect(contract.clientFrameSchema.safeParse(hybridAttest).success).toBe(
        false,
      );
    }

    expect(browserSessionsV28.serverFrameSchema.parse(hybridChallenge)).toEqual(
      hybridChallenge,
    );
    expect(browserSessionsV28.clientFrameSchema.parse(hybridAttest)).toEqual(
      hybridAttest,
    );
    expect(
      projectBrowserSessionsServerFrameToV26(
        browserSessionsServerFrameSchema.parse(hybridChallenge),
      ),
    ).toBeNull();
    expect(
      projectBrowserSessionsClientFrameToV26(
        browserSessionsClientFrameSchema.parse(hybridAttest),
      ),
    ).toBeNull();
  });

  it("projects a live frame to a 2.7 peer: the 2.8 frames are dropped and every other frame stays valid for 2.7", () => {
    expect(
      projectBrowserSessionsServerFrameToV27(
        browserSessionsServerFrameSchema.parse(hybridChallenge),
      ),
    ).toBeNull();
    expect(
      projectBrowserSessionsClientFrameToV27(
        browserSessionsClientFrameSchema.parse(hybridAttest),
      ),
    ).toBeNull();

    const classicChallenge = browserSessionsServerFrameSchema.parse({
      kind: "desktopIdentityChallenge",
      hasBinaryPayload: false,
      requestId: "request-1",
      nonce: NONCE,
    });
    const classicAttest = browserSessionsClientFrameSchema.parse({
      kind: "desktopIdentityAttest",
      hasBinaryPayload: false,
      requestId: "request-1",
      publicKey: LEGACY_PUBLIC_KEY,
      keystoreId: "slot-1",
      signature: LEGACY_SIGNATURE,
      jarEligible: true,
    });
    const serverOut = projectBrowserSessionsServerFrameToV27(classicChallenge);
    const clientOut = projectBrowserSessionsClientFrameToV27(classicAttest);
    expect(serverOut).toEqual(classicChallenge);
    expect(clientOut).toEqual(classicAttest);
    // What a 2.7 peer receives must parse under its own strict schema.
    expect(
      browserSessionsV27.serverFrameSchema.safeParse(serverOut).success,
    ).toBe(true);
    expect(
      browserSessionsV27.clientFrameSchema.safeParse(clientOut).success,
    ).toBe(true);
  });

  it("accepts only canonical base64 with exact raw ML-DSA-65 public-key and signature lengths", () => {
    expect(
      browserSessionsV28.clientFrameSchema.safeParse(hybridAttest).success,
    ).toBe(true);

    const invalid = [
      {
        mlDsaPublicKey: Buffer.alloc(ML_DSA_65_PUBLIC_KEY_BYTES - 1).toString(
          "base64",
        ),
      },
      {
        mlDsaPublicKey: Buffer.alloc(ML_DSA_65_PUBLIC_KEY_BYTES + 1).toString(
          "base64",
        ),
      },
      { mlDsaPublicKey: `${ML_DSA_PUBLIC_KEY}\n` },
      // Same decoded bytes as the canonical all-zero key, but non-zero unused pad bits.
      {
        mlDsaPublicKey: (() => {
          const canonical = Buffer.alloc(ML_DSA_65_PUBLIC_KEY_BYTES).toString(
            "base64",
          );
          const noncanonical = `${canonical.slice(0, -2)}B=`;
          expect(Buffer.from(noncanonical, "base64")).toEqual(
            Buffer.alloc(ML_DSA_65_PUBLIC_KEY_BYTES),
          );
          return noncanonical;
        })(),
      },
      {
        mlDsaSignature: Buffer.alloc(ML_DSA_65_SIGNATURE_BYTES - 1).toString(
          "base64",
        ),
      },
      {
        mlDsaSignature: Buffer.alloc(ML_DSA_65_SIGNATURE_BYTES + 1).toString(
          "base64",
        ),
      },
      { mlDsaSignature: `${ML_DSA_SIGNATURE}\n` },
    ];

    for (const fields of invalid) {
      expect(
        browserSessionsV28.clientFrameSchema.safeParse({
          ...hybridAttest,
          ...fields,
        }).success,
      ).toBe(false);
    }
    expect(
      browserSessionsV28.clientFrameSchema.safeParse({
        ...hybridAttest,
        additionalClaim: true,
      }).success,
    ).toBe(false);
    expect(
      browserSessionsServerFrameSchema.safeParse({
        ...hybridChallenge,
        additionalClaim: true,
      }).success,
    ).toBe(false);
  });

  it("uses a domain-separated canonical transcript that binds host, nonce and both public keys", () => {
    const transcript = {
      hostId: HOST_ID,
      nonce: NONCE,
      publicKey: LEGACY_PUBLIC_KEY,
      mlDsaPublicKey: ML_DSA_PUBLIC_KEY,
    };
    const bytes = canonicalHybridDesktopIdentityAttestBytes(transcript);
    const parsed = JSON.parse(Buffer.from(bytes).toString("utf8")) as {
      readonly domain: string;
      readonly hostId: string;
      readonly nonce: string;
      readonly publicKey: string;
      readonly mlDsaPublicKey: string;
    };

    expect(parsed).toEqual({
      domain: expect.any(String),
      ...transcript,
    });
    expect(parsed.domain).not.toBe(
      JSON.parse(
        Buffer.from(
          canonicalDesktopIdentityAttestBytes({
            hostId: HOST_ID,
            nonce: NONCE,
            publicKey: LEGACY_PUBLIC_KEY,
          }),
        ).toString("utf8"),
      ).domain,
    );
    for (const changed of [
      { ...transcript, hostId: "host-elsewhere" },
      { ...transcript, nonce: Buffer.alloc(32, 8).toString("base64") },
      { ...transcript, publicKey: "different-classical-key" },
      { ...transcript, mlDsaPublicKey: "different-ml-dsa-key" },
    ]) {
      expect(
        Buffer.from(canonicalHybridDesktopIdentityAttestBytes(changed)),
      ).not.toEqual(Buffer.from(bytes));
    }
  });
});
