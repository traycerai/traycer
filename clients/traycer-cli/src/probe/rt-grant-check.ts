/**
 * probe/rt-p1 only. The lead's "one cheap call": does a sandbox host issue a
 * loopback grant to its owner? Opens one relay session as the staging CLI's
 * user, creates one grant on the named task, releases it, and prints only the
 * outcome (ok / refusal reason / error class). No id, token or grant id is
 * printed.
 *
 *   RT_PROBE_TARGET=staging bun src/probe/rt-grant-check.ts <hostId> <epicId>
 */
import { openProbeRelay } from "./rt-relay";

async function main(): Promise<void> {
  const [hostId, epicId] = process.argv.slice(2);
  if (hostId === undefined || epicId === undefined) {
    throw new Error("usage: rt-grant-check <hostId> <epicId>");
  }
  const relay = await openProbeRelay(hostId);
  const started = performance.now();
  try {
    console.log(
      JSON.stringify({
        hostKind: relay.hostRow.kind ?? null,
        connectivity: relay.hostRow.status.connectivity,
      }),
    );
    const created = await relay.createGrant(epicId);
    const createdMs = Math.round(performance.now() - started);
    if (!created.ok) {
      console.log(JSON.stringify({ create: "refused", reason: created.reason, createdMs }));
      return;
    }
    const released = await relay.releaseGrant(created.grantId);
    console.log(
      JSON.stringify({
        create: "ok",
        createdMs,
        released: released.released,
      }),
    );
  } finally {
    relay.close();
  }
}

main().then(
  () => process.exit(0),
  (error: unknown) => {
    const name = error instanceof Error ? error.constructor.name : typeof error;
    const message = error instanceof Error ? error.message : String(error);
    console.log(JSON.stringify({ create: "error", errorClass: name, message }));
    process.exit(1);
  },
);
