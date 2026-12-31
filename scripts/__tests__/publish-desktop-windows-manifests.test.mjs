import { afterEach, describe, expect, it } from "vitest";
import { execFileSync, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parse as parseYaml } from "yaml";

const REPO_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
);
const PUBLISHER = path.join(
  REPO_ROOT,
  "scripts",
  "native-packaging",
  "publish-cli-package-managers.cjs",
);
const VERSION = "1.5.1";
const EXE_URL = `https://github.com/traycerai/traycer/releases/download/desktop-v${VERSION}/traycer-desktop-windows-x64.exe`;
const EXE_SHA256 =
  "c898b0270e5e3ec557759a36edeb5e2f595f7e21e82174f7a374d3312d9d5c9c";

const stagingDirs = [];

afterEach(() => {
  for (const dir of stagingDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function render(extraArgs) {
  const staging = mkdtempSync(path.join(tmpdir(), "desktop-windows-pm-"));
  stagingDirs.push(staging);
  execFileSync(
    process.execPath,
    [
      PUBLISHER,
      "--version",
      VERSION,
      "--staging",
      staging,
      "--release-repo",
      "traycerai/traycer",
      ...extraArgs,
    ],
    { stdio: "pipe" },
  );
  return staging;
}

const WINDOWS_ARGS = ["--win-x64-url", EXE_URL, "--win-x64-sha256", EXE_SHA256];

describe("desktop winget manifest", () => {
  it("installs the signed NSIS installer per user under Traycer.Desktop", () => {
    const staging = render(["--desktop-winget", ...WINDOWS_ARGS]);
    const dir = path.join(
      staging,
      "winget",
      "manifests",
      "t",
      "Traycer",
      "Desktop",
      VERSION,
    );
    const readText = (name) => readFileSync(path.join(dir, name), "utf8");
    const read = (name) => parseYaml(readText(name));

    const version = read("Traycer.Desktop.yaml");
    const installer = read("Traycer.Desktop.installer.yaml");
    const locale = read("Traycer.Desktop.locale.en-US.yaml");

    for (const manifest of [version, installer, locale]) {
      expect(manifest).toMatchObject({
        PackageIdentifier: "Traycer.Desktop",
        PackageVersion: VERSION,
        ManifestVersion: "1.12.0",
      });
    }
    // winget's validator rejects a file without a schema header comment, and
    // the header's type and version must match the file's ManifestType and
    // ManifestVersion. The YAML parse drops comments, so read the raw text.
    for (const [name, type] of [
      ["Traycer.Desktop.yaml", "version"],
      ["Traycer.Desktop.installer.yaml", "installer"],
      ["Traycer.Desktop.locale.en-US.yaml", "defaultLocale"],
    ]) {
      expect(readText(name).split("\n")[0]).toBe(
        `# yaml-language-server: $schema=https://aka.ms/winget-manifest.${type}.1.12.0.schema.json`,
      );
    }
    expect(version.DefaultLocale).toBe("en-US");
    expect(installer).toMatchObject({
      InstallerType: "nullsoft",
      Scope: "user",
      Installers: [
        {
          Architecture: "x64",
          InstallerUrl: EXE_URL,
          InstallerSha256: EXE_SHA256.toUpperCase(),
        },
      ],
    });
    expect(locale).toMatchObject({
      PackageLocale: "en-US",
      PackageName: "Traycer",
      // Microsoft's moderators send a submission back without a privacy link or
      // with a description that only repeats the app's name.
      PrivacyUrl: "https://traycer.ai/legal/privacy-policy",
      ShortDescription:
        "Open-source desktop app for orchestrating coding agents with shared context, collaboration, and cross-device sync.",
      ReleaseNotesUrl: `https://github.com/traycerai/traycer/releases/tag/desktop-v${VERSION}`,
    });
  });
});

describe("desktop Scoop manifest", () => {
  function renderScoop() {
    const staging = render(["--desktop-scoop", ...WINDOWS_ARGS]);
    return JSON.parse(
      readFileSync(
        path.join(staging, "scoop", "bucket", "traycer-desktop.json"),
        "utf8",
      ),
    );
  }

  it("unpacks the NSIS payload and marks the install for the in-app updater", () => {
    const manifest = renderScoop();

    expect(manifest.version).toBe(VERSION);
    expect(manifest.architecture["64bit"]).toEqual({
      url: `${EXE_URL}#/dl.7z`,
      hash: EXE_SHA256,
    });
    expect(manifest.installer.script[0]).toBe(
      'Expand-7zipArchive "$dir\\`$PLUGINSDIR\\app-64.7z" "$dir"',
    );
    // `clients/desktop/src/electron-main/app/scoop-install.ts` reads exactly
    // this file and value.
    expect(manifest.installer.script).toContain(
      "Set-Content -Path \"$dir\\resources\\package-type\" -Value 'scoop' -NoNewline -Encoding ascii",
    );
    expect(manifest.shortcuts).toEqual([["Traycer.exe", "Traycer"]]);
    expect(manifest.autoupdate.architecture["64bit"].url).toBe(
      "https://github.com/traycerai/traycer/releases/download/desktop-v$version/traycer-desktop-windows-x64.exe#/dl.7z",
    );
  });

  it("removes the host autostart on scoop uninstall only, never on scoop update", () => {
    const script = renderScoop().uninstaller.script;

    expect(script[0]).toBe("if ($cmd -eq 'uninstall') {");
    expect(script.at(-1)).toBe("}");
    expect(script.join("\n")).toContain(
      "schtasks /Delete /TN '\\Traycer\\Host' /F",
    );
  });

  it("removes the host autostart only when the CLI manifest proves Desktop owns it", () => {
    const script = renderScoop().uninstaller.script;
    const lines = script.map((line) => line.trim());
    const indexOf = (text) => lines.findIndex((line) => line.includes(text));

    const read = indexOf("Get-Content");
    const gate = indexOf("$cli.source");
    expect(lines[read]).toContain("'.traycer\\cli\\manifest.json'");
    expect(lines[gate]).toBe(
      "if (-not (($cli -is [System.Management.Automation.PSCustomObject]) -and ($cli.source -is [string]) -and ($cli.source -ceq 'desktop'))) { return }",
    );
    // Inside the uninstall-only guard, and ahead of every line that touches
    // the task, the folder or the launcher.
    expect(read).toBeGreaterThan(indexOf("if ($cmd -eq 'uninstall')"));
    expect(gate).toBeGreaterThan(read);
    for (const effect of [
      "Schedule.Service",
      "schtasks /End",
      "schtasks /Delete",
      "DeleteFolder",
      "Remove-Item",
    ]) {
      expect(indexOf(effect), effect).toBeGreaterThan(gate);
    }
    // The raw text must start with an object brace before it is parsed, so a
    // root array never reaches ConvertFrom-Json (which PowerShell 7 unwraps
    // to its one element).
    expect(lines[read].indexOf("StartsWith('{')")).toBeGreaterThan(
      lines[read].indexOf("Get-Content"),
    );
    expect(lines[read].indexOf("ConvertFrom-Json")).toBeGreaterThan(
      lines[read].indexOf("StartsWith('{')"),
    );
    // An unreadable manifest leaves $cli null, which RETURNS: unknown
    // ownership keeps the autostart.
    expect(lines[read]).toContain("catch {}");
  });

  it("checkver picks the newest stable desktop tag from the shared release list", () => {
    const { checkver } = renderScoop();
    const releases = JSON.stringify([
      { tag_name: "cli-v2.0.0" },
      { tag_name: "desktop-v1.6.0-rc.1" },
      { tag_name: "host-v1.9.0" },
      { tag_name: "desktop-v1.5.1" },
      { tag_name: "desktop-v1.5.0" },
    ]);

    expect(checkver.url).toBe(
      "https://api.github.com/repos/traycerai/traycer/releases?per_page=100",
    );
    expect(new RegExp(checkver.regex).exec(releases)?.[1]).toBe("1.5.1");
  });
});

it("refuses to render without the installer's sha256", () => {
  expect(() =>
    render(["--desktop-winget", "--desktop-scoop", "--win-x64-url", EXE_URL]),
  ).toThrow(/Missing required --winX64Sha256/);
});

const INSTALL_SCOOP_WORKFLOW =
  "workflows/publish-desktop-windows-package-managers.yml";
const SCOOP_INSTALLER_URL = "https://get.scoop.sh";

/** The steps of one parsed workflow or composite action. */
function githubSteps(file) {
  const document = parseYaml(
    readFileSync(path.join(REPO_ROOT, ".github", file), "utf8"),
  );
  return [
    ...Object.values(document?.jobs ?? {}).flatMap((job) => job.steps ?? []),
    ...(document?.runs?.steps ?? []),
  ];
}

it("reads a URL from PowerShell only in the Scoop install step", () => {
  const readers = readdirSync(path.join(REPO_ROOT, ".github"), {
    recursive: true,
  })
    .filter((file) => /\.ya?ml$/u.test(file))
    .map((file) => file.replaceAll("\\", "/"))
    .flatMap((file) =>
      githubSteps(file).flatMap((step) => {
        const code = (step.run ?? "").replace(/^\s*#.*$/gmu, "");
        return [
          ...code.matchAll(
            /\b(?:Invoke-RestMethod|Invoke-WebRequest|irm|iwr)\b/giu,
          ),
        ].map(() => `${file}: ${step.name}`);
      }),
    );

  expect(readers).toEqual([`${INSTALL_SCOOP_WORKFLOW}: Install Scoop`]);
});

const pwshAvailable =
  spawnSync("pwsh", ["-NoProfile", "-NonInteractive", "-Command", "exit 0"], {
    timeout: 30_000,
  }).status === 0;

/**
 * Runs the step's own script with the read, the installer run and the wait
 * faked. Each read takes the next answer: `ok`, `refused` (no connection) or
 * an HTTP status; the last one repeats.
 */
function runInstallScoop(answers) {
  const staging = mkdtempSync(path.join(tmpdir(), "install-scoop-"));
  stagingDirs.push(staging);
  const calls = path.join(staging, "calls");
  const githubPath = path.join(staging, "github-path");
  const script = path.join(staging, "step.ps1");
  const step = githubSteps(INSTALL_SCOOP_WORKFLOW).find(
    (candidate) => candidate.name === "Install Scoop",
  );

  writeFileSync(
    script,
    `$ErrorActionPreference = 'Stop'
# Loads HttpResponseException, which only a real web request would load.
Import-Module Microsoft.PowerShell.Utility
$answers = @(${answers.map((answer) => `'${answer}'`).join(", ")})
$calls = '${calls}'
$script:reads = 0
function Invoke-RestMethod {
  param([string]$Uri, [int]$TimeoutSec)
  Add-Content -LiteralPath $calls -Value "read $Uri"
  $answer = $answers[[Math]::Min($script:reads, $answers.Count - 1)]
  $script:reads++
  if ($answer -eq 'ok') { return 'installer text' }
  if ($answer -eq 'refused') {
    throw [Net.Http.HttpRequestException]::new('refused', [Net.Sockets.SocketException]::new())
  }
  $response = [Net.Http.HttpResponseMessage]::new([int]$answer)
  throw [Microsoft.PowerShell.Commands.HttpResponseException]::new("HTTP $answer", $response)
}
function Invoke-Expression {
  param([string]$Command)
  Add-Content -LiteralPath $calls -Value "run $Command"
}
function Start-Sleep {
  param([int]$Seconds)
  Add-Content -LiteralPath $calls -Value "wait $Seconds"
}
try {
${step.run}
} catch {
  # Printed here: PowerShell's own error view wraps and colours the message.
  [Console]::Out.WriteLine("step failed: $($_.Exception.Message)")
  exit 1
}
`,
  );
  const run = spawnSync(
    "pwsh",
    ["-NoProfile", "-NonInteractive", "-File", script],
    {
      env: {
        PATH: process.env.PATH,
        HOME: staging, // home-use HOME child manifest publishing script
        USERPROFILE: staging, // home-use USERPROFILE child manifest publishing script
        GITHUB_PATH: githubPath,
        POWERSHELL_TELEMETRY_OPTOUT: "1",
        POWERSHELL_UPDATECHECK: "Off",
      },
      encoding: "utf8",
      timeout: 60_000,
    },
  );

  return {
    status: run.status,
    output: `${run.stdout}${run.stderr}`,
    calls: readFileSync(calls, "utf8").trim().split(/\r?\n/u),
    addedToPath: existsSync(githubPath) ? readFileSync(githubPath, "utf8") : "",
  };
}

describe.runIf(pwshAvailable)("the Install Scoop step", () => {
  const READ = `read ${SCOOP_INSTALLER_URL}`;
  const RUN = "run & {installer text} -RunAsAdmin";

  it.each([
    ["a 503", "503"],
    ["a connection failure", "refused"],
  ])(
    "reads again after %s and runs the installer",
    (_name, failure) => {
      const result = runInstallScoop([failure, "ok"]);

      expect(result.status, result.output).toBe(0);
      expect(result.calls).toEqual([READ, "wait 2", READ, RUN]);
      expect(result.addedToPath).toContain("scoop\\shims");
    },
    90_000,
  );

  it("gives up on a persistent 503 after four reads and runs nothing", () => {
    const result = runInstallScoop(["503"]);

    expect(result.status).not.toBe(0);
    expect(result.calls).toEqual([
      READ,
      "wait 2",
      READ,
      "wait 5",
      READ,
      "wait 10",
      READ,
    ]);
    expect(result.output).toContain("HTTP 503 (attempt 4 of 4)");
    expect(result.addedToPath).toBe("");
  }, 90_000);

  it.each(["404", "429"])(
    "reads once on a %s",
    (status) => {
      const result = runInstallScoop([status, "ok"]);

      expect(result.status).not.toBe(0);
      expect(result.calls).toEqual([READ]);
      expect(result.output).toContain(`HTTP ${status} (attempt 1 of 4)`);
    },
    90_000,
  );
});
