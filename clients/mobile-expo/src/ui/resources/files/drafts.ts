import { fileContentRevision } from "@/lib/workspace/file-content-revision";
import {
  FILE_EDIT_AUTOSAVE_DELAY_MS,
  FILE_EDIT_RECOVERY_DELAY_MS,
  fileEditIdentityKey,
  type FileEditIdentity,
  type FileEditRecoveryEntry,
  type FileEditRecoveryJournal,
} from "@/lib/workspace/file-edit-runtime";
import { FileEditRuntimeRegistry } from "@/lib/workspace/file-edit-runtime-registry";
import { File } from "expo-file-system";
import { privateFolder } from "../../../native/private-folder";
import { onAccountLeft } from "../../auth/account-scope";

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
function isEntry(value: unknown): value is FileEditRecoveryEntry {
  if (!isRecord(value) || !isRecord(value.identity)) return false;
  const { userId, hostId, workspacePath, filePath } = value.identity;
  return (
    value.version === 2 &&
    (userId === null || typeof userId === "string") &&
    typeof hostId === "string" &&
    typeof workspacePath === "string" &&
    typeof filePath === "string" &&
    typeof value.baselineRevision === "string" &&
    typeof value.draftContent === "string" &&
    Number.isSafeInteger(value.contentRevision)
  );
}

const root = privateFolder("file-drafts");

async function fileFor(identityKey: string): Promise<File> {
  return new File(root, `${await fileContentRevision(identityKey)}.json`);
}

/** Changes the computer has not saved yet, kept on the phone by account. */
const journal: FileEditRecoveryJournal = {
  async load(identityKey) {
    const file = await fileFor(identityKey);
    if (!file.exists) return null;
    const entry: unknown = JSON.parse(await file.text());
    return isEntry(entry) ? entry : null;
  },
  async save(identityKey, entry) {
    const file = await fileFor(identityKey);
    if (!root.exists) root.create({ intermediates: true });
    if (!file.exists) file.create();
    await file.write(JSON.stringify(entry));
  },
  async remove(identityKey) {
    const file = await fileFor(identityKey);
    if (file.exists) file.delete();
  },
};

/** The files being edited. A save outlives the screen that started it. */
export const edits = new FileEditRuntimeRegistry(journal, {
  autosaveDelayMs: FILE_EDIT_AUTOSAVE_DELAY_MS,
  recoveryDelayMs: FILE_EDIT_RECOVERY_DELAY_MS,
  now: () => Date.now(),
});
// Drafts stay for the account's next sign-in, as in the web app.
onAccountLeft(() => void edits.teardown());

/** Whether the phone holds changes to this file that were never saved. */
export async function hasDraft(identity: FileEditIdentity): Promise<boolean> {
  try {
    return (await fileFor(fileEditIdentityKey(identity))).exists;
  } catch {
    return false;
  }
}
