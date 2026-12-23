// @vitest-environment node
import { spawn } from "node:child_process";
import { createPublicKey, verify as cryptoVerify } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { canonicalHybridDesktopIdentityAttestBytes } from "@traycer/protocol/host/browser/contracts";
import { verifyMlDsa65 } from "@traycer/protocol/crypto/ml-dsa65";

/**
 * Two real `bun` processes share one userData directory and each run the
 * production attestation from source (see the child fixture). The parent holds
 * both at exclusive publication, lets one publish, then lets the other lose.
 * Nothing here re-implements minting, publication or signing.
 */
const CHILD = fileURLToPath(
  new URL("./fixtures/desktop-identity-race-child.mjs", import.meta.url),
);
const IDENTITY_MODULE = fileURLToPath(
  new URL("../browser-desktop-identity.ts", import.meta.url),
);
const NONCE = Buffer.alloc(32, 7).toString("base64");
// Both children wait on the parent for longer than the parent waits on both of
// them, plus the test's own work, so a child never gives up first.
const ARRIVAL_TIMEOUT_MS = 45_000;
const RELEASE_TIMEOUT_MS = 15_000;
const CONTROL_TIMEOUT_MS = 120_000;
const TEST_TIMEOUT_MS = 150_000;

type ChildResult = {
  readonly code: number | null;
  readonly stdout: string;
  readonly stderr: string;
};

type Attestation = {
  readonly publicKey: string;
  readonly signature: string;
  readonly mlDsaPublicKey: string;
  readonly mlDsaSignature: string;
};

// `syncDirectory` does nothing on Windows, so the directory-sync ordering this
// test asserts cannot be observed there.
describe.skipIf(process.platform === "win32")(
  "hybrid identity publication across two processes",
  () => {
    let userData = "";
    let control = "";

    beforeEach(async () => {
      userData = await mkdtemp(join(tmpdir(), "desktop-identity-race-data-"));
      control = await mkdtemp(join(tmpdir(), "desktop-identity-race-ctl-"));
    });

    afterEach(async () => {
      await rm(userData, { recursive: true, force: true });
      await rm(control, { recursive: true, force: true });
    });

    function run(
      mode: "classical" | "hybrid",
      role: string | null,
      hostId: string,
      hold: "sidecar" | "classical",
    ): Promise<ChildResult> {
      return new Promise((resolve, reject) => {
        const child = spawn("bun", [CHILD], {
          env: {
            ...process.env,
            TRAYCER_RACE_USER_DATA: userData,
            TRAYCER_RACE_CONTROL_DIR: control,
            TRAYCER_RACE_MODE: mode,
            TRAYCER_RACE_HOLD: hold,
            TRAYCER_RACE_MODULE: IDENTITY_MODULE,
            TRAYCER_RACE_HOST_ID: hostId,
            TRAYCER_RACE_NONCE: NONCE,
            TRAYCER_RACE_CONTROL_TIMEOUT_MS: String(CONTROL_TIMEOUT_MS),
            ...(role === null ? {} : { TRAYCER_RACE_ROLE: role }),
          },
          stdio: ["ignore", "pipe", "pipe"],
        });
        let stdout = "";
        let stderr = "";
        child.stdout.on(
          "data",
          (chunk: Buffer) => (stdout += chunk.toString()),
        );
        child.stderr.on(
          "data",
          (chunk: Buffer) => (stderr += chunk.toString()),
        );
        child.on("error", reject);
        child.on("close", (code) => resolve({ code, stdout, stderr }));
      });
    }

    function parse(result: ChildResult): {
      readonly attestation: Attestation;
      readonly sidecarPath: string;
    } {
      expect(result.code, result.stderr).toBe(0);
      const parsed = JSON.parse(
        result.stdout.trim().split("\n").pop() ?? "",
      ) as {
        attestation: Attestation | null;
        sidecarPath: string | null;
      };
      if (parsed.attestation === null || parsed.sidecarPath === null)
        throw new Error(`expected an attestation: ${result.stderr}`);
      return {
        attestation: parsed.attestation,
        sidecarPath: parsed.sidecarPath,
      };
    }

    it(
      "lets exactly one process publish the sidecar and makes the other prove with that key",
      async () => {
        const seeded = await run("classical", null, "host-seed", "sidecar");
        expect(seeded.code, seeded.stderr).toBe(0);

        const first = run("hybrid", "A", "host-A", "sidecar");
        const second = run("hybrid", "B", "host-B", "sidecar");
        // Both processes read "no sidecar", minted, and are about to link.
        await vi.waitFor(
          () => {
            expect(existsSync(join(control, "arrived-A"))).toBe(true);
            expect(existsSync(join(control, "arrived-B"))).toBe(true);
          },
          { timeout: ARRIVAL_TIMEOUT_MS },
        );

        await writeFile(join(control, "release-A"), "1");
        await vi.waitFor(
          () => expect(existsSync(join(control, "linked-A"))).toBe(true),
          { timeout: RELEASE_TIMEOUT_MS },
        );
        await writeFile(join(control, "release-B"), "1");
        const [a, b] = [parse(await first), parse(await second)];

        expect(await readFile(join(control, "linked-A"), "utf8")).toBe("ok");
        expect(await readFile(join(control, "linked-B"), "utf8")).toBe(
          "EEXIST",
        );
        expect(b.attestation.publicKey).toBe(a.attestation.publicKey);
        expect(b.attestation.mlDsaPublicKey).toBe(a.attestation.mlDsaPublicKey);
        // B has its own process memo: after losing the link it completed a
        // directory sync of its own before it returned the proof.
        const loserEvents = (
          await readFile(join(control, "events-B.log"), "utf8")
        ).split("\n");
        const lost = loserEvents.indexOf("link-EEXIST");
        expect(lost).toBeGreaterThanOrEqual(0);
        const started = loserEvents.indexOf("dir-sync-start", lost);
        expect(started).toBeGreaterThan(lost);
        const finished = loserEvents.indexOf("dir-sync-end", started);
        expect(finished).toBeGreaterThan(started);
        expect(loserEvents.indexOf("proof")).toBeGreaterThan(finished);
        expect(b.sidecarPath).toBe(a.sidecarPath);
        expect(existsSync(a.sidecarPath)).toBe(true);

        const entries = await readdir(userData);
        expect(entries.filter((name) => name.endsWith(".tmp"))).toEqual([]);
        expect(entries.filter((name) => name.includes("hybrid"))).toHaveLength(
          1,
        );

        for (const [result, hostId] of [
          [a, "host-A"],
          [b, "host-B"],
        ] as const) {
          expect(
            verifyMlDsa65(
              Uint8Array.from(
                Buffer.from(result.attestation.mlDsaSignature, "base64"),
              ),
              canonicalHybridDesktopIdentityAttestBytes({
                hostId,
                nonce: NONCE,
                publicKey: result.attestation.publicKey,
                mlDsaPublicKey: result.attestation.mlDsaPublicKey,
              }),
              Uint8Array.from(
                Buffer.from(result.attestation.mlDsaPublicKey, "base64"),
              ),
            ),
          ).toBe(true);
        }
      },
      TEST_TIMEOUT_MS,
    );

    it(
      "settles two processes that both mint the classical identity on one shared key, and both prove with it",
      async () => {
        // Neither process finds an identity, both mint, and both reach the
        // exclusive publication of the classical record before either wins.
        const first = run("hybrid", "A", "host-A", "classical");
        const second = run("hybrid", "B", "host-B", "classical");
        await vi.waitFor(
          () => {
            expect(existsSync(join(control, "arrived-A"))).toBe(true);
            expect(existsSync(join(control, "arrived-B"))).toBe(true);
          },
          { timeout: ARRIVAL_TIMEOUT_MS },
        );
        await writeFile(join(control, "release-A"), "1");
        await vi.waitFor(
          () => expect(existsSync(join(control, "linked-A"))).toBe(true),
          { timeout: RELEASE_TIMEOUT_MS },
        );
        await writeFile(join(control, "release-B"), "1");
        const [a, b] = [parse(await first), parse(await second)];

        expect(await readFile(join(control, "linked-A"), "utf8")).toBe("ok");
        expect(await readFile(join(control, "linked-B"), "utf8")).toBe(
          "EEXIST",
        );
        // One classical key, one keystore slot, one ML-DSA key: the loser used
        // the winner's published record rather than its own mint.
        expect(b.attestation.publicKey).toBe(a.attestation.publicKey);
        expect(b.attestation.mlDsaPublicKey).toBe(a.attestation.mlDsaPublicKey);
        expect(b.sidecarPath).toBe(a.sidecarPath);
        const stored: unknown = JSON.parse(
          await readFile(
            join(userData, "browser-desktop-identity.json"),
            "utf8",
          ),
        );
        expect(stored).toMatchObject({ publicKey: a.attestation.publicKey });

        const entries = await readdir(userData);
        expect(entries.filter((name) => name.endsWith(".tmp"))).toEqual([]);
        expect(entries.filter((name) => name.includes("hybrid"))).toHaveLength(
          1,
        );

        for (const [result, hostId] of [
          [a, "host-A"],
          [b, "host-B"],
        ] as const) {
          const transcript = canonicalHybridDesktopIdentityAttestBytes({
            hostId,
            nonce: NONCE,
            publicKey: result.attestation.publicKey,
            mlDsaPublicKey: result.attestation.mlDsaPublicKey,
          });
          expect(
            cryptoVerify(
              null,
              transcript,
              createPublicKey({
                key: Buffer.from(result.attestation.publicKey, "base64"),
                format: "der",
                type: "spki",
              }),
              Buffer.from(result.attestation.signature, "base64"),
            ),
          ).toBe(true);
          expect(
            verifyMlDsa65(
              Uint8Array.from(
                Buffer.from(result.attestation.mlDsaSignature, "base64"),
              ),
              transcript,
              Uint8Array.from(
                Buffer.from(result.attestation.mlDsaPublicKey, "base64"),
              ),
            ),
          ).toBe(true);
        }
      },
      TEST_TIMEOUT_MS,
    );
  },
);
