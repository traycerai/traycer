import {
  editorOverlayAttachment,
  observeEditorOverlay,
  readEditorOverlayAnchor,
  useEditorOverlayState,
} from "../editor-overlay-scope";
import { EditorOverlayPortal } from "../editor-overlay-portal";
import type { Editor } from "@tiptap/react";
import { BubbleMenu } from "@tiptap/react/menus";
import { NodeSelection } from "@tiptap/pm/state";
import { CellSelection } from "@tiptap/pm/tables";
import {
  Bold,
  ChevronDown,
  Code,
  CodeSquare,
  Heading1,
  Heading2,
  Heading3,
  Italic,
  List,
  ListOrdered,
  ListTodo,
  Link,
  MessageSquarePlus,
  Quote,
  Strikethrough,
} from "lucide-react";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { observeArtifactEditorEditable } from "@/editor-core/editor-editability";
import {
  artifactToolbarPluginKey,
  createArtifactToolbarOptions,
  hideArtifactToolbar,
  showArtifactToolbar,
} from "./artifact-toolbar-position";
import { ToolbarActionButton } from "./toolbar-action-button";
import { ToolbarButton } from "./toolbar-button";
import { ARTIFACT_LINK_CREATE_EVENT } from "../links/artifact-link-popover";
import { canUseArtifactLinkControl } from "../links/artifact-link-selection";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";
import { isMac } from "@/lib/keybindings/platform";
import { shortcutHintsVisible } from "@/lib/keybindings/shortcut-hints";

// Toolbar button labels double as their tooltip text, so the chord is part of
// the label rather than a separate chip. Where shortcut hints are suppressed
// the plain action name is what remains.
function linkToolbarLabel(): string {
  if (!shortcutHintsVisible()) return "Link";
  return isMac() ? "Link (⌘K)" : "Link (Ctrl+K)";
}

// The visible word stays "Comment"; only the hover text carries the chord.
function commentToolbarTooltip(): string | null {
  if (!shortcutHintsVisible()) return null;
  // Same platform branch as the link label: the chord is `Mod-Alt-m`, so it is
  // Ctrl+Alt+M everywhere that is not a Mac.
  return isMac() ? "Comment (⌘⌥M)" : "Comment (Ctrl+Alt+M)";
}

export interface ArtifactCommentAction {
  /** Snap the current selection into a draft and open the floating
   *  composer. The host wires this to its tile-scoped draft creator. */
  readonly onStart: () => void;
}

export interface ArtifactSendToAction {
  /**
   * The host's Send to button for the selection. Its list opens inside
   * `menuContainer`, the bar itself, so focus can move into it while the bar
   * stays open.
   */
  readonly render: (menuContainer: HTMLElement | null) => ReactNode;
}

export interface ArtifactToolbarProps {
  readonly editor: Editor;
  readonly className: string | undefined;
  /**
   * Tile-owned scroll container. The bubble-menu plugin listens to this
   * element so the toolbar stays anchored while the tile body scrolls, and
   * its width is what decides whether the formatting groups fit.
   */
  readonly scrollTarget: HTMLElement | null;
  /**
   * Pass `null` for tiles whose artifact type doesn't support comments
   * (chat). When non-null, the bubble bar shows the Comment action on every
   * non-collapsed selection - including for viewers, who can comment but
   * not format.
   */
  readonly commentAction: ArtifactCommentAction | null;
  /**
   * Pass `null` for tiles whose content cannot be sent to a chat. When
   * non-null, the bar shows the Send to button beside Comment, under the same
   * rules.
   */
  readonly sendToAction: ArtifactSendToAction | null;
  /**
   * Hide the selection bubble while a higher-priority selection surface owns
   * the range, e.g. the comment draft composer or the link popover.
   * This keeps the interaction model single-modal: selection menu -> one
   * follow-up surface, never both.
   */
  readonly suppressBubbleMenu: boolean;
  /**
   * The row under a phone's tile that holds the bar, clear of the Cut and Copy
   * bar the phone itself puts beside a selection. `null` floats the bar over
   * the selection.
   */
  readonly dock: HTMLElement | null;
}

interface ToolbarState {
  readonly isBold: boolean;
  readonly isItalic: boolean;
  readonly isStrike: boolean;
  readonly isHeading1: boolean;
  readonly isHeading2: boolean;
  readonly isHeading3: boolean;
  readonly isBulletList: boolean;
  readonly isOrderedList: boolean;
  readonly isTaskList: boolean;
  readonly isBlockquote: boolean;
  readonly isCodeBlock: boolean;
  readonly isCodeInline: boolean;
  readonly isLink: boolean;
  readonly canUseLinkControl: boolean;
}

function selectToolbarState({ editor }: { editor: Editor }): ToolbarState {
  return {
    isBold: editor.isActive("bold"),
    isItalic: editor.isActive("italic"),
    isStrike: editor.isActive("strike"),
    isHeading1: editor.isActive("heading", { level: 1 }),
    isHeading2: editor.isActive("heading", { level: 2 }),
    isHeading3: editor.isActive("heading", { level: 3 }),
    isBulletList: editor.isActive("bulletList"),
    isOrderedList: editor.isActive("orderedList"),
    isTaskList: editor.isActive("taskList"),
    isBlockquote: editor.isActive("blockquote"),
    isCodeBlock: editor.isActive("codeBlock"),
    isCodeInline: editor.isActive("code"),
    isLink: editor.isActive("link"),
    canUseLinkControl: canUseArtifactLinkControl(editor),
  };
}

/**
 * Room the bar keeps from the tile's edges before the formatting groups fold
 * into their overflow: the bubble plugin's own flip/shift padding on each side
 * (`createArtifactToolbarOptions`), plus a little so the bar never sits flush.
 */
const TOOLBAR_EDGE_INSET_PX = 16;

/**
 * Floating bubble-menu formatting toolbar. Rides on `@tiptap/react/menus`'s
 * `BubbleMenu`, which positions the menu above the current selection via
 * Floating UI and hides whenever the selection is collapsed. The benefit
 * over a sticky bar is that the menu is only present when the user is
 * actively formatting - it stays out of the way while reading or drafting
 * and appears exactly where the caret is.
 *
 * Two kinds of control live here, and they are eligible on different terms:
 *
 * - Formatting TOGGLES (icon-only `ToolbarButton`s) apply to editable prose.
 *   They are not rendered at all for a viewer, nor inside a code block where
 *   the schema would reject them - dead, disabled buttons are exactly the
 *   width a narrow tile cannot spare.
 * - ACTIONS (Comment, and the host's Send to button) apply to any selection
 *   anyone can make, code included. They carry their words on screen because
 *   two speech-bubble icons are not tellable apart otherwise, and the words
 *   are the last thing this bar gives up: when the tile is too narrow for
 *   everything, the formatting groups fold into one "Aa" overflow menu first.
 *
 * Active state is driven by the attachment-scoped selector so the subscription stays
 * selector-scoped; the host editor sets `shouldRerenderOnTransaction: false`
 * for view cost, which would otherwise prevent the bar from reflecting
 * toggle state without a full re-render.
 *
 * History (undo/redo) lives on the Yjs undo manager and is driven via
 * keyboard (⌘Z / ⌘⇧Z); it is intentionally not exposed in the bubble bar.
 */
export function ArtifactToolbar(props: ArtifactToolbarProps) {
  const {
    editor,
    className,
    scrollTarget,
    commentAction,
    sendToAction,
    suppressBubbleMenu,
    dock,
  } = props;

  const state = useEditorOverlayState(editor, selectToolbarState);

  useLayoutEffect(
    () => observeEditorOverlay(editor, () => () => hideArtifactToolbar(editor)),
    [editor],
  );

  const subscribeEditable = useCallback(
    (notify: () => void) => observeArtifactEditorEditable(editor, notify),
    [editor],
  );
  const editable = useSyncExternalStore(
    subscribeEditable,
    () => editor.isEditable,
    () => false,
  );
  const hasActions = commentAction !== null || sendToAction !== null;
  const showFormatting = editable && state !== null && !state.isCodeBlock;
  const bubbleMenuOptions = useMemo(
    () => createArtifactToolbarOptions(scrollTarget),
    [scrollTarget],
  );
  const canShowToolbar = useCallback(
    (currentEditor: Editor, from: number, to: number): boolean => {
      if (editorOverlayAttachment(currentEditor) === null) return false;
      // A viewer gets the bar only for what a viewer can do with it.
      if (!currentEditor.isEditable && !hasActions) return false;
      // Hide over atom blocks: text formatting does not apply to images, and
      // diagrams ship their own floating toolbars.
      if (currentEditor.isActive("mermaidBlock")) return false;
      if (currentEditor.isActive("uiPreviewBlock")) return false;
      if (currentEditor.isActive("image")) return false;
      if (currentEditor.state.selection instanceof NodeSelection) return false;
      // A table cell selection is not the `from..to` interval the actions
      // would quote or annotate, so neither kind of control fits it.
      if (currentEditor.state.selection instanceof CellSelection) return false;
      if (from === to) return false;
      // Inside a code block inline formatting would be rejected by the schema,
      // but the actions still apply - code is the one thing people most want
      // to send to an agent. The bar renders actions-only there.
      if (currentEditor.isActive("codeBlock")) return hasActions;
      return true;
    },
    [hasActions],
  );
  const shouldShow = useCallback(
    ({
      editor: currentEditor,
      from,
      to,
    }: {
      readonly editor: Editor;
      readonly from: number;
      readonly to: number;
    }): boolean => {
      // Keep BubbleMenu mounted for the editor's lifetime. Unmounting it
      // unregisters its ProseMirror plugin and reconfigures the state; with
      // ySync that can emit a full-document replacement transaction.
      return !suppressBubbleMenu && canShowToolbar(currentEditor, from, to);
    },
    [canShowToolbar, suppressBubbleMenu],
  );

  const previouslySuppressedRef = useRef(suppressBubbleMenu);
  useEffect(() => {
    const previouslySuppressed = previouslySuppressedRef.current;
    previouslySuppressedRef.current = suppressBubbleMenu;
    if (suppressBubbleMenu) {
      hideArtifactToolbar(editor);
      return;
    }
    if (!previouslySuppressed) return;
    const { from, to } = editor.state.selection;
    if (canShowToolbar(editor, from, to)) showArtifactToolbar(editor);
  }, [canShowToolbar, editor, suppressBubbleMenu]);

  const { toolbarRef, toolbar, compact, maxWidth } = useCompactToolbar(
    scrollTarget,
    showFormatting,
  );
  useKeepSelectionInView(editor, scrollTarget, dock === null ? null : toolbar);

  // Focus the editor after a button click so the selection does not collapse
  // through the button's momentary focus steal (which would dismiss the menu).
  const run = (fn: () => void): void => {
    const view = readEditorOverlayAnchor(editor, (view) => view);
    if (view === null || !editor.isEditable) return;
    fn();
    if (!view.isDestroyed) view.focus();
  };

  // `style` lands on BubbleMenu's positioned wrapper, not the inner toolbar.
  // Keep z-index 40 below the shared Dialog overlay/content at z-50, including
  // future dialogs that opt out of Radix's default focus transfer.
  return (
    <BubbleMenu
      editor={editor}
      pluginKey={artifactToolbarPluginKey}
      options={bubbleMenuOptions}
      shouldShow={shouldShow}
      appendTo={dock ?? undefined}
      // Docked, the bar is a row of its container, over the place and the
      // visibility the plugin writes on it for a bar beside the selection.
      className={dock === null ? "z-40" : "static! visible! w-full!"}
    >
      {/* Keep the plugin registered; all of its actual controls are scoped. */}
      <EditorOverlayPortal editor={editor}>
        <div
          ref={toolbarRef}
          role="toolbar"
          aria-label="Editor formatting"
          data-compact={compact ? "true" : "false"}
          // The phone app closes the keyboard on a tap outside the text, which
          // would end the selection, and the bar with it, before the tap's
          // click. A tap in here is part of working on the text.
          data-text-entry-popup=""
          className={cn(
            dock === null
              ? (className ?? "tc-editor-bubble-menu")
              : "flex w-full items-center gap-0.5 px-2 pt-1 [&_button]:h-10 [&_button]:min-w-10",
          )}
          style={maxWidth === null ? undefined : { maxWidth }}
        >
          {showFormatting ? (
            <FormattingControls
              editor={editor}
              state={state}
              compact={compact}
              portalContainer={toolbar}
              run={run}
            />
          ) : null}
          {hasActions ? (
            <>
              {showFormatting ? (
                <div
                  className="tc-editor-toolbar-separator"
                  aria-hidden="true"
                />
              ) : null}
              <div className="tc-editor-toolbar-group" data-group="actions">
                {commentAction !== null ? (
                  <ToolbarActionButton
                    icon={
                      <MessageSquarePlus
                        className="size-4"
                        aria-hidden="true"
                      />
                    }
                    label="Comment"
                    tooltip={commentToolbarTooltip()}
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => {
                      readEditorOverlayAnchor(editor, commentAction.onStart);
                    }}
                    className="tc-editor-toolbar-action"
                  />
                ) : null}
                {sendToAction !== null ? (
                  <SendToSlot
                    editor={editor}
                    action={sendToAction}
                    menuContainer={toolbar}
                  />
                ) : null}
              </div>
            </>
          ) : null}
        </div>
      </EditorOverlayPortal>
    </BubbleMenu>
  );
}

/** How long after the page last gave up height its keyboard is at rest. */
const KEYBOARD_SETTLE_MS = 800;

/** Room kept around the selection for the phone's own handles. */
const SELECTION_HANDLE_PX = 40;

/**
 * A phone's keyboard rises as words are held, and the docked bar with it, over
 * words low on the page. While the bar is up, keeps the end of the selection
 * the reader moves in view as the page gives up that height.
 */
function useKeepSelectionInView(
  editor: Editor,
  scroller: HTMLElement | null,
  dockedBar: HTMLElement | null,
): void {
  useEffect(() => {
    if (scroller === null || dockedBar === null) return;
    let settledAt = 0;
    const bringIntoView = (): void => {
      if (!dockedBar.isConnected) return;
      const head = readEditorOverlayAnchor(editor, (view) =>
        view.coordsAtPos(view.state.selection.head),
      );
      if (head === null) return;
      const room = scroller.getBoundingClientRect();
      const hiddenBelow = head.bottom + SELECTION_HANDLE_PX - room.bottom;
      const hiddenAbove = room.top + SELECTION_HANDLE_PX - head.top;
      if (hiddenBelow > 0) scroller.scrollBy(0, hiddenBelow);
      else if (hiddenAbove > 0) scroller.scrollBy(0, -hiddenAbove);
    };
    const observer = new ResizeObserver(() => {
      settledAt = performance.now() + KEYBOARD_SETTLE_MS;
      bringIntoView();
    });
    // An iPhone scrolls to the words itself as its keyboard rises, by where
    // they were before this did, and so scrolls them out at the top.
    const onScroll = (): void => {
      if (performance.now() < settledAt) bringIntoView();
    };
    observer.observe(scroller);
    scroller.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      observer.disconnect();
      scroller.removeEventListener("scroll", onScroll);
    };
  }, [editor, scroller, dockedBar]);
}

/**
 * The host's Send to button, there only while the editor has a selection: the
 * bar stays mounted for the editor's lifetime, and the button reads the task's
 * chats, which change on every streamed reply.
 */
function SendToSlot(props: {
  readonly editor: Editor;
  readonly action: ArtifactSendToAction;
  readonly menuContainer: HTMLElement | null;
}): ReactNode {
  const hasSelection = useEditorOverlayState(props.editor, selectHasSelection);
  return hasSelection === true
    ? props.action.render(props.menuContainer)
    : null;
}

function selectHasSelection({ editor }: { editor: Editor }): boolean {
  return !editor.state.selection.empty;
}

/**
 * Decides whether the formatting groups fit beside the actions, and how wide
 * the bar may be once they cannot fold any further.
 *
 * The full bar's width is measured whenever it is laid out un-folded, and
 * compared against the tile's scroll container. Folding never re-measures
 * (the folded bar is narrower, and measuring it would keep the bar folded
 * forever), so the remembered full width is the hysteresis: the bar unfolds
 * exactly when the tile is wide enough for what it last measured.
 *
 * Once folded, or with no formatting to fold, the bar is held to the tile's
 * width, and the host's Send to button shortens its recipient's name to fit.
 * An un-folded bar is never held, so what is measured is its full width.
 */
function useCompactToolbar(
  scrollTarget: HTMLElement | null,
  showFormatting: boolean,
): {
  readonly toolbarRef: (element: HTMLDivElement | null) => void;
  readonly toolbar: HTMLDivElement | null;
  readonly compact: boolean;
  /** The width the bar is held to; `null` while it is not held. */
  readonly maxWidth: number | null;
} {
  const [toolbar, setToolbar] = useState<HTMLDivElement | null>(null);
  const [tooNarrow, setTooNarrow] = useState(false);
  const [available, setAvailable] = useState<number | null>(null);
  const fullWidthRef = useRef<number | null>(null);
  // Nothing to fold when the formatting groups are not rendered at all.
  const compact = showFormatting && tooNarrow;

  useEffect(() => {
    if (scrollTarget === null || toolbar === null) return;
    // `observe` delivers an initial notification, so the first evaluation
    // happens through the observer rather than as a synchronous state write.
    const evaluate = (): void => {
      const width = scrollTarget.clientWidth - TOOLBAR_EDGE_INSET_PX * 2;
      if (compact || !showFormatting) setAvailable(width);
      if (!showFormatting) return;
      // The bubble plugin detaches the bar while hidden; a zero-width read is
      // "not laid out", never "fits in nothing".
      if (!compact && toolbar.offsetWidth > 0) {
        fullWidthRef.current = toolbar.offsetWidth;
      }
      const fullWidth = fullWidthRef.current;
      if (fullWidth === null) return;
      setTooNarrow(width < fullWidth);
    };
    const observer = new ResizeObserver(evaluate);
    observer.observe(scrollTarget);
    observer.observe(toolbar);
    return () => observer.disconnect();
  }, [compact, scrollTarget, showFormatting, toolbar]);

  return {
    toolbarRef: setToolbar,
    toolbar,
    compact,
    maxWidth: compact || !showFormatting ? available : null,
  };
}

interface FormattingControlsProps {
  readonly editor: Editor;
  readonly state: ToolbarState;
  readonly compact: boolean;
  readonly portalContainer: HTMLElement | null;
  readonly run: (fn: () => void) => void;
}

interface FormattingCommand {
  readonly id: string;
  readonly icon: ReactNode;
  readonly label: string;
  readonly active: boolean;
  readonly disabled: boolean;
  /**
   * Keep the pointer from moving focus to the button. Only the link control
   * needs it: its popover takes focus itself and must find the selection
   * still there; every other command refocuses the editor through `run`.
   */
  readonly keepsEditorFocus: boolean;
  readonly onSelect: () => void;
}

interface FormattingGroup {
  readonly id: string;
  readonly commands: ReadonlyArray<FormattingCommand>;
}

function formattingGroups(
  editor: Editor,
  state: ToolbarState,
  run: (fn: () => void) => void,
): ReadonlyArray<FormattingGroup> {
  const chain = () => editor.chain();
  return [
    {
      id: "heading",
      commands: [
        {
          id: "h1",
          icon: <Heading1 className="size-4" aria-hidden="true" />,
          label: "Heading 1",
          active: state.isHeading1,
          disabled: false,
          keepsEditorFocus: false,
          onSelect: () => run(() => chain().toggleHeading({ level: 1 }).run()),
        },
        {
          id: "h2",
          icon: <Heading2 className="size-4" aria-hidden="true" />,
          label: "Heading 2",
          active: state.isHeading2,
          disabled: false,
          keepsEditorFocus: false,
          onSelect: () => run(() => chain().toggleHeading({ level: 2 }).run()),
        },
        {
          id: "h3",
          icon: <Heading3 className="size-4" aria-hidden="true" />,
          label: "Heading 3",
          active: state.isHeading3,
          disabled: false,
          keepsEditorFocus: false,
          onSelect: () => run(() => chain().toggleHeading({ level: 3 }).run()),
        },
      ],
    },
    {
      id: "mark",
      commands: [
        {
          id: "bold",
          icon: <Bold className="size-4" aria-hidden="true" />,
          label: "Bold",
          active: state.isBold,
          disabled: false,
          keepsEditorFocus: false,
          onSelect: () => run(() => chain().toggleBold().run()),
        },
        {
          id: "italic",
          icon: <Italic className="size-4" aria-hidden="true" />,
          label: "Italic",
          active: state.isItalic,
          disabled: false,
          keepsEditorFocus: false,
          onSelect: () => run(() => chain().toggleItalic().run()),
        },
        {
          id: "strike",
          icon: <Strikethrough className="size-4" aria-hidden="true" />,
          label: "Strikethrough",
          active: state.isStrike,
          disabled: false,
          keepsEditorFocus: false,
          onSelect: () => run(() => chain().toggleStrike().run()),
        },
        {
          id: "link",
          icon: <Link className="size-4" aria-hidden="true" />,
          label: linkToolbarLabel(),
          active: state.isLink,
          disabled: !state.canUseLinkControl,
          keepsEditorFocus: true,
          // The link popover owns focus from here; it listens on the editor
          // root for this event and positions itself over the selection.
          onSelect: () => {
            readEditorOverlayAnchor(editor, (view) =>
              view.dom.dispatchEvent(
                new CustomEvent(ARTIFACT_LINK_CREATE_EVENT, { bubbles: true }),
              ),
            );
          },
        },
      ],
    },
    {
      id: "list",
      commands: [
        {
          id: "bullet",
          icon: <List className="size-4" aria-hidden="true" />,
          label: "Bullet list",
          active: state.isBulletList,
          disabled: false,
          keepsEditorFocus: false,
          onSelect: () => run(() => chain().toggleBulletList().run()),
        },
        {
          id: "ordered",
          icon: <ListOrdered className="size-4" aria-hidden="true" />,
          label: "Numbered list",
          active: state.isOrderedList,
          disabled: false,
          keepsEditorFocus: false,
          onSelect: () => run(() => chain().toggleOrderedList().run()),
        },
        {
          id: "task",
          icon: <ListTodo className="size-4" aria-hidden="true" />,
          label: "Task list",
          active: state.isTaskList,
          disabled: false,
          keepsEditorFocus: false,
          onSelect: () => run(() => chain().toggleTaskList().run()),
        },
      ],
    },
    {
      id: "block",
      commands: [
        {
          id: "quote",
          icon: <Quote className="size-4" aria-hidden="true" />,
          label: "Quote",
          active: state.isBlockquote,
          disabled: false,
          keepsEditorFocus: false,
          onSelect: () => run(() => chain().toggleBlockquote().run()),
        },
        {
          id: "code",
          icon: <Code className="size-4" aria-hidden="true" />,
          label: "Inline code",
          active: state.isCodeInline,
          disabled: false,
          keepsEditorFocus: false,
          onSelect: () => run(() => chain().toggleCode().run()),
        },
        {
          id: "code-block",
          icon: <CodeSquare className="size-4" aria-hidden="true" />,
          label: "Code block",
          active: state.isCodeBlock,
          disabled: false,
          keepsEditorFocus: false,
          onSelect: () => run(() => chain().toggleCodeBlock().run()),
        },
      ],
    },
  ];
}

/**
 * The formatting toggles, either laid out as groups or folded into one menu.
 *
 * The folded menu portals into the toolbar so focus can move into it while
 * the selection bubble remains open. The toolbar owns this container:
 * EditorContent can move nodes out of its own host during detachment.
 */
function FormattingControls(props: FormattingControlsProps) {
  const { editor, state, compact, portalContainer, run } = props;
  const groups = formattingGroups(editor, state, run);
  const [menuOpen, setMenuOpen] = useState(false);
  if (!compact) {
    return (
      <>
        {groups.map((group, index) => (
          <FormattingGroupButtons
            key={group.id}
            group={group}
            trailingSeparator={index < groups.length - 1}
          />
        ))}
      </>
    );
  }

  return (
    <DropdownMenu modal={false} open={menuOpen} onOpenChange={setMenuOpen}>
      <DropdownMenuTrigger asChild>
        <ToolbarActionButton
          icon={
            <ChevronDown
              className="order-last size-3.5 text-muted-foreground"
              aria-hidden="true"
            />
          }
          label="Aa"
          tooltip="Formatting"
          aria-label="Formatting"
          aria-haspopup="menu"
          aria-expanded={menuOpen}
          className="tc-editor-toolbar-action"
        />
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="start"
        container={portalContainer}
        className="min-w-44"
      >
        {groups.map((group, index) => (
          <FormattingGroupItems
            key={group.id}
            group={group}
            trailingSeparator={index < groups.length - 1}
          />
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function FormattingGroupButtons(props: {
  readonly group: FormattingGroup;
  readonly trailingSeparator: boolean;
}) {
  return (
    <>
      <div className="tc-editor-toolbar-group" data-group={props.group.id}>
        {props.group.commands.map((command) => (
          <ToolbarButton
            key={command.id}
            icon={command.icon}
            label={command.label}
            active={command.active}
            disabled={command.disabled}
            onMouseDown={
              command.keepsEditorFocus
                ? (event) => event.preventDefault()
                : undefined
            }
            onClick={command.onSelect}
            className="tc-editor-toolbar-button"
          />
        ))}
      </div>
      {props.trailingSeparator ? (
        <div className="tc-editor-toolbar-separator" aria-hidden="true" />
      ) : null}
    </>
  );
}

function FormattingGroupItems(props: {
  readonly group: FormattingGroup;
  readonly trailingSeparator: boolean;
}) {
  return (
    <>
      {props.group.commands.map((command) => (
        <DropdownMenuItem
          key={command.id}
          disabled={command.disabled}
          data-active={command.active ? "true" : "false"}
          onSelect={command.onSelect}
        >
          {command.icon}
          <span className="min-w-0 flex-1 truncate">{command.label}</span>
        </DropdownMenuItem>
      ))}
      {props.trailingSeparator ? <DropdownMenuSeparator /> : null}
    </>
  );
}
