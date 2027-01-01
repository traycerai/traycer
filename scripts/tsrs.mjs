// Runs tsrs with this script's arguments: `node scripts/tsrs.mjs -p ...`.
//
// Use tsgo only on platforms where tsrs ships no binary. A missing binary
// on a supported platform means the install is broken. Falling back there
// would silently increase memory use.
import childProcess from "node:child_process";
import fs from "node:fs";
import module from "node:module";
import path from "node:path";
import url from "node:url";

const require = module.createRequire(import.meta.url);

async function resolveTsrs() {
  const root = path.dirname(require.resolve("tsrs/package.json"));
  const load = (file) =>
    import(url.pathToFileURL(path.join(root, "lib", file)).href);
  const { getPlatformPackageName } = await load("platform.js");
  const pkg = JSON.parse(
    fs.readFileSync(path.join(root, "package.json"), "utf8"),
  );
  const supported = Object.keys(pkg.optionalDependencies ?? {});
  if (
    process.env.TSRS_BINARY === undefined &&
    !supported.includes(getPlatformPackageName({ fs, childProcess }))
  ) {
    return undefined;
  }
  const { default: getExePath } = await load("getExePath.js");
  return getExePath({ fs, module, path, url });
}

function tsgoCommand() {
  const root = path.dirname(
    require.resolve("@typescript/native-preview/package.json"),
  );
  return [process.execPath, [path.join(root, "bin", "tsgo")]];
}

const tsrs = await resolveTsrs();
const [command, prefix] = tsrs === undefined ? tsgoCommand() : [tsrs, []];
const result = childProcess.spawnSync(
  command,
  [...prefix, ...process.argv.slice(2)],
  {
    stdio: "inherit",
  },
);
if (result.error !== undefined) {
  console.error(`tsrs.mjs: cannot run ${command}: ${result.error.message}`);
  process.exit(1);
}
if (result.signal !== null) {
  process.kill(process.pid, result.signal);
}
process.exit(result.status ?? 1);
