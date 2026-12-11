import {
  useCallback,
  useEffectEvent,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type CSSProperties,
} from "react";
import { useStore } from "zustand";
import { shallow } from "zustand/shallow";
import {
  ComposerShell,
  type ComposerShellProps,
} from "@/components/home/composer/composer-shell";
import { accountWriteLifetimeCurrent } from "@/lib/persist/preference-storage";
import { EMPTY_COMPOSER_DRAFT } from "@/stores/composer/composer-draft-store";
import {
  ComposerPromptEditor,
  type ComposerPromptEditorHandle,
  type ComposerPromptEditorProps,
} from "./composer-prompt-editor";
import { useChatComposerPlaceholder } from "./chat-composer-editor-props";
import { ComposerAttachmentDropZone } from "./composer-attachment-drop-zone";
import { SendComposerSlotContexts } from "./send-composer-slot-contexts";
import { useSendComposerSlotContexts } from "./use-send-composer-slot-contexts";
import {
  DockContext,
  registerDocks,
  type Publication,
  type RegisteredDock,
  type SendComposerDockBinding,
  type SendComposerDockPlacement,
  type ShellInput,
} from "./send-composer-dock-context";

export type {
  SendComposerDockPlacement,
  SendComposerDockSourceLease,
} from "./send-composer-dock-context";

export function SendComposerDockProvider(props: {
  readonly placements: readonly SendComposerDockPlacement[];
  readonly children: ReactNode;
}): ReactNode {
  const { placements, children } = props;
  const [registered, setRegistered] = useState(() => ({
    placements,
    records: registerDocks(placements, []),
  }));
  if (placements !== registered.placements) {
    setRegistered({
      placements,
      records: registerDocks(placements, registered.records),
    });
  }
  return (
    <DockContext value={registered.records}>
      {children}
      {registered.records.map(({ placement, record }) => (
        <SendComposerDock
          key={placement.id}
          placement={placement}
          record={record}
        />
      ))}
    </DockContext>
  );
}

export function SendComposerShell(
  props: ShellInput & {
    readonly binding: SendComposerDockBinding | null;
  },
): ReactNode {
  const { binding, shell, editor, editorRef, chat, dropTarget } = props;
  if (binding !== null) {
    return (
      <SendComposerSlot
        binding={binding}
        shell={shell}
        editor={editor}
        editorRef={editorRef}
        chat={chat}
        dropTarget={dropTarget}
      />
    );
  }
  const inline = <ComposerShell {...shell} />;
  return dropTarget === undefined ? (
    inline
  ) : (
    <ComposerAttachmentDropZone {...dropTarget}>
      {inline}
    </ComposerAttachmentDropZone>
  );
}

function SendComposerSlot({
  binding,
  shell,
  editor,
  editorRef,
  chat,
  dropTarget,
}: ShellInput & { readonly binding: SendComposerDockBinding }): ReactNode {
  const { role, record, placement } = binding;
  const contexts = useSendComposerSlotContexts();
  const [token] = useState(() => ({}));
  const destinationSlotRemoved = useEffectEvent(() =>
    placement.onDestinationSlotRemoved?.(),
  );
  useLayoutEffect(
    () => () => {
      const current = record.store.getState()[role];
      if (current?.token === token) {
        record.store.setState({ [role]: { ...current, mounted: false } });
        if (role === "chat") destinationSlotRemoved();
      }
    },
    [record, role, token],
  );
  useLayoutEffect(() => {
    const current = record.store.getState()[role];
    if (
      current?.token === token &&
      current.mounted &&
      shallow(current.shell, shell) &&
      shallow(current.editor, editor) &&
      current.editorRef === editorRef &&
      shallow(current.chat, chat) &&
      shallow(current.dropTarget, dropTarget) &&
      shallow(current.contexts, contexts)
    )
      return;
    record.store.setState({
      [role]: {
        token,
        mounted: true,
        shell,
        editor,
        editorRef,
        chat,
        dropTarget,
        contexts,
      },
    });
  }, [
    record,
    role,
    token,
    shell,
    editor,
    editorRef,
    chat,
    dropTarget,
    contexts,
  ]);
  const height = useStore(record.store, (state) => state.height);
  return (
    <div
      {...placement.anchor}
      data-send-composer-slot={placement.id}
      data-send-composer-slot-kind={role}
      aria-hidden
    >
      <div
        className="h-[var(--send-composer-slot-height)]"
        style={
          { "--send-composer-slot-height": `${height ?? 0}px` } as CSSProperties
        }
      />
    </div>
  );
}

function SendComposerDock({ placement, record }: RegisteredDock): ReactNode {
  const draft = useStore(record.store, (state) => state.draft);
  const chat = useStore(record.store, (state) => state.chat);
  const selected = placement.destination === null ? draft : chat;
  const active =
    selected?.mounted && accountWriteLifetimeCurrent(placement.lifetime)
      ? selected
      : null;
  const input = active ?? (placement.destination === null ? null : draft);
  if (input === null || !accountWriteLifetimeCurrent(placement.lifetime))
    return null;
  return (
    <MountedSendComposerDock
      record={record}
      placement={placement}
      input={input}
      active={active}
    />
  );
}

const GAP = {};
const NOOP = () => undefined;
const EMPTY_CONTENT = EMPTY_COMPOSER_DRAFT.content;
const INACTIVE_SHELL: Partial<ComposerShellProps> = {
  onDragEnter: NOOP,
  onDragLeave: NOOP,
  onDragOver: NOOP,
  onDrop: NOOP,
  dragOverlayVariant: null,
  utilityRail: null,
  attachmentsStrip: null,
  toolbar: null,
  expansion: null,
};

const INACTIVE_EDITOR: Partial<ComposerPromptEditorProps> = {
  hasPastedImageBytes: null,
  ingestPastedComposerImages: null,
  onDocumentChange: NOOP,
  onAuthoredDocumentChange: undefined,
  onUserInput: NOOP,
  onSelectionChange: NOOP,
  onSubmit: NOOP,
  onPaste: NOOP,
  onDrop: NOOP,
  onDragOver: NOOP,
  onKeyDown: undefined,
  onFocus: NOOP,
  onBlur: NOOP,
};

function MountedSendComposerDock(
  props: RegisteredDock & {
    readonly input: Publication;
    readonly active: Publication | null;
  },
): ReactNode {
  const { record, placement, input, active } = props;
  const [editor, setEditor] = useState<ComposerPromptEditorHandle | null>(null);
  const [element, setElement] = useState<HTMLDivElement | null>(null);
  const [editorReadyTick, setEditorReadyTick] = useState(0);
  const applied = useStore(record.store, (state) => state.applied);
  const onEditorReady = useCallback(
    () => setEditorReadyTick((tick) => tick + 1),
    [],
  );
  const target = active?.token ?? GAP;
  const ready =
    active !== null && applied === target && editor?.isReady() === true;

  useLayoutEffect(() => {
    if (editor === null || !editor.isReady() || applied === target) return;
    if (placement.destination !== null || applied !== null) {
      editor.dismissActiveSuggestion();
      record.pickerStore.getState().close();
      if (
        !editor.projectHostDraft(
          active?.editor.initialContent ?? EMPTY_CONTENT,
          active?.editor.initialSelection ?? null,
          true,
          {
            resetHistory: true,
            applySelection: true,
            applySelectionIfEquivalent: true,
          },
        )
      )
        return;
    }
    record.store.setState({ applied: target });
  }, [
    active,
    applied,
    editor,
    editorReadyTick,
    placement.destination,
    record,
    target,
  ]);

  const mountedEditor = ready ? editor : null;
  useImperativeHandle<
    ComposerPromptEditorHandle | null,
    ComposerPromptEditorHandle | null
  >(active?.editorRef, () => mountedEditor, [mountedEditor]);
  const notified = useRef<object | null>(null);
  useLayoutEffect(() => {
    if (!ready || notified.current === target) return;
    notified.current = target;
    active.editor.onEditorReady?.();
  }, [active, ready, target]);

  useImperativeHandle(
    placement.sourceLeaseRef,
    () => ({
      ownsEditor(draftId, candidate) {
        if (
          !ready ||
          placement.destination !== null ||
          draftId !== placement.sourceDraftId ||
          !accountWriteLifetimeCurrent(placement.lifetime)
        )
          return false;
        const source = record.store.getState().draft;
        const incarnation = candidate.getEditorIncarnation();
        return (
          source?.mounted === true &&
          source.token === target &&
          incarnation !== null &&
          incarnation === editor.getEditorIncarnation()
        );
      },
    }),
    [editor, placement, ready, record, target],
  );

  useLayoutEffect(() => {
    if (!placement.visible || element === null) return;
    const observer = new ResizeObserver(([entry]) => {
      const height =
        entry.borderBoxSize[0]?.blockSize ?? entry.contentRect.height;
      if (height !== record.store.getState().height)
        record.store.setState({ height });
    });
    observer.observe(element, { box: "border-box" });
    return () => observer.disconnect();
  }, [element, placement.visible, record]);

  const shell = input.shell;
  const dropRef = useMemo(
    () => ({ current: ready ? editor : null }),
    [editor, ready],
  );
  return (
    <div
      {...placement.wrapper}
      data-send-composer-dock={placement.id}
      aria-hidden={!placement.visible}
      hidden={!placement.visible}
      inert={!placement.visible}
    >
      <div ref={setElement}>
        <SendComposerSlotContexts values={input.contexts} placement={placement}>
          <ComposerAttachmentDropZone
            editorRef={dropRef}
            viewTabId={ready ? (active.dropTarget?.viewTabId ?? null) : null}
            hostId={active?.dropTarget?.hostId ?? ""}
          >
            <ComposerShell
              {...shell}
              pickerStore={record.pickerStore}
              {...(ready ? undefined : INACTIVE_SHELL)}
              editor={
                <DockPromptEditor
                  input={input}
                  ready={ready}
                  focused={placement.focused}
                  bindEditor={setEditor}
                  onEditorReady={onEditorReady}
                />
              }
            />
          </ComposerAttachmentDropZone>
        </SendComposerSlotContexts>
      </div>
    </div>
  );
}

function DockPromptEditor({
  input,
  ready,
  focused,
  bindEditor,
  onEditorReady,
}: {
  readonly input: Publication;
  readonly ready: boolean;
  readonly focused: boolean;
  readonly bindEditor: (editor: ComposerPromptEditorHandle | null) => void;
  readonly onEditorReady: () => void;
}): ReactNode {
  const { editor } = input;
  const chatPlaceholder = useChatComposerPlaceholder(input.chat ?? null);
  const isActive = ready && focused && editor.isActive;
  return (
    <ComposerPromptEditor
      {...editor}
      ref={bindEditor}
      onEditorReady={onEditorReady}
      placeholder={
        input.chat === undefined ? editor.placeholder : chatPlaceholder
      }
      disabled={!ready || editor.disabled}
      isActive={isActive}
      {...(ready ? undefined : INACTIVE_EDITOR)}
    />
  );
}
