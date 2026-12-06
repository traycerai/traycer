import { mkdtemp, rm, writeFile, symlink } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { config } from "../../config";
import { makeKey, makeSignatureFile } from "./minisign-test-helpers";
import { makeMldsaKey, mldsaSidecar } from "./mldsa-test-helpers";

const fakeOrigin = vi.hoisted(() => ({
  url: "",
  files: new Map<string, Buffer>(),
}));
vi.mock("../staging-release-auth", () => ({
  registryFetch: async (url: string, init: RequestInit) => {
    const name = new URL(url).pathname.split("/").at(-1) ?? "";
    return fetch(`${fakeOrigin.url}/${name}`, init);
  },
}));
import {
  checkDescriptorEvidence,
  descriptorBindingsMatch,
  descriptorEvidenceStatus,
  parseExpectedArchiveBinding,
  writeDescriptorEvidence,
} from "../descriptor-eligibility";

const binding = {
  version: "1.5.5",
  platformKey: "darwin-arm64" as const,
  sha256: "a".repeat(64),
  sizeBytes: 123,
};

describe("protected descriptor stage eligibility", () => {
  let root: string | undefined;
  afterEach(async () => {
    if (root !== undefined) await rm(root, { recursive: true, force: true });
    root = undefined;
  });

  it("matches only the same version, platform, digest and byte count", () => {
    expect(
      descriptorBindingsMatch(binding, { ...binding, sha256: "A".repeat(64) }),
    ).toBe(true);
    expect(
      descriptorBindingsMatch(binding, { ...binding, version: "1.5.4" }),
    ).toBe(false);
    expect(
      descriptorBindingsMatch(binding, {
        ...binding,
        platformKey: "darwin-x64",
      }),
    ).toBe(false);
    expect(
      descriptorBindingsMatch(binding, { ...binding, sha256: "b".repeat(64) }),
    ).toBe(false);
    expect(
      descriptorBindingsMatch(binding, { ...binding, sizeBytes: 124 }),
    ).toBe(false);
  });

  it("parses an exact expected binding and refuses malformed or extra fields", () => {
    expect(parseExpectedArchiveBinding(JSON.stringify(binding))).toEqual(
      binding,
    );
    expect(() => parseExpectedArchiveBinding("{}")).toThrow();
    expect(() =>
      parseExpectedArchiveBinding(
        JSON.stringify({ ...binding, ignored: true }),
      ),
    ).toThrow();
    expect(() => parseExpectedArchiveBinding("not-json")).toThrow();
  });

  it("does not treat missing, malformed, or wrong-generation evidence as eligible", async () => {
    root = await mkdtemp(join(tmpdir(), "descriptor-stage-"));
    expect(await checkDescriptorEvidence(root, "generation-1", binding)).toBe(
      false,
    );
    expect(await descriptorEvidenceStatus(root, "generation-1", binding)).toBe(
      "ineligible",
    );
    await writeFile(join(root, "staged.descriptor-evidence.json"), "not-json");
    expect(await checkDescriptorEvidence(root, "generation-1", binding)).toBe(
      false,
    );
    expect(await descriptorEvidenceStatus(root, "generation-1", binding)).toBe(
      "ineligible",
    );
    await rm(join(root, "staged.descriptor-evidence.json"));
    await writeDescriptorEvidence(root, "generation-1", {
      descriptor: Buffer.from("untrusted").toString("base64"),
      minisign: "invalid",
      mldsa: "invalid",
    });
    expect(await checkDescriptorEvidence(root, "generation-2", binding)).toBe(
      false,
    );
    expect(await checkDescriptorEvidence(root, "generation-1", binding)).toBe(
      false,
    );
  });

  it("refuses symlinked evidence and preserves the first immutable evidence file", async () => {
    root = await mkdtemp(join(tmpdir(), "descriptor-stage-"));
    const elsewhere = join(root, "outside.json");
    await writeFile(elsewhere, "{}");
    await symlink(elsewhere, join(root, "staged.descriptor-evidence.json"));
    expect(await checkDescriptorEvidence(root, "generation-1", binding)).toBe(
      false,
    );
    await rm(join(root, "staged.descriptor-evidence.json"));
    const evidence = { descriptor: "a", minisign: "b", mldsa: "c" };
    await writeDescriptorEvidence(root, "generation-1", evidence);
    await expect(
      writeDescriptorEvidence(root, "generation-1", evidence),
    ).rejects.toThrow();
  });
});

describe("production descriptor verifier with local signing keys", () => {
  let server: Server | undefined;
  let previousMinisignKeys: readonly string[];
  let previousMldsaKeys: readonly string[];
  let previousEnvironment: string;
  let root: string | undefined;
  const archive = Buffer.from("locally signed host archive");
  const descriptorBinding = {
    version: "1.5.5",
    platformKey: "linux-x64" as const,
    sha256: createHash("sha256").update(archive).digest("hex"),
    sizeBytes: archive.byteLength,
  };

  beforeEach(async () => {
    previousEnvironment = config.environment;
    previousMinisignKeys = config.hostTrustedPubkeys;
    previousMldsaKeys = config.hostTrustedMldsaPubkeys;
    config.environment = "production";
    const minisignKey = makeKey();
    const mldsaKey = makeMldsaKey();
    config.hostTrustedPubkeys = [minisignKey.trustedPublicKey.raw];
    config.hostTrustedMldsaPubkeys = [mldsaKey.publicKeyText];
    const descriptorBytes = Buffer.from(JSON.stringify(descriptorBinding));
    const minisign = makeSignatureFile({
      message: descriptorBytes,
      key: minisignKey,
      trustedComment: "descriptor fixture",
      prehashed: true,
    });
    fakeOrigin.files = new Map([
      ["host-runtime-linux-x64.descriptor.json", descriptorBytes],
      ["host-runtime-linux-x64.descriptor.json.minisig", Buffer.from(minisign)],
      [
        "host-runtime-linux-x64.descriptor.json.minisig.mldsa",
        Buffer.from(mldsaSidecar(descriptorBytes, minisign, mldsaKey)),
      ],
    ]);
    server = createServer((request, response) => {
      const name = new URL(
        request.url ?? "/",
        "http://127.0.0.1",
      ).pathname.slice(1);
      const body = fakeOrigin.files.get(name);
      if (body === undefined) {
        response.writeHead(404).end();
      } else {
        response
          .writeHead(200, { "content-length": body.byteLength })
          .end(body);
      }
    });
    await new Promise<void>((resolve) =>
      server?.listen(0, "127.0.0.1", resolve),
    );
    const address = server.address();
    if (address === null || typeof address === "string")
      throw new Error("fake origin failed to bind");
    fakeOrigin.url = `http://127.0.0.1:${address.port}`;
  });

  afterEach(async () => {
    config.environment = previousEnvironment;
    config.hostTrustedPubkeys = previousMinisignKeys;
    config.hostTrustedMldsaPubkeys = previousMldsaKeys;
    await new Promise<void>((resolve, reject) => {
      if (server === undefined) return resolve();
      server.close((error) => (error ? reject(error) : resolve()));
    });
    server = undefined;
    if (root !== undefined) await rm(root, { recursive: true, force: true });
    root = undefined;
  });

  it("accepts real dual signatures and binds signed bytes to expected archive digest and size", async () => {
    const {
      fetchVerifiedDescriptorEvidence,
      descriptorBindingsMatch,
      writeDescriptorEvidence,
      descriptorEvidenceStatus,
    } = await import("../descriptor-eligibility");
    const checked = await fetchVerifiedDescriptorEvidence(
      "1.5.5",
      "linux-x64",
      AbortSignal.timeout(3000),
    );
    expect(checked.binding).toEqual(descriptorBinding);
    expect(descriptorBindingsMatch(checked.binding, descriptorBinding)).toBe(
      true,
    );
    expect(
      descriptorBindingsMatch(checked.binding, {
        ...descriptorBinding,
        sha256: "b".repeat(64),
      }),
    ).toBe(false);
    expect(
      descriptorBindingsMatch(checked.binding, {
        ...descriptorBinding,
        sizeBytes: archive.byteLength + 1,
      }),
    ).toBe(false);
    root = await mkdtemp(join(tmpdir(), "descriptor-evidence-"));
    await writeDescriptorEvidence(root, "stage-generation-1", checked.evidence);
    expect(
      await descriptorEvidenceStatus(
        root,
        "stage-generation-1",
        descriptorBinding,
      ),
    ).toBe("eligible");
    expect(
      await descriptorEvidenceStatus(
        root,
        "stage-generation-2",
        descriptorBinding,
      ),
    ).toBe("ineligible");
  });

  it("rejects wrong or missing ML-DSA sidecars with real verifier and test trust", async () => {
    const { makeMldsaKey: makeOtherMldsaKey, mldsaSidecar: signSidecar } =
      await import("./mldsa-test-helpers");
    const wrongKey = makeOtherMldsaKey();
    const descriptor = fakeOrigin.files.get(
      "host-runtime-linux-x64.descriptor.json",
    );
    const minisign = fakeOrigin.files.get(
      "host-runtime-linux-x64.descriptor.json.minisig",
    );
    if (descriptor === undefined || minisign === undefined)
      throw new Error("fixture incomplete");
    fakeOrigin.files.set(
      "host-runtime-linux-x64.descriptor.json.minisig.mldsa",
      Buffer.from(signSidecar(descriptor, minisign, wrongKey)),
    );
    const { fetchVerifiedDescriptorEvidence } =
      await import("../descriptor-eligibility");
    await expect(
      fetchVerifiedDescriptorEvidence(
        "1.5.5",
        "linux-x64",
        AbortSignal.timeout(3000),
      ),
    ).rejects.toMatchObject({ code: "E_HOST_VERIFY_FAILED" });
    fakeOrigin.files.delete(
      "host-runtime-linux-x64.descriptor.json.minisig.mldsa",
    );
    await expect(
      fetchVerifiedDescriptorEvidence(
        "1.5.5",
        "linux-x64",
        AbortSignal.timeout(3000),
      ),
    ).rejects.toMatchObject({ code: "E_REGISTRY_UNAVAILABLE" });
  });
});
