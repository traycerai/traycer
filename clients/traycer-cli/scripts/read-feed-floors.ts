#!/usr/bin/env bun
// Prints the feed floors a release build stamps, read from both release feeds
// through the CLI's own verifier (`src/registry/feed-floors.ts`):
//
//   bun scripts/read-feed-floors.ts --mldsa-public-keys-file=<json>
//   {"hostFeedFloor":"<n>","cliFeedFloor":"<n>"}

import { readFeedFloors } from "../src/registry/feed-floors";

const KEYS_FILE_FLAG = "--mldsa-public-keys-file=";

async function main(): Promise<void> {
  const arg = process.argv.find((value) => value.startsWith(KEYS_FILE_FLAG));
  if (arg === undefined) throw new Error(`${KEYS_FILE_FLAG}<json> is required`);
  const floors = await readFeedFloors(arg.slice(KEYS_FILE_FLAG.length));
  process.stdout.write(`${JSON.stringify(floors)}\n`);
}

main().catch((error: unknown) => {
  process.stderr.write(
    `[read-feed-floors] ${error instanceof Error ? error.message : String(error)}\n`,
  );
  process.exit(1);
});
