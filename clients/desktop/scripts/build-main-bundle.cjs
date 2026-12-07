#!/usr/bin/env bun
/* eslint-disable @typescript-eslint/no-require-imports */
"use strict";

/**
 * Builds the Electron main process and preload bridge into self-contained
 * CommonJS bundles via esbuild. Inlines every dependency (electron-log,
 * electron-updater, the @traycer-clients/shared barrel, etc.) so the
 * packaged Traycer.app does not need to ship `node_modules/` inside the
 * asar - the only external is `electron` itself, which is provided by
 * the Electron runtime.
 *
 * Replaces the prior `tsc + tsc-alias + write-main-entry.cjs` chain.
 * Dev (`bun run dev`) now uses these same bundles - main-process changes
 * require an Electron restart, and preload changes have always required
 * one - so the prior tsx-based shim path is no longer needed.
 *
 * The bundles, their esbuild options and the output check are in
 * `main-bundle-config.cjs`.
 */

const { existsSync, mkdirSync, rmSync } = require("node:fs");
const path = require("node:path");
const { sentryEsbuildPlugin } = require("@sentry/esbuild-plugin");
const {
  generate: generateAnnotationOverlay,
} = require("./bundle-annotation-overlay.cjs");
const {
  buildDesktopBundle,
  desktopBundles,
  writeMainEntry,
} = require("./main-bundle-config.cjs");

const workspaceRoot = path.resolve(__dirname, "..");
const distDir = path.resolve(workspaceRoot, "dist");

for (const { entry } of desktopBundles) {
  if (!existsSync(path.resolve(workspaceRoot, entry))) {
    throw new Error(`Bundle entry not found: ${entry}`);
  }
}
// Reset the bundle outputs so a stale file from a previous tsc-based build
// can't shadow the new bundle.
const outDirs = new Set(
  desktopBundles.map(({ output }) =>
    path.dirname(path.resolve(distDir, output)),
  ),
);
for (const dir of outDirs) {
  rmSync(dir, { recursive: true, force: true });
}
for (const dir of outDirs) {
  mkdirSync(dir, { recursive: true });
}

async function build() {
  generateAnnotationOverlay();
  const sentryPlugins = (() => {
    if (!process.env.SENTRY_AUTH_TOKEN) return [];
    const missing = ["SENTRY_ORG", "SENTRY_PROJECT"].filter(
      (key) => !process.env[key],
    );
    if (missing.length > 0) {
      throw new Error(
        `SENTRY_AUTH_TOKEN is set but the following required variables are missing: ${missing.join(", ")}`,
      );
    }
    return [
      sentryEsbuildPlugin({
        authToken: process.env.SENTRY_AUTH_TOKEN,
        org: process.env.SENTRY_ORG,
        project: process.env.SENTRY_PROJECT,
      }),
    ];
  })();

  for (const { label, entry, output } of desktopBundles) {
    const outfile = path.resolve(distDir, output);
    const start = Date.now();
    await buildDesktopBundle({
      entry: path.resolve(workspaceRoot, entry),
      outfile,
      plugins: label === "electron-main" ? sentryPlugins : [],
    });
    const ms = Date.now() - start;
    console.log(
      `[desktop] bundled ${label} → ${path.relative(workspaceRoot, outfile)} (${ms}ms)`,
    );
  }
  writeMainEntry(distDir);
}

build().catch((err) => {
  console.error(err);
  process.exit(1);
});
