import { useLayoutEffect, useMemo, useRef, useState } from "react";
import type {
  ChatPreviewUndoResponse,
  UndoScope,
} from "@traycer/protocol/host/agent/gui/subscribe-windowed";

export type PreviewUndo = (
  scope: UndoScope,
) => Promise<ChatPreviewUndoResponse>;
export type UndoChanges = ChatPreviewUndoResponse["changes"];

export interface UndoReview {
  readonly busy: boolean;
  readonly changes: UndoChanges;
  readonly confirm: () => void;
}

interface Review {
  readonly read: PreviewUndo;
  readonly scope: UndoScope;
  readonly changes: UndoChanges;
}

// A preview is advisory. Unavailable evidence must not strand an Undo.
async function compare(
  read: PreviewUndo,
  scope: UndoScope,
): Promise<UndoChanges> {
  try {
    return (await read(scope)).changes;
  } catch {
    return [];
  }
}

export function useUndoReview(
  open: boolean,
  read: PreviewUndo | undefined,
  selection: UndoScope,
  submit: () => void,
): UndoReview {
  const { checkpointId, fromMessageId, filePaths, revertArtifacts } = selection;
  const direct = filePaths !== null;
  const scope = useMemo(
    () =>
      open ? { checkpointId, fromMessageId, filePaths, revertArtifacts } : null,
    [open, checkpointId, fromMessageId, filePaths, revertArtifacts],
  );
  const [answer, setAnswer] = useState<Review | null>(null);
  const [checking, setChecking] = useState<Review | null>(null);
  const pending = useRef<{ confirming: boolean } | null>(null);
  // Check the current gate, even when the role or turn changed mid-read.
  const latest = useRef(submit);
  useLayoutEffect(() => {
    latest.current = submit;
  });

  useLayoutEffect(() => {
    if (!scope || !read) return;
    const request = { confirming: false };
    pending.current = request;
    void compare(read, scope).then((changes) => {
      if (pending.current !== request) return;
      if (direct && changes.length === 0) latest.current();
      else setAnswer({ read, scope, changes });
    });
    return () => {
      pending.current = null;
    };
  }, [read, scope, direct]);

  const current =
    answer?.scope === scope && answer.read === read ? answer.changes : null;
  // A newly opened question or a changed selection must not revive the
  // previous list if cancelled before the next read finishes.
  if (open && answer && current === null) setAnswer(null);

  function confirm(): void {
    if (!scope) return;
    if (!read) {
      submit();
      return;
    }
    if (!pending.current || pending.current.confirming) return;
    // An early Enter supersedes the opening read. That answer may already
    // be in transit, even if the app hasn't displayed it yet.
    const request = { confirming: true };
    pending.current = request;
    const displayed = current ?? [];
    setChecking({ read, scope, changes: displayed });
    void compare(read, scope).then((changes) => {
      if (pending.current !== request) return;
      request.confirming = false;
      setChecking(null);
      const shown = new Set(displayed.map((change) => change.filePath));
      if (changes.some((change) => !shown.has(change.filePath))) {
        setAnswer({ read, scope, changes });
      } else latest.current();
    });
  }
  return {
    // Radix keeps a closed dialog visible while it fades out.
    changes: (open ? current : answer?.changes) ?? [],
    busy: checking?.scope === scope && checking.read === read,
    confirm,
  };
}
