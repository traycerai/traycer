import { execFileSync, spawnSync } from "node:child_process";
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRequire } from "node:module";
import { afterEach, describe, expect, it } from "vitest";
import { desktopStamp } from "./desktop-target-fixture";

const scriptSource = join(
  process.cwd(),
  "scripts",
  "release-target-electron-builder.cjs",
);
const stampSource = join(
  process.cwd(),
  "..",
  "scripts",
  "release-target-stamp.cjs",
);
const roots: string[] = [];
const require = createRequire(import.meta.url);

interface ProjectOptions {
  readonly iapAudience?: string;
  readonly iapKey?: boolean;
}

function createProject(
  target: "production" | "staging" | "unstamped",
  options: ProjectOptions = {},
): {
  projectDir: string;
  configPath: string;
  generatedPath: string;
} {
  const root = mkdtempSync(join(tmpdir(), "traycer-electron-builder-test-"));
  roots.push(root);
  const projectDir = join(root, "clients", "desktop");
  mkdirSync(join(projectDir, "scripts"), { recursive: true });
  mkdirSync(join(projectDir, "src"), { recursive: true });
  mkdirSync(join(projectDir, "resources", "bundle"), { recursive: true });
  mkdirSync(join(root, "clients", "scripts"), { recursive: true });
  writeFileSync(
    join(projectDir, "scripts", "release-target-electron-builder.cjs"),
    readFileSync(scriptSource),
  );
  writeFileSync(
    join(root, "clients", "scripts", "release-target-stamp.cjs"),
    readFileSync(stampSource),
  );
  const configPath = join(projectDir, "src", "config.ts");
  writeFileSync(
    configPath,
    `export const config = { environment: "${target === "unstamped" ? "dev" : target}" };\n`,
  );
  writeFileSync(
    join(projectDir, "package.json"),
    JSON.stringify({
      build: {
        appId: "old.app",
        productName: "Old Traycer",
        mac: {
          executableName: "OldTraycer",
          extendInfo: {
            NSMicrophoneUsageDescription:
              "Traycer uses the microphone for voice dictation in the composer.",
            LSFixtureKey: "kept",
          },
        },
        win: { executableName: "OldTraycer" },
        linux: { executableName: "old-traycer" },
        deb: { packageName: "old-deb" },
        rpm: { packageName: "old-rpm" },
        nsis: { include: "uninstall-host-autostart.nsh" },
      },
    }),
  );
  if (target !== "unstamped") {
    const stamp = desktopStamp(target) as { cloud: Record<string, unknown> };
    if (options.iapAudience !== undefined) {
      stamp.cloud.iapAudience = options.iapAudience;
    }
    writeFileSync(
      join(projectDir, ".release-target-stamp.json"),
      JSON.stringify(stamp),
    );
  }
  if (options.iapKey === true) {
    mkdirSync(join(projectDir, "resources", "keys"), { recursive: true });
    writeFileSync(
      join(projectDir, "resources", "keys", "iap-service-account.json"),
      "{}",
    );
  }
  return {
    projectDir,
    configPath,
    generatedPath: join(
      projectDir,
      "resources",
      "bundle",
      ".release-target-uninstall-host-autostart.nsh",
    ),
  };
}

function run(projectDir: string): Record<string, unknown> {
  const modulePath = join(
    projectDir,
    "scripts",
    "release-target-electron-builder.cjs",
  );
  execFileSync(process.execPath, [modulePath], {
    cwd: projectDir,
    env: { ...process.env, TRAYCER_RELEASE_REPO: "acme/private-traycer" },
    encoding: "utf8",
  });
  const previousRepo = process.env.TRAYCER_RELEASE_REPO;
  process.env.TRAYCER_RELEASE_REPO = "acme/private-traycer";
  try {
    return require(modulePath) as Record<string, unknown>;
  } finally {
    if (previousRepo === undefined) {
      Reflect.deleteProperty(process.env, "TRAYCER_RELEASE_REPO");
    } else {
      process.env.TRAYCER_RELEASE_REPO = previousRepo;
    }
  }
}

afterEach(() => {
  while (roots.length > 0) {
    const root = roots.pop();
    if (root !== undefined) rmSync(root, { recursive: true, force: true });
  }
});

describe("release-target-electron-builder", () => {
  it("projects staging identity, package names, publish target, and generated NSIS include", () => {
    const fixture = createProject("staging");
    const config = run(fixture.projectDir);
    expect(config).toMatchObject({
      appId: "ai.traycer.desktop.staging",
      productName: "Traycer Staging",
      protocols: [{ name: "Traycer Staging", schemes: ["traycer-staging"] }],
      // `desktopName` alongside `name`: with `linux.syncDesktopName` true,
      // electron-builder takes the installed .desktop FILENAME from this key
      // and only falls back to `executableName` when it is absent - and
      // package.json sets it. Overriding the executable alone therefore left
      // the staging package installing production's `traycer-desktop.desktop`,
      // so co-installing the two had them fight over one launcher file.
      extraMetadata: {
        name: "traycer-staging-desktop",
        desktopName: "traycer-staging.desktop",
      },
      deb: { packageName: "traycer-staging" },
      rpm: { packageName: "traycer-staging" },
      nsis: { include: ".release-target-uninstall-host-autostart.nsh" },
    });
    // Exact: a `publisherName` here would be written into app-update.yml
    // whatever `win.verifyUpdateCodeSignature` says.
    expect(config.publish).toEqual([
      {
        provider: "github",
        owner: "acme",
        repo: "private-traycer",
        channel: "latest",
      },
    ]);
    expect(config.mac).toMatchObject({
      executableName: "Traycer Staging",
      // Only a staging target names both uses; every other key of the base
      // `extendInfo` is carried over.
      extendInfo: {
        NSMicrophoneUsageDescription:
          "Traycer uses the microphone to dictate into the composer and to talk to your bots.",
        LSFixtureKey: "kept",
      },
    });
    expect(config.win).toMatchObject({
      executableName: "Traycer-Staging",
      verifyUpdateCodeSignature: false,
    });
    expect(config.linux).toMatchObject({ executableName: "traycer-staging" });
    const nsis = readFileSync(fixture.generatedPath, "utf8");
    expect(nsis).toContain(
      '!define TRAYCER_WINDOWS_TASK_NAME "\\Traycer\\Host-Staging"',
    );
    expect(nsis).toContain('!define TRAYCER_WINDOWS_TASK_FOLDER "Traycer"');
    expect(nsis).toContain(
      '!define TRAYCER_HOST_LAUNCHER "$PROFILE\\.traycer\\cli\\staging\\host-start-hidden.vbs"',
    );
    expect(nsis).toContain(
      '!define TRAYCER_CLI_MANIFEST_TAIL ".traycer\\cli\\staging\\manifest.json"',
    );
    expect(nsis).toContain('!include "uninstall-host-autostart.nsh"');
  });

  it("keeps production deb/rpm casing and historical task identity", () => {
    const fixture = createProject("production");
    const config = run(fixture.projectDir);
    expect(config).toMatchObject({
      deb: { packageName: "traycer" },
      rpm: { packageName: "Traycer" },
    });
    expect(readFileSync(fixture.generatedPath, "utf8")).toContain(
      '!define TRAYCER_WINDOWS_TASK_NAME "\\Traycer\\Host"',
    );
    // The CLI manifest the uninstaller reads is the one beside the launcher
    // it removes, in the same install root.
    const nsis = readFileSync(fixture.generatedPath, "utf8");
    expect(nsis).toContain(
      '!define TRAYCER_CLI_MANIFEST_TAIL ".traycer\\cli\\manifest.json"',
    );
    expect(nsis).toContain(
      '!define TRAYCER_HOST_LAUNCHER "$PROFILE\\.traycer\\cli\\host-start-hidden.vbs"',
    );
  });

  it("keeps the update publisher check for a production target", () => {
    const fixture = createProject("production");
    expect(run(fixture.projectDir).win).not.toHaveProperty(
      "verifyUpdateCodeSignature",
    );
    // The fixture's build block is synthetic; a release packages from the
    // real one, which must not turn the check off either.
    const realPackage = JSON.parse(
      readFileSync(join(process.cwd(), "package.json"), "utf8"),
    ) as { build: { win: Record<string, unknown> } };
    expect(realPackage.build.win).not.toHaveProperty(
      "verifyUpdateCodeSignature",
    );
  });

  it("keeps the base microphone usage description for a production target", () => {
    const fixture = createProject("production");
    expect(run(fixture.projectDir).mac).toMatchObject({
      extendInfo: {
        NSMicrophoneUsageDescription:
          "Traycer uses the microphone for voice dictation in the composer.",
        LSFixtureKey: "kept",
      },
    });
  });

  it("refuses an unstamped config", () => {
    const fixture = createProject("unstamped");
    const result = spawnSync(
      process.execPath,
      [
        join(
          fixture.projectDir,
          "scripts",
          "release-target-electron-builder.cjs",
        ),
      ],
      { cwd: fixture.projectDir, encoding: "utf8" },
    );
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("release-stamped config");
  });

  it("refuses a staging stamp when no release repository is configured", () => {
    const fixture = createProject("staging");
    const modulePath = join(
      fixture.projectDir,
      "scripts",
      "release-target-electron-builder.cjs",
    );
    const env = { ...process.env };
    Reflect.deleteProperty(env, "TRAYCER_RELEASE_REPO");
    Reflect.deleteProperty(env, "RELEASE_REPO");
    const result = spawnSync(process.execPath, [modulePath], {
      cwd: fixture.projectDir,
      encoding: "utf8",
      env,
    });
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("TRAYCER_RELEASE_REPO");
  });
});

describe("release-target-electron-builder IAP key packaging", () => {
  const AUDIENCE = "audience-fixture.apps.googleusercontent.example";

  it("packages the key as an extra resource for a staging target behind IAP", () => {
    const fixture = createProject("staging", {
      iapAudience: AUDIENCE,
      iapKey: true,
    });
    expect(run(fixture.projectDir).extraResources).toEqual([
      {
        from: "resources/keys",
        to: "keys",
        filter: ["iap-service-account.json"],
      },
    ]);
  });

  it("packages no key for staging without an audience, or for production", () => {
    for (const fixture of [
      createProject("staging", { iapKey: true }),
      createProject("production", { iapKey: true }),
    ]) {
      expect(run(fixture.projectDir).extraResources).toEqual([]);
    }
  });

  it("refuses a staging target behind IAP whose key file is missing", () => {
    const fixture = createProject("staging", { iapAudience: AUDIENCE });
    const result = spawnSync(
      process.execPath,
      [
        join(
          fixture.projectDir,
          "scripts",
          "release-target-electron-builder.cjs",
        ),
      ],
      {
        cwd: fixture.projectDir,
        encoding: "utf8",
        env: { ...process.env, TRAYCER_RELEASE_REPO: "acme/private-traycer" },
      },
    );
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("iap-service-account.json");
  });
});
