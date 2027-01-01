import { hostPlatformKeyFor } from "@traycer-clients/shared/release-verify/platform-key";
import { readFile, stat } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import type { HostInstallRecord } from "../manifest/host-install";
import { isNoFileError } from "@traycer-clients/shared/host-version/file-sha256";

type Target = Pick<
  HostInstallRecord,
  "platform" | "arch" | "version" | "runtimeVersion"
>;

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

const sqlite = "node_modules/@appthreat/sqlite3";

async function knownLayout(root: string, record: Target): Promise<boolean> {
  if (!(await present(join(root, "host-automation.cjs"), "file"))) return false;
  try {
    const pkg: unknown = JSON.parse(
      await readFile(join(root, sqlite, "package.json"), "utf8"),
    );
    return (
      typeof pkg === "object" &&
      pkg !== null &&
      "name" in pkg &&
      pkg.name === "@appthreat/sqlite3" &&
      "version" in pkg &&
      pkg.version === "9.1.0"
    );
  } catch (error) {
    if (error instanceof SyntaxError) return false;
    if (!isNoFileError(error)) throw error;
    // A missing package (even the entire modules tree) has no metadata.
    // Only infer it for host releases known to ship this layout.
    return /^(?:1\.5\.[1-5]|2\.0\.[0-2])(?:-|$)/.test(
      record.runtimeVersion ?? record.version,
    );
  }
}

// Snapshot before stopping the service. Losing a marker during the swap
// must not relax the checks on the next rename attempt.
export async function requiredRuntimeFiles(
  executable: string,
  record: Target,
): Promise<RuntimeFiles> {
  const root = dirname(executable);
  const program = basename(executable);
  const { platform, arch } = record;
  const target = hostPlatformKeyFor(platform, arch);
  if (!target || !(await knownLayout(root, record)))
    return { root, names: [program] };
  const names = [
    program,
    "host-main.cjs",
    "node_modules",
    `${sqlite}/package.json`,
    `${sqlite}/lib/sqlite3.js`,
    `${sqlite}/lib/sqlite3-binding.js`,
    `${sqlite}/lib/pool.js`,
    `${sqlite}/lib/promises.js`,
    `${sqlite}/lib/migrate.js`,
    `${sqlite}/lib/trace.js`,
    "node_modules/node-gyp-build/package.json",
    "node_modules/node-gyp-build/index.js",
    "node_modules/node-gyp-build/node-gyp-build.js",
    `${sqlite}/prebuilds/${target}/@appthreat+sqlite3${platform === "linux" ? ".glibc" : ""}.node`,
  ];
  if (
    platform === "darwin" &&
    (await present(join(root, "traycer-cxx.dylib.LEGAL.txt"), "file"))
  )
    names.push("traycer-cxx.dylib");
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
