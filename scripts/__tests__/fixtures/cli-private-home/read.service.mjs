import "../../../../clients/traycer-cli/src/commands/__tests__/read-commands-service-manager.test";
import { readFileSync, renameSync } from "node:fs";
import { homedir } from "node:os"; // home-use homedir read service fixture home
import { join } from "node:path";
import { afterEach, expect, inject } from "vitest";
import { cliCredentialsPath } from "../../../../clients/traycer-cli/src/store/paths";

afterEach(() => {
  const { shared } = inject("roots");
  const worker = join(shared, "worker");
  expect(readFileSync(worker, "utf8")).toBe(String(process.pid));
  const home = homedir(); // home-use homedir read service fixture home
  const credentials = join(home, ".traycer", "cli", "credentials");
  expect(cliCredentialsPath("production")).toBe(credentials);
  expect(readFileSync(credentials, "utf8")).toBe("{}");
  renameSync(worker, join(shared, "checked"));
});
