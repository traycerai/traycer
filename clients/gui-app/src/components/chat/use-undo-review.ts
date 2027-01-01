import {
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type {
  ChatPreviewUndoResponse,
  UndoScope,
} from "@traycer/protocol/host/agent/gui/subscribe-windowed";

export type PreviewUndo = (
  scope: UndoScope,
) => Promise<ChatPreviewUndoResponse>;

interface Review {
  readonly read: PreviewUndo;
  readonly scope: UndoScope;
  readonly result: ChatPreviewUndoResponse | null;
}

/** Each question owns its reads. A closed or retargeted question cannot
 * submit when an old read returns. A changed answer needs another press,
 * even if the same paths now contain different text. */
export function useUndoReview(
  open: boolean,
  read: PreviewUndo | undefined,
  selection: UndoScope,
  ifClear: (() => void) | null,
) {
  const { checkpointId, fromMessageId, filePaths, revertArtifacts } = selection;
  const scope = useMemo(
    () =>
      open
        ? {
            checkpointId,
            fromMessageId,
            filePaths,
            revertArtifacts,
          }
        : null,
    [open, checkpointId, fromMessageId, filePaths, revertArtifacts],
  );
  const [answer, setAnswer] = useState<Review | null>(null);
  const [checking, setChecking] = useState<UndoScope | null>(null);
  const pending = useRef<AbortController | null>(null);
  const [retry, setRetry] = useState(0);

  const finishClear = useEffectEvent(() => ifClear?.());
  const direct = ifClear !== null;
  useLayoutEffect(() => {
    if (!scope || !read) return;
    const controller = new AbortController();
    const cancelled = () => controller.signal.aborted;
    pending.current = controller;

    void read(scope)
      .then(async (result) => {
        if (cancelled()) return;
        if (direct && result.changedPaths.length === 0) {
          const checked = await read(scope);
          if (cancelled()) return;
          if (checked.changedPaths.length === 0) finishClear();
          else setAnswer({ read, scope, result: checked });
        } else setAnswer({ read, scope, result });
      })
      .catch(() => {
        if (!controller.signal.aborted)
          setAnswer({ read, scope, result: null });
      });
    return () => {
      controller.abort();
      pending.current = null;
    };
  }, [read, scope, retry, direct]);
  const current =
    answer?.scope === scope && answer.read === read ? answer.result : undefined;
  const failed = current === null;
  const busy =
    scope !== null &&
    (checking === scope || (read !== undefined && current === undefined));
  const confirming = useRef<AbortController | null>(null);
  function confirm(submit: () => void): void {
    if (!scope || busy) return;
    if (!read) {
      submit();
      return;
    }
    if (!current) {
      setAnswer(null);
      setRetry((n) => n + 1);
      return;
    }
    const owner = pending.current;
    if (!owner || confirming.current === owner) return;
    confirming.current = owner;
    setChecking(scope);
    void read(scope)
      .then(
        (result) => {
          if (owner.signal.aborted) return;
          if (
            result.revision === current.revision ||
            (direct && !result.changedPaths.length)
          ) {
            submit();
          } else {
            setAnswer({ read, scope, result });
          }
        },
        () => {
          if (!owner.signal.aborted) setAnswer({ read, scope, result: null });
        },
      )
      .finally(() => {
        if (owner.signal.aborted) return;
        confirming.current = null;
        setChecking(null);
      });
  }
  return { paths: current?.changedPaths ?? [], busy, failed, confirm };
}
