/**
 * probe/rt-p1 only. The lead's rule 5: how long after a task is created does
 * its first loopback grant succeed? Opens one relay session as the staging
 * CLI's user first, then waits for <idFile> (one line: epicId and the
 * creation time in ms), then asks for a grant every 500 ms until one is made,
 * printing each refusal reason with its offset from creation. The grant is
 * released at once. No id, token or grant id is printed.
 *
 *   RT_PROBE_TARGET=staging bun src/probe/rt-grant-poll.ts <hostId> <idFile>
 */
import { existsSync, readFileSync } from "node:fs";
import { openProbeRelay } from "./rt-relay";

const POLL_MS = 500;
const GIVE_UP_MS = 15 * 60_000;

const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

async function main(): Promise<void> {
  const [hostId, idFile] = process.argv.slice(2);
  if (hostId === undefined || idFile === undefined) {
    throw new Error("usage: rt-grant-poll <hostId> <idFile>");
  }
  const relay = await openProbeRelay(hostId);
  console.log(JSON.stringify({ relay: "open" }));
  try {
    while (!existsSync(idFile)) await sleep(100);
    const [epicId, createdText] = readFileSync(idFile, "utf8").trim().split(/\s+/);
    if (epicId === undefined || createdText === undefined) throw new Error("bad id file");
    const createdAt = Number(createdText);
    console.log(JSON.stringify({ idFile: "read", sinceCreationMs: Date.now() - createdAt }));
    let attempt = 0;
    while (Date.now() - createdAt < GIVE_UP_MS) {
      attempt += 1;
      const askedAt = Date.now();
      try {
        const created = await relay.createGrant(epicId);
        if (created.ok) {
          const released = await relay.releaseGrant(created.grantId);
          console.log(JSON.stringify({ attempt, create: "ok", askedAtSinceCreationMs: askedAt - createdAt, answeredMs: Date.now() - askedAt, released: released.released }));
          return;
        }
        console.log(JSON.stringify({ attempt, create: "refused", reason: created.reason, askedAtSinceCreationMs: askedAt - createdAt }));
      } catch (error) {
        const name = error instanceof Error ? error.constructor.name : typeof error;
        console.log(JSON.stringify({ attempt, create: "error", errorClass: name, askedAtSinceCreationMs: askedAt - createdAt }));
      }
      await sleep(POLL_MS);
    }
    console.log(JSON.stringify({ create: "gave-up" }));
  } finally {
    relay.close();
  }
}

main().then(
  () => process.exit(0),
  (error: unknown) => {
    const name = error instanceof Error ? error.constructor.name : typeof error;
    console.log(JSON.stringify({ create: "error", errorClass: name }));
    process.exit(1);
  },
);
