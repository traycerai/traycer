import {
  mkdtemp,
  mkdir,
  readFile,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  clearHostTeardownProcesses,
  HostTeardownProcessEvidenceError,
  readHostTeardownProcesses,
  rememberHostTeardownProcesses,
  replaceUnreadableHostTeardownProcesses,
  retireHostTeardownProcesses,
} from "../durable/teardown-processes";

const first = { pid: 31, startIdentity: "linux:fixture-boot 130" };
const successor = { pid: 31, startIdentity: "linux:fixture-boot 481" };
let home: string;
let receipt: string;

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "traycer-teardown-evidence-"));
  receipt = join(home, "teardown-processes.json");
});

afterEach(async () => rm(home, { recursive: true, force: true }));

describe("the teardown process receipt", () => {
  it("retains earlier identities for the same PID, and retires only the checked set", async () => {
    const verify = vi.fn(async () => undefined);
    expect(await readHostTeardownProcesses(home)).toEqual([]);
    await rememberHostTeardownProcesses(home, [first], verify);
    expect(
      await rememberHostTeardownProcesses(home, [successor, first], verify),
    ).toEqual([first, successor]);
    if (process.platform !== "win32") {
      expect((await stat(receipt)).mode & 0o777).toBe(0o600);
    }
    await expect(
      clearHostTeardownProcesses(home, [first], verify),
    ).rejects.toBeInstanceOf(HostTeardownProcessEvidenceError);
    await retireHostTeardownProcesses(
      home,
      [first, successor],
      [successor],
      verify,
    );
    expect(await readHostTeardownProcesses(home)).toEqual([successor]);
    await clearHostTeardownProcesses(home, [successor], verify);
    expect(await readHostTeardownProcesses(home)).toEqual([]);
  });

  it.each([
    ["invalid format", "{"],
    ["unsupported format", JSON.stringify({ v: 2, processes: [first] })],
    ["oversized receipt", " ".repeat(16_385)],
  ])("refuses %s and leaves those bytes in place", async (_name, bytes) => {
    await writeFile(receipt, bytes);
    const verify = vi.fn(async () => undefined);
    await expect(readHostTeardownProcesses(home)).rejects.toBeInstanceOf(
      HostTeardownProcessEvidenceError,
    );
    await expect(
      rememberHostTeardownProcesses(home, [successor], verify),
    ).rejects.toBeInstanceOf(HostTeardownProcessEvidenceError);
    expect(verify).not.toHaveBeenCalled();
    expect(await readFile(receipt, "utf8")).toBe(bytes);
  });

  it("leaves a non-regular entry alone even during an authorized reset", async () => {
    await mkdir(receipt);
    const verify = vi.fn(async () => undefined);
    await expect(readHostTeardownProcesses(home)).rejects.toBeInstanceOf(
      HostTeardownProcessEvidenceError,
    );
    await replaceUnreadableHostTeardownProcesses(home, first, verify);
    expect(verify).not.toHaveBeenCalled();
    expect((await stat(receipt)).isDirectory()).toBe(true);
  });

  it.skipIf(process.platform === "win32")(
    "does not follow a linked receipt",
    async () => {
      const target = join(home, "target");
      await writeFile(target, JSON.stringify({ v: 1, processes: [first] }));
      await symlink(target, receipt);
      await expect(readHostTeardownProcesses(home)).rejects.toBeInstanceOf(
        HostTeardownProcessEvidenceError,
      );
    },
  );

  it("replaces an unreadable regular record only with a freshly verified slot holder", async () => {
    await writeFile(receipt, "{");
    const lost = new Error("current lock lost");
    await expect(
      replaceUnreadableHostTeardownProcesses(home, first, async () => {
        throw lost;
      }),
    ).rejects.toBe(lost);
    expect(await readFile(receipt, "utf8")).toBe("{");
    await replaceUnreadableHostTeardownProcesses(
      home,
      first,
      async () => undefined,
    );
    expect(await readHostTeardownProcesses(home)).toEqual([first]);
    const verify = vi.fn(async () => undefined);
    await replaceUnreadableHostTeardownProcesses(home, successor, verify);
    expect(verify).not.toHaveBeenCalled();
    expect(await readHostTeardownProcesses(home)).toEqual([first]);
  });
});
