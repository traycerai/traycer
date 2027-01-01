import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { downloadCliAsset, withCliDownloadSignals } from "../download-cli";

import { withCliLock } from "../../store/cli-lock";
import { CommandCancelled } from "../../runner/errors";

const mode = process.argv[2];
if (mode === "pending-abort") {
  await withCliDownloadSignals(async (signal) => {
    await new Promise<void>((resolve) => {
      // Keep cleanup pending even after the first interrupt.
      setTimeout(resolve, 30_000);
      signal.addEventListener(
        "abort",
        () => {
          process.stdout.write("aborting\n");
        },
        { once: true },
      );
      process.stdout.write("ready\n");
    });
  });
  throw new Error("second interrupt was ignored");
}

const [url, destPath, livePath, rawPath, archivePath] = process.argv.slice(3);
if (!url || !destPath || !livePath || !rawPath || !archivePath)
  throw new Error("download fixture needs URL and file paths");
const raw = await readFile(rawPath);
const archive = await readFile(archivePath);
const digest = (bytes: Buffer) =>
  createHash("sha256").update(bytes).digest("hex");
const asset = {
  available: true,
  unavailableReason: null,
  url,
  sizeBytes: raw.length,
  sha256: digest(raw),
  signatureUrl: "https://example.invalid/cli.minisig",
  signatureAlgorithm: "minisign" as const,
  publicKeyId: "0123456789abcdef",
  gzip: { sizeBytes: archive.length, sha256: digest(archive) },
};

try {
  await withCliLock(
    {
      environment: "dev",
      reason: "cli-upgrade",
      waitMs: 3000,
      pollIntervalMs: 20,
    },
    () =>
      withCliDownloadSignals((signal) =>
        downloadCliAsset(asset, {
          destPath,
          livePath,
          environment: "dev",
          signal,
          onProgress: () => undefined,
          onHeartbeat: (heartbeat) => {
            if (heartbeat.phase === "backoff")
              process.stdout.write("backoff\n");
          },
        }),
      ),
  );
} catch (error) {
  if (!(error instanceof CommandCancelled)) throw error;
  process.stderr.write(
    `${error instanceof Error ? error.message : String(error)}\n`,
  );
  process.exitCode = 130;
}
