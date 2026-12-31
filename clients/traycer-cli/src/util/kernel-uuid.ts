import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

/**
 * A UUID that differs even between copies of this process.
 *
 * A sandbox can start from the saved memory of another one, so a process that
 * was running there continues in every copy with the same OpenSSL state and
 * the same buffered `randomUUID` values: two copies would draw the same ids.
 * The kernel reseeds itself when a machine is restored, so on Linux the id
 * comes from there. Use it for an id that leaves the machine or is compared
 * with another machine's, drawn by a process that lives as long as the host.
 */
export function kernelUuid(): string {
  if (process.platform !== "linux") return randomUUID();
  try {
    return readFileSync("/proc/sys/kernel/random/uuid", "utf8").trim();
  } catch {
    // No `/proc` in this container.
    return randomUUID();
  }
}
