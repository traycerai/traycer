import {
  ChunkReassembler,
  ChunkReassemblyError,
} from "@traycer/protocol/host-transport/chunking";
import { runChunkReassemblerConformanceSpec } from "@traycer/protocol/host-transport/__tests__/chunk-reassembler-conformance";

// Verify that the `@traycer/protocol` chunker resolved by this client
// still satisfies the shared spec (the same runner exists host-side in
// `traycer-host/src/transport/remote/__tests__/chunker.test.ts`).
runChunkReassemblerConformanceSpec(
  () => new ChunkReassembler(undefined),
  ChunkReassemblyError,
);
