import { dirname, join } from "node:path";
import { readHostInstallRecordAtPath } from "@traycer/protocol/config/installation";
import { readRegularFileNoFollowProvingAbsence } from "@traycer/protocol/config/host-update-attempt-fs";

function field(value: unknown, key: string): unknown {
  return typeof value === "object" && value !== null
    ? Reflect.get(value, key)
    : undefined;
}

// The host alone decides custody. A legacy install may have no journal, and
// an active one remains eligible for rollback even after offline expiry.
export async function meetsTeamCustodyFloor(
  hostHome: string,
  target: { readonly executablePath: string } | "installed" | null,
): Promise<boolean> {
  const journal = await readRegularFileNoFollowProvingAbsence(
    join(hostHome, "team-recovery.json"),
  );
  if (journal.kind === "absent") return true;
  if (journal.kind === "text") {
    try {
      const record: unknown = JSON.parse(journal.text);
      if (field(field(record, "state"), "kind") === "active") return true;
    } catch {
      // A damaged journal still needs a host that understands recovery.
    }
  }

  // Read the selected bytes' own declaration. A version label can describe
  // different archives, including one made before team recovery existed.
  try {
    const selected =
      target === "installed"
        ? await readHostInstallRecordAtPath(
            join(hostHome, "install", "install.json"),
          )
        : target;
    if (!selected) return false;
    const sidecar = await readRegularFileNoFollowProvingAbsence(
      join(dirname(selected.executablePath), "version.json"),
    );
    if (sidecar.kind !== "text") return false;
    const format = field(JSON.parse(sidecar.text), "teamCustody");
    return (
      typeof format === "number" && Number.isSafeInteger(format) && format >= 1
    );
  } catch {
    return false;
  }
}
