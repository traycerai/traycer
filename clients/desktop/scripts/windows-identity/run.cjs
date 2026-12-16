"use strict";

const { spawnSync } = require("node:child_process");
const { randomUUID } = require("node:crypto");
const {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
} = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { buildSync } = require("esbuild");

function launch(bundle, profile, phase) {
  const nonce = randomUUID();
  const result = join(profile, nonce + ".json");
  const { status, error } = spawnSync(
    require("electron"),
    [bundle, "--identity-nonce=" + nonce, "--user-data-dir=" + profile],
    { timeout: 60_000, stdio: "ignore", windowsHide: true },
  );
  if (error) throw error;
  if (status !== 0) {
    const failure = join(profile, "failure");
    const stage = existsSync(failure)
      ? readFileSync(failure, "utf8")
      : "startup";
    throw new Error(phase + " failed at " + stage + " (exit " + status + ")");
  }

  // Even a clean early exit must fail. Only a completed attestation writes
  // this launch's result, and both snapshots are taken after process exit.
  const { publicKey, mlDsaPublicKey, keystoreId, files } = JSON.parse(
    readFileSync(result, "utf8"),
  );
  return {
    publicKey,
    mlDsaPublicKey,
    keystoreId,
    classical: readFileSync(files[0]),
    hybrid: readFileSync(files[1]),
  };
}

function checkReopen(first, second) {
  if (
    first.publicKey !== second.publicKey ||
    first.mlDsaPublicKey !== second.mlDsaPublicKey ||
    first.keystoreId !== second.keystoreId
  ) {
    throw new Error("Desktop identity changed on reopen");
  }
  if (!first.classical.equals(second.classical)) {
    throw new Error("Ed25519 record changed on reopen");
  }
  if (!first.hybrid.equals(second.hybrid)) {
    throw new Error("ML-DSA-65 record changed on reopen");
  }
}

if (process.platform !== "win32") throw new Error("Windows Electron required");
const work = mkdtempSync(join(tmpdir(), "traycer-windows-identity-"));
try {
  const profile = join(work, "profile");
  mkdirSync(profile);
  const bundle = join(work, "identity-main.cjs");
  buildSync({
    entryPoints: [join(__dirname, "electron-main.cjs")],
    outfile: bundle,
    bundle: true,
    platform: "node",
    tsconfig: join(__dirname, "../../tsconfig.main.json"),
    external: ["electron"],
  });
  const first = launch(bundle, profile, "First start");
  const second = launch(bundle, profile, "Reopen");
  checkReopen(first, second);
} finally {
  rmSync(work, { recursive: true, force: true, maxRetries: 5 });
}
console.log(
  "Two Windows Electron starts reused both encrypted identity records.",
);
