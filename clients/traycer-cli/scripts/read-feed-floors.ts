#!/usr/bin/env bun
// Prints the feed floors a release build stamps, read from both release feeds
// at their GCS authority through the CLI's own verifier
// (`src/registry/feed-floors.ts`):
//
//   bun scripts/read-feed-floors.ts --mldsa-public-keys-file=<json> \
//     --authority-bucket=<bucket>
//   {"hostFeedFloor":"<n>","cliFeedFloor":"<n>"}

import { readFeedFloors } from "../src/registry/feed-floors";

function requiredFlag(name: string): string {
  const prefix = `--${name}=`;
  const arg = process.argv.find((value) => value.startsWith(prefix));
  if (arg === undefined) throw new Error(`${prefix}<value> is required`);
  return arg.slice(prefix.length);
}

async function main(): Promise<void> {
  const floors = await readFeedFloors(
    requiredFlag("mldsa-public-keys-file"),
    requiredFlag("authority-bucket"),
  );
  process.stdout.write(`${JSON.stringify(floors)}\n`);
}

main().catch((error: unknown) => {
  process.stderr.write(
    `[read-feed-floors] ${error instanceof Error ? error.message : String(error)}\n`,
  );
  process.exit(1);
});
