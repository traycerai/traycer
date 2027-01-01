import { runCommand } from "../../runner";

// Send a large terminal result through the real runner to exercise draining
// a pipe before exit.
const payloadBytes = Number(process.env.WORKER_PAYLOAD_BYTES);
if (!Number.isInteger(payloadBytes) || payloadBytes <= 0) {
  throw new Error(
    `WORKER_PAYLOAD_BYTES must be a positive integer, got ${String(
      process.env.WORKER_PAYLOAD_BYTES,
    )}`,
  );
}

await runCommand(
  async () => ({
    // One unsplittable JSON string, mirroring `host available`, whose
    // entire listing is a single `data.manifest` blob on one line.
    data: { filler: "x".repeat(payloadBytes) },
    human: null,
    exitCode: 0,
  }),
  {
    json: true,
    quiet: false,
    noProgress: true,
    noBootstrap: true,
  },
);
