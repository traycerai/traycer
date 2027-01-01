import { generateKeyPairSync } from "node:crypto";
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { build } from "vite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { iapKeyAsset, shippedIapFromEnv } from "../scripts/iap-key-asset";
import { shippedConfig } from "../scripts/shipped-config";
import { IAP_KEY_PATH } from "../src/iap-key";

const AUDIENCE = "1234567890-fixture.apps.googleusercontent.com";
const CLIENT_EMAIL = "fixture-iap@fixture-project.iam.gserviceaccount.com";

// Generated at run time: the repo's detect-private-key hook rejects a literal.
const PRIVATE_KEY_PEM = generateKeyPairSync("rsa", {
  modulusLength: 2048,
  privateKeyEncoding: { type: "pkcs8", format: "pem" },
  publicKeyEncoding: { type: "spki", format: "pem" },
}).privateKey;
const PEM_BODY = PRIVATE_KEY_PEM.split("\n")
  .filter((line) => !line.startsWith("-----") && line.length > 0)
  .join("");
const KEY_JSON = JSON.stringify({
  type: "service_account",
  client_email: CLIENT_EMAIL,
  private_key: PRIVATE_KEY_PEM,
});

const CRASH_OFF = { sentryDsn: "", sentryRelease: "", buildCommit: "" };

let workDir = "";

beforeAll(async () => {
  workDir = await mkdtemp(path.join(tmpdir(), "iap-key-build-"));
  await writeFile(
    path.join(workDir, "entry.ts"),
    [
      `import { readPackagedIapKey } from ${JSON.stringify(path.resolve(import.meta.dirname, "../src/iap-key"))};`,
      "const config = __TRAYCER_MOBILE_CONFIG__;",
      "Reflect.set(globalThis, 'iapProbe', { audience: config.iapAudience, read: readPackagedIapKey });",
    ].join("\n"),
  );
});

afterAll(async () => {
  await rm(workDir, { recursive: true, force: true });
});

async function buildFixture(
  name: string,
  environment: "staging" | "production",
  env: NodeJS.ProcessEnv,
): Promise<string> {
  const iap = shippedIapFromEnv(environment, env);
  const outDir = path.join(workDir, name);
  await mkdir(outDir);
  await build({
    configFile: false,
    root: workDir,
    logLevel: "silent",
    define: {
      __TRAYCER_MOBILE_CONFIG__: JSON.stringify(
        shippedConfig(
          environment,
          CRASH_OFF,
          iap.audience,
          env.TRAYCER_MOBILE_WEB_APP_BASE_URL,
        ),
      ),
    },
    plugins: iap.key === null ? [] : [iapKeyAsset(iap.key)],
    build: {
      outDir,
      emptyOutDir: true,
      minify: true,
      sourcemap: true,
      lib: { entry: path.join(workDir, "entry.ts"), formats: ["es"] },
    },
  });
  return outDir;
}

async function filesUnder(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { recursive: true });
  return entries.map((entry) => entry.split(path.sep).join("/"));
}

const STAGING_ENV = {
  TRAYCER_IAP_AUDIENCE: AUDIENCE,
  TRAYCER_IAP_SA_KEY: KEY_JSON,
};

describe("a shipped build's IAP key", () => {
  it("packages the key as its own file and keeps it out of every script and map", async () => {
    const outDir = await buildFixture("staging", "staging", STAGING_ENV);

    expect(await readFile(path.join(outDir, IAP_KEY_PATH), "utf8")).toBe(
      KEY_JSON,
    );
    const files = await filesUnder(outDir);
    const scripts = files.filter((file) => /\.(m?js|map)$/.test(file));
    expect(scripts).toHaveLength(2);
    let bakedAudience = false;
    for (const file of scripts) {
      const text = await readFile(path.join(outDir, file), "utf8");
      expect(text).not.toContain("PRIVATE KEY");
      expect(text).not.toContain(CLIENT_EMAIL);
      expect(text).not.toContain(PEM_BODY.slice(10, 50));
      expect(text).not.toContain(PEM_BODY.slice(-50));
      if (/\.m?js$/.test(file) && text.includes(AUDIENCE)) bakedAudience = true;
    }
    expect(bakedAudience).toBe(true);
  });

  it("packages no key and bakes no audience in production, whatever the environment holds", async () => {
    const outDir = await buildFixture("production", "production", STAGING_ENV);

    const files = await filesUnder(outDir);
    expect(files.filter((file) => file.startsWith("keys"))).toEqual([]);
    for (const file of files.filter((name) => /\.m?js$/.test(name))) {
      const text = await readFile(path.join(outDir, file), "utf8");
      expect(text).not.toContain(AUDIENCE);
      // The bundler may keep the config object or inline its value into the
      // probe's own "audience" field; either way the value is empty.
      expect(text).toMatch(/audience:\s*""/i);
    }
  });
});

describe("shippedIapFromEnv", () => {
  function failureOf(env: NodeJS.ProcessEnv): string {
    try {
      shippedIapFromEnv("staging", env);
    } catch (error) {
      return error instanceof Error ? error.message : String(error);
    }
    throw new Error("shippedIapFromEnv did not throw");
  }

  it("refuses a staging audience with no key", () => {
    expect(failureOf({ TRAYCER_IAP_AUDIENCE: AUDIENCE })).toContain(
      "TRAYCER_IAP_SA_KEY",
    );
    expect(
      failureOf({ TRAYCER_IAP_AUDIENCE: AUDIENCE, TRAYCER_IAP_SA_KEY: "  " }),
    ).toContain("TRAYCER_IAP_SA_KEY");
  });

  it("refuses a key that is not JSON or not a service account, without echoing it", () => {
    const notJson = `not json ${PEM_BODY}`;
    const notAccount = JSON.stringify({ private_key: PRIVATE_KEY_PEM });
    for (const key of [notJson, notAccount]) {
      const message = failureOf({
        TRAYCER_IAP_AUDIENCE: AUDIENCE,
        TRAYCER_IAP_SA_KEY: key,
      });
      expect(message).not.toContain(PEM_BODY.slice(10, 50));
      expect(message).not.toContain("PRIVATE KEY");
    }
  });

  it("gives no key for staging without an audience", () => {
    expect(
      shippedIapFromEnv("staging", { TRAYCER_IAP_SA_KEY: KEY_JSON }),
    ).toEqual({ audience: "", key: null });
  });
});
