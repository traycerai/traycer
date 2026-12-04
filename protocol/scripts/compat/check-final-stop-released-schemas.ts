import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  CLIENT_CAPABILITY_FINAL_STOP,
  HOST_STOPPING_FATAL_CODE,
} from "../../src/framework/ws-protocol";

const RELEASE_TAGS = [
  "desktop-v1.4.0",
  "desktop-v1.4.1",
  "desktop-v1.4.2",
  "desktop-v1.5.0",
  "desktop-v1.5.1",
  "desktop-v1.5.2",
  "desktop-v1.5.3",
  "desktop-v1.5.4",
] as const;

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const workRoot = mkdtempSync(join(tmpdir(), "traycer-final-stop-compat-"));
const zodPackages = new Map<string, string>();

function run(command: string, args: readonly string[], cwd: string): string {
  return execFileSync(command, [...args], {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

function pinnedZodVersion(tag: string): string {
  const manifest = JSON.parse(
    run("git", ["show", `${tag}:package.json`], repoRoot),
  ) as {
    readonly catalog?: { readonly zod?: unknown };
    readonly dependencies?: { readonly zod?: unknown };
    readonly devDependencies?: { readonly zod?: unknown };
  };
  const version =
    manifest.catalog?.zod ??
    manifest.dependencies?.zod ??
    manifest.devDependencies?.zod;
  if (typeof version !== "string" || !/^\d+\.\d+\.\d+$/.test(version)) {
    throw new Error(`${tag} does not pin an exact Zod version in package.json`);
  }
  return version;
}

function zodPackage(version: string): string {
  const cached = zodPackages.get(version);
  if (cached !== undefined) return cached;

  const packageCache = join(workRoot, "zod", version);
  mkdirSync(packageCache, { recursive: true });
  const tarballName = run(
    "npm",
    [
      "pack",
      "--silent",
      "--ignore-scripts",
      "--pack-destination",
      packageCache,
      `zod@${version}`,
    ],
    packageCache,
  );
  const extracted = join(packageCache, "extracted");
  mkdirSync(extracted, { recursive: true });
  execFileSync(
    "tar",
    ["-xzf", join(packageCache, basename(tarballName)), "-C", extracted],
    { cwd: packageCache, stdio: "ignore" },
  );
  const packagePath = join(extracted, "package");
  zodPackages.set(version, packagePath);
  return packagePath;
}

const probeSource = `
import assert from "node:assert/strict";
import {
  clientStreamOpenFrameSchema,
  hostStreamFatalErrorFrameSchema,
  hostStreamOpenAckFrameSchema,
} from "./protocol/src/framework/stream-ws-protocol";
import {
  fatalPayloadSchema,
  sessionOpenAckPayloadSchema,
  sessionOpenPayloadSchema,
} from "./protocol/src/host-transport/mux";

const capability = ${JSON.stringify(CLIENT_CAPABILITY_FINAL_STOP)};
const hostInstanceId = "00000000-0000-4000-8000-000000000123";
const finalStopDetails = {
  code: ${JSON.stringify(HOST_STOPPING_FATAL_CODE)},
  reason: "The host is shutting down",
  incompatibleMethods: null,
  upgradeGuidance: null,
  retryable: true,
  finalStop: { hostInstanceId },
};
const legacyDetails = {
  code: ${JSON.stringify(HOST_STOPPING_FATAL_CODE)},
  reason: "The host is shutting down",
  incompatibleMethods: null,
  upgradeGuidance: null,
  retryable: true,
};
const manifest = { rpc: {}, optionalRpc: {}, stream: {} };

const localOpen = clientStreamOpenFrameSchema.parse({
  kind: "open",
  token: "test",
  manifest: {},
  capabilities: [capability],
});
assert.equal("capabilities" in localOpen, false);

const localAck = hostStreamOpenAckFrameSchema.parse({
  kind: "openAck",
  manifest: {},
  capabilities: [],
  hostInstanceId,
});
assert.equal("hostInstanceId" in localAck, false);

const localFatal = hostStreamFatalErrorFrameSchema.parse({
  kind: "fatalError",
  details: finalStopDetails,
});
assert.deepEqual(localFatal.details, legacyDetails);

const relayOpen = sessionOpenPayloadSchema.parse({
  muxVersion: 1,
  bearer: "test",
  authz: null,
  manifest,
  resume: null,
  capabilities: [capability],
});
assert.deepEqual(relayOpen.capabilities, [capability]);

const relayAck = sessionOpenAckPayloadSchema.parse({
  manifest,
  capabilities: [],
  hostInstanceId,
});
assert.equal("hostInstanceId" in relayAck, false);

const relayFatal = fatalPayloadSchema.parse({ details: finalStopDetails });
assert.deepEqual(relayFatal.details, legacyDetails);
`;

try {
  for (const tag of RELEASE_TAGS) {
    const snapshotRoot = join(workRoot, tag);
    mkdirSync(snapshotRoot, { recursive: true });
    const archive = execFileSync("git", ["archive", tag, "protocol"], {
      cwd: repoRoot,
      maxBuffer: 128 * 1024 * 1024,
    });
    execFileSync("tar", ["-x", "-C", snapshotRoot], {
      cwd: snapshotRoot,
      input: archive,
      stdio: ["pipe", "ignore", "pipe"],
    });

    const protocolRoot = join(snapshotRoot, "protocol");
    const protocolModules = join(protocolRoot, "node_modules");
    mkdirSync(protocolModules, { recursive: true });
    cpSync(zodPackage(pinnedZodVersion(tag)), join(protocolModules, "zod"), {
      recursive: true,
    });

    const probe = join(snapshotRoot, "probe.ts");
    const bundle = join(snapshotRoot, "probe.mjs");
    writeFileSync(probe, probeSource);
    run(
      "bun",
      ["build", probe, "--target", "node", "--outfile", bundle],
      snapshotRoot,
    );
    run("node", [bundle], snapshotRoot);
    console.log(`${tag}: released decoders retained legacy compatibility`);
  }
} finally {
  rmSync(workRoot, { recursive: true, force: true });
}
