import { join } from "node:path";
import { readRegularFileBytesNoFollowSync } from "@traycer/protocol/config/host-update-attempt-fs";
import { isProcessStartIdentity } from "@traycer/protocol/host/lifecycle";
import {
  matchLiveProcessStartIdentity,
  probeProcessExistenceWithoutSpawn,
} from "./process-identity";

// The host may own the data root before publishing a PID. A missing or
// stale diagnostic record never substitutes for checking the job and PID.
export function removalHolderClear(home: string): boolean {
  try {
    const file = readRegularFileBytesNoFollowSync(
      join(home, "holder.json"),
      65536,
    );
    if (file.kind !== "bytes") return file.kind === "absent";
    const holder: unknown = JSON.parse(file.bytes.toString("utf8"));
    if (!holder || typeof holder !== "object" || !("pid" in holder))
      return false;
    const { pid } = holder;
    if (typeof pid !== "number" || !Number.isSafeInteger(pid) || pid <= 0)
      return false;
    const exists = probeProcessExistenceWithoutSpawn(pid);
    if (exists !== "exists") return exists === "gone";
    return (
      "processStartIdentity" in holder &&
      isProcessStartIdentity(holder.processStartIdentity) &&
      matchLiveProcessStartIdentity(pid, holder.processStartIdentity) ===
        "different"
    );
  } catch {
    return false;
  }
}
