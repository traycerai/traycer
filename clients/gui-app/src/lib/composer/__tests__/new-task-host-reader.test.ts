/// <reference types="node" />

import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { readComposerHostIdSnapshot } from "@/lib/composer/composer-host-snapshot";
import { installNewTaskHostReader } from "@/lib/composer/new-task-host-reader";

const APP = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../../traycer-app.tsx",
);

it("reads the installed order for a draft about to be made", () => {
  expect(readComposerHostIdSnapshot(null)).toBeNull();
  installNewTaskHostReader(() => ({
    hostId: "awake-sandbox",
    tier: "sandbox",
  }));
  expect(readComposerHostIdSnapshot(null)).toBe("awake-sandbox");
});

// Without the call a new draft falls back to the serving computer, silently.
it("is installed as the app loads", () => {
  expect(readFileSync(APP, "utf8")).toContain(
    "\ninstallNewTaskHostReader(readNewTaskHost);\n",
  );
});
