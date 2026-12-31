import {
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import {
  DndContext,
  MouseSensor,
  TouchSensor,
  closestCenter,
  useSensor,
  useSensors,
  type DragEndEvent,
} from "@dnd-kit/core";
import { restrictToHorizontalAxis } from "@dnd-kit/modifiers";
import {
  SortableContext,
  horizontalListSortingStrategy,
  useSortable,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { ChevronDown, Plus } from "lucide-react";
import {
  FACTORY_DASHBOARD_TAB_TITLE_MAX,
  type FactoryDashboardTab,
} from "@traycer/protocol/host/factory-dashboard";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { TabsList, TabsTrigger } from "@/components/ui/tabs";
import { focusWentToMenu } from "@/components/factory-dashboard/dashboard-menu-focus";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import {
  fitDashboardTabs,
  type DashboardTabFit,
} from "@/lib/factory-dashboard/dashboard-tabs";
import { cn } from "@/lib/utils";

/** The gap between two tabs, `gap-5`. */
const TAB_GAP_PX = 20;

const TAB_MOUSE_SENSOR = { activationConstraint: { distance: 6 } };
const TAB_TOUCH_SENSOR = { activationConstraint: { delay: 250, tolerance: 8 } };

/** The tab a person is naming, in its own place in the row. */
export interface DashboardTabNaming {
  readonly tabId: string;
  /** `false` while another tab has this name, which keeps the field open. */
  readonly onName: (title: string) => boolean;
  readonly onCancel: () => void;
}

/** The name field, which the row or its one menu draws in the tab's place. */
interface TabNameField extends DashboardTabNaming {
  /** What was typed so far; `null` before that. */
  readonly draft: string | null;
  readonly onDraft: (title: string) => void;
}

interface DashboardTabRowProps {
  readonly tabs: readonly FactoryDashboardTab[];
  /** The tabs drawn as a waiting preview would make them. */
  readonly previewed: ReadonlySet<string>;
  readonly openTabId: string;
  readonly onOpen: (tabId: string) => void;
  /** Too narrow for a "N more" menu: tabs that do not fit are one menu. */
  readonly compact: boolean;
  /** Asks for a new tab; `null` where the dashboard cannot have one. */
  readonly onAdd: (() => void) | null;
  /** The form that asks for one is open. */
  readonly adding: boolean;
  /** The form's field, which takes the focus from the menu that opened it. */
  readonly formField: RefObject<HTMLElement | null>;
  /** Puts a tab at a place in the whole order; `null` for a viewer. */
  readonly onMove: ((tabId: string, index: number) => void) | null;
  readonly naming: DashboardTabNaming | null;
  /** Gives the open tab a focus that was on what the row no longer draws. */
  readonly restoreFocus: () => void;
}

/**
 * The dashboard's tabs, in the one row they share with its controls. Tabs
 * that do not fit fold behind "N more", and the open one is always drawn.
 */
export function DashboardTabRow(props: DashboardTabRowProps): ReactNode {
  const { compact, naming, onAdd, onOpen, openTabId, previewed, tabs } = props;
  const { restoreFocus } = props;
  const room = useRef<HTMLDivElement>(null);
  const ruler = useRef<HTMLDivElement>(null);
  const fit = useTabFit({
    room,
    ruler,
    titles: tabs.map((tab) =>
      previewed.has(tab.tabId) ? `${tab.title}, preview` : tab.title,
    ),
    adds: onAdd !== null && !compact,
    openIndex: tabs.findIndex((tab) => tab.tabId === openTabId),
  });
  const oneMenu = compact && fit.folded.length > 0;
  // The row folds without the frame drawing again.
  useLayoutEffect(() => restoreFocus());
  const nameField = useTabNameField(naming);
  const shown = fit.shown.map((index) => tabs[index]);
  const folded = fit.folded.map((index) => tabs[index]);
  return (
    <div
      ref={room}
      className={cn(
        "relative flex h-10 min-w-0 flex-1 items-stretch gap-5",
        // Three short tabs, one marked, still fit beside the range on a phone.
        compact && "-mr-2",
      )}
      data-testid="dashboard-tab-row"
    >
      <div
        ref={ruler}
        aria-hidden
        inert
        className="pointer-events-none invisible absolute flex h-0 items-center overflow-hidden text-ui-sm font-semibold whitespace-nowrap"
      >
        {tabs.map((tab) => (
          <span key={tab.tabId} className="flex shrink-0 items-center gap-2">
            <span className="max-w-48 truncate">{tab.title}</span>
            {previewed.has(tab.tabId) ? <PreviewMark /> : null}
          </span>
        ))}
        <span className="flex shrink-0 items-center gap-1">
          {tabs.length} more
          <ChevronDown className="size-4" />
        </span>
        {onAdd === null || compact ? null : <span className="w-10 shrink-0" />}
      </div>
      {oneMenu ? (
        <OneTabMenu
          tabs={tabs}
          previewed={previewed}
          openTabId={openTabId}
          onOpen={onOpen}
          onAdd={onAdd}
          formField={props.formField}
          naming={nameField}
        />
      ) : (
        <TabTriggers {...props} shown={shown} naming={nameField} />
      )}
      {folded.length === 0 || oneMenu ? null : (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              type="button"
              variant="muted"
              size="sm"
              className="-mx-2 self-center"
              data-testid="dashboard-more-tabs"
            >
              {folded.length} more
              <ChevronDown data-icon="inline-end" aria-hidden />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent className="w-auto max-w-72 min-w-44">
            {folded.map((tab) => (
              <DropdownMenuItem
                key={tab.tabId}
                onSelect={() => onOpen(tab.tabId)}
              >
                {tab.title}
                {previewed.has(tab.tabId) ? <PreviewMark /> : null}
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      )}
      {onAdd === null || compact ? null : (
        <TooltipWrapper
          label="New tab"
          side="bottom"
          sideOffset={undefined}
          align={undefined}
        >
          <Button
            type="button"
            variant="muted"
            size="icon-sm"
            className="-ml-2 self-center"
            aria-label="New tab"
            aria-expanded={props.adding}
            data-testid="dashboard-new-tab"
            onClick={onAdd}
          >
            <Plus />
          </Button>
        </TooltipWrapper>
      )}
    </div>
  );
}

function TabTriggers(
  props: Pick<DashboardTabRowProps, "onMove" | "previewed" | "tabs"> & {
    readonly shown: readonly FactoryDashboardTab[];
    readonly naming: TabNameField | null;
  },
): ReactNode {
  const { naming, onMove, previewed, shown, tabs } = props;
  const sensors = useSensors(
    useSensor(MouseSensor, TAB_MOUSE_SENSOR),
    useSensor(TouchSensor, TAB_TOUCH_SENSOR),
  );
  const onDragEnd = (event: DragEndEvent): void => {
    const { active, over } = event;
    if (over === null || active.id === over.id) return;
    const index = tabs.findIndex((tab) => tab.tabId === over.id);
    if (index !== -1) onMove?.(String(active.id), index);
  };
  return (
    <DndContext
      sensors={sensors}
      collisionDetection={closestCenter}
      modifiers={[restrictToHorizontalAxis]}
      onDragEnd={onDragEnd}
    >
      <SortableContext
        items={shown.map((tab) => tab.tabId)}
        strategy={horizontalListSortingStrategy}
        disabled={onMove === null}
      >
        <TabsList variant="row" size="row" aria-label="Dashboard tabs">
          {shown.map((tab) =>
            naming !== null && naming.tabId === tab.tabId ? (
              <TabName key={tab.tabId} tabs={tabs} tab={tab} naming={naming} />
            ) : (
              <TabTrigger
                key={tab.tabId}
                tab={tab}
                previewed={previewed.has(tab.tabId)}
              />
            ),
          )}
        </TabsList>
      </SortableContext>
    </DndContext>
  );
}

/** The tab looks as a waiting preview would make it, and is not saved so. */
function PreviewMark(): ReactNode {
  return (
    <Badge
      variant="raised"
      className="rounded-full"
      data-testid="dashboard-tab-preview-mark"
    >
      Preview
    </Badge>
  );
}

function TabTrigger(props: {
  readonly tab: FactoryDashboardTab;
  readonly previewed: boolean;
}): ReactNode {
  const { tab } = props;
  const title = useRef<HTMLSpanElement>(null);
  const [cut, setCut] = useState(false);
  const { isDragging, listeners, setNodeRef, transform, transition } =
    useSortable({ id: tab.tabId });
  const showsTitle = cut && !isDragging;
  return (
    <TooltipWrapper
      label={tab.title}
      side="bottom"
      sideOffset={undefined}
      align={undefined}
      open={showsTitle}
      onOpenChange={(open) => {
        const text = title.current;
        setCut(open && text !== null && text.scrollWidth > text.clientWidth);
      }}
    >
      <TabsTrigger
        ref={setNodeRef}
        variant="row"
        value={tab.tabId}
        style={{ transform: CSS.Translate.toString(transform), transition }}
        data-dragging={isDragging ? "" : undefined}
        {...listeners}
      >
        <span className="flex min-w-0 items-center gap-2">
          {/* As wide as its bold self, so opening a tab moves no other. */}
          <span
            ref={title}
            data-title={tab.title}
            className="truncate before:invisible before:block before:h-0 before:overflow-hidden before:font-semibold before:content-[attr(data-title)]"
          >
            {tab.title}
          </span>
          {props.previewed ? <PreviewMark /> : null}
        </span>
      </TabsTrigger>
    </TooltipWrapper>
  );
}

function OneTabMenu(
  props: Pick<
    DashboardTabRowProps,
    "tabs" | "previewed" | "openTabId" | "onOpen" | "onAdd" | "formField"
  > & { readonly naming: TabNameField | null },
): ReactNode {
  const { formField, naming, onAdd, onOpen, openTabId, previewed, tabs } =
    props;
  const asked = useRef(false);
  const open = tabs.find((tab) => tab.tabId === openTabId) ?? tabs[0];
  if (naming !== null && naming.tabId === open.tabId)
    return <TabName tabs={tabs} tab={open} naming={naming} />;
  return (
    <DropdownMenu
      onOpenChange={(opens) => {
        if (opens) asked.current = false;
      }}
    >
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="-ml-2.5 min-w-0 shrink self-center"
          aria-label={`${open.title}, choose a tab`}
          data-dashboard-tab-menu=""
          data-testid="dashboard-tab-menu"
        >
          <span className="truncate">{open.title}</span>
          {previewed.has(open.tabId) ? <PreviewMark /> : null}
          <ChevronDown data-icon="inline-end" aria-hidden />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        className="w-auto min-w-56"
        onCloseAutoFocus={(event) => {
          if (!asked.current || formField.current === null) return;
          event.preventDefault();
          formField.current.focus();
        }}
      >
        <DropdownMenuRadioGroup value={open.tabId} onValueChange={onOpen}>
          {tabs.map((tab) => (
            <DropdownMenuRadioItem key={tab.tabId} value={tab.tabId}>
              {tab.title}
              {previewed.has(tab.tabId) ? <PreviewMark /> : null}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
        {onAdd === null ? null : (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              onSelect={() => {
                asked.current = true;
                onAdd();
              }}
            >
              New tab
            </DropdownMenuItem>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** Keeps what was typed while the field moves between the row and its menu. */
function useTabNameField(
  naming: DashboardTabNaming | null,
): TabNameField | null {
  const [draft, setDraft] = useState<{
    readonly tabId: string;
    readonly title: string;
  } | null>(null);
  if (draft !== null && draft.tabId !== naming?.tabId) setDraft(null);
  if (naming === null) return null;
  return {
    ...naming,
    draft: draft?.title ?? null,
    onDraft: (title) => setDraft({ tabId: naming.tabId, title }),
  };
}

function TabName(props: {
  readonly tabs: readonly FactoryDashboardTab[];
  readonly tab: FactoryDashboardTab;
  readonly naming: TabNameField;
}): ReactNode {
  const { naming, tab } = props;
  const draft = naming.draft ?? tab.title;
  const [resumed] = useState(naming.draft !== null);
  const [taken, setTaken] = useState(false);
  const settled = useRef(false);
  const field = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => {
    field.current?.focus();
    if (!resumed) field.current?.select();
  }, [resumed]);
  const finish = (): void => {
    if (settled.current) return;
    const title = draft.trim();
    if (title === "" || title === tab.title) {
      settled.current = true;
      naming.onCancel();
      return;
    }
    if (naming.onName(title)) settled.current = true;
    else setTaken(true);
  };
  return (
    <TooltipWrapper
      label="Another tab has this name."
      side="bottom"
      sideOffset={undefined}
      align={undefined}
      open={taken}
      onOpenChange={() => undefined}
    >
      <Input
        ref={field}
        size="xs"
        className="w-40 max-w-full self-center"
        value={draft}
        maxLength={FACTORY_DASHBOARD_TAB_TITLE_MAX}
        aria-label="Tab name"
        aria-invalid={taken}
        data-dashboard-menu-focus=""
        data-testid="dashboard-tab-name"
        onChange={(event) => {
          naming.onDraft(event.target.value);
          setTaken(false);
        }}
        onBlur={(event) => {
          if (!focusWentToMenu(event)) finish();
        }}
        onKeyDown={(event) => {
          if (
            event.nativeEvent.isComposing ||
            // eslint-disable-next-line @typescript-eslint/no-deprecated -- Safari reports the IME-confirming Enter with isComposing already false; only keyCode 229 marks it, and there is no non-deprecated spelling
            event.keyCode === 229
          )
            return;
          if (event.key === "Enter") {
            event.preventDefault();
            finish();
          }
          if (event.key !== "Escape") return;
          event.preventDefault();
          event.stopPropagation();
          settled.current = true;
          naming.onCancel();
        }}
      />
    </TooltipWrapper>
  );
}

interface RowMeasure {
  readonly widths: readonly number[];
  readonly foldWidth: number;
  readonly available: number;
}

/**
 * Measured from a hidden copy of the titles, so a folded tab still has a
 * width. Everything is shown until the row has been laid out.
 */
function useTabFit(input: {
  readonly room: RefObject<HTMLDivElement | null>;
  readonly ruler: RefObject<HTMLDivElement | null>;
  readonly titles: readonly string[];
  /** The row holds "New tab" too. */
  readonly adds: boolean;
  readonly openIndex: number;
}): DashboardTabFit {
  const { adds, openIndex, room, ruler, titles } = input;
  const count = titles.length;
  const copied = JSON.stringify([titles, adds]);
  const [measure, setMeasure] = useState<RowMeasure | null>(null);
  useLayoutEffect(() => {
    const row = room.current;
    const copy = ruler.current;
    if (row === null || copy === null) return;
    const read = (): void => {
      // Laid-out widths: the dialog is still scaled down as it opens.
      const cells = [
        ...copy.querySelectorAll<HTMLElement>(":scope > span"),
      ].map((cell) => cell.offsetWidth);
      const next: RowMeasure = {
        widths: cells.slice(0, count),
        foldWidth: cells[count] ?? 0,
        available: row.clientWidth - (cells[count + 1] ?? 0),
      };
      setMeasure((current) =>
        current !== null && JSON.stringify(current) === JSON.stringify(next)
          ? current
          : next,
      );
    };
    read();
    const observer = new ResizeObserver(read);
    observer.observe(row);
    for (const cell of copy.children) observer.observe(cell);
    return () => observer.disconnect();
  }, [copied, count, room, ruler]);
  if (
    measure === null ||
    measure.available <= 0 ||
    measure.widths.length !== count
  ) {
    return { shown: Array.from({ length: count }, (_, at) => at), folded: [] };
  }
  return fitDashboardTabs({
    widths: measure.widths,
    gap: TAB_GAP_PX,
    available: measure.available,
    foldWidth: measure.foldWidth,
    openIndex,
  });
}
