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

interface Pending {
  cancelled: boolean;
  pressed: boolean;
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
  const pending = useRef<Pending | null>(null);
  // Check the current gate, even when the role or turn changed mid-read.
  const latest = useRef(submit);
  useLayoutEffect(() => {
    latest.current = submit;
  });

  useLayoutEffect(() => {
    if (!scope || !read) return;
    const request: Pending = { cancelled: false, pressed: false };
    pending.current = request;
    void compare(read, scope).then((changes) => {
      if (request.cancelled) return;
      // A row click or early Enter already asked to proceed. Only a
      // warning the person has not seen needs another press.
      if (changes.length === 0 && (direct || request.pressed)) {
        setChecking(null);
        latest.current();
      } else {
        request.pressed = false;
        setChecking(null);
        setAnswer({ read, scope, changes });
      }
    });
    return () => {
      request.cancelled = true;
      pending.current = null;
    };
  }, [read, scope, direct]);

  const current =
    answer?.scope === scope && answer.read === read ? answer.changes : null;
  function confirm(): void {
    if (!scope) return;
    if (!read) {
      submit();
      return;
    }
    const request = pending.current;
    if (!request || request.pressed) return;
    request.pressed = true;
    setChecking({ read, scope, changes: current ?? [] });
    if (!current) return;
    void compare(read, scope).then((changes) => {
      if (request.cancelled) return;
      request.pressed = false;
      setChecking(null);
      const shown = new Set(current.map((change) => change.filePath));
      if (changes.some((change) => !shown.has(change.filePath))) {
        setAnswer({ read, scope, changes });
      } else latest.current();
    });
  }
  return {
    changes: current ?? [],
    busy: checking?.scope === scope && checking.read === read,
    confirm,
  };
}
