import { createRef, type ReactNode, type Ref } from "react";
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { ComposerShellProps } from "@/components/home/composer/composer-shell";
import { captureAccountWriteLifetime } from "@/lib/persist/preference-storage";
import type {
  ComposerPromptEditorHandle,
  ComposerPromptEditorProps,
} from "../composer-prompt-editor";
import {
  SendComposerDockProvider,
  SendComposerShell,
  type SendComposerDockPlacement,
  type SendComposerDockSourceLease,
} from "../send-composer-dock";
import {
  useSendChatComposerDock,
  useSendComposerPickerStore,
  useSendDraftComposerDock,
  type SendComposerDockBinding,
} from "../send-composer-dock-context";
import { editableIn, editorOf, typeInto } from "./composer-editor-dom-support";

const DRAFT = "local-draft";
const TILE = {
  epicId: "accepted-epic",
  viewTabId: "epic-tab",
  chatId: "first-chat",
  tileInstanceId: "reserved-instance",
  hostId: "local-host",
};

function documentFor(text: string): JsonContent {
  return {
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "text", text }] }],
  };
}

const NOOP = (): void => undefined;
const observers = new Map<Element, ResizeObserverCallback>();

class TestResizeObserver {
  constructor(readonly callback: ResizeObserverCallback) {}

  observe(element: Element): void {
    observers.set(element, this.callback);
  }

  unobserve(element: Element): void {
    observers.delete(element);
  }

  disconnect(): void {
    for (const [element, callback] of observers) {
      if (callback === this.callback) observers.delete(element);
    }
  }
}

beforeEach(() => {
  vi.stubGlobal("ResizeObserver", TestResizeObserver);
});

afterEach(() => {
  cleanup();
  observers.clear();
  vi.unstubAllGlobals();
});

interface EditorPublisherProps {
  readonly binding: SendComposerDockBinding | null;
  readonly editorRef: Ref<ComposerPromptEditorHandle>;
  readonly content: JsonContent;
  readonly write: ComposerPromptEditorProps["onDocumentChange"];
  readonly submit: ComposerPromptEditorProps["onSubmit"];
}

function EditorPublisher({
  binding,
  editorRef,
  content,
  write,
  submit,
}: EditorPublisherProps): ReactNode {
  const pickerStore = useSendComposerPickerStore(binding);
  const shell: ComposerShellProps = {
    pickerStore,
    attachmentsStrip: null,
    toolbar: null,
    utilityRail: null,
    expansion: null,
    dragOverlayVariant: null,
    onDragOver: NOOP,
    onDrop: NOOP,
    onDragEnter: NOOP,
    onDragLeave: NOOP,
    editor: <span data-testid="ordinary-editor" />,
  };
  return (
    <SendComposerShell
      binding={binding}
      editorRef={editorRef}
      shell={shell}
      editor={{
        initialContent: content,
        initialSelection: null,
        pickerStore,
        placeholder: "Message",
        editorClassName: undefined,
        stabilizeImageAttachmentCaret: true,
        isActive: false,
        disabled: false,
        slashProviderId: "claude",
        hasPastedImageBytes: null,
        ingestPastedComposerImages: null,
        onDocumentChange: write,
        onSelectionChange: NOOP,
        onSubmit: submit,
        onPaste: NOOP,
        onDrop: NOOP,
        onDragOver: NOOP,
        onKeyDown: undefined,
        onFocus: NOOP,
        onBlur: NOOP,
        onEditorReady: null,
      }}
    />
  );
}

function sizeDock(container: HTMLElement, height: number): void {
  const dock = container.querySelector("[data-send-composer-dock]");
  const target = dock?.firstElementChild ?? null;
  if (target === null) throw new Error("the dock has no measured shell");
  const callback = observers.get(target);
  if (callback === undefined) throw new Error("the shell is not observed");
  const size = { inlineSize: 600, blockSize: height };
  act(() => {
    callback(
      [
        {
          target,
          borderBoxSize: [size],
          contentBoxSize: [size],
          devicePixelContentBoxSize: [size],
          contentRect: new DOMRect(0, 0, 600, height),
        },
      ],
      new TestResizeObserver(callback),
    );
  });
}

function DraftPublisher(
  props: Omit<EditorPublisherProps, "binding">,
): ReactNode {
  const binding = useSendDraftComposerDock(DRAFT, DRAFT);
  return <EditorPublisher {...props} binding={binding} />;
}

function ChatPublisher({
  target,
  ...props
}: Omit<EditorPublisherProps, "binding"> & {
  readonly target: typeof TILE;
}): ReactNode {
  const binding = useSendChatComposerDock(target, target.hostId);
  return <EditorPublisher {...props} binding={binding} />;
}

describe("foreground Send composer dock", () => {
  it("keeps the editor and its parent, fences the gap, and adopts only the reserved chat slot", () => {
    const startRef = createRef<ComposerPromptEditorHandle>();
    const chatRef = createRef<ComposerPromptEditorHandle>();
    const sourceLeaseRef = createRef<SendComposerDockSourceLease>();
    const onDestinationSlotRemoved = vi.fn();
    const startWrite = vi.fn();
    const chatWrite = vi.fn();
    const startSubmit = vi.fn();
    const chatSubmit = vi.fn();
    const placement: SendComposerDockPlacement = {
      id: "send",
      sourceDraftId: DRAFT,
      lifetime: captureAccountWriteLifetime(),
      destination: null,
      visible: true,
      focused: true,
      wrapper: {},
      sourceLeaseRef,
      onDestinationSlotRemoved,
    };
    const accepted = { ...placement, destination: TILE };
    const chatContent = documentFor("chat draft");
    const chatProps = {
      editorRef: chatRef,
      content: chatContent,
      write: chatWrite,
      submit: chatSubmit,
    };
    const mounted = render(
      <SendComposerDockProvider placements={[placement]} children={null} />,
    );
    expect(sourceLeaseRef.current).toBeNull();
    mounted.rerender(
      <SendComposerDockProvider placements={[placement]}>
        <DraftPublisher
          editorRef={startRef}
          content={documentFor("send")}
          write={startWrite}
          submit={startSubmit}
        />
      </SendComposerDockProvider>,
    );
    const input = editableIn(mounted.container);
    const parent = input.parentElement;
    sizeDock(mounted.container, 120);
    expect(
      mounted.container
        .querySelector<HTMLElement>(
          '[data-send-composer-slot-kind="draft"] > div',
        )
        ?.style.getPropertyValue("--send-composer-slot-height"),
    ).toBe("120px");
    const start = startRef.current;
    if (start === null)
      throw new Error("the Start controller did not get its editor");
    const incarnation = start.getEditorIncarnation();
    expect(sourceLeaseRef.current?.ownsEditor(DRAFT, start)).toBe(true);
    expect(sourceLeaseRef.current?.ownsEditor("second-draft", start)).toBe(
      false,
    );
    typeInto(input, " this{Enter}");
    expect(input.textContent).toBe("send this");
    expect(startWrite).toHaveBeenCalledOnce();
    expect(startSubmit).toHaveBeenCalledOnce();
    const delayedPath = start.beginPathInsertion();
    if (delayedPath === null) throw new Error("could not start path insertion");

    mounted.rerender(
      <SendComposerDockProvider placements={[accepted]} children={null} />,
    );
    expect(editableIn(mounted.container)).toBe(input);
    expect(input.parentElement).toBe(parent);
    expect(input.textContent).toBe("");
    expect(input.getAttribute("contenteditable")).toBe("false");
    expect(startRef.current).toBeNull();
    expect(sourceLeaseRef.current?.ownsEditor(DRAFT, start)).toBe(false);
    expect(onDestinationSlotRemoved).not.toHaveBeenCalled();
    typeInto(input, "{Enter}");
    expect(startSubmit).toHaveBeenCalledOnce();

    mounted.rerender(
      <SendComposerDockProvider placements={[accepted]}>
        <ChatPublisher
          {...chatProps}
          target={{ ...TILE, tileInstanceId: "different" }}
        />
      </SendComposerDockProvider>,
    );
    expect(input.getAttribute("contenteditable")).toBe("false");
    expect(chatRef.current).toBeNull();

    mounted.rerender(
      <SendComposerDockProvider placements={[accepted]}>
        <ChatPublisher {...chatProps} target={TILE} />
      </SendComposerDockProvider>,
    );
    expect(chatRef.current?.getEditorIncarnation()).toBe(incarnation);
    expect(editableIn(mounted.container)).toBe(input);
    expect(input.parentElement).toBe(parent);
    expect(input.getAttribute("contenteditable")).toBe("true");
    expect(input.textContent).toBe("chat draft");
    sizeDock(mounted.container, 150);
    expect(
      mounted.container
        .querySelector<HTMLElement>(
          '[data-send-composer-slot-kind="chat"] > div',
        )
        ?.style.getPropertyValue("--send-composer-slot-height"),
    ).toBe("150px");
    expect(chatWrite).not.toHaveBeenCalled();
    act(() => {
      expect(delayedPath(["/old-draft/file.txt"])).toBe(false);
      expect(editorOf(input).commands.undo()).toBe(false);
    });
    typeInto(input, " next{Enter}");
    expect(input.textContent).toBe("chat draft next");
    expect(chatWrite).toHaveBeenCalledOnce();
    expect(chatSubmit).toHaveBeenCalledOnce();
    expect(startWrite).toHaveBeenCalledOnce();
    expect(startSubmit).toHaveBeenCalledOnce();

    mounted.rerender(
      <SendComposerDockProvider placements={[accepted]} children={null} />,
    );
    expect(onDestinationSlotRemoved).toHaveBeenCalledOnce();
    expect(chatRef.current).toBeNull();
    expect(input.getAttribute("contenteditable")).toBe("false");
  });
});
