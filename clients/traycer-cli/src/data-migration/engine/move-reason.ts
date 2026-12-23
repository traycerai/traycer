import { readFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import {
  readMigrationJournalSync,
  readMigrationSelectorSync,
  writeFileAtomic,
} from "@traycer/protocol/config/data-bootstrap-records";
import {
  acquireMigrationCoordinatorLock,
  type ProcessIncarnationProbe,
} from "@traycer/protocol/config/data-migration-admission";
import {
  sha256DigestSchema,
  type MigrationId,
} from "@traycer/protocol/config/data-migration-contracts";
import { engineBlocker, type EngineBlocker } from "./engine-types";

const moveReasonSchema = z.strictObject({
  code: z.string(),
  message: z.string(),
  digest: sha256DigestSchema.nullable(),
});

type MoveReason = z.infer<typeof moveReasonSchema>;

function moveReasonPath(bootstrapDir: string, id: MigrationId): string {
  return join(bootstrapDir, `move-reason-${id}.json`);
}

export function readMoveReason(
  bootstrapDir: string,
  id: MigrationId,
): MoveReason | null {
  try {
    const result = moveReasonSchema.safeParse(
      JSON.parse(readFileSync(moveReasonPath(bootstrapDir, id), "utf8")),
    );
    return result.success ? result.data : null;
  } catch {
    return null;
  }
}

export async function removeMoveReason(
  bootstrapDir: string,
  id: MigrationId,
): Promise<void> {
  await rm(moveReasonPath(bootstrapDir, id), { force: true }).catch(
    () => undefined,
  );
}

export async function recordMoveReason(
  bootstrapDir: string,
  id: MigrationId,
  blocker: EngineBlocker,
): Promise<EngineBlocker[]> {
  const digest =
    blocker.code === "session-impact-changed"
      ? sha256DigestSchema.safeParse(blocker.object)
      : null;
  try {
    await writeFileAtomic(
      moveReasonPath(bootstrapDir, id),
      JSON.stringify({
        code: blocker.code,
        message: blocker.message.slice(0, 1_000),
        digest: digest?.success === true ? digest.data : null,
      }),
    );
    return [];
  } catch {
    return [
      engineBlocker(
        "move-reason-write-failed",
        id,
        "Traycer could not save why this move stopped, so `traycer data status` won't show it.",
      ),
    ];
  }
}

/** A pre-engine hand-off refusal belongs only to the revision the worker received. */
export async function recordHandedOffMoveRefusal(
  bootstrapDir: string,
  probe: ProcessIncarnationProbe,
  request: { readonly id: MigrationId; readonly revision: number },
  message: string,
): Promise<void> {
  const acquired = await acquireMigrationCoordinatorLock({
    bootstrapDir,
    probe,
  });
  if (!acquired.acquired) return;
  try {
    const selector = readMigrationSelectorSync(bootstrapDir);
    if (
      selector.kind !== "valid" ||
      selector.record.activeMigrationId !== request.id
    )
      return;
    const journal = readMigrationJournalSync(bootstrapDir, request.id);
    if (
      journal.kind !== "valid" ||
      journal.record.revision !== request.revision ||
      (journal.record.phase !== "planned" &&
        journal.record.phase !== "quiescing") ||
      readMoveReason(bootstrapDir, request.id) !== null
    )
      return;
    acquired.lock.assertHeld();
    await recordMoveReason(
      bootstrapDir,
      request.id,
      engineBlocker("move-handoff-refused", request.id, message),
    );
  } finally {
    await acquired.lock.release();
  }
}
