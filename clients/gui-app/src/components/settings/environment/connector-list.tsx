import type { OverlayActivation } from "@/components/ui/overlay-focus-return";
import {
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
} from "react";
import { Plus, Search } from "lucide-react";
import {
  CONNECTOR_CATEGORIES,
  CONNECTOR_LIST_COPY as COPY,
  peopleToAsk,
} from "@traycer/protocol/environment/connector-list";
import { Button } from "@/components/ui/button";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "@/components/ui/input-group";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useConfigurationCanChangeNames } from "@/hooks/environment/team/can-change-names";
import { cn } from "@/lib/utils";
import { nearestScrollingAncestor } from "@/components/settings/use-settings-anchor-reveal";
import { connectorAnchor } from "@/stores/settings/connectors-page-store";
import {
  takeAskedPart,
  useSettingsScopeStore,
} from "@/stores/settings/settings-scope-store";
import { useSettingsSearchStore } from "@/stores/settings/settings-search-store";
import { useIsTeamViewer } from "./configuration-source";
import type { ListPart } from "./connector-list-parts";
import { customConnectorSeed } from "./connector-search";
import { useConnectorFocus } from "./use-connector-focus";

export type ConnectorCategory = (typeof CONNECTOR_CATEGORIES)[number] | null;

/** Opens the form for a connector of the person's own, from the button pressed. */
export type AddCustom = (
  /** What the form starts with. */
  text: string,
  activation: OverlayActivation,
) => void;

/** Beside the page's title. */
export function ConnectorListControls(props: {
  readonly searchRef: RefObject<HTMLInputElement | null>;
  readonly search: string;
  readonly onSearch: (value: string) => void;
  /** Null where the person can't change connectors. */
  readonly onAddCustom: AddCustom | null;
}): ReactNode {
  const { onAddCustom, searchRef } = props;
  return (
    <>
      {/* When the field shares a narrow line with the title and actions,
          give the query the icon's space and half the gap on each side. */}
      <div className="flex min-w-0 max-sm:order-last max-sm:basis-full sm:max-w-64 sm:flex-1 sm:not-last:@container/connector-search">
        <InputGroup className="flex-1 @max-[13rem]/connector-search:-mx-1">
          <InputGroupAddon
            align="inline-start"
            className="@max-[13rem]/connector-search:hidden"
          >
            <Search className="size-4" aria-hidden />
          </InputGroupAddon>
          <InputGroupInput
            ref={searchRef}
            type="search"
            aria-label={COPY.search}
            placeholder={COPY.search}
            value={props.search}
            onChange={(event) => props.onSearch(event.target.value)}
          />
        </InputGroup>
      </div>
      {onAddCustom === null ? null : (
        <Button
          type="button"
          variant="outline"
          onClick={(event) =>
            onAddCustom(customConnectorSeed(props.search), {
              opener: event.currentTarget,
              focusVisible: event.detail === 0,
            })
          }
        >
          {COPY.addCustom}
        </Button>
      )}
    </>
  );
}

/**
 * Speaks a connector's name and standing whenever its standing changes, and
 * keeps no words that the list doesn't show any more.
 */
function ConnectorAnnouncements(props: {
  readonly section: RefObject<HTMLElement | null>;
}): ReactNode {
  const { section } = props;
  const [said, setSaid] = useState("");
  useEffect(() => {
    const root = section.current;
    if (root === null) return;
    const heard = new Map<string, string>();
    let spoken: readonly string[] = [];
    const listen = () => {
      const seen = new Set<string>();
      const shown = new Set<string>();
      const news: string[] = [];
      for (const line of root.querySelectorAll<HTMLElement>(
        "[data-connector-status]",
      )) {
        const connector =
          line.closest<HTMLElement>("[data-connector]")?.dataset.connector ??
          "";
        seen.add(connector);
        const text = `${line.dataset.connectorStatus ?? ""}: ${line.textContent}`;
        shown.add(text);
        if (heard.get(connector) === text) continue;
        heard.set(connector, text);
        news.push(text);
      }
      for (const key of heard.keys()) if (!seen.has(key)) heard.delete(key);
      return { shown, news };
    };
    listen();
    const changes = new MutationObserver(() => {
      const { shown, news } = listen();
      if (news.length === 0 && spoken.every((text) => shown.has(text))) return;
      spoken = news;
      setSaid(news.join(". "));
    });
    changes.observe(root, {
      childList: true,
      subtree: true,
      characterData: true,
    });
    return () => changes.disconnect();
  }, [section]);
  return (
    <p role="status" className="sr-only">
      {said}
    </p>
  );
}

/** Goes to the row the page's address asked for, once the list is read. */
function useGoToAskedConnector(settled: boolean): void {
  const waits = useSettingsScopeStore(
    (state) =>
      state.asked?.section === "mcp-servers" && state.asked.part !== null,
  );
  useEffect(() => {
    if (!settled || !waits) return;
    const asked = takeAskedPart("mcp-servers");
    if (asked === null) return;
    useSettingsSearchStore
      .getState()
      .requestReveal("mcp-servers", connectorAnchor(asked));
  }, [settled, waits]);
}

export function ConnectorList(props: {
  /** False while a write or a list read is still on its way. */
  readonly settled: boolean;
  /**
   * What the page's forms last saved: its row, once there, takes focus. Null
   * where nothing can be saved.
   */
  readonly saved: {
    readonly count: number;
    readonly connector: string | null;
  } | null;
  readonly children: ReactNode;
}): ReactNode {
  const section = useRef<HTMLElement>(null);
  useConnectorFocus(section);
  useGoToAskedConnector(props.settled);
  return (
    <>
      <section
        ref={section}
        tabIndex={-1}
        aria-label={COPY.title}
        data-settled={props.settled || undefined}
        data-saved={props.saved?.count}
        data-saved-connector={props.saved?.connector ?? undefined}
        className="@container flex min-w-0 flex-col gap-6 outline-none"
      >
        {props.children}
      </section>
      <ConnectorAnnouncements section={section} />
    </>
  );
}

/** The part whose tab a key moves to from the tab of `part`. */
function partOfKey(event: KeyboardEvent, part: ListPart): ListPart | null {
  if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey)
    return null;
  switch (event.key) {
    case "ArrowLeft":
    case "ArrowRight":
      return part === "add" ? "yours" : "add";
    case "Home":
    case "PageUp":
      return "yours";
    case "End":
    case "PageDown":
      return "add";
    default:
      return null;
  }
}

/** A list's words and its count, on the switch. */
function PartTab(props: {
  readonly part: ListPart;
  readonly title: string;
  readonly count: number;
  /** A key moved to the tab of `part`, which opens it. */
  readonly onKey: (part: ListPart) => void;
}): ReactNode {
  return (
    <TabsTrigger
      value={props.part}
      className="w-1/2 min-w-0 @max-[18rem]:w-full"
      onKeyDown={(event) => {
        const part = partOfKey(event, props.part);
        if (part !== null) props.onKey(part);
      }}
    >
      <span className="min-w-0 whitespace-normal">
        {props.title}{" "}
        <span className="inline-block rounded-full bg-foreground/8 px-1.5 text-ui-xs tabular-nums @max-[300px]:bg-transparent @max-[300px]:px-0">
          {props.count}
        </span>
      </span>
    </TabsTrigger>
  );
}

/** Starts a newly opened part at its top, without scrolling above the switch. */
function rewindPaneTo(target: Element | null): void {
  const pane = target === null ? null : nearestScrollingAncestor(target);
  if (target === null || pane === null) return;
  const above =
    pane.getBoundingClientRect().top - target.getBoundingClientRect().top;
  if (above > 0) pane.scrollTop -= above;
}

/**
 * The list's two parts, one at a time behind a switch that stays in sight.
 * Both stay mounted, so what is open in a row is still open on the way back.
 */
export function ConnectorParts(props: {
  /** Null where there is no choice: every part that holds something shows. */
  readonly open: ListPart | null;
  readonly onOpen: (part: ListPart) => void;
  readonly yoursCount: number;
  readonly yours: ReactNode;
  readonly toAddCount: number;
  readonly toAdd: ReactNode;
}): ReactNode {
  const { open, onOpen } = props;
  const root = useRef<HTMLDivElement>(null);
  const press = (part: ListPart): void => {
    if (part === open) return;
    rewindPaneTo(root.current);
    onOpen(part);
  };
  // An empty box would still take a gap in the page's column.
  if (props.yours === null && props.toAdd === null) return null;
  return (
    <Tabs
      ref={root}
      value={open ?? ""}
      // The focus also comes back to a tab by itself, from a window that closes
      // or with the app, when the list may have opened the other part.
      activationMode="manual"
      onValueChange={(value) => press(value === "add" ? "add" : "yours")}
      className={cn("min-w-0", open === null ? "gap-6" : "-mt-2 gap-0")}
    >
      {open === null ? null : (
        // Wider than the list by the focus ring of what passes under it.
        <div className="sticky top-0 z-10 -mx-1 bg-background px-1 pt-2 pb-3">
          <TabsList size="wrap" className="w-full">
            <PartTab
              part="yours"
              title={COPY.yours}
              count={props.yoursCount}
              onKey={press}
            />
            <PartTab
              part="add"
              title={COPY.add}
              count={props.toAddCount}
              onKey={press}
            />
          </TabsList>
        </div>
      )}
      <PartPanel part="yours" open={open}>
        {props.yours}
      </PartPanel>
      <PartPanel part="add" open={open}>
        {props.toAdd}
      </PartPanel>
    </Tabs>
  );
}

/** With no switch there is no tab a panel could belong to. */
const NOT_A_PANEL = { role: undefined, "aria-labelledby": undefined };

function PartPanel(props: {
  readonly part: ListPart;
  readonly open: ListPart | null;
  readonly children: ReactNode;
}): ReactNode {
  const { part, open, children } = props;
  return (
    <TabsContent
      {...(open === null ? NOT_A_PANEL : null)}
      forceMount
      value={part}
      hidden={open === null ? children === null : part !== open}
      tabIndex={undefined}
      // What takes focus stops below the switch, not under it.
      className={cn("min-w-0", open !== null && "**:scroll-mt-14")}
    >
      {children}
    </TabsContent>
  );
}

function ListHeading(props: {
  readonly title: string;
  readonly count: number;
}): ReactNode {
  return (
    // Focus goes here where the connector it was on is gone with the switch.
    <h2
      tabIndex={-1}
      className="rounded-sm text-ui-sm font-semibold outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
    >
      {props.title}{" "}
      <span className="font-normal text-muted-foreground">{props.count}</span>
    </h2>
  );
}

export function YourConnectors(props: {
  /** Null where the switch says it. */
  readonly count: number | null;
  readonly children: ReactNode;
}): ReactNode {
  return (
    <div className="flex min-w-0 flex-col gap-2.5">
      {props.count === null ? null : (
        <ListHeading title={COPY.yours} count={props.count} />
      )}
      {/* When Settings shares the window with its sidebar, borrow the page
          gutters so Edit and the menu still fit together under a bot. */}
      <ul className="connected-services overflow-hidden rounded-lg border border-border/60 divide-y divide-border/60 max-sm:@max-[8rem]:-mx-4">
        {props.children}
      </ul>
    </div>
  );
}

/** Tells a Viewer, who can't connect the tiles, whom to ask. */
function AskToAdd(): ReactNode {
  return (
    <p className="text-ui-sm font-semibold">
      {COPY.askToAdd(peopleToAsk(useConfigurationCanChangeNames()))}
    </p>
  );
}

export function ConnectorsToAdd(props: {
  /** Null where the switch says it. */
  readonly count: number | null;
  readonly category: ConnectorCategory;
  /** Null while a search looks through every category. */
  readonly onCategory: ((category: ConnectorCategory) => void) | null;
  readonly children: ReactNode;
}): ReactNode {
  const { count, category, onCategory } = props;
  const ask = useIsTeamViewer() ? <AskToAdd /> : null;
  return (
    <div className="flex min-w-0 flex-col gap-2.5">
      {count === null ? ask : null}
      <div className="flex min-h-7 flex-wrap items-center gap-x-3.5 gap-y-2">
        {count === null ? null : <ListHeading title={COPY.add} count={count} />}
        {onCategory === null ? null : (
          <div
            role="group"
            aria-label={COPY.category}
            className={cn(
              "flex flex-wrap gap-1",
              count !== null &&
                "ml-auto @max-[560px]:ml-0 @max-[560px]:basis-full",
            )}
          >
            {[null, ...CONNECTOR_CATEGORIES].map((choice) => (
              <Button
                key={choice ?? COPY.everyCategory}
                type="button"
                variant="muted"
                size="sm"
                className="rounded-full"
                aria-pressed={category === choice}
                onClick={() => onCategory(choice)}
              >
                {choice ?? COPY.everyCategory}
              </Button>
            ))}
          </div>
        )}
      </div>
      {count === null ? null : ask}
      <ul className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,210px),1fr))] gap-2 @max-[560px]:grid-cols-2 @max-[560px]:gap-1.75 @max-[300px]:grid-cols-1">
        {props.children}
      </ul>
    </div>
  );
}

export function NoConnectorMatches(props: {
  readonly suggestion: string | null;
  readonly onSuggest: (name: string) => void;
  readonly search: string;
  /** Null where the person can't change connectors. */
  readonly onAddCustom: AddCustom | null;
}): ReactNode {
  const { search, suggestion, onAddCustom } = props;
  const seed = customConnectorSeed(search);
  return (
    <div className="flex flex-wrap items-center gap-2.5 text-ui-sm text-muted-foreground">
      <span role="status" className="min-w-0">
        {suggestion === null || seed !== "" ? (
          COPY.noMatches
        ) : (
          <Button
            type="button"
            variant="link"
            size="two-line"
            className="max-w-full"
            onClick={() => props.onSuggest(suggestion)}
          >
            <span className="wrap-anywhere whitespace-normal">
              Did you mean {suggestion}?
            </span>
          </Button>
        )}
      </span>
      {onAddCustom === null || seed === "" ? null : (
        <Button
          type="button"
          variant="outline"
          className="max-w-full"
          onClick={(event) =>
            onAddCustom(seed, {
              opener: event.currentTarget,
              focusVisible: event.detail === 0,
            })
          }
        >
          <Plus aria-hidden />
          <span className="truncate">{COPY.addAsCustom(search)}</span>
        </Button>
      )}
    </div>
  );
}
