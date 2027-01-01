import { open, type FileHandle } from "node:fs/promises";
import { devNull } from "node:os";

// The record and credential stores flush the files and folders they write, so
// one test can ask for dozens of flushes. How long a flush takes is up to the
// machine's disk, and slow ones can outlast the test's timeout. These tests
// check writes, their order and simulated failures, not what survives a crash,
// so the workers skip the physical flush.
const handle = await open(devNull, "r");
const prototype: FileHandle = Object.getPrototypeOf(handle);
await handle.close();
prototype.sync = () => Promise.resolve();
