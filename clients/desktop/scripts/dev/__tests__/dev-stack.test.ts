import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);
const devStack = require("../dev-stack.cjs") as {
  readRendererPort: (env: NodeJS.ProcessEnv) => number;
  buildChildEnv: (env: NodeJS.ProcessEnv) => NodeJS.ProcessEnv;
};

describe("readRendererPort", () => {
  it("defaults to 5173 when PORT is unset", () => {
    expect(devStack.readRendererPort({})).toBe(5173);
  });

  it("reads an explicit PORT", () => {
    expect(devStack.readRendererPort({ PORT: "21005" })).toBe(21005);
  });

  it.each(["0", "65536", "not-a-number", "1.5"])(
    "rejects the out-of-range or non-integer PORT %j",
    (port) => {
      expect(() => devStack.readRendererPort({ PORT: port })).toThrow(/PORT/);
    },
  );
});

describe("buildChildEnv", () => {
  it("forwards DEV_DESKTOP_SLOT to the renderer as VITE_DEV_DESKTOP_SLOT", () => {
    const childEnv = devStack.buildChildEnv({
      DEV_DESKTOP_SLOT: "my-worktree",
    });
    expect(childEnv.VITE_DEV_DESKTOP_SLOT).toBe("my-worktree");
  });

  it("does not forward the worktree label to the renderer chrome", () => {
    const childEnv = devStack.buildChildEnv({
      DEV_DESKTOP_SLOT: "traycer-spry-panda-a2acaa5e",
    });

    expect(childEnv.VITE_DEV_DESKTOP_WORKTREE_LABEL).toBeUndefined();
  });

  it("forwards the loopback Cloud UI override to the renderer", () => {
    const childEnv = devStack.buildChildEnv({
      TRAYCER_DEV_CLOUD_UI_BASE_URL: "http://localhost:21003",
    });

    expect(childEnv.VITE_DEV_CLOUD_UI_BASE_URL).toBe("http://localhost:21003");
  });

  it("clears an inherited Cloud UI Vite override when the dev override is unset", () => {
    const childEnv = devStack.buildChildEnv({
      VITE_DEV_CLOUD_UI_BASE_URL: "http://localhost:21003",
    });

    expect(childEnv.VITE_DEV_CLOUD_UI_BASE_URL).toBeUndefined();
  });

  // The renderer derives its deep-link scheme from VITE_DEV_DESKTOP_SLOT while
  // the main process reads DEV_DESKTOP_SLOT. A stale VITE_ value inherited from
  // the parent shell would desynchronize them, so a no-slot run must clear it.
  it("clears an inherited VITE_DEV_DESKTOP_SLOT when DEV_DESKTOP_SLOT is unset", () => {
    const childEnv = devStack.buildChildEnv({
      VITE_DEV_DESKTOP_SLOT: "stale-slot",
    });
    expect(childEnv.VITE_DEV_DESKTOP_SLOT).toBeUndefined();
  });

  it("clears inherited VITE display identity from the renderer", () => {
    const childEnv = devStack.buildChildEnv({
      DEV_DESKTOP_SLOT: "active-slot",
      VITE_DEV_DESKTOP_WORKTREE_LABEL: "stale-slot",
      VITE_DEV_DESKTOP_DISPLAY_NAME: "Traycer Dev — stale-slot",
    });

    expect(childEnv.VITE_DEV_DESKTOP_WORKTREE_LABEL).toBeUndefined();
    expect(childEnv.VITE_DEV_DESKTOP_DISPLAY_NAME).toBeUndefined();
  });

  it("overwrites an inherited VITE_DEV_DESKTOP_SLOT with the active slot", () => {
    const childEnv = devStack.buildChildEnv({
      DEV_DESKTOP_SLOT: "active-slot",
      VITE_DEV_DESKTOP_SLOT: "stale-slot",
    });
    expect(childEnv.VITE_DEV_DESKTOP_SLOT).toBe("active-slot");
  });

  it("marks the dev stack and derives the renderer URL from PORT", () => {
    const childEnv = devStack.buildChildEnv({ PORT: "21005" });
    expect(childEnv.TRAYCER_DESKTOP_DEV).toBe("1");
    expect(childEnv.PORT).toBe("21005");
    expect(childEnv.TRAYCER_DESKTOP_DEV_URL).toBe("http://localhost:21005");
  });

  it("overrides an inherited production NODE_ENV", () => {
    const childEnv = devStack.buildChildEnv({ NODE_ENV: "production" });

    expect(childEnv.NODE_ENV).toBe("development");
  });

  it("keeps an explicit TRAYCER_DESKTOP_DEV_URL", () => {
    const childEnv = devStack.buildChildEnv({
      TRAYCER_DESKTOP_DEV_URL: "http://127.0.0.1:39584",
    });
    expect(childEnv.TRAYCER_DESKTOP_DEV_URL).toBe("http://127.0.0.1:39584");
  });
});

// The start runs for real, from a copy in a checkout of its own, with a `bun`
// that only says where the dev server was told to keep compiled modules.
describe.skipIf(process.platform === "win32")(
  "the compiled modules a dev start keeps",
  () => {
    let root: string;
    let script: string;
    let kept: string;

    beforeEach(() => {
      root = mkdtempSync(join(tmpdir(), "dev-stack-"));
      const checkout = join(root, "checkout");
      script = join(checkout, "scripts", "dev", "dev-stack.cjs");
      kept = join(checkout, "node_modules", ".cache", "react-compiler");
      mkdirSync(join(checkout, "scripts", "dev"), { recursive: true });
      copyFileSync(require.resolve("../dev-stack.cjs"), script);
      mkdirSync(join(root, "bin"));
      writeFileSync(
        join(root, "bin", "bun"),
        '#!/bin/sh\necho "kept in: ${TRAYCER_REACT_COMPILER_CACHE_DIR-nowhere}"\n',
        { mode: 0o755 },
      );
    });

    afterEach(() => {
      rmSync(root, { recursive: true, force: true });
    });

    function start(env: Record<string, string>) {
      return spawnSync(process.execPath, [script], {
        encoding: "utf8",
        env: { PATH: `${join(root, "bin")}:/usr/bin:/bin`, ...env },
      });
    }

    // A kept module last used this many hours ago.
    function keep(folder: string, name: string, hoursAgo: number): void {
      mkdirSync(folder, { recursive: true });
      const file = join(folder, name);
      writeFileSync(file, "{}");
      const usedAt = new Date(Date.now() - hoursAgo * 60 * 60 * 1_000);
      utimesSync(file, usedAt, usedAt);
    }

    it("are in a folder of the checkout, which a start clears of those unused for 7 days", () => {
      keep(kept, "used.json", 7 * 24 - 1);
      keep(kept, "unused.json", 7 * 24 + 1);

      const run = start({});

      expect(run.stdout).toBe(`kept in: ${kept}\n`);
      expect(readdirSync(kept)).toEqual(["used.json"]);
    });

    it.each([
      ["another folder", "named"],
      ["nothing, which turns keeping them off", ""],
    ])(
      "are kept in %s when one is exported, and the checkout's is left alone",
      (_label, name) => {
        const named = name === "" ? "" : join(root, name);
        const env = { TRAYCER_REACT_COMPILER_CACHE_DIR: named };

        expect(start(env).stdout).toBe(`kept in: ${named}\n`);
        // Not even made.
        expect(existsSync(kept)).toBe(false);

        const old = [kept, ...(named === "" ? [] : [named])];
        for (const folder of old) keep(folder, "unused.json", 30 * 24);
        start(env);
        // Nor cleared, and the named one is used as it is.
        for (const folder of old) {
          expect(readdirSync(folder)).toEqual(["unused.json"]);
        }
      },
    );

    it.each([
      [
        "a file is in its way",
        () => {
          const cache = join(kept, "..");
          mkdirSync(join(cache, ".."), { recursive: true });
          writeFileSync(cache, "");
        },
      ],
      [
        "something old in it cannot be removed",
        () => {
          const folder = join(kept, "a-folder");
          mkdirSync(folder, { recursive: true });
          const longAgo = new Date(0);
          utimesSync(folder, longAgo, longAgo);
        },
      ],
    ])(
      "are not kept, with a warning, when %s, and the start goes on",
      (_label, spoil) => {
        spoil();

        const run = start({});

        expect(run.stderr).toContain(`compiling every module, ${kept} cannot`);
        expect(run.stdout).toBe("kept in: \n");
        expect(run.status).toBe(0);
      },
    );
  },
);
