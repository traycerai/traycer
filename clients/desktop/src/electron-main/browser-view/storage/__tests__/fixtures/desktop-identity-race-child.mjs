// One real process of the desktop identity race. It runs the production
// `attestDesktopIdentity` / `attestHybridDesktopIdentity` from source, with
// Electron and the logger replaced at the module boundary and `link` wrapped
// so the parent decides when each process reaches and leaves exclusive
// publication. The parent and this process talk only through files in
// TRAYCER_RACE_CONTROL_DIR: `arrived-<role>` says this process is about to
// link, `release-<role>` lets it, `linked-<role>` records how the link ended,
// and `events-<role>.log` lists, in order, the link outcome, each userData
// directory sync and the proof.
import { plugin } from "bun";
import { appendFileSync, existsSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";

const userData = process.env.TRAYCER_RACE_USER_DATA;
const control = process.env.TRAYCER_RACE_CONTROL_DIR;
const role = process.env.TRAYCER_RACE_ROLE;
const mode = process.env.TRAYCER_RACE_MODE;
const modulePath = process.env.TRAYCER_RACE_MODULE;
const hostId = process.env.TRAYCER_RACE_HOST_ID;
const nonce = process.env.TRAYCER_RACE_NONCE;
// Which exclusive publication the parent controls: the hybrid "sidecar", or
// the "classical" identity record. The other link runs unhindered.
const hold = process.env.TRAYCER_RACE_HOLD;
if (hold !== "sidecar" && hold !== "classical")
  throw new Error("race child: missing hold");
// The parent decides how long a control wait may last, so a slow peer can
// never make this process give up before the parent does.
const controlTimeoutMs = Number(process.env.TRAYCER_RACE_CONTROL_TIMEOUT_MS);
if (!Number.isFinite(controlTimeoutMs) || controlTimeoutMs <= 0)
  throw new Error("race child: missing control timeout");
if (!userData || !modulePath || !hostId || !nonce)
  throw new Error("race child: missing environment");

plugin({
  name: "desktop-identity-race",
  setup(build) {
    build.module("electron", () => ({
      exports: {
        app: { getPath: () => userData },
        safeStorage: {
          isEncryptionAvailable: () => true,
          setUsePlainTextEncryption: () => undefined,
          getSelectedStorageBackend: () => "gnome_libsecret",
          encryptString: (value) => Buffer.from(value, "utf8"),
          decryptString: (blob) => blob.toString("utf8"),
        },
      },
      loader: "object",
    }));
    build.onLoad({ filter: /app\/logger\.ts$/ }, () => ({
      contents:
        "const noop = () => undefined;" +
        "export const log = { info: noop, warn: noop, debug: noop, error: noop };" +
        "export const describeLogError = (error) => String(error);",
      loader: "js",
    }));
  },
});

async function until(condition) {
  const deadline = Date.now() + controlTimeoutMs;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error("race child: control timeout");
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

const note = (line) => {
  if (role) appendFileSync(join(control, `events-${role}.log`), `${line}\n`);
};

if (role) {
  const fsPromises = createRequire(import.meta.url)("node:fs/promises");
  const realLink = fsPromises.link;
  const realOpen = fsPromises.open;
  fsPromises.link = async (existing, target) => {
    const isClassical = String(target).endsWith(
      "browser-desktop-identity.json",
    );
    if (isClassical !== (hold === "classical"))
      return realLink(existing, target);
    writeFileSync(join(control, `arrived-${role}`), "1");
    await until(() => existsSync(join(control, `release-${role}`)));
    try {
      await realLink(existing, target);
      writeFileSync(join(control, `linked-${role}`), "ok");
      note("link-ok");
    } catch (error) {
      writeFileSync(join(control, `linked-${role}`), String(error.code));
      note(`link-${error.code}`);
      throw error;
    }
  };
  fsPromises.open = async (...args) => {
    const handle = await realOpen(...args);
    if (String(args[0]) !== userData) return handle;
    return new Proxy(handle, {
      get(target, property) {
        if (property === "sync") {
          return async () => {
            note("dir-sync-start");
            await target.sync();
            note("dir-sync-end");
          };
        }
        const value = Reflect.get(target, property, target);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
  };
}

const identity = await import(modulePath);
const attestation =
  mode === "classical"
    ? await identity.attestDesktopIdentity({ hostId, nonce })
    : await identity.attestHybridDesktopIdentity({ hostId, nonce });
note("proof");
process.stdout.write(
  `${JSON.stringify({
    attestation,
    sidecarPath:
      mode === "hybrid" && attestation !== null
        ? identity.browserDesktopHybridIdentityFilePath(attestation.publicKey)
        : null,
  })}\n`,
);
