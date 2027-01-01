import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";

/**
 * A command in a process of its own that holds the update lock of `home`, and
 * publishes a start grant when told to, as `host service install` does. Killed,
 * it leaves its lock file and its grant behind.
 */
export interface GrantPublisher {
  readonly pid: number;
  /** Publishes the grant, then waits for its acknowledgement; its nonce. */
  readonly publish: () => Promise<string>;
  /** The pid that acknowledged the grant, once the command has ended. */
  readonly acknowledged: () => Promise<number>;
  /** SIGKILL, and wait until the process is gone. */
  readonly kill: () => Promise<void>;
}

const PUBLISHER_SOURCE = `
  import { once } from "node:events";
  import { readFile } from "node:fs/promises";
  import { createInterface } from "node:readline";
  import { publishHostStartAdoption } from "../shared/host-start-adoption/index.ts";
  import { withUpdateContender } from "../shared/host-update/index.ts";
  const home = process.env.PUBLISHER_HOME;
  const label = process.env.PUBLISHER_LABEL;
  const input = createInterface({ input: process.stdin });
  const outcome = await withUpdateContender(
    {
      hostHomeDir: home,
      reason: "grant-publisher-fixture",
      waitMs: 0,
      pollIntervalMs: 10,
      admission: "recovery-maintenance",
    },
    async (capability) => {
      const told = once(input, "line");
      console.log("locked");
      await told;
      const lease = await publishHostStartAdoption(capability, home, label, "terminal");
      const proof = JSON.parse(await readFile(home + "/.host-start-adoption.json", "utf8"));
      console.log(proof.nonce);
      return await lease.waitForSpawn();
    },
  );
  if (outcome.kind !== "ran") throw new Error("the update lock was " + outcome.kind);
  console.log(String(outcome.result));
  process.exit(0);
`;

const running = new Set<ChildProcess>();

export async function startGrantPublisher(
  home: string,
  serviceLabel: string,
): Promise<GrantPublisher> {
  const child = spawn("bun", ["-e", PUBLISHER_SOURCE], {
    cwd: process.cwd(),
    env: {
      HOME: home, // home-use HOME child grant publisher subprocess
      USERPROFILE: home, // home-use USERPROFILE child grant publisher subprocess
      PATH: process.env.PATH,
      PUBLISHER_HOME: home,
      PUBLISHER_LABEL: serviceLabel,
    },
    stdio: ["pipe", "pipe", "inherit"],
  });
  running.add(child);
  const exited = once(child, "exit");
  await once(child, "spawn");
  const { pid } = child;
  if (pid === undefined) throw new Error("the publisher has no pid");
  const lines = createInterface({ input: child.stdout })[
    Symbol.asyncIterator
  ]();
  const nextLine = async (): Promise<string> => {
    const line = await lines.next();
    if (line.done) throw new Error("the publisher ended early");
    return line.value;
  };
  if ((await nextLine()) !== "locked") {
    throw new Error("the publisher does not hold the update lock");
  }
  return {
    pid,
    publish: () => {
      child.stdin.write("publish\n");
      return nextLine();
    },
    acknowledged: async () => {
      const acknowledgedBy = Number(await nextLine());
      await exited;
      return acknowledgedBy;
    },
    kill: async () => {
      child.kill("SIGKILL");
      await exited;
    },
  };
}

/** Ends every publisher this file started and has not ended yet. */
export async function endGrantPublishers(): Promise<void> {
  for (const child of running) {
    if (child.exitCode === null && child.signalCode === null) {
      const exited = once(child, "exit");
      child.kill("SIGKILL");
      await exited;
    }
  }
  running.clear();
}
