import { beforeEach, describe, expect, it, vi } from "vitest";
import { startsOutsideSandboxService } from "../sandbox-service-cgroup";

await vi.hoisted(async () => {
  vi.resetModules();
  const { usePrivateHome } =
    await import("@traycer-clients/shared/test-fixtures/private-home");
  usePrivateHome();
});

const CONFIG = "/etc/traycer-sandbox-nft.conf";
const OWN = "/proc/self/cgroup";
const SYSTEMD = "/run/systemd/system";

const machine = vi.hoisted(() => ({
  platform: "linux" as NodeJS.Platform,
  /** What the machine has at the three paths; anything else is missing. */
  files: new Map<string, string>(),
}));

vi.mock("node:os", async (importOriginal) => ({
  ...(await importOriginal<typeof import("node:os")>()),
  platform: () => machine.platform,
}));

vi.mock("node:fs", async (importOriginal) => ({
  ...(await importOriginal<typeof import("node:fs")>()),
  existsSync: (path: string): boolean => machine.files.has(path),
  readFileSync: (path: string): string => {
    const text = machine.files.get(path);
    if (text === undefined)
      throw Object.assign(new Error(`ENOENT: ${path}`), { code: "ENOENT" });
    return text;
  },
}));

const SERVICE =
  "user.slice/user-999.slice/user@999.service/app.slice/ai.traycer.host.service";
const TERMINAL = "user.slice/user-999.slice/session-4.scope";

describe("startsOutsideSandboxService", () => {
  beforeEach(() => {
    machine.platform = "linux";
    machine.files.clear();
    machine.files.set(CONFIG, `# host unit\nservice_cgroup=${SERVICE}\n`);
    machine.files.set(OWN, `0::/${TERMINAL}\n`);
    machine.files.set(SYSTEMD, "");
  });

  it.each([
    { where: "a terminal's session", own: TERMINAL },
    { where: "the service's agent subgroup", own: `${SERVICE}/agent` },
    { where: "the root group", own: "" },
  ])("is true on a sandbox in $where", ({ own }) => {
    machine.files.set(OWN, `0::/${own}\n`);
    expect(startsOutsideSandboxService()).toBe(true);
  });

  it("is false inside the service's own group", () => {
    machine.files.set(OWN, `0::/${SERVICE}\n`);
    expect(startsOutsideSandboxService()).toBe(false);
  });

  it.each([
    { what: "the image's file is missing", path: CONFIG, text: null },
    {
      what: "the image's file names no service",
      path: CONFIG,
      text: "# host unit\n",
    },
    { what: "its own group cannot be read", path: OWN, text: null },
    {
      what: "its own group has no unified line",
      path: OWN,
      text: "1:name=systemd:/init.scope\n",
    },
  ])("is false when $what", ({ path, text }) => {
    if (text === null) machine.files.delete(path);
    else machine.files.set(path, text);
    expect(startsOutsideSandboxService()).toBe(false);
  });

  it("is false in a container of the sandbox image, which runs no systemd", () => {
    machine.files.set(OWN, "0::/\n");
    machine.files.delete(SYSTEMD);
    expect(startsOutsideSandboxService()).toBe(false);
  });

  it("is false off Linux, whatever the files say", () => {
    machine.platform = "darwin";
    expect(startsOutsideSandboxService()).toBe(false);
  });
});
