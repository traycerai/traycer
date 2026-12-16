"use strict";

const { app, safeStorage } = require("electron");
const { createPublicKey, verify } = require("node:crypto");
const { readFileSync, writeFileSync } = require("node:fs");
const { join } = require("node:path");
const {
  attestHybridDesktopIdentity,
  browserDesktopIdentityFilePath,
  browserDesktopHybridIdentityFilePath,
} = require("../../src/electron-main/browser-view/storage/browser-desktop-identity");
const {
  canonicalHybridDesktopIdentityAttestBytes,
} = require("@traycer/protocol/host/browser/contracts");
const { verifyMlDsa65 } = require("@traycer/protocol/crypto/ml-dsa65");

const profile = join(__dirname, "profile");
app.setPath("userData", profile);
const nonce = app.commandLine.getSwitchValue("identity-nonce");

async function attest() {
  if (!nonce || !safeStorage.isEncryptionAvailable()) {
    throw new Error("Missing challenge or Windows safeStorage");
  }
  const input = { hostId: "windows-identity-test", nonce };
  stage = "production attestation";
  const identity = await attestHybridDesktopIdentity(input);
  if (!identity?.jarEligible) throw new Error("Attestation failed");

  const { publicKey, mlDsaPublicKey, keystoreId, signature, mlDsaSignature } =
    identity;
  stage = "signature verification";
  const bytes = canonicalHybridDesktopIdentityAttestBytes({
    ...input,
    publicKey,
    mlDsaPublicKey,
  });
  const key = createPublicKey({
    key: Buffer.from(publicKey, "base64"),
    format: "der",
    type: "spki",
  });
  if (
    !verify(null, bytes, key, Buffer.from(signature, "base64")) ||
    !verifyMlDsa65(
      Buffer.from(mlDsaSignature, "base64"),
      bytes,
      Buffer.from(mlDsaPublicKey, "base64"),
    )
  ) {
    throw new Error("Signature verification failed");
  }

  stage = "record decryption";
  const files = [
    browserDesktopIdentityFilePath(),
    browserDesktopHybridIdentityFilePath(publicKey),
  ];
  for (const file of files) {
    const { encrypted, wrappedPrivateKey } = JSON.parse(
      readFileSync(file, "utf8"),
    );
    if (
      encrypted !== true ||
      !safeStorage.decryptString(Buffer.from(wrappedPrivateKey, "base64"))
    ) {
      throw new Error("Expected a Windows-encrypted secret");
    }
  }
  stage = "completion";
  writeFileSync(
    join(profile, nonce + ".json"),
    JSON.stringify({ publicKey, mlDsaPublicKey, keystoreId, files }),
    { flag: "wx" },
  );
}

// No diagnostic may include an exception containing key material.
let stage = "Windows safeStorage";
app
  .whenReady()
  .then(attest)
  .then(
    () => app.exit(0),
    () => {
      writeFileSync(join(profile, "failure"), stage);
      app.exit(1);
    },
  );
