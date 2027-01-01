import { stat } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import type { HostInstallRecord } from "../manifest/host-install";
import { isNoFileError } from "@traycer-clients/shared/host-version/file-sha256";

type Target = Pick<HostInstallRecord, "platform" | "arch">;

async function present(
  path: string,
  kind: "file" | "directory",
): Promise<boolean> {
  try {
    const entry = await stat(path);
    return kind === "directory" ? entry.isDirectory() : entry.isFile();
  } catch (error) {
    if (isNoFileError(error)) return false;
    // A transient sharing or permission error isn't evidence of lost files.
    throw error;
  }
}

export interface RuntimeFiles {
  readonly root: string;
  readonly names: readonly string[];
}

// Windows archives are flat and tarballs can have a wrapper directory.
// Snapshot the requirements once, so losing a layout marker during a service
// stop or a Windows rename retry cannot silently relax the next check.
export async function requiredRuntimeFiles(
  executable: string,
  { platform, arch }: Target,
): Promise<RuntimeFiles> {
  const root = dirname(executable);
  const sqlite = "node_modules/@appthreat/sqlite3";
  const bridge = "traycer-cxx.dylib";
  const [main, automation, mainNotice, packageDir, loaderDir, bridgeNotice] =
    await Promise.all([
      present(join(root, "host-main.cjs"), "file"),
      present(join(root, "host-automation.cjs"), "file"),
      present(join(root, "host-main.cjs.LEGAL.txt"), "file"),
      present(join(root, sqlite), "directory"),
      present(join(root, "node_modules/node-gyp-build"), "directory"),
      platform === "darwin" &&
        present(join(root, bridge + ".LEGAL.txt"), "file"),
    ]);
  // The original executable embedded the entry point. The next layout
  // split it out but still used better-sqlite3. Automation shipped after
  // the switch to @appthreat, so it survives a missing node_modules tree.
  const names = [basename(executable)];
  const needsSqlite = automation || packageDir || loaderDir || bridgeNotice;
  if (main || mainNotice || needsSqlite)
    names.push("host-main.cjs", "node_modules");
  if (needsSqlite) {
    names.push(
      `${sqlite}/package.json`,
      `${sqlite}/lib/sqlite3.js`,
      `${sqlite}/lib/sqlite3-binding.js`,
      "node_modules/node-gyp-build/package.json",
      "node_modules/node-gyp-build/index.js",
      "node_modules/node-gyp-build/node-gyp-build.js",
      `${sqlite}/prebuilds/${platform}-${arch}/@appthreat+sqlite3${platform === "linux" ? ".glibc" : ""}.node`,
    );
  }
  if (bridgeNotice) names.push(bridge);
  return { root, names };
}

// Don't load native code or hash the tree at login.
export async function missingRuntimeFile({
  root,
  names,
}: RuntimeFiles): Promise<string | null> {
  const found = await Promise.all(
    names.map((name) =>
      present(join(root, name), name === "node_modules" ? "directory" : "file"),
    ),
  );
  return names.find((_, i) => !found[i]) ?? null;
}
