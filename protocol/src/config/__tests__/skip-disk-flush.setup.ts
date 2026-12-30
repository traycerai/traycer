import { open, type FileHandle } from "node:fs/promises";
import { devNull } from "node:os";

// The record and credential stores flush every file and folder they write, so
// one test can ask for dozens of flushes. How long a flush takes is up to the
// machine's disk, and a stalled one outlasts the test's timeout. No test can
// see what a flush does: it matters only after a power loss.
const handle = await open(devNull, "r");
const prototype: FileHandle = Object.getPrototypeOf(handle);
await handle.close();
prototype.sync = () => Promise.resolve();
