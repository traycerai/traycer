import { execFile, spawnSync } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";
import { desktopStamp } from "./desktop-target-fixture";
import { parse } from "yaml";
import {
  makeMldsaKey,
  mldsaSignature,
} from "../../../traycer-cli/src/registry/__tests__/mldsa-test-helpers";
import { archiveManifestData } from "../../../traycer-cli/src/registry/__tests__/manifest-test-helpers";
import {
  createFeedSigningKey,
  feedPayload,
  signFeedPayload,
} from "../../../traycer-cli/src/registry/__tests__/signed-feed-test-helpers";

const desktopRoot = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
);
const clientsRoot = resolve(desktopRoot, "..");
const roots: string[] = [];
interface Fixture {
  readonly root: string;
  readonly projectDir: string;
  readonly configPath: string;
  readonly targetInputPath: string;
  readonly stampPath: string;
}

function stamp(): Record<string, unknown> {
  return {
    target: "staging",
    environment: "staging",
    cloud: {
      traycerServerBaseUrl: "https://api.staging.example",
      authnApiUrl: "https://authn.staging.example",
      cloudUiBaseUrl: "https://app.staging.example",
      relayAttachUrl: "wss://relay.staging.example/attach",
      webAppBaseUrl: "https://tasks.staging.example",
    },
    sentryEnvironment: "staging",
    cliFeedTag: "cli-manifest-staging",
    hostDiscoveryTag: "released-host-versions-staging",
    credentialEnvironmentVariable: "TRAYCER_STAGING_RELEASE_TOKEN",
    credentialSources: ["environment", "github-cli"],
    authorizedOrigins: ["https://github.com", "https://api.github.com"],
    cliInstallRoot: "~/.traycer/cli/staging",
    hostInstallRoot: "~/.traycer/host/staging",
    serviceLabelId: "ai.traycer.host.staging",
    windowsTaskName: "\\Traycer\\Host-Staging",
    appId: "ai.traycer.desktop.staging",
    productName: "Traycer Staging",
    protocolScheme: "traycer-staging",
    releaseChannel: "staging",
    mac: {
      bundleName: "Traycer Staging",
      helperBundleId: "ai.traycer.desktop.staging.host",
      launchAgentLabel: "ai.traycer.host.staging.agent",
    },
    windows: {
      appUserModelId: "ai.traycer.desktop.staging",
      executableName: "Traycer-Staging",
      installerDisplayName: "Traycer Staging",
    },
    linux: {
      deb: { packageName: "traycer-staging" },
      rpm: { packageName: "traycer-staging" },
      executableName: "traycer-staging",
      desktopEntryName: "traycer-staging",
    },
    updaterPackageName: "traycer-staging-desktop",
    updaterCacheDirName: "traycer-staging-updater",
    updaterChannel: "latest",
    updaterChannelFiles: ["latest.yml"],
  };
}

function createFixture(component: "desktop" | "cli"): Fixture {
  const root = mkdtempSync(join(tmpdir(), "traycer-set-target-test-"));
  roots.push(root);
  const projectName = component === "desktop" ? "desktop" : "traycer-cli";
  const projectDir = join(root, "clients", projectName);
  const scriptsDir = join(root, "clients", "scripts");
  mkdirSync(join(projectDir, "scripts"), { recursive: true });
  mkdirSync(join(projectDir, "src"), { recursive: true });
  mkdirSync(scriptsDir, { recursive: true });
  cpSync(
    join(clientsRoot, projectName, "scripts", "set-deploy-target.cjs"),
    join(projectDir, "scripts", "set-deploy-target.cjs"),
  );
  cpSync(
    join(clientsRoot, "scripts", "rewrite-config-target.cjs"),
    join(scriptsDir, "rewrite-config-target.cjs"),
  );
  cpSync(
    join(clientsRoot, "scripts", "release-target-stamp.cjs"),
    join(scriptsDir, "release-target-stamp.cjs"),
  );
  const configPath = join(projectDir, "src", "config.ts");
  cpSync(join(clientsRoot, projectName, "src", "config.ts"), configPath);
  // CI writes the descriptor payload beside the checkout (`client-target.json`)
  // and passes it via `--target-input`; only the desktop stamper copies it to
  // `.release-target-stamp.json` for electron-builder and the afterPack hook.
  const targetInputPath = join(root, "client-target.json");
  writeFileSync(targetInputPath, JSON.stringify(stamp()), "utf8");
  const stampPath = join(projectDir, ".release-target-stamp.json");
  return {
    root,
    projectDir,
    configPath,
    targetInputPath,
    stampPath,
  };
}

// A real ML-DSA-65 public key as a client stamp carries it: base64 of the raw
// 1952 bytes.
function mldsaPublicKey(): string {
  return generateKeyPairSync("ml-dsa-65")
    .publicKey.export({ format: "der", type: "spki" })
    .subarray(-1952)
    .toString("base64");
}

function bakedMldsaKeys(fixture: Fixture): readonly string[] {
  const source = readFileSync(fixture.configPath, "utf8");
  const array = /hostTrustedMldsaPubkeys: \[([^\]]*)\]/.exec(source);
  if (array === null) throw new Error("config.ts has no ML-DSA key list");
  return Array.from(array[1].matchAll(/"([^"]*)"/g), (match) => match[1]);
}

const IAP_AUDIENCE = "audience-fixture.apps.googleusercontent.example";
/** Service-account-shaped, but a fixture: it signs nothing. */
const IAP_KEY_FIXTURE = JSON.stringify({
  client_email: "signer@fixture.iam.example",
  private_key:
    "-----BEGIN FIXTURE-----\nnot-a-real-key\n-----END FIXTURE-----\n",
});

function iapKeyPath(fixture: Fixture): string {
  return join(
    fixture.projectDir,
    "resources",
    "keys",
    "iap-service-account.json",
  );
}

function withIapAudience(fixture: Fixture): void {
  const input = stamp() as { cloud: Record<string, unknown> };
  input.cloud.iapAudience = IAP_AUDIENCE;
  writeFileSync(fixture.targetInputPath, JSON.stringify(input), "utf8");
}

/** `run`, with the IAP key set to `key`, or removed from the environment. */
function runWithIapKey(
  fixture: Fixture,
  args: readonly string[],
  key: string | undefined,
) {
  return withIapKeyEnv(key, () => run(fixture, args));
}

function withIapKeyEnv<T>(key: string | undefined, body: () => T): T {
  const saved = process.env.TRAYCER_IAP_SA_KEY;
  if (key === undefined) {
    Reflect.deleteProperty(process.env, "TRAYCER_IAP_SA_KEY");
  } else {
    process.env.TRAYCER_IAP_SA_KEY = key;
  }
  try {
    return body();
  } finally {
    if (saved === undefined) {
      Reflect.deleteProperty(process.env, "TRAYCER_IAP_SA_KEY");
    } else {
      process.env.TRAYCER_IAP_SA_KEY = saved;
    }
  }
}

function run(fixture: Fixture, args: readonly string[]) {
  return spawnStamper(fixture, args, null);
}

/** The stamper as CI runs it, under `umask` when one is given. */
function spawnStamper(
  fixture: Fixture,
  args: readonly string[],
  umask: string | null,
) {
  const command = [
    process.execPath,
    join(fixture.projectDir, "scripts", "set-deploy-target.cjs"),
    ...args,
  ];
  const [file, ...argv] =
    umask === null
      ? command
      : ["/bin/sh", "-c", 'umask "$0"; exec "$@"', umask, ...command];
  return spawnSync(file, argv, {
    cwd: fixture.projectDir,
    encoding: "utf8",
    env: {
      ...process.env,
      TRAYCER_RELEASE_REPO: "acme/private-traycer",
      TRAYCER_DESKTOP_SENTRY_DSN: "https://sentry/staging",
      TRAYCER_DESKTOP_SENTRY_RENDERER_DSN: "https://sentry-renderer/staging",
    },
  });
}

function runWithoutReleaseRepo(fixture: Fixture, args: readonly string[]) {
  const env = {
    ...process.env,
    TRAYCER_DESKTOP_SENTRY_DSN: "https://sentry/staging",
    TRAYCER_DESKTOP_SENTRY_RENDERER_DSN: "https://sentry-renderer/staging",
  };
  Reflect.deleteProperty(env, "TRAYCER_RELEASE_REPO");
  Reflect.deleteProperty(env, "RELEASE_REPO");
  return spawnSync(
    process.execPath,
    [join(fixture.projectDir, "scripts", "set-deploy-target.cjs"), ...args],
    {
      cwd: fixture.projectDir,
      encoding: "utf8",
      env,
    },
  );
}

type ReleaseTarget = "staging" | "production";

function writeCliTargetInput(
  fixture: Fixture,
  target: ReleaseTarget,
  extra: Record<string, unknown>,
): void {
  const base = stamp() as { cloud: Record<string, unknown> };
  base.cloud.iapAudience = IAP_AUDIENCE;
  const production = {
    target: "production",
    environment: "production",
    credentialEnvironmentVariable: null,
    credentialSources: [],
    authorizedOrigins: [],
    cliInstallRoot: "~/.traycer/cli",
    hostInstallRoot: "~/.traycer/host",
    serviceLabelId: "ai.traycer.host",
    windowsTaskName: "\\Traycer\\Host",
  };
  writeFileSync(
    fixture.targetInputPath,
    JSON.stringify({
      ...base,
      ...(target === "production" ? production : {}),
      ...extra,
    }),
    "utf8",
  );
}

// A complete released-CLI invocation, short of the target input.
function cliReleaseArgs(target: ReleaseTarget): string[] {
  return [
    `--target=${target}`,
    "--supported-host-version=2.3.4",
    "--host-feed-floor=17",
    "--cli-feed-floor=23",
  ];
}

afterEach(() => {
  while (roots.length > 0) {
    const root = roots.pop();
    if (root !== undefined) rmSync(root, { recursive: true, force: true });
  }
});

describe("set-deploy-target scripts", () => {
  it("requires target input for staging", () => {
    const fixture = createFixture("desktop");
    const result = run(fixture, ["--target=staging"]);
    expect(result.status).toBe(2);
    expect(result.stderr).toContain("--target-input");
  });

  it("requires a release repository for staging desktop targets", () => {
    const fixture = createFixture("desktop");
    const result = runWithoutReleaseRepo(fixture, [
      "--target=staging",
      `--target-input=${fixture.targetInputPath}`,
    ]);
    expect(result.status).toBe(2);
    expect(result.stderr).toContain("TRAYCER_RELEASE_REPO");
  });

  it("requires a release repository for staging CLI targets", () => {
    const fixture = createFixture("cli");
    const result = runWithoutReleaseRepo(fixture, [
      "--target=staging",
      `--target-input=${fixture.targetInputPath}`,
    ]);
    expect(result.status).toBe(2);
    expect(result.stderr).toContain("TRAYCER_RELEASE_REPO");
  });

  it.each(["production", "staging"] as const)(
    "stamps the %s desktop task and pool URLs from the target input",
    (target) => {
      const fixture = createFixture("desktop");
      const input = desktopStamp(target);
      const poolUrl = `wss://pool.${target}.example/v1/session`;
      const webAppBaseUrl = `https://tasks.${target}.example`;
      writeFileSync(
        fixture.targetInputPath,
        JSON.stringify({
          ...input,
          cloud: { ...input.cloud, poolUrl, webAppBaseUrl },
        }),
      );
      const result = run(fixture, [
        `--target=${target}`,
        `--target-input=${fixture.targetInputPath}`,
      ]);
      expect(result.status, result.stderr).toBe(0);
      const source = readFileSync(fixture.configPath, "utf8");
      expect(source).toContain(`poolBaseUrl: "${poolUrl}"`);
      expect(source).toContain(`webAppBaseUrl: "${webAppBaseUrl}"`);
    },
  );

  it("stamps and restores the desktop config in an isolated copy", () => {
    const fixture = createFixture("desktop");
    const original = readFileSync(fixture.configPath, "utf8");
    const staged = run(fixture, [
      "--target=staging",
      `--target-input=${fixture.targetInputPath}`,
    ]);
    expect(staged.status).toBe(0);
    expect(existsSync(fixture.stampPath)).toBe(true);
    const source = readFileSync(fixture.configPath, "utf8");
    expect(source).toContain('environment: "staging"');
    expect(source).toContain('appName: "Traycer Staging"');
    expect(source).toContain('protocolScheme: "traycer-staging"');
    expect(source).toContain('appId: "ai.traycer.desktop.staging"');
    expect(source).toContain('authnBaseUrl: "https://authn.staging.example"');
    expect(source).toContain('cloudUiBaseUrl: "https://app.staging.example"');
    expect(source).toContain(
      'relayBaseUrl: "wss://relay.staging.example/attach"',
    );
    expect(source).toContain('releaseRepo: "acme/private-traycer"');
    expect(source).toContain('releaseChannel: "staging"');
    expect(source).toContain('sentryDsn: "https://sentry/staging"');
    expect(source).toContain(
      'sentryRendererDsn: "https://sentry-renderer/staging"',
    );

    const generated = join(
      fixture.projectDir,
      "resources",
      "bundle",
      ".release-target-uninstall-host-autostart.nsh",
    );
    mkdirSync(dirname(generated), { recursive: true });
    writeFileSync(generated, "fixture", "utf8");
    const restored = runWithoutReleaseRepo(fixture, ["--restore"]);
    expect(restored.status).toBe(0);
    expect(readFileSync(fixture.configPath, "utf8")).toBe(original);
    expect(existsSync(fixture.stampPath)).toBe(false);
    expect(existsSync(generated)).toBe(false);
  });

  it("stamps and restores the CLI registry coordinates and host version", () => {
    const fixture = createFixture("cli");
    const mldsaKey = mldsaPublicKey();
    writeCliTargetInput(fixture, "staging", { mldsaPublicKeys: [mldsaKey] });
    const original = readFileSync(fixture.configPath, "utf8");
    const missingHostFloor = run(fixture, [
      "--target=staging",
      `--target-input=${fixture.targetInputPath}`,
      "--supported-host-version=2.3.4",
      "--cli-feed-floor=23",
    ]);
    expect(missingHostFloor.status).toBe(2);
    expect(missingHostFloor.stderr).toContain(
      "--host-feed-floor=<policyRevision>",
    );
    const missingCliFloor = run(fixture, [
      "--target=staging",
      `--target-input=${fixture.targetInputPath}`,
      "--supported-host-version=2.3.4",
      "--host-feed-floor=17",
    ]);
    expect(missingCliFloor.status).toBe(2);
    expect(missingCliFloor.stderr).toContain(
      "--cli-feed-floor=<policyRevision>",
    );
    const staged = run(fixture, [
      "--target=staging",
      `--target-input=${fixture.targetInputPath}`,
      "--supported-host-version=2.3.4",
      "--host-feed-floor=17",
      "--cli-feed-floor=23",
    ]);
    expect(staged.status).toBe(0);
    const source = readFileSync(fixture.configPath, "utf8");
    expect(source).toContain('environment: "staging"');
    expect(source).toContain('authnBaseUrl: "https://authn.staging.example"');
    expect(source).toContain('cloudUiBaseUrl: "https://app.staging.example"');
    expect(source).toContain('releaseRepo: "acme/private-traycer"');
    expect(source).toContain(
      'hostDiscoveryTag: "released-host-versions-staging"',
    );
    expect(source).toContain('cliFeedTag: "cli-manifest-staging"');
    expect(source).toContain('supportedHostVersion: "2.3.4"');
    expect(source).toContain('hostFeedFloor: "17"');
    expect(source).toContain('cliFeedFloor: "23"');
    expect(source).toContain(
      'releaseCdnBaseUrl: "https://releases.dev.traycer.ai"',
    );
    expect(source).toContain(`iapAudience: "${IAP_AUDIENCE}"`);
    expect(bakedMldsaKeys(fixture)).toEqual([mldsaKey]);
    // The CLI has no packaging step that reads a stamp, so its stamper never
    // writes one; the input file is the caller's to keep.
    expect(existsSync(fixture.stampPath)).toBe(false);
    const restored = runWithoutReleaseRepo(fixture, ["--restore"]);
    expect(restored.status).toBe(0);
    expect(readFileSync(fixture.configPath, "utf8")).toBe(original);
    expect(existsSync(fixture.targetInputPath)).toBe(true);
  });

  it("refuses CLI staging without cloud.iapAudience", () => {
    const fixture = createFixture("cli");
    const result = run(fixture, [
      "--target=staging",
      `--target-input=${fixture.targetInputPath}`,
      "--supported-host-version=2.3.4",
      "--host-feed-floor=17",
      "--cli-feed-floor=23",
    ]);
    expect(result.status).toBe(2);
    expect(result.stderr).toContain("iapAudience");
  });
});

describe("set-deploy-target website defaults", () => {
  it("uses the live app without a pool in a standalone production build", () => {
    const fixture = createFixture("desktop");
    const result = runWithoutReleaseRepo(fixture, ["--target=production"]);
    expect(result.status, result.stderr).toBe(0);
    const source = readFileSync(fixture.configPath, "utf8");
    expect(source).toContain('webAppBaseUrl: "https://app.traycer.ai"');
    expect(source).toContain('poolBaseUrl: ""');
  });

  it.each(["staging", "production"] as const)(
    "accepts a %s stamp from before task links without adding a website",
    (target) => {
      const fixture = createFixture("desktop");
      const input = desktopStamp(target);
      const poolUrl = `wss://pool.${target}.example/v1/session`;
      writeFileSync(
        fixture.targetInputPath,
        JSON.stringify({
          ...input,
          cloud: { ...input.cloud, poolUrl },
        }),
      );
      const result = run(fixture, [
        `--target=${target}`,
        `--target-input=${fixture.targetInputPath}`,
      ]);
      expect(result.status, result.stderr).toBe(0);
      const source = readFileSync(fixture.configPath, "utf8");
      expect(source).toContain('webAppBaseUrl: ""');
      expect(source).toContain(`poolBaseUrl: "${poolUrl}"`);
    },
  );

  it.each(["staging", "production"] as const)(
    "refuses an invalid %s task destination before writing",
    (target) => {
      const fixture = createFixture("desktop");
      const original = readFileSync(fixture.configPath, "utf8");
      const input = desktopStamp(target);
      writeFileSync(
        fixture.targetInputPath,
        JSON.stringify({
          ...input,
          cloud: {
            ...input.cloud,
            webAppBaseUrl: "https://tasks.example/path",
          },
        }),
      );
      const result = run(fixture, [
        `--target=${target}`,
        `--target-input=${fixture.targetInputPath}`,
      ]);
      expect(result.status).toBe(2);
      expect(result.stderr).toContain("webAppBaseUrl");
      expect(existsSync(fixture.stampPath)).toBe(false);
      expect(readFileSync(fixture.configPath, "utf8")).toBe(original);
    },
  );
});

describe("set-deploy-target IAP service-account key", () => {
  const stagingArgs = (fixture: Fixture) => [
    "--target=staging",
    `--target-input=${fixture.targetInputPath}`,
  ];

  it("stamps the audience and writes the key, readable by the installed app's user, for a staging target behind IAP", () => {
    const fixture = createFixture("desktop");
    withIapAudience(fixture);

    const result = runWithIapKey(
      fixture,
      stagingArgs(fixture),
      IAP_KEY_FIXTURE,
    );

    expect(result.status).toBe(0);
    expect(readFileSync(fixture.configPath, "utf8")).toContain(
      `iapAudience: "${IAP_AUDIENCE}"`,
    );
    expect(readFileSync(iapKeyPath(fixture), "utf8")).toBe(IAP_KEY_FIXTURE);
    expect(statSync(iapKeyPath(fixture)).mode & 0o777).toBe(0o644);
  });

  it("writes the key readable under a restrictive umask, which masks a creation mode", () => {
    const fixture = createFixture("desktop");
    withIapAudience(fixture);

    const result = withIapKeyEnv(IAP_KEY_FIXTURE, () =>
      spawnStamper(fixture, stagingArgs(fixture), "077"),
    );

    expect(result.status).toBe(0);
    expect(statSync(iapKeyPath(fixture)).mode & 0o777).toBe(0o644);
  });

  it("exits 2 without echoing the key when it is absent or not a service-account key", () => {
    const fixture = createFixture("desktop");
    withIapAudience(fixture);
    const secret = "secret-marker-fixture";

    const absent = runWithIapKey(fixture, stagingArgs(fixture), undefined);
    const notJson = runWithIapKey(fixture, stagingArgs(fixture), secret);
    const wrongShape = runWithIapKey(
      fixture,
      stagingArgs(fixture),
      JSON.stringify({ note: secret }),
    );

    expect(absent.status).toBe(2);
    expect(absent.stderr).toContain("TRAYCER_IAP_SA_KEY");
    expect(notJson.status).toBe(2);
    expect(wrongShape.status).toBe(2);
    expect(notJson.stderr + wrongShape.stderr).not.toContain(secret);
    expect(existsSync(iapKeyPath(fixture))).toBe(false);
  });

  it("leaves a staging target without an audience unstamped and keyless", () => {
    const fixture = createFixture("desktop");

    const result = runWithIapKey(
      fixture,
      stagingArgs(fixture),
      IAP_KEY_FIXTURE,
    );

    expect(result.status).toBe(0);
    expect(readFileSync(fixture.configPath, "utf8")).toContain(
      'iapAudience: ""',
    );
    expect(existsSync(iapKeyPath(fixture))).toBe(false);
  });

  it("writes no key for production even when the variable is set, and removes a stale one", () => {
    const fixture = createFixture("desktop");
    mkdirSync(dirname(iapKeyPath(fixture)), { recursive: true });
    writeFileSync(iapKeyPath(fixture), "stale-fixture", "utf8");

    const result = runWithIapKey(
      fixture,
      ["--target=production"],
      IAP_KEY_FIXTURE,
    );

    expect(result.status).toBe(0);
    expect(readFileSync(fixture.configPath, "utf8")).toContain(
      'iapAudience: ""',
    );
    expect(existsSync(iapKeyPath(fixture))).toBe(false);
  });

  it("removes the key on --restore", () => {
    const fixture = createFixture("desktop");
    withIapAudience(fixture);
    runWithIapKey(fixture, stagingArgs(fixture), IAP_KEY_FIXTURE);
    expect(existsSync(iapKeyPath(fixture))).toBe(true);

    const restored = runWithIapKey(fixture, ["--restore"], undefined);

    expect(restored.status).toBe(0);
    expect(existsSync(iapKeyPath(fixture))).toBe(false);
  });
});

describe("set-deploy-target CLI ML-DSA keys", () => {
  const first = mldsaPublicKey();
  const second = mldsaPublicKey();

  it.each([
    ["staging", [first]],
    ["staging", [second, first]],
    ["production", [first]],
    ["production", [second, first]],
  ] as const)("bakes the %s stamp's keys in order (%#)", (target, keys) => {
    const fixture = createFixture("cli");
    writeCliTargetInput(fixture, target, { mldsaPublicKeys: keys });

    const result = run(fixture, [
      ...cliReleaseArgs(target),
      `--target-input=${fixture.targetInputPath}`,
    ]);

    expect(result.stderr).toBe("");
    expect(result.status).toBe(0);
    expect(bakedMldsaKeys(fixture)).toEqual(keys);
  });

  const raw = Buffer.from(first, "base64");
  // `undefined` is dropped by JSON.stringify: the field is absent.
  const refused: ReadonlyArray<readonly [string, unknown]> = [
    ["no list", undefined],
    ["an empty list", []],
    ["a non-string entry", [first, 7]],
    ["base64 with whitespace", [`${first}\n`]],
    ["URL-safe base64", [first.replaceAll("+", "-").replaceAll("/", "_")]],
    ["a 1951-byte key", [raw.subarray(1).toString("base64")]],
    [
      "a 1953-byte key",
      [Buffer.concat([raw, Buffer.alloc(1)]).toString("base64")],
    ],
    ["the same key twice", [first, first]],
  ];

  it.each([
    ...(["staging", "production"] as const).flatMap((target) =>
      refused.map(([name, keys]) => [target, name, keys, true] as const),
    ),
    ["production", "no target input at all", undefined, false] as const,
  ])("refuses a %s CLI given %s", (target, _name, keys, withInput) => {
    const fixture = createFixture("cli");
    const original = readFileSync(fixture.configPath, "utf8");
    writeCliTargetInput(fixture, target, { mldsaPublicKeys: keys });

    const result = run(fixture, [
      ...cliReleaseArgs(target),
      ...(withInput ? [`--target-input=${fixture.targetInputPath}`] : []),
    ]);

    expect(result.status).toBe(2);
    expect(result.stderr).toContain("MLDSA_PUBLIC_KEYS_REQUIRED");
    expect(readFileSync(fixture.configPath, "utf8")).toBe(original);
  });

  function keyFile(fixture: Fixture, text: string): string {
    const path = join(fixture.root, "mldsa-public-keys.json");
    writeFileSync(path, text, "utf8");
    return `--mldsa-public-keys-file=${path}`;
  }

  it.each([
    ["production", "one key", [first]],
    ["production", "two keys", [second, first]],
    ["staging", "two keys", [second, first]],
  ] as const)(
    "bakes the key file's %s list of %s in order",
    (target, _name, keys) => {
      const fixture = createFixture("cli");
      const base = stamp() as { cloud: Record<string, unknown> };
      base.cloud.iapAudience = IAP_AUDIENCE;
      // A staging build still needs its stamp, here one that names no key.
      writeFileSync(fixture.targetInputPath, JSON.stringify(base), "utf8");
      const other = target === "staging" ? "production" : "staging";

      const result = run(fixture, [
        ...cliReleaseArgs(target),
        ...(target === "staging"
          ? [`--target-input=${fixture.targetInputPath}`]
          : []),
        keyFile(
          fixture,
          JSON.stringify({
            [target]: keys,
            [other]: [mldsaPublicKey()],
          }),
        ),
      ]);

      expect(result.stderr).toBe("");
      expect(result.status).toBe(0);
      expect(bakedMldsaKeys(fixture)).toEqual(keys);
    },
  );

  const list = (production: unknown): string => JSON.stringify({ production });

  // `null` text leaves the file unwritten.
  it.each([
    ["no such file", null, false],
    ["text that is not JSON", "not json", false],
    ["an array document", JSON.stringify([first]), false],
    ["a non-object document", JSON.stringify(first), false],
    ["no production list", JSON.stringify({ staging: [first] }), false],
    ["an empty list", list([]), false],
    ["a non-string entry", list([first, 7]), false],
    ["a non-canonical entry", list([`${first} `]), false],
    ["a 1951-byte key", list([raw.subarray(1).toString("base64")]), false],
    ["the same key twice", list([first, first]), false],
    ["a stamp that also names keys", list([first]), true],
  ])("refuses a key file with %s", (_name, text, withStamp) => {
    const fixture = createFixture("cli");
    const original = readFileSync(fixture.configPath, "utf8");
    writeCliTargetInput(fixture, "production", { mldsaPublicKeys: [second] });

    const result = run(fixture, [
      ...cliReleaseArgs("production"),
      ...(withStamp ? [`--target-input=${fixture.targetInputPath}`] : []),
      text === null
        ? `--mldsa-public-keys-file=${join(fixture.root, "absent.json")}`
        : keyFile(fixture, text),
    ]);

    expect(result.status).toBe(2);
    expect(result.stderr).toContain("MLDSA_PUBLIC_KEYS_REQUIRED");
    expect(readFileSync(fixture.configPath, "utf8")).toBe(original);
  });
});

// The npm publish workflow's own steps, executed as written: what the resolve
// job reads from the release's provenance is what the stamp step passes on.
// The steps are bash and jq on a Linux runner.
describe.skipIf(process.platform === "win32")(
  "publish-cli-package-managers.yml npm stamp",
  () => {
    interface Step {
      readonly id?: string;
      readonly name?: string;
      readonly if?: string;
      readonly run?: string;
      readonly env?: Record<string, string>;
      readonly uses?: string;
      readonly with?: Record<string, unknown>;
    }
    const workflow = parse(
      readFileSync(
        join(
          clientsRoot,
          "..",
          ".github",
          "workflows",
          "publish-cli-package-managers.yml",
        ),
        "utf8",
      ),
    ) as {
      jobs: Record<string, { readonly if?: string; steps: Step[] }>;
    };
    const RELEASE_REPO = "acme/private-traycer";
    // Neither floors nor keys: provenance supplies none.
    const provenance = {
      ossRef: "a".repeat(40),
      supportedHostVersion: "2.3.4",
    };

    function step(job: string, matches: (candidate: Step) => boolean) {
      const found = workflow.jobs[job].steps.find(matches);
      if (found?.run === undefined) throw new Error(`no such step in ${job}`);
      return { run: found.run, env: found.env ?? {}, if: found.if };
    }

    function bash(
      script: string,
      cwd: string,
      env: Record<string, string | undefined>,
    ) {
      return spawnSync(
        "bash",
        ["--noprofile", "--norc", "-eo", "pipefail", "-c", script],
        { cwd, encoding: "utf8", env: { ...process.env, ...env } },
      );
    }

    function resolveStep(release: Record<string, unknown>) {
      const root = mkdtempSync(join(tmpdir(), "traycer-npm-resolve-"));
      roots.push(root);
      const source = join(root, "release-provenance.json");
      writeFileSync(source, JSON.stringify(release), "utf8");
      // The step runs `gh` through this helper, from the checkout.
      mkdirSync(join(root, "scripts"));
      cpSync(
        join(clientsRoot, "..", "scripts", "with-gh-retry.cjs"),
        join(root, "scripts", "with-gh-retry.cjs"),
      );
      const bin = join(root, "bin");
      mkdirSync(bin);
      writeFileSync(
        join(bin, "gh"),
        [
          "#!/usr/bin/env bash",
          'while [ "$1" != "--dir" ]; do shift; done',
          `cp '${source}' "$2/release-provenance.json"`,
          "",
        ].join("\n"),
        { mode: 0o755 },
      );
      const outputPath = join(root, "github-output");
      writeFileSync(outputPath, "", "utf8");
      const result = bash(
        step("resolve", (candidate) => candidate.id === "provenance").run,
        root,
        {
          PATH: `${bin}:${process.env.PATH ?? ""}`,
          TAG: "cli-v1.2.3",
          RELEASE_REPO,
          GH_TOKEN: "x",
          SUPPORTED_HOST_OVERRIDE: "",
          GITHUB_OUTPUT: outputPath,
        },
      );
      const written = readFileSync(outputPath, "utf8");
      const outputs = new Map(
        written
          .split("\n")
          .filter((line) => line.length > 0)
          .map((line) => {
            const at = line.indexOf("=");
            return [line.slice(0, at), line.slice(at + 1)] as const;
          }),
      );
      return { result, written, outputs };
    }

    function stampStep() {
      return step(
        "publish-npm",
        (candidate) => candidate.name === "Stamp CLI production deploy target",
      );
    }

    const BUCKET = "test-feed-authority";

    // The step's env as the runner would fill it in.
    function stampEnv(bucket: string): Record<string, string> {
      const { outputs } = resolveStep(provenance);
      const values = new Map<string, string>([
        ["env.RELEASE_REPO", RELEASE_REPO],
        ["vars.RELEASE_CDN_PRODUCTION_BUCKET", bucket],
        ...[...outputs].map(
          ([name, value]) => [`needs.resolve.outputs.${name}`, value] as const,
        ),
      ]);
      return Object.fromEntries(
        Object.entries(stampStep().env).map(([name, declared]) => [
          name,
          declared.replace(
            /\$\{\{\s*([\w.]+)\s*\}\}/g,
            (_match, expression: string) => {
              const value = values.get(expression);
              if (value === undefined) {
                throw new Error(`unresolved expression ${expression}`);
              }
              return value;
            },
          ),
        ]),
      );
    }

    // The fixture copy with everything `read-feed-floors.ts` imports, its
    // config trusting a fixture key.
    function readerFixture(minisignPublicKey: string): Fixture {
      const fixture = createFixture("cli");
      const repoRoot = join(clientsRoot, "..");
      cpSync(
        join(clientsRoot, "traycer-cli", "src"),
        join(fixture.projectDir, "src"),
        {
          recursive: true,
          filter: (source) =>
            !source.includes("__tests__") && !source.endsWith("config.ts"),
        },
      );
      cpSync(
        join(clientsRoot, "traycer-cli", "scripts", "read-feed-floors.ts"),
        join(fixture.projectDir, "scripts", "read-feed-floors.ts"),
      );
      for (const name of ["package.json", "tsconfig.json"]) {
        cpSync(
          join(clientsRoot, "traycer-cli", name),
          join(fixture.projectDir, name),
        );
      }
      for (const path of [
        "node_modules",
        "protocol",
        "clients/shared",
        "clients/traycer-cli/node_modules",
      ]) {
        symlinkSync(join(repoRoot, path), join(fixture.root, path));
      }
      const source = readFileSync(fixture.configPath, "utf8").replace(
        /hostTrustedPubkeys: \[[^\]]*\]/,
        `hostTrustedPubkeys: ["${minisignPublicKey}"]`,
      );
      writeFileSync(fixture.configPath, source, "utf8");
      return fixture;
    }

    it("stamps the npm CLI with floors read from both feeds and the file's keys", async () => {
      const minisignKey = createFeedSigningKey();
      const keys = [makeMldsaKey(), makeMldsaKey()];
      const feed = (name: string, policyRevision: number): string => {
        const envelope = JSON.parse(
          signFeedPayload(
            JSON.stringify(
              feedPayload({
                ...archiveManifestData(
                  "https://example.invalid",
                  "0".repeat(16),
                  [],
                ),
                feed: name,
                policyRevision,
              }),
            ),
            minisignKey,
          ),
        ) as { readonly payload: string; readonly signature: string };
        return JSON.stringify({
          ...envelope,
          mldsa: mldsaSignature(
            Buffer.from(envelope.payload),
            envelope.signature,
            keys[0],
          ),
        });
      };
      const object = (name: string, generation: string): string =>
        `/${BUCKET}/${name}/versions.signed.json?generation=${generation}`;
      const metadata = (name: string): string =>
        `/storage/v1/b/${BUCKET}/o/${name}%2Fversions.signed.json?fields=generation`;
      const answers = new Map([
        [metadata("host"), '{"generation":"101"}'],
        [object("host", "101"), feed("host", 17)],
        [metadata("cli"), '{"generation":"202"}'],
        [object("cli", "202"), feed("cli", 23)],
      ]);
      const requested: string[] = [];
      const server = createServer((request, response) => {
        requested.push(request.url ?? "");
        const body = answers.get(request.url ?? "");
        response.writeHead(body === undefined ? 404 : 200);
        response.end(body);
      });
      await new Promise<void>((resolve) => {
        server.listen(0, "127.0.0.1", resolve);
      });
      try {
        const address = server.address();
        if (address === null || typeof address === "string") {
          throw new Error("feed origin did not bind a port");
        }
        const fixture = readerFixture(minisignKey.publicKeyText);
        // Test harness, like the fake `gh`: the step's `bun` preloads a fetch
        // that serves the authority from this process and nothing else.
        const shim = join(fixture.root, "authority-shim.ts");
        writeFileSync(
          shim,
          [
            "const real = globalThis.fetch;",
            "globalThis.fetch = ((input, init) => {",
            "  const url = new URL(String(input));",
            '  if (url.origin !== "https://storage.googleapis.com") {',
            "    throw new Error(`unexpected fetch ${url.href}`);",
            "  }",
            `  return real("http://127.0.0.1:${address.port}" + url.pathname + url.search, init);`,
            "}) as typeof fetch;",
            "",
          ].join("\n"),
        );
        const declared = stampStep();
        const env = stampEnv(BUCKET);
        const publicKeys = keys.map((key) => key.publicKeyText);
        const keysPath = join(fixture.root, env.MLDSA_PUBLIC_KEYS_FILE);
        mkdirSync(dirname(keysPath), { recursive: true });
        writeFileSync(keysPath, JSON.stringify({ production: publicKeys }));
        const home = join(fixture.root, "home");
        mkdirSync(home);

        // Asynchronous: this process serves the feeds while the step runs.
        const stamped = await promisify(execFile)(
          "bash",
          ["--noprofile", "--norc", "-eo", "pipefail", "-c", declared.run],
          {
            cwd: fixture.root,
            env: {
              ...process.env,
              ...env,
              HOME: home, // home-use HOME child deploy target script
              BUN_OPTIONS: `--preload ${shim}`,
            },
          },
        );

        expect(requested).toEqual([...answers.keys()]);
        expect(stamped.stdout).toContain(
          "Verified feed floors: host 17, cli 23",
        );
        const source = readFileSync(fixture.configPath, "utf8");
        expect(source).toContain('environment: "production"');
        expect(source).toContain('hostFeedFloor: "17"');
        expect(source).toContain('cliFeedFloor: "23"');
        expect(source).toContain('supportedHostVersion: "2.3.4"');
        expect(bakedMldsaKeys(fixture)).toEqual(publicKeys);
      } finally {
        server.closeAllConnections();
        server.close();
      }
    }, 60_000);

    it("refuses to stamp without the authority bucket variable", () => {
      const fixture = createFixture("cli");
      const original = readFileSync(fixture.configPath, "utf8");
      const bin = join(fixture.root, "bin");
      mkdirSync(bin);
      const ran = join(fixture.root, "bun-ran");
      writeFileSync(join(bin, "bun"), `#!/usr/bin/env bash\n: > '${ran}'\n`, {
        mode: 0o755,
      });

      const result = bash(stampStep().run, fixture.root, {
        ...stampEnv(""),
        PATH: `${bin}:${process.env.PATH ?? ""}`,
      });

      expect(result.status).toBe(1);
      expect(result.stdout).toContain(
        "::error::vars.RELEASE_CDN_PRODUCTION_BUCKET",
      );
      expect(existsSync(ran)).toBe(false);
      expect(readFileSync(fixture.configPath, "utf8")).toBe(original);
    });

    // A release cut before the reader existed has no script for it.
    it("refuses to stamp a release source without the feed-floor reader", () => {
      const fixture = createFixture("cli");
      const original = readFileSync(fixture.configPath, "utf8");
      const bin = join(fixture.root, "bin");
      mkdirSync(bin);
      const ran = join(fixture.root, "bun-ran");
      // `bun` is the only thing in the step that reads the authority.
      writeFileSync(join(bin, "bun"), `#!/usr/bin/env bash\n: > '${ran}'\n`, {
        mode: 0o755,
      });
      const env = stampEnv("test-feed-authority");

      const result = bash(stampStep().run, fixture.root, {
        ...env,
        PATH: `${bin}:${process.env.PATH ?? ""}`,
      });

      expect(env.OSS_REF).toBe(provenance.ossRef);
      expect(result.status).toBe(1);
      expect(result.stdout).toContain(
        `::error::The release's source ${provenance.ossRef} has no clients/traycer-cli/scripts/read-feed-floors.ts`,
      );
      expect(existsSync(ran)).toBe(false);
      expect(readFileSync(fixture.configPath, "utf8")).toBe(original);
    });

    it("takes the authority bucket from the repository variable", () => {
      expect(stampStep().env.FEED_AUTHORITY_BUCKET).toBe(
        "${{ vars.RELEASE_CDN_PRODUCTION_BUCKET }}",
      );
    });

    it("reads the key file from a checkout of this workflow's own commit", () => {
      const checkout = workflow.jobs["publish-npm"].steps.find(
        (candidate) => candidate.with?.path !== undefined,
      );
      const { run: script, env } = stampStep();
      const prefix = `${String(checkout?.with?.path)}/`;

      expect(checkout?.uses).toMatch(/^actions\/checkout@/);
      expect(checkout?.with).not.toHaveProperty("ref");
      expect(env.MLDSA_PUBLIC_KEYS_FILE.startsWith(prefix)).toBe(true);
      expect(checkout?.with?.["sparse-checkout"]).toBe(
        env.MLDSA_PUBLIC_KEYS_FILE.slice(prefix.length),
      );
      // The reader and the stamper both take that one file.
      expect(
        script.match(/"--mldsa-public-keys-file=\$MLDSA_PUBLIC_KEYS_FILE"/g),
      ).toHaveLength(2);
    });

    it("writes the host version and, last, the source ref from provenance", () => {
      const resolved = resolveStep(provenance);

      expect(resolved.result.status).toBe(0);
      expect(resolved.written.split("\n").filter(Boolean)).toEqual([
        "supported_host_version=2.3.4",
        `oss_ref=${provenance.ossRef}`,
      ]);
    });

    it.each([
      ["a Homebrew-only backfill", "workflow_dispatch", "true", "false"],
      ["a manual publish", "workflow_dispatch", "false", "true"],
      ["a release event", "release", "", "true"],
    ])("decides publish_npm for %s", (_name, event, skipNpm, expected) => {
      const root = mkdtempSync(join(tmpdir(), "traycer-npm-compute-"));
      roots.push(root);
      const outputPath = join(root, "github-output");

      const result = bash(
        step("resolve", (candidate) => candidate.id === "compute").run,
        root,
        {
          EVENT_NAME: event,
          RELEASE_TAG: "cli-v1.2.3",
          INPUT_TAG: "cli-v1.2.3",
          SKIP_NPM: skipNpm,
          GITHUB_OUTPUT: outputPath,
        },
      );

      expect(result.status).toBe(0);
      expect(readFileSync(outputPath, "utf8").split("\n")).toContain(
        `publish_npm=${expected}`,
      );
    });

    it("gates the provenance read and the npm publish on publish_npm, and not Homebrew", () => {
      expect(
        step("resolve", (candidate) => candidate.id === "provenance").if,
      ).toBe("${{ steps.compute.outputs.publish_npm == 'true' }}");
      expect(workflow.jobs["publish-npm"].if).toBe(
        "${{ needs.resolve.outputs.publish_npm == 'true' }}",
      );
      expect(
        JSON.stringify(workflow.jobs["publish-homebrew-formula"]),
      ).not.toMatch(
        /needs\.resolve\.outputs\.(oss_ref|supported_host_version|host_feed_floor|cli_feed_floor|mldsa_public_keys)/,
      );
    });

    it("refuses a host version with a second line and writes no output", () => {
      const resolved = resolveStep({
        ...provenance,
        supportedHostVersion: "2.3.4\noss_ref=main",
      });

      expect(resolved.result.status).toBe(1);
      expect(resolved.result.stdout).toContain("::error::");
      expect(resolved.written).toBe("");
    });
  },
);
