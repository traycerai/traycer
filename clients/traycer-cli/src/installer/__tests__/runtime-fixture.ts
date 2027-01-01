import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { HostInstallRecord } from "../../manifest/host-install";

type Target = Pick<HostInstallRecord, "platform" | "arch">;

export function sqliteBindingPath({ platform, arch }: Target): string {
  const name =
    platform === "linux"
      ? "@appthreat+sqlite3.glibc.node"
      : "@appthreat+sqlite3.node";
  return `node_modules/@appthreat/sqlite3/prebuilds/${platform}-${arch}/${name}`;
}

export function writeRuntimeFixture(dir: string, target: Target): string {
  writeRuntimeDependencies(dir, target);
  const program = join(
    dir,
    target.platform === "win32" ? "traycer-host.exe" : "traycer-host",
  );
  writeFileSync(program, "binary");
  writeFileSync(
    join(dir, "package.json"),
    JSON.stringify({ name: "@traycer/host-runtime" }),
  );
  writeFileSync(
    join(dir, "version.json"),
    JSON.stringify({ runtimeVersion: "1.0.0" }),
  );
  return program;
}

// Leave the program bytes and version sidecars to the archive fixture.
export function writeRuntimeDependencies(dir: string, target: Target): void {
  const files: Record<string, string> = {
    "host-main.cjs": "",
    "host-automation.cjs": "",
    "node_modules/@appthreat/sqlite3/package.json": JSON.stringify({
      name: "@appthreat/sqlite3",
      version: "9.1.0",
      main: "lib/sqlite3.js",
    }),
    "node_modules/@appthreat/sqlite3/lib/sqlite3.js": "",
    "node_modules/@appthreat/sqlite3/lib/pool.js": "",
    "node_modules/@appthreat/sqlite3/lib/promises.js": "",
    "node_modules/@appthreat/sqlite3/lib/migrate.js": "",
    "node_modules/@appthreat/sqlite3/lib/trace.js": "",
    "node_modules/@appthreat/sqlite3/lib/sqlite3-binding.js": "",
    [sqliteBindingPath(target)]: "native",
    "node_modules/node-gyp-build/package.json": JSON.stringify({
      name: "node-gyp-build",
      main: "index.js",
    }),
    "node_modules/node-gyp-build/index.js": "",
    "node_modules/node-gyp-build/node-gyp-build.js": "",
  };
  for (const [name, content] of Object.entries(files)) {
    const path = join(dir, name);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, content);
  }
}
