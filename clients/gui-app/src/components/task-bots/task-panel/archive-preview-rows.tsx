import {
  use,
  useCallback,
  useLayoutEffect,
  useRef,
  type ReactNode,
} from "react";
import { Archive, ChevronDown } from "lucide-react";
import type { ArchivedThreadPreviewParent } from "@traycer/protocol/host/epic/archived-thread-preview";
import { Button } from "@/components/ui/button";
import { displayTitle } from "@/lib/display-title";
import { previewParentKey, type ThreadPreview } from "./archive-thread-session";
import { TaskPanelScrollerContext } from "./task-rail-context";
import { useTaskPanelDrawerClose } from "./task-panel-drawer-context";
import type { VirtualRowPinStore } from "./task-panel-virtual-row-pins";
import type { PanelVirtualRow } from "./task-panel-virtual-list";

interface FocusRequest {
  readonly key: string;
  readonly parentId: string;
  readonly index: number;
  readonly button: HTMLElement;
}

type FocusNext = (request: FocusRequest) => void;

// The virtualizer measures a parent slot, while React keys the content
// inside it by chat. Withholding a title must not discard offscreen heights.
function threadSlot(parentKey: string, index: number): string {
  return `preview-thread:${parentKey}:${String(index)}`;
}

function focusDestination(
  action: FocusRequest,
  group: ThreadPreview | undefined,
) {
  if (group?.status !== "ready") return null;
  if (action.index < group.rows.length)
    return {
      key: threadSlot(action.key, action.index),
      selector: '[tabindex="-1"]',
    };
  if (group.rows.length === 0)
    return {
      key: `bot:${action.parentId}`,
      selector: 'button:enabled, [tabindex="-1"]',
    };
  return null;
}

function usePreviewKeyboardFocus(
  entries: ReadonlyMap<string, ThreadPreview> | undefined,
  pins: VirtualRowPinStore,
): FocusNext {
  const scroller = use(TaskPanelScrollerContext);
  const pending = useRef<FocusRequest | null>(null);
  // The new row can be far outside overscan by the time the page arrives.
  // A pin forces the virtualizer to mount it on the next commit.
  const release = useRef<(() => void) | null>(null);
  useLayoutEffect(
    () => () => {
      release.current?.();
      release.current = null;
    },
    [],
  );
  useLayoutEffect(() => {
    const action = pending.current;
    if (!action) return;
    const group = entries?.get(action.key);
    if (group?.status === "loading") return;
    const destination = focusDestination(action, group);
    if (
      destination &&
      scroller &&
      (document.activeElement === action.button ||
        (!action.button.isConnected &&
          document.activeElement === document.body))
    ) {
      const { key, selector } = destination;
      const target = scroller
        .querySelector<HTMLElement>(`[data-row-key="${CSS.escape(key)}"]`)
        ?.querySelector<HTMLElement>(selector);
      if (!target && !release.current) {
        release.current = pins.pin(key);
        return;
      }
      target?.focus();
      target?.scrollIntoView({ block: "nearest" });
    }
    pending.current = null;
    release.current?.();
    release.current = null;
  });
  return useCallback((request: FocusRequest) => {
    pending.current = request;
  }, []);
}

function previewAction(props: {
  readonly inDrawer: boolean;
  readonly id: string;
  readonly parentId: string;
  readonly title: string;
  readonly preview: ThreadPreview;
  readonly focusNext: FocusNext;
}): ReactNode {
  const { preview, title, inDrawer } = props;
  const retry = preview.status === "retry" || preview.retrying;
  const label = retry ? "Retry" : "Show more threads";
  return (
    <div className="ms-5.5 mb-1">
      <Button
        type="button"
        variant="ghost"
        size={inDrawer ? "touch" : "xs"}
        aria-label={`${label} for ${displayTitle(title, "bot")}`}
        aria-disabled={preview.status === "loading"}
        aria-busy={preview.status === "loading"}
        onClick={(event) => {
          if (preview.status === "loading") return;
          if (event.detail === 0)
            props.focusNext({
              key: props.id,
              parentId: props.parentId,
              index: preview.rows.length,
              button: event.currentTarget,
            });
          preview.read();
        }}
      >
        {retry ? null : <ChevronDown aria-hidden />}
        {label}
      </Button>
    </div>
  );
}

export type AppendPreviewRows = (
  rows: PanelVirtualRow[],
  parent: ArchivedThreadPreviewParent,
  title: string,
  preview: ThreadPreview,
) => void;

export function hasPreviewAction(preview: ThreadPreview): boolean {
  return preview.more || preview.status === "retry" || preview.retrying;
}

// A preview supplies display text only. It must not enter the chat lookup,
// action, reveal or bulk membership maps.
export function useAppendPreviewRows(
  entries: ReadonlyMap<string, ThreadPreview> | undefined,
  pins: VirtualRowPinStore,
): AppendPreviewRows {
  const focusNext = usePreviewKeyboardFocus(entries, pins);
  const inDrawer = useTaskPanelDrawerClose() !== null;
  return useCallback<AppendPreviewRows>(
    (rows, parent, title, preview) => {
      const id = previewParentKey(parent);
      for (let index = 0; index < preview.layout.threads; index++) {
        const row = preview.rows.at(index);
        rows.push({
          key: threadSlot(id, index),
          nodeId: null,
          estimate: 29,
          content: row ? (
            <div
              key={row.chatId}
              tabIndex={-1}
              data-testid="task-panel-archive-preview-thread"
              data-chat-id={row.chatId}
              className="text-muted-foreground ms-5.5 me-1.5 mb-1 flex min-w-0 items-center gap-1.5 px-2 py-1 text-sm"
            >
              <Archive aria-label="Archived" className="size-3.5 shrink-0" />
              <span className="truncate">
                {displayTitle(row.title, "thread")}
              </span>
            </div>
          ) : (
            <div
              data-testid="task-panel-archive-preview-placeholder"
              aria-hidden="true"
              className="mb-1 py-1 text-sm"
            >
              <div className="h-[1lh]" />
            </div>
          ),
        });
      }
      const actionable = hasPreviewAction(preview);
      if (actionable || preview.layout.action) {
        rows.push({
          key: `preview-action:${id}`,
          nodeId: null,
          estimate: 29,
          content: actionable ? (
            previewAction({
              id,
              parentId: parent.chatId,
              title,
              preview,
              focusNext,
              inDrawer,
            })
          ) : (
            <div
              aria-hidden="true"
              className={inDrawer ? "mb-1 h-11" : "mb-1 h-6"}
            />
          ),
        });
      }
    },
    [focusNext, inDrawer],
  );
}
