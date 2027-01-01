import { checkScratchBase } from "../check-scratch-base";
import { usePrivateHome } from "../vitest-private-home";
import {
  mkdirSync,
  readdirSync,
  existsSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, posix, win32 } from "node:path";
import { expect, it, vi } from "vitest";
import { createVitest, type Vitest } from "vitest/node";
import { ownedTransformTemp, vitestRunTemp } from "../vitest-run-temp";

// A nested Vitest instance stores its API token in the user data directory.
const launcherHome = usePrivateHome();

const platformOverride = vi.hoisted<{ value: NodeJS.Platform | undefined }>(
  () => ({ value: undefined }),
);

vi.mock("node:process", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:process")>();
  return {
    ...actual,
    default: {
      get platform() {
        return platformOverride.value ?? actual.default.platform;
      },
      once: actual.default.once.bind(actual.default),
      off: actual.default.off.bind(actual.default),
    },
  };
});

function workerTemp(vitest: Vitest): string {
  const path = vitest.projects[0]?.config.env.TMPDIR;
  if (path === undefined) throw new Error("missing worker temp directory");
  return path;
}

function closeCallbackCount(vitest: Vitest): number {
  const callbacks: unknown = Reflect.get(vitest, "_onClose");
  if (!Array.isArray(callbacks)) throw new Error("missing Vitest close hooks");
  return callbacks.length;
}

it("recognizes direct Windows transform roots with equivalent drive and UNC paths", () => {
  const id = "abcdefghijklmnopqrstu";
  expect(ownedTransformTemp(`C:/Temp/${id}`, "c:\\Temp", win32)).toBe(
    `C:\\Temp\\${id}`,
  );
  expect(
    ownedTransformTemp(
      `//FILES/SHARE/CACHE/${id}`,
      "\\\\files\\share\\cache",
      win32,
    ),
  ).toBe(`\\\\FILES\\SHARE\\CACHE\\${id}`);
});

it("rejects transform roots outside the platform temp directory or with a different shape", () => {
  const id = "abcdefghijklmnopqrstu";
  for (const candidate of [
    `D:/Temp/${id}`,
    `C:/TempExtra/${id}`,
    `C:/Temp/nested/${id}`,
    `C:/Temp/${id}.other`,
    "C:/Temp",
    undefined,
  ]) {
    expect(ownedTransformTemp(candidate, "c:/Temp", win32)).toBeUndefined();
  }
  expect(
    ownedTransformTemp(
      `//FILES/OTHER/CACHE/${id}`,
      "\\\\files\\share\\cache",
      win32,
    ),
  ).toBeUndefined();
  expect(ownedTransformTemp(`/Temp/${id}`, "/temp", posix)).toBeUndefined();
});

it("wins over mixed-case inherited Windows temp variables at worker spawn", async () => {
  const parentTemp = tmpdir();
  const root = mkdtempSync(join(parentTemp, "vt-env-"));
  let vitest: Vitest | undefined;
  try {
    platformOverride.value = "win32";
    vitest = await createVitest(
      {
        root,
        config: false,
        watch: false,
        reporters: [],
        fsModuleCachePath: join(root, "fs-cache"),
      },
      { plugins: [vitestRunTemp()], cacheDir: join(root, "vite-cache") },
    );
    const directory = workerTemp(vitest);
    // Record what Vitest 5.0.4 passes to its spawner after it merges and
    // uppercases the keys. All inherited values here are synthetic.
    const recorded: Record<string, string | undefined> = {
      TeMp: join(root, "inherited-temp"),
      Tmp: join(root, "inherited-tmp"),
      tMpDiR: join(root, "inherited-tmpdir"),
      ...vitest.projects[0]?.config.env,
    };
    for (const name in recorded) recorded[name.toUpperCase()] = recorded[name];
    expect([recorded.TEMP, recorded.TMP, recorded.TMPDIR]).toEqual([
      directory,
      directory,
      directory,
    ]);
    expect(dirname(directory)).toBe(parentTemp);
    expect(tmpdir()).toBe(parentTemp);
  } finally {
    platformOverride.value = undefined;
    await vitest?.close();
    rmSync(root, { recursive: true, force: true });
  }
});

it("reclaims watch-run scratch on restarts without adding close hooks", async () => {
  const root = mkdtempSync(join(tmpdir(), "vt-watch-"));
  let vitest: Vitest | undefined;
  try {
    const config = join(root, "vitest.config.ts");
    const plugin = join(import.meta.dirname, "../vitest-run-temp.ts");
    writeFileSync(
      config,
      `import { vitestRunTemp } from ${JSON.stringify(plugin)};\n` +
        "export default { plugins: [vitestRunTemp()] };\n",
    );
    vitest = await createVitest(
      {
        root,
        config,
        watch: true,
        reporters: [],
        fsModuleCachePath: join(root, "fs-cache"),
      },
      { cacheDir: join(root, "vite-cache") },
    );
    const originalCount = closeCallbackCount(vitest);
    const callbackCounts: number[] = [];
    for (let restart = 0; restart < 3; restart++) {
      const directory = workerTemp(vitest);
      writeFileSync(join(directory, "litter"), "");
      await vitest.vite.restart();
      expect(workerTemp(vitest)).not.toBe(directory);
      expect(existsSync(directory)).toBe(false);
      callbackCounts.push(closeCallbackCount(vitest));
    }
    const finalDirectory = workerTemp(vitest);
    await vitest.close();
    expect(existsSync(finalDirectory)).toBe(false);
    expect(callbackCounts).toEqual(Array(3).fill(originalCount));
  } finally {
    await vitest?.close();
    rmSync(root, { recursive: true, force: true });
  }
});

it("refuses a temp base under the launch data tree before allocation", async () => {
  const base = join(launcherHome, ".traycer", "scratch");
  mkdirSync(base, { recursive: true });
  const create = createVitest(
    {
      root: base,
      config: false,
      watch: false,
      reporters: [],
      fsModuleCachePath: join(tmpdir(), "test-cache"),
    },
    {
      plugins: [vitestRunTemp(base)],
      cacheDir: join(tmpdir(), "test-vite-cache"),
    },
  );
  await expect(
    create.then(async (runner) => {
      await runner.close();
    }),
  ).rejects.toThrow("Unsafe Vitest scratch directory");
  expect(readdirSync(base)).toEqual([]);
});

it("rejects scratch in a relocated data directory", () => {
  const bootstrap = join(launcherHome, ".traycer-bootstrap");
  const root = mkdtempSync(join(launcherHome, "selected-"));
  mkdirSync(bootstrap);
  try {
    writeFileSync(join(bootstrap, "location.json"), JSON.stringify({ root }));
    expect(() => checkScratchBase(root)).toThrow(
      "Unsafe Vitest scratch directory",
    );
    expect(() => checkScratchBase(tmpdir())).not.toThrow();
  } finally {
    rmSync(bootstrap, { recursive: true });
  }
});
