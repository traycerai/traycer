import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { it, expect } from "vitest";
import { parse } from "yaml";

const root = resolve(import.meta.dirname, "../..");
const workflow = parse(
  readFileSync(
    join(root, ".github/workflows/publish-desktop-cask.yml"),
    "utf8",
  ),
);
const render = workflow.jobs["render-and-pr"].steps.find(
  (step) => step.name === "Render cask",
);

function publish(staging, target, linux = true) {
  const base =
    "https://github.com/traycerai/traycer/releases/download/desktop-v2.0.0/";
  return spawnSync(
    process.execPath,
    [
      join(root, "scripts/native-packaging/publish-cli-package-managers.cjs"),
      "--desktop-cask",
      "--version",
      "2.0.0",
      "--staging",
      staging,
      "--target-homebrew-version",
      target,
      "--mac-arm-url",
      base + "traycer-desktop-macos-arm64.dmg",
      "--mac-arm-sha256",
      "a".repeat(64),
      "--mac-x64-url",
      base + "traycer-desktop-macos-x64.dmg",
      "--mac-x64-sha256",
      "b".repeat(64),
      ...(linux
        ? [
            "--linux-x64-appimage-url",
            base + "traycer-desktop-linux-x86_64.AppImage",
            "--linux-x64-appimage-sha256",
            "c".repeat(64),
          ]
        : []),
    ],
    { encoding: "utf8" },
  );
}

it("renders Homebrew's app_image artifact for both desktop casks at the workflow target", ({
  onTestFinished,
}) => {
  const staging = mkdtempSync(join(tmpdir(), "desktop-cask-"));
  onTestFinished(() => rmSync(staging, { recursive: true, force: true }));
  const result = publish(staging, render.env.TARGET_HOMEBREW_VERSION);
  expect(result.status, result.stderr).toBe(0);
  for (const token of ["traycer-desktop", "traycer-desktop@2.0.0"]) {
    const cask = readFileSync(
      join(staging, "homebrew/Casks", token + ".rb"),
      "utf8",
    );
    expect(cask).toContain(
      '    app_image "traycer-desktop-linux-x86_64.AppImage"',
    );
    expect(cask).toContain("Linux AppImage casks require Homebrew >= 5.1.12.");
  }
});

it("requires 5.1.12 only when publishing an AppImage", ({ onTestFinished }) => {
  const staging = mkdtempSync(join(tmpdir(), "desktop-cask-"));
  onTestFinished(() => rmSync(staging, { recursive: true, force: true }));
  const rejected = publish(staging, "5.1.11");
  expect(rejected.status).toBe(1);
  expect(rejected.stderr).toContain("require Homebrew >= 5.1.12");
  expect(publish(staging, "5.1.11", false).status).toBe(0);
  expect(publish(staging, "5.1.12").status).toBe(0);
});
