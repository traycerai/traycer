import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  fetchOptionalSidecarText,
  fetchRequiredSignatureBytes,
} from "../fetch-resource";
import { MLDSA_SIDECAR_MAX_BYTES } from "../mldsa";
import {
  closeFaultServer,
  startFaultServer,
} from "./fault-server-test-helpers";

const SIGNATURE_MAX_BYTES = 1024 * 1024;
const OPTIONS = { signal: null, onHeartbeat: null } as const;

let workDir: string;
const servers: Server[] = [];

beforeEach(() => {
  workDir = mkdtempSync(join(tmpdir(), "traycer-fetch-sidecar-"));
});

afterEach(async () => {
  await Promise.all(servers.splice(0).map(closeFaultServer));
  rmSync(workDir, { recursive: true, force: true });
});

// A server that answers each request with the next status in `statuses`
// (the last one repeats), and counts the requests it saw.
async function serve(
  statuses: readonly number[],
  body: string,
): Promise<{ readonly url: string; readonly requests: () => number }> {
  let requests = 0;
  const base = await startFaultServer((_request, response) => {
    const status = statuses[Math.min(requests, statuses.length - 1)] ?? 500;
    requests += 1;
    response.writeHead(status);
    response.end(status === 200 ? body : "");
  }, servers);
  return { url: `${base}/archive.minisig.mldsa`, requests: () => requests };
}

describe("fetchOptionalSidecarText", () => {
  it.each([404, 410])(
    "treats HTTP %i as no sidecar, without retrying",
    async (status) => {
      const origin = await serve([status], "");

      await expect(
        fetchOptionalSidecarText(origin.url, OPTIONS, null),
      ).resolves.toBeNull();
      expect(origin.requests()).toBe(1);
    },
  );

  it("retries a 500 and returns the sidecar the next attempt serves", async () => {
    const origin = await serve([500, 200], '{"v":1}\n');

    await expect(
      fetchOptionalSidecarText(origin.url, OPTIONS, null),
    ).resolves.toBe('{"v":1}\n');
    expect(origin.requests()).toBe(2);
  });

  it("reports an origin that keeps failing as unavailable, not as missing", async () => {
    const origin = await serve([500], "");

    await expect(
      fetchOptionalSidecarText(origin.url, OPTIONS, null),
    ).rejects.toMatchObject({ code: "E_REGISTRY_UNAVAILABLE" });
    expect(origin.requests()).toBeGreaterThan(1);
  }, 15_000);

  it("fails a sidecar over 16 KiB as a verification failure", async () => {
    const origin = await serve([200], "x".repeat(MLDSA_SIDECAR_MAX_BYTES + 1));

    await expect(
      fetchOptionalSidecarText(origin.url, OPTIONS, null),
    ).rejects.toMatchObject({ code: "E_HOST_VERIFY_FAILED" });
    expect(origin.requests()).toBe(1);
  });

  it("accepts a sidecar of exactly 16 KiB", async () => {
    const body = "x".repeat(MLDSA_SIDECAR_MAX_BYTES);
    const origin = await serve([200], body);

    await expect(
      fetchOptionalSidecarText(origin.url, OPTIONS, null),
    ).resolves.toBe(body);
  });

  describe("file:// sidecars", () => {
    it("treats a missing path as no sidecar", async () => {
      const url = pathToFileURL(join(workDir, "absent.mldsa")).href;

      await expect(
        fetchOptionalSidecarText(url, OPTIONS, null),
      ).resolves.toBeNull();
    });

    it("reads an existing sidecar", async () => {
      const path = join(workDir, "present.mldsa");
      writeFileSync(path, "line\n");

      await expect(
        fetchOptionalSidecarText(pathToFileURL(path).href, OPTIONS, null),
      ).resolves.toBe("line\n");
    });

    it("fails an oversized sidecar as a verification failure", async () => {
      const path = join(workDir, "big.mldsa");
      writeFileSync(path, "x".repeat(MLDSA_SIDECAR_MAX_BYTES + 1));

      await expect(
        fetchOptionalSidecarText(pathToFileURL(path).href, OPTIONS, null),
      ).rejects.toMatchObject({ code: "E_HOST_VERIFY_FAILED" });
    });
  });
});

describe("fetchRequiredSignatureBytes", () => {
  it.each([404, 410])(
    "fails HTTP %i as a missing signature, with exactly one request",
    async (status) => {
      const origin = await serve([status], "");

      await expect(
        fetchRequiredSignatureBytes(origin.url, OPTIONS),
      ).rejects.toMatchObject({ code: "E_HOST_VERIFY_FAILED" });
      expect(origin.requests()).toBe(1);
    },
  );

  it("fails a signature over 1 MiB as a verification failure", async () => {
    const origin = await serve([200], "x".repeat(SIGNATURE_MAX_BYTES + 1));

    await expect(
      fetchRequiredSignatureBytes(origin.url, OPTIONS),
    ).rejects.toMatchObject({ code: "E_HOST_VERIFY_FAILED" });
  });

  it("retries a 500 and returns the exact bytes the next attempt serves", async () => {
    const body = "untrusted comment: x\nbase64\n";
    const origin = await serve([500, 200], body);

    const bytes = await fetchRequiredSignatureBytes(origin.url, OPTIONS);

    expect(bytes.equals(Buffer.from(body))).toBe(true);
    expect(origin.requests()).toBe(2);
  });

  it("reports an origin that keeps failing as unavailable", async () => {
    const origin = await serve([500], "");

    await expect(
      fetchRequiredSignatureBytes(origin.url, OPTIONS),
    ).rejects.toMatchObject({ code: "E_REGISTRY_UNAVAILABLE" });
    expect(origin.requests()).toBeGreaterThan(1);
  }, 15_000);

  describe("file:// signatures", () => {
    it("fails a path that does not exist as a missing signature", async () => {
      const url = pathToFileURL(join(workDir, "absent.minisig")).href;

      await expect(
        fetchRequiredSignatureBytes(url, OPTIONS),
      ).rejects.toMatchObject({ code: "E_HOST_VERIFY_FAILED" });
    });

    it("returns the bytes of a present one", async () => {
      const path = join(workDir, "present.minisig");
      writeFileSync(path, Buffer.from([0xff, 0x0a, 0x41]));

      const bytes = await fetchRequiredSignatureBytes(
        pathToFileURL(path).href,
        OPTIONS,
      );

      expect(bytes.equals(Buffer.from([0xff, 0x0a, 0x41]))).toBe(true);
    });
  });
});
