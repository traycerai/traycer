import type { Editor } from "@tiptap/core";
import type { CollabUser } from "../awareness/derive-collab-user";
import {
  prepareGuardedCollaborationTransaction,
  type CollaborationBinding,
  type PreparedCollaborationTransaction,
} from "../prepare-collaboration-transaction";

/** Read and validate a successor without changing either Y.Doc. */
export function prepareCollaborationTransaction(
  editor: Editor,
  binding: CollaborationBinding,
  user: CollabUser,
): PreparedCollaborationTransaction | null {
  return prepareGuardedCollaborationTransaction(editor, binding, user, {
    assertFresh: () => {},
    withWriteback: (write) => write(),
  });
}
