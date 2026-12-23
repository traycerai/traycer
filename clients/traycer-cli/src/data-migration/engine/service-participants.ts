import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { isErrnoException } from "../../runner/errors";
import {
  devServiceLabelForSlot,
  serviceLabelFor,
  type ServiceLabel,
} from "../../service/label";
import { assertNoInRootLink } from "./semantic-path";

/** Every label whose registration could name the source root. */
export async function migrationServiceLabels(
  sourceRoot: string,
): Promise<readonly ServiceLabel[]> {
  const labels: ServiceLabel[] = [
    serviceLabelFor("production"),
    serviceLabelFor("staging"),
    devServiceLabelForSlot(null),
  ];
  let slots: string[] = [];
  try {
    const runs = join(sourceRoot, "host", "dev-runs");
    await assertNoInRootLink(sourceRoot, runs, "participant-alias");
    slots = (await readdir(runs)).sort();
  } catch (error) {
    if (
      !isErrnoException(error) ||
      (error.code !== "ENOENT" && error.code !== "ENOTDIR")
    )
      throw error;
  }
  for (const slot of slots) labels.push(devServiceLabelForSlot(slot));
  for (const label of labels)
    await assertNoInRootLink(
      sourceRoot,
      labelHostHomeUnder(join(sourceRoot, "host"), label),
      "participant-alias",
    );
  return labels;
}

export function labelHostHomeUnder(
  hostRoot: string,
  label: ServiceLabel,
): string {
  if (label.devSlot !== null) return join(hostRoot, "dev-runs", label.devSlot);
  return label.environment === "production"
    ? hostRoot
    : join(hostRoot, label.environment);
}
