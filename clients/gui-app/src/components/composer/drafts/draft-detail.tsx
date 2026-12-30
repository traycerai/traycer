import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowLeftIcon } from "lucide-react";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { ComposerPromptEditor } from "@/components/chat/composer/composer-prompt-editor";
import { createComposerPickerStore } from "@/components/chat/composer/picker/composer-picker-store";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DialogHeader, DialogTitle } from "@/components/ui/dialog";
import type { AnalyticsDraftInput } from "@/lib/analytics";
import {
  usePoolDraftEditableHere,
  useSavePoolDraft,
  type PoolDraftSavePress,
} from "@/hooks/drafts/use-pool-drafts";
import {
  coveredDraftState,
  type CoveredDraftState,
} from "@/lib/drafts/covered-drafts";
import { DRAFT_UPSERT_DEBOUNCE_MS } from "@/lib/drafts/draft-mirror-timing";
import { appLogger, describeLogError } from "@/lib/logger";
import { runSettingsFromDraftEcho } from "@/lib/drafts/draft-write-codec";
import { allocateLandingDraftId } from "@/lib/persist/landing-sends-port";
import {
  emptyLandingDraftWorkspaceSnapshot,
  useLandingDraftStore,
} from "@/stores/home/landing-draft-store";
import type {
  PoolDraft,
  PoolDraftRow,
  PoolDraftSaveResult,
} from "@/lib/drafts/pool-drafts";
import { useAuthStore } from "@/stores/auth/auth-store";

const NOOP = (): void => undefined;

/** Waits after each failed save in a row; past the last, retrying stops. */
const SAVE_RETRY_DELAYS_MS = [1_000, 2_000, 4_000, 8_000, 16_000, 30_000];

/**
 * A draft whose computer is offline, open inside the Drafts dialog. Typing
 * saves by itself through Traycer cloud, last save wins; there is no Send.
 * When the draft cannot be edited here, or a save is refused, the text is
 * read only and Copy is all that is offered.
 */
export function DraftDetail(props: {
  readonly row: PoolDraftRow;
  readonly sourceChip: string | null;
  readonly onBack: () => void;
  readonly onCopy: (content: JsonContent, input: AnalyticsDraftInput) => void;
}) {
  const { row, sourceChip, onBack, onCopy } = props;
  const [pickerStore] = useState(createComposerPickerStore);
  const editableHere = usePoolDraftEditableHere(row);
  const [refused, setRefused] = useState(false);
  const [openedOn] = useState(() => coveredDraftState(row.id, row.ownerHostId));
  const editable =
    editableHere && !refused && (openedOn === null || openedOn === "answered");
  const content = useRef(row.content);
  const viewer = useAuthStore((state) => state.contextMetadata?.userId ?? null);
  const [openedBy] = useState(viewer);
  const autosave = usePoolDraftAutosave({ row, openedOn }, openedBy, () =>
    setRefused(true),
  );
  // What one account started never finishes as the next: its draft closes.
  useEffect(() => {
    if (viewer !== openedBy) onBack();
  }, [viewer, openedBy, onBack]);

  return (
    <>
      <DialogHeader className="flex-row items-center gap-2">
        <DialogTitle className="sr-only">Drafts</DialogTitle>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          aria-label="Back to drafts"
          onClick={onBack}
        >
          <ArrowLeftIcon aria-hidden />
          Drafts
        </Button>
        <span className="min-w-0 flex-1" />
        {sourceChip === null ? null : (
          <Badge variant="secondary" size="xs" className="min-w-0">
            <span className="max-w-40 truncate">{sourceChip}</span>
          </Badge>
        )}
      </DialogHeader>
      <div className="min-h-0 flex-1 overflow-y-auto rounded-md border border-border p-3">
        <ComposerPromptEditor
          initialContent={row.content}
          initialSelection={null}
          pickerStore={pickerStore}
          placeholder=""
          accessibleName="Draft"
          editorClassName="max-h-none min-h-[35dvh]"
          stabilizeImageAttachmentCaret={false}
          isActive={editable}
          disabled={!editable}
          slashProviderId={null}
          hasPastedImageBytes={null}
          ingestPastedComposerImages={null}
          onDocumentChange={(next) => {
            content.current = next;
            if (editable) autosave(next);
          }}
          onSelectionChange={NOOP}
          // There is no Send here.
          onSubmit={NOOP}
          // Images and files are not taken; the editor already refuses to
          // insert a file-like paste or drop as text.
          onPaste={NOOP}
          onDragOver={NOOP}
          onDrop={NOOP}
          onKeyDown={undefined}
          onFocus={NOOP}
          onBlur={NOOP}
          onEditorReady={null}
        />
      </div>
      <div className="flex justify-end">
        <Button
          type="button"
          variant="outline"
          aria-label="Copy draft"
          onClick={(event) =>
            onCopy(content.current, event.detail === 0 ? "keyboard" : "pointer")
          }
        >
          Copy
        </Button>
      </div>
    </>
  );
}

/**
 * Saves the latest text a debounce after the last change, one save at a time.
 * A failed save is sent again after a growing wait, with whatever text is
 * latest by then, until it saves or the waits run out, whether or not the
 * draft is still open. Leaving the draft, or hiding the page, sends pending
 * text at once; a save in flight sends it when it settles. A refused save
 * (update-required, or the draft is gone) stops saving, and so does a change
 * of account, which drops the text unsent. Once the draft is left and nothing
 * more will be sent, the list is refreshed.
 */
function usePoolDraftAutosave(
  {
    row,
    openedOn,
  }: {
    readonly row: PoolDraftRow;
    readonly openedOn: CoveredDraftState | null;
  },
  viewer: string | null,
  onRefused: () => void,
): (content: JsonContent) => void {
  const { capture, mutateAsync, refresh } = useSavePoolDraft();
  const latest = useRef({
    capture,
    mutateAsync,
    refresh,
    onRefused,
    draft: row.poolDraft,
  });
  useEffect(() => {
    latest.current = {
      capture,
      mutateAsync,
      refresh,
      onRefused,
      draft: row.poolDraft,
    };
  });
  const autosave = useRef<Autosave | null>(null);
  useEffect(() => {
    const instance = createAutosave({
      viewer,
      save: (content, press) =>
        latest.current.mutateAsync({
          draft: latest.current.draft,
          openedOn,
          content,
          press,
        }),
      refuse: () => latest.current.onRefused(),
      keep: (content) => keepAsOwnDraft(latest.current.draft, content),
      refresh: () => latest.current.refresh(),
    });
    autosave.current = instance;
    return () => {
      autosave.current = null;
      instance.close();
    };
  }, [viewer, openedOn]);
  return useCallback(
    (content: JsonContent) =>
      autosave.current?.change(content, latest.current.capture()),
    [],
  );
}

/**
 * Text typed here becomes a new draft of this device, which replaces none.
 * `false` when it could not be saved.
 */
function keepAsOwnDraft(draft: PoolDraft, content: JsonContent): boolean {
  try {
    return useLandingDraftStore.getState().installLandingDraft({
      id: allocateLandingDraftId(),
      content,
      selection: null,
      settings: runSettingsFromDraftEcho(draft.portable.runSettings, null),
      lastTouchedAt: Date.now(),
      workspace: emptyLandingDraftWorkspaceSnapshot(),
      closed: true,
      returnedSandbox: null,
      namedHostId: null,
      durability: "saved",
    });
  } catch (error) {
    appLogger.warn("[drafts] typed text was not kept as a draft yet", {
      error: describeLogError(error),
    });
    return false;
  }
}

interface PendingSave {
  readonly content: JsonContent;
  readonly press: PoolDraftSavePress;
}

interface Autosave {
  readonly change: (content: JsonContent, press: PoolDraftSavePress) => void;
  readonly close: () => void;
}

function createAutosave(port: {
  readonly viewer: string | null;
  readonly save: (
    content: JsonContent,
    press: PoolDraftSavePress,
  ) => Promise<PoolDraftSaveResult>;
  readonly refuse: () => void;
  /** Takes text that must not be saved under the draft's id, if it can. */
  readonly keep: (content: JsonContent) => boolean;
  readonly refresh: () => void;
}): Autosave {
  let pending: PendingSave | null = null;
  let saving = false;
  let stopped = false;
  let closed = false;
  let released = false;
  let failures = 0;
  let timer: number | null = null;

  const unsubscribe = useAuthStore.subscribe((state) => {
    if ((state.contextMetadata?.userId ?? null) === port.viewer) return;
    stop();
    releaseWhenIdle();
  });
  const onVisibilityChange = (): void => {
    if (document.visibilityState === "hidden") flush();
  };
  window.addEventListener("pagehide", flush);
  document.addEventListener("visibilitychange", onVisibilityChange);

  function cancelTimer(): void {
    if (timer === null) return;
    window.clearTimeout(timer);
    timer = null;
  }

  function schedule(delayMs: number): void {
    cancelTimer();
    timer = window.setTimeout(flush, delayMs);
  }

  function stop(): void {
    stopped = true;
    pending = null;
    cancelTimer();
  }

  function releaseWhenIdle(): void {
    if (!closed || released || saving || timer !== null) return;
    released = true;
    unsubscribe();
    window.removeEventListener("pagehide", flush);
    document.removeEventListener("visibilitychange", onVisibilityChange);
    port.refresh();
  }

  function flush(): void {
    cancelTimer();
    if (!saving && !stopped && pending !== null) send(pending);
    releaseWhenIdle();
  }

  function sendLater(next: PendingSave): void {
    pending ??= next;
    const delayMs = SAVE_RETRY_DELAYS_MS.at(failures);
    failures += 1;
    if (delayMs !== undefined) schedule(delayMs);
  }

  function send(next: PendingSave): void {
    pending = null;
    saving = true;
    port.save(next.content, next.press).then(
      (result) => {
        saving = false;
        if (!stopped && result === "saved") {
          failures = 0;
          flush();
          return;
        }
        if (!stopped) {
          if (result === "covered" && !port.keep((pending ?? next).content))
            sendLater(next);
          else {
            stop();
            port.refuse();
          }
        }
        releaseWhenIdle();
      },
      () => {
        saving = false;
        if (!stopped) sendLater(next);
        releaseWhenIdle();
      },
    );
  }

  return {
    change: (content, press) => {
      if (stopped) return;
      pending = { content, press };
      failures = 0;
      schedule(DRAFT_UPSERT_DEBOUNCE_MS);
    },
    close: () => {
      closed = true;
      flush();
    },
  };
}
