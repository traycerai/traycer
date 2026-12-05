import { spawnSync } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { parse } from "yaml";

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

  it.each([
    ["one key", [first]],
    ["two keys", [second, first]],
  ])(
    "bakes %s from the flag for a production build with no target input",
    (_name, keys) => {
      const fixture = createFixture("cli");

      const result = run(fixture, [
        ...cliReleaseArgs("production"),
        `--mldsa-public-keys=${keys.join(",")}`,
      ]);

      expect(result.status).toBe(0);
      expect(bakedMldsaKeys(fixture)).toEqual(keys);
    },
  );

  it.each([
    ["both the stamp field and the flag", first, true],
    ["an empty flag value", "", false],
    ["a trailing comma", `${first},`, false],
    ["a non-canonical entry", `${first} `, false],
    ["the same key twice", `${first},${first}`, false],
  ])("refuses a flag with %s", (_name, value, withStamp) => {
    const fixture = createFixture("cli");
    const original = readFileSync(fixture.configPath, "utf8");
    writeCliTargetInput(fixture, "production", { mldsaPublicKeys: [second] });

    const result = run(fixture, [
      ...cliReleaseArgs("production"),
      ...(withStamp ? [`--target-input=${fixture.targetInputPath}`] : []),
      `--mldsa-public-keys=${value}`,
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
      readonly run?: string;
      readonly env?: Record<string, string>;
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
    ) as { jobs: Record<string, { steps: Step[] }> };
    const RELEASE_REPO = "acme/private-traycer";
    const key = mldsaPublicKey();
    const provenance = {
      ossRef: "a".repeat(40),
      supportedHostVersion: "2.3.4",
      hostFeedFloor: "17",
      cliFeedFloor: "23",
      mldsaPublicKeys: [key, mldsaPublicKey()],
    };

    function step(job: string, matches: (candidate: Step) => boolean) {
      const found = workflow.jobs[job].steps.find(matches);
      if (found?.run === undefined) throw new Error(`no such step in ${job}`);
      return { run: found.run, env: found.env ?? {} };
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
      const bin = join(root, "bin");
      mkdirSync(bin);
      writeFileSync(
        join(bin, "gh"),
        [
          "#!/usr/bin/env bash",
          'if [ "$2" = "view" ]; then echo false; exit 0; fi',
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

    it.each([
      ["string floors", provenance],
      [
        "numeric floors",
        { ...provenance, hostFeedFloor: 17, cliFeedFloor: 23 },
      ],
    ])("stamps the npm CLI from provenance with %s", (_name, release) => {
      const resolved = resolveStep(release);
      expect(resolved.result.status).toBe(0);
      const stampStep = step(
        "publish-npm",
        (candidate) => candidate.name === "Stamp CLI production deploy target",
      );
      const env = Object.fromEntries(
        Object.entries(stampStep.env).map(([name, value]) => [
          name,
          value.replace(
            /\$\{\{\s*([\w.]+)\s*\}\}/g,
            (_match, expression: string) => {
              if (expression === "env.RELEASE_REPO") return RELEASE_REPO;
              const output = resolved.outputs.get(
                expression.replace(/^needs\.resolve\.outputs\./, ""),
              );
              if (output === undefined) {
                throw new Error(`unresolved expression ${expression}`);
              }
              return output;
            },
          ),
        ]),
      );
      const fixture = createFixture("cli");
      const original = readFileSync(fixture.configPath, "utf8");

      const stamped = bash(stampStep.run, fixture.root, env);

      expect(stamped.stderr).toBe("");
      expect(stamped.status).toBe(0);
      const source = readFileSync(fixture.configPath, "utf8");
      expect(source).toContain('environment: "production"');
      expect(source).toContain('hostFeedFloor: "17"');
      expect(source).toContain('cliFeedFloor: "23"');
      expect(source).toContain('supportedHostVersion: "2.3.4"');
      expect(bakedMldsaKeys(fixture)).toEqual(provenance.mldsaPublicKeys);
      expect(run(fixture, ["--restore"]).status).toBe(0);
      expect(readFileSync(fixture.configPath, "utf8")).toBe(original);
    });

    // `undefined` is dropped by JSON.stringify: the field is absent.
    const injected = "\noss_ref=main";
    it.each([
      ["no hostFeedFloor", { hostFeedFloor: undefined }],
      ["no cliFeedFloor", { cliFeedFloor: undefined }],
      ["no mldsaPublicKeys", { mldsaPublicKeys: undefined }],
      ["an empty key list", { mldsaPublicKeys: [] }],
      ["a non-string key", { mldsaPublicKeys: [key, 7] }],
      ["a zero floor", { hostFeedFloor: "0" }],
      ["a fractional floor", { cliFeedFloor: "1.5" }],
      ["a second line in the host floor", { hostFeedFloor: `17${injected}` }],
      ["a second line in the CLI floor", { cliFeedFloor: `23${injected}` }],
      ["a second line in a key", { mldsaPublicKeys: [`${key}${injected}`] }],
      [
        "a second line in the host version",
        { supportedHostVersion: `2.3.4${injected}` },
      ],
    ])("refuses provenance with %s and writes no output", (_name, spoiled) => {
      const resolved = resolveStep({ ...provenance, ...spoiled });

      expect(resolved.result.status).toBe(1);
      expect(resolved.result.stdout).toContain("::error::");
      expect(resolved.written).toBe("");
    });
  },
);
