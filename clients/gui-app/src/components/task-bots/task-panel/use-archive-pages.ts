import {
  createContext,
  use,
  useCallback,
  type RefObject,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import {
  createVirtualRowPinStore,
  type VirtualRowPinStore,
} from "./task-panel-virtual-row-pins";
import type { PanelListPosition } from "./task-panel-virtual-list";
import { TaskPanelScrollerContext } from "./task-rail-context";

export const ARCHIVE_PAGE_SIZE = 3;

export interface ThreadPage {
  readonly expanded: boolean;
  readonly limit: number;
}

export type ThreadPages = ReadonlyMap<string, ThreadPage>;

const INITIAL_PAGES: ThreadPages = new Map();

// Cached row elements can mount in different panels. Resolve the action in
// the panel where the person actually pressed the button.
interface ThreadAction {
  readonly group: string;
  readonly change: "toggle" | "more";
  readonly focusThread: string | null;
}

export const ThreadPagesContext = createContext<
  ((action: ThreadAction) => void) | null
>(null);

export interface ArchivePages {
  readonly botLimit: number;
  readonly pages: ThreadPages;
  readonly pins: VirtualRowPinStore;
  readonly capturePosition: RefObject<(() => PanelListPosition) | null>;
  readonly position: PanelListPosition | null;
  readonly savePosition: () => void;
  readonly loadMore: (() => void) | null;
  readonly changePage: (action: ThreadAction) => void;
}

export function useArchivePages(scope: string, botCount: number): ArchivePages {
  const [pins] = useState(createVirtualRowPinStore);
  const scroller = use(TaskPanelScrollerContext);
  const [botLimit, setBotLimit] = useState(ARCHIVE_PAGE_SIZE);
  const [pages, setPages] = useState(INITIAL_PAGES);
  const capturePosition = useRef<(() => PanelListPosition) | null>(null);
  const [position, setPosition] = useState<PanelListPosition | null>(null);
  const [previousScope, setPreviousScope] = useState(scope);
  if (previousScope !== scope) {
    setPreviousScope(scope);
    setBotLimit(ARCHIVE_PAGE_SIZE);
    setPages(INITIAL_PAGES);
    setPosition(null);
  }

  const savePosition = (): void =>
    setPosition(capturePosition.current?.() ?? null);

  const focusThread = useRef<{ key: string; release: () => void } | null>(null);
  const changePage = useCallback(
    (action: ThreadAction) => {
      focusThread.current?.release();
      const key =
        action.focusThread === null
          ? null
          : `archived-thread:${action.focusThread}`;
      focusThread.current =
        key === null ? null : { key, release: pins.pin(key) };
      setPages((current) => {
        const { expanded, limit } = current.get(action.group) ?? {
          expanded: false,
          limit: ARCHIVE_PAGE_SIZE,
        };
        return new Map(current).set(action.group, {
          expanded: action.change === "toggle" ? !expanded : expanded,
          limit: action.change === "more" ? limit + ARCHIVE_PAGE_SIZE : limit,
        });
      });
    },
    [pins],
  );

  // The final press removes the button. Keep keyboard users at the first
  // newly revealed thread, even when there is another page below it.
  useLayoutEffect(() => {
    const request = focusThread.current;
    if (request === null) return;
    focusThread.current = null;
    const row = scroller?.querySelector<HTMLElement>(
      `[data-row-key="${CSS.escape(request.key)}"]`,
    );
    const target =
      row?.querySelector<HTMLElement>("button:enabled") ??
      row?.querySelector<HTMLElement>('[tabindex="-1"]');
    target?.focus();
    target?.scrollIntoView({ block: "nearest" });
    request.release();
  }, [pages, scroller]);

  const advance = useCallback(() => {
    setBotLimit((current) =>
      current === botLimit ? current + ARCHIVE_PAGE_SIZE : current,
    );
  }, [botLimit]);
  return {
    botLimit,
    pages,
    pins,
    changePage,
    capturePosition,
    position,
    savePosition,
    loadMore: botLimit < botCount ? advance : null,
  };
}
