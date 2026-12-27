import {
  Fragment,
  useLayoutEffect,
  useRef,
  useState,
  type ComponentProps,
  type ReactNode,
} from "react";
import {
  ArrowUpRight,
  Check,
  CircleAlert,
  Clock,
  MoreHorizontal,
  Plus,
  type LucideIcon,
} from "lucide-react";
import {
  CONNECTOR_LIST_COPY as COPY,
  connectorTileParts,
} from "@traycer/protocol/environment/connector-list";
import { MutedAgentSpinner } from "@/components/ui/agent-spinning-dots";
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
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { useIsTextTruncated } from "@/hooks/ui/use-is-text-truncated";
import { cn } from "@/lib/utils";
import { connectorAnchor } from "@/stores/settings/connectors-page-store";
import { ConnectorListMark } from "./connector-mark";

/**
 * One connector's row, and the panels that open inside it. `connector` names
 * it across its row and its tile, so focus can follow it from one to the other.
 */
export function ConnectorRow(props: {
  readonly connector: string;
  /** An attempt to connect it is open. */
  readonly connecting: boolean;
  readonly connected: boolean;
  /** Lights the row up all the same, until this is called. */
  readonly onLit: (() => void) | null;
  readonly children: ReactNode;
}): ReactNode {
  const { connecting, onLit } = props;
  const [wasConnecting, setWasConnecting] = useState(connecting);
  const [fresh, setFresh] = useState(false);
  if (wasConnecting !== connecting) {
    setWasConnecting(connecting);
    setFresh(props.connected && !connecting);
  }
  return (
    <li
      data-connector={props.connector}
      data-settings-anchor={connectorAnchor(props.connector)}
      tabIndex={-1}
      className={cn(
        // Nearest scrolling rounds the offset even when a wrapped tab puts the row between pixels.
        "min-w-0 scroll-mb-px outline-none",
        (fresh || onLit !== null) && "connector-row-connected",
      )}
      // Left on, it would play again each time the row's part is opened.
      onAnimationEnd={(event) => {
        if (event.target !== event.currentTarget) return;
        setFresh(false);
        onLit?.();
      }}
    >
      {props.children}
    </li>
  );
}

/*
 * On a narrow list, a row's "⋯" or "✕" leaves the line of buttons for the top
 * right corner, and only the name keeps clear of it, so the line under the name
 * has the row's width. It stays where it is in the document, so the keyboard
 * reaches it after the buttons. It is level with the name, and small enough
 * that its box and focus ring end above the letters of a long line under it.
 * Its hit area is larger. A count that is unavailable leaves ⋯ beside the name.
 * Only a button or link beside it calls for centering ⋯ on the whole row.
 * Once those controls wrap, the taller row brings it back up to the name.
 */
const HEAD_CORNER =
  "relative @max-[560px]:has-data-[connector-corner=menu]:**:data-connector-name:pr-8.5 @max-[560px]:has-data-[connector-corner=dismiss]:**:data-connector-name:pr-9.5 @max-[560px]:**:data-connector-corner:absolute @max-[560px]:**:data-connector-corner:top-1.25 @max-[560px]:[&_:is(button,a)~[data-connector-corner=menu]]:top-[clamp(--spacing(1.25),(--spacing(19)-100%)*99,50%-(--spacing(3.5)))] @max-[560px]:**:data-connector-corner:size-7 @max-[560px]:**:data-connector-corner:after:absolute @max-[560px]:**:data-connector-corner:after:-inset-1 @max-[560px]:**:data-connector-corner:focus-visible:ring-inset @max-[560px]:**:data-connector-corner:right-3";

/*
 * Buttons beside the corner control end with a gap its size. Where the two
 * don't fit in one row, the gap drops to a row of its own and takes no height.
 */
const CORNER_GAP =
  "@max-[560px]:has-[>[data-connector-corner=menu]:not(:only-child)]:after:w-7 @max-[560px]:has-[>[data-connector-corner=dismiss]:not(:only-child)]:after:w-8 @max-[560px]:has-[>[data-connector-corner]:not(:only-child)]:after:-mt-1.5";

/** A row's first line: whose it is, how it stands, and what can be done now. */
export function ConnectorRowHead(props: {
  readonly name: string;
  readonly catalogueId: string | null;
  readonly status: ReactNode;
  /** The next step. On a narrow row it has a line under the words to itself. */
  readonly next?: ReactNode;
  readonly actions: ReactNode;
  /**
   * Its actions take a line of their own as soon as they'd wrap the words
   * beside them. Otherwise they do only where a word would have to break.
   */
  readonly wraps: boolean;
}): ReactNode {
  const { name, next, wraps } = props;
  return (
    <div
      className={cn(
        "flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2 px-3 py-2.5 @max-[560px]:has-data-connector-count:gap-x-1.5",
        HEAD_CORNER,
      )}
    >
      <div
        className={cn(
          "flex max-w-full items-center gap-3",
          wraps
            ? "min-w-0 grow"
            : "flex-1 @max-[560px]:min-w-0 @max-[560px]:flex-auto",
        )}
      >
        <ConnectorListMark name={name} catalogueId={props.catalogueId} />
        <span className="flex min-w-0 flex-col">
          <ConnectorText
            data-connector-name=""
            className="text-ui-sm font-semibold"
          >
            {name}
          </ConnectorText>
          {props.status}
        </span>
      </div>
      {next === undefined ? null : (
        <div className="flex shrink-0 items-center gap-1.5 empty:hidden @max-[420px]:order-last @max-[420px]:basis-full @max-[420px]:pl-12">
          {next}
        </div>
      )}
      <ConnectorActions wraps={wraps}>{props.actions}</ConnectorActions>
    </div>
  );
}

export function ConnectorActions(props: {
  /** "below" gives the buttons a line under the account name on phones. */
  readonly wraps: boolean | "below";
  readonly children: ReactNode;
}): ReactNode {
  return (
    <div
      className={cn(
        "connector-actions ml-auto flex items-center justify-end gap-1.5 empty:hidden",
        props.wraps
          ? "flex-wrap"
          : "shrink-0 @max-[560px]:shrink @max-[560px]:flex-wrap",
        props.wraps === "below" &&
          "@max-[560px]:w-full @max-[560px]:justify-start @max-[560px]:pl-10",
        // Holding the corner control alone, it takes no line of its own.
        "@max-[560px]:has-[>[data-connector-corner]:only-child]:contents",
        CORNER_GAP,
      )}
    >
      {props.children}
    </div>
  );
}

/** What opens under a row's first line. */
export function ConnectorRowPanel(props: {
  readonly children: ReactNode;
}): ReactNode {
  return (
    <div className="flex min-w-0 flex-col gap-2.5 pt-0.5 pr-3 pb-3.5 pl-15 empty:hidden @max-[420px]:pl-3">
      {props.children}
    </div>
  );
}

/** `waiting` is for the person here, `asked` for somebody else. */
export type ConnectorTone =
  | "plain"
  | "done"
  | "busy"
  | "waiting"
  | "asked"
  /** Something ended or was left out, and a press here settles it. */
  | "attention"
  | "failed";

interface ConnectorToneLook {
  readonly Icon: LucideIcon | null;
  readonly line: string;
  readonly icon: string;
}

const PLAIN: ConnectorToneLook = {
  Icon: null,
  line: "text-muted-foreground",
  icon: "",
};

const TONES: Readonly<Record<ConnectorTone, ConnectorToneLook>> = {
  plain: PLAIN,
  busy: PLAIN,
  done: { ...PLAIN, Icon: Check, icon: "text-success-foreground" },
  asked: { ...PLAIN, Icon: Clock },
  waiting: { Icon: Clock, line: "text-warning-foreground", icon: "" },
  attention: { Icon: CircleAlert, line: "text-warning-foreground", icon: "" },
  failed: { Icon: CircleAlert, line: "text-destructive", icon: "" },
};

/** One line on how something stands. */
export function ConnectorLine(props: {
  readonly tone: ConnectorTone;
  readonly children: ReactNode;
}): ReactNode {
  const { Icon, line, icon } = TONES[props.tone];
  return (
    <span
      className={cn(
        "flex min-w-0 items-start gap-1.5 text-ui-xs wrap-break-word",
        line,
      )}
    >
      {props.tone === "busy" ? <MutedAgentSpinner /> : null}
      {Icon === null ? null : (
        <Icon aria-hidden className={cn("mt-px size-3.5 shrink-0", icon)} />
      )}
      <span className="min-w-0">{props.children}</span>
    </span>
  );
}

/** Wrap at spaces, keeping a site such as "my-team" together even at its hyphen.
 * On touch screens wrap even long words so the full label needs no hover. */
export function ConnectorText({
  children: text,
  className,
  ...attributes
}: {
  readonly children: string;
  readonly id?: string | undefined;
  readonly className?: string;
}): ReactNode {
  const { ref, isTruncated } = useIsTextTruncated<HTMLSpanElement>(text);
  const Text = isTruncated ? ClippedLabel : "span";
  return (
    <TooltipWrapper
      label={isTruncated ? text : null}
      side="top"
      sideOffset={undefined}
      align={undefined}
    >
      <Text
        {...attributes}
        className={cn(
          "inline-block max-w-full cursor-default overflow-hidden text-left align-bottom text-ellipsis wrap-normal pointer-coarse:wrap-anywhere focus-visible:ring-1 focus-visible:ring-ring",
          className,
        )}
        ref={ref}
      >
        {!/[-/]/u.test(text)
          ? text
          : Array.from(text.matchAll(/\S+|\s+/gu), (part) =>
              /[-/]/u.test(part[0]) ? (
                <span
                  key={part.index}
                  className="whitespace-nowrap pointer-coarse:whitespace-normal"
                >
                  {part[0]}
                </span>
              ) : (
                part[0]
              ),
            )}
      </Text>
    </TooltipWrapper>
  );
}

/** The tooltip repeats the button's name. Omit the description Radix adds
 * to the trigger so a screen reader gets the full text just once. */
function ClippedLabel(props: ComponentProps<"button">): ReactNode {
  return <button {...props} type="button" aria-describedby={undefined} />;
}

/** A connector's standing, spoken with its name whenever it changes. */
export function ConnectorStatus(props: {
  readonly name: string;
  readonly tone: ConnectorTone;
  readonly line: string;
  readonly children: ReactNode;
}): ReactNode {
  return (
    <ConnectorLine tone={props.tone}>
      <ConnectorText data-connector-status={props.name}>
        {props.line}
      </ConnectorText>
      {props.children}
    </ConnectorLine>
  );
}

export interface ConnectorMenuItem {
  readonly disabled?: boolean;
  readonly label: string;
  /** What else it changes, under its label. */
  readonly detail?: string | null;
  /** It leaves the app for the service's own page. */
  readonly external?: boolean;
  /** Whether it opens a panel in this row, which then takes focus. */
  readonly opensPanel: boolean;
  readonly destructive: boolean;
  /** Has a line between it and the item above. */
  readonly apart?: boolean;
  /** Its "⋯", where a dialog gives focus back. */
  readonly onSelect: (menu: HTMLButtonElement) => void;
}

/** A setting in the menu, whose choices take the menu's place. */
export interface ConnectorMenuSetting {
  readonly label: string;
  readonly value: string;
  readonly saving: boolean;
  /** Null where nothing can be chosen. */
  readonly choices: ConnectorMenuChoices | null;
}

interface ConnectorMenuChoices {
  readonly chosen: string;
  readonly options: readonly {
    readonly id: string;
    readonly name: string;
    readonly mark: ReactNode;
  }[];
  readonly onChoose: (id: string) => void;
}

export type ConnectorMenuEntry = ConnectorMenuItem | ConnectorMenuSetting;

function isSetting(entry: ConnectorMenuEntry): entry is ConnectorMenuSetting {
  return "choices" in entry;
}

/** A row's "⋯" itself, for whichever menu it opens. */
export function ConnectorMenuButton({
  name,
  pending,
  inert,
  ...button
}: {
  readonly name: string;
  readonly pending: boolean;
  /** Through `aria-disabled`, so it keeps the focus it has. */
  readonly inert: boolean;
} & Omit<ComponentProps<typeof Button>, "name">): ReactNode {
  return (
    <Button
      {...button}
      type="button"
      variant="muted"
      size="icon"
      disabled={false}
      aria-disabled={inert || undefined}
      aria-label={COPY.more(name)}
      className="aria-disabled:opacity-50 @max-[560px]:-ml-1"
      data-connector-menu=""
      data-connector-corner="menu"
    >
      {pending ? <MutedAgentSpinner /> : <MoreHorizontal />}
    </Button>
  );
}

/** A row's "⋯", absent where it would hold nothing. */
export function ConnectorMenu(props: {
  readonly name: string;
  readonly items: readonly ConnectorMenuEntry[];
  /** A write of this row's own is on its way. */
  readonly pending: boolean;
  /** Something else holds the row's actions for now. */
  readonly held: boolean;
}): ReactNode {
  const trigger = useRef<HTMLButtonElement>(null);
  const openedPanel = useRef(false);
  /** The setting last opened in this menu, and whether its choices show. */
  const [visited, setVisited] = useState<{
    readonly label: string;
    readonly open: boolean;
  } | null>(null);
  if (props.items.length === 0) return null;
  const inert = props.pending || props.held;
  const choices =
    visited?.open === true
      ? (props.items
          .filter(isSetting)
          .find(({ label }) => label === visited.label)?.choices ?? null)
      : null;
  const back = (): void =>
    setVisited((last) => (last === null ? null : { ...last, open: false }));
  return (
    <DropdownMenu
      onOpenChange={(open) => {
        if (!open) return;
        openedPanel.current = false;
        setVisited(null);
      }}
    >
      <DropdownMenuTrigger ref={trigger} asChild disabled={inert}>
        <ConnectorMenuButton
          name={props.name}
          pending={props.pending}
          inert={inert}
        />
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        className="w-max min-w-48"
        onEscapeKeyDown={(event) => {
          if (choices === null) return;
          event.preventDefault();
          back();
        }}
        onCloseAutoFocus={(event) => {
          if (!openedPanel.current) return;
          const panel = trigger.current
            ?.closest("[data-connector]")
            ?.querySelector<HTMLElement>("[data-connector-panel]");
          if (!panel) return;
          event.preventDefault();
          panel.focus();
        }}
      >
        {visited !== null && choices !== null ? (
          <SettingChoices
            label={visited.label}
            choices={choices}
            onBack={back}
          />
        ) : (
          props.items.map((item, index) => {
            if (isSetting(item))
              return (
                <SettingEntry
                  key={item.label}
                  setting={item}
                  returned={item.label === visited?.label}
                  onOpen={() => setVisited({ label: item.label, open: true })}
                />
              );
            return (
              <Fragment key={item.label}>
                {item.apart === true && index > 0 ? (
                  <DropdownMenuSeparator />
                ) : null}
                <DropdownMenuItem
                  variant={item.destructive ? "destructive" : "default"}
                  disabled={inert || item.disabled === true}
                  onSelect={() => {
                    openedPanel.current = item.opensPanel;
                    if (trigger.current !== null)
                      item.onSelect(trigger.current);
                  }}
                >
                  <span className="flex min-w-0 flex-1 flex-col">
                    {/* A person's name can be longer than a phone is wide. */}
                    <span className="min-w-0 wrap-anywhere">{item.label}</span>
                    {item.detail ? (
                      <span className="text-ui-xs text-muted-foreground">
                        {item.detail}
                      </span>
                    ) : null}
                  </span>
                  {item.external === true ? <ArrowUpRight aria-hidden /> : null}
                </DropdownMenuItem>
              </Fragment>
            );
          })
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function SettingEntry(props: {
  readonly setting: ConnectorMenuSetting;
  /** The person comes back to it from its choices, and focus with them. */
  readonly returned: boolean;
  readonly onOpen: () => void;
}): ReactNode {
  const { setting, returned } = props;
  const entry = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (returned) entry.current?.focus();
  }, [returned]);
  const inert = setting.choices === null || setting.saving;
  return (
    <DropdownMenuItem
      ref={entry}
      aria-disabled={inert || undefined}
      onSelect={(event) => {
        event.preventDefault();
        if (!inert) props.onOpen();
      }}
    >
      <span className="min-w-0 wrap-break-word">
        {setting.label} · {setting.value}
      </span>
      {setting.saving ? <MutedAgentSpinner /> : null}
    </DropdownMenuItem>
  );
}

/** A setting's choices. A press takes one at once and goes back. */
function SettingChoices(props: {
  readonly label: string;
  readonly choices: ConnectorMenuChoices;
  readonly onBack: () => void;
}): ReactNode {
  const { label, choices, onBack } = props;
  const list = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const items =
      list.current?.querySelectorAll<HTMLElement>("[role^=menuitem]");
    const chosen = list.current?.querySelector<HTMLElement>(
      "[aria-checked=true]",
    );
    (chosen ?? items?.[0])?.focus();
  }, []);
  return (
    <div ref={list}>
      <DropdownMenuItem
        onSelect={(event) => {
          event.preventDefault();
          onBack();
        }}
      >
        {label}
      </DropdownMenuItem>
      <DropdownMenuRadioGroup value={choices.chosen} aria-label={label}>
        {choices.options.map(({ id, name, mark }) => (
          <DropdownMenuRadioItem
            key={id}
            value={id}
            onSelect={(event) => {
              event.preventDefault();
              onBack();
              if (id !== choices.chosen) choices.onChoose(id);
            }}
          >
            {mark}
            <span className="min-w-0 truncate">{name}</span>
          </DropdownMenuRadioItem>
        ))}
      </DropdownMenuRadioGroup>
    </div>
  );
}

/** A connector that can be added. Pressing it starts connecting. */
export function ConnectorTile(props: {
  readonly connector: string;
  readonly name: string;
  /** Null where a press can do nothing. */
  readonly onPress: ((tile: HTMLButtonElement) => void) | null;
  /** Something else holds connecting for now. */
  readonly held: boolean;
}): ReactNode {
  const { name, onPress, held } = props;
  return (
    <li
      data-connector={props.connector}
      data-settings-anchor={connectorAnchor(props.connector)}
      className="min-w-0"
    >
      <ConnectorTileButton
        connector={props.connector}
        name={name}
        disabled={onPress === null}
        aria-disabled={held || undefined}
        aria-label={onPress === null ? name : `${COPY.connect} ${name}`}
        onClick={(event) => {
          if (!held) onPress?.(event.currentTarget);
        }}
      />
    </li>
  );
}

/** The tile itself, for a press or for the menu it opens. */
export function ConnectorTileButton({
  connector,
  name,
  ...button
}: {
  readonly connector: string;
  readonly name: string;
} & Omit<
  ComponentProps<"button">,
  "name" | "type" | "className" | "children"
>): ReactNode {
  const parts = connectorTileParts(connector, name);
  return (
    <button
      {...button}
      type="button"
      className="group/tile flex size-full min-h-14 min-w-0 items-center gap-3 rounded-lg border border-border/60 px-2.5 py-2 text-left outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 enabled:hover:border-muted-foreground enabled:hover:bg-foreground/5 enabled:active:press-scrim disabled:border-transparent disabled:pl-0 disabled:text-muted-foreground @max-[560px]:gap-2 @max-[560px]:px-2"
    >
      <ConnectorListMark name={name} catalogueId={connector} />
      <span className="min-w-0 flex-1 text-ui-sm leading-tight font-medium wrap-break-word">
        {parts.name}
        {parts.detail === null ? null : (
          <span className="block text-ui-xs font-normal text-muted-foreground">
            {parts.detail}
          </span>
        )}
      </span>
      {button.disabled === true ? null : (
        <Plus
          aria-hidden
          className="size-4 shrink-0 text-muted-foreground group-hover/tile:text-foreground @max-[420px]:hidden"
        />
      )}
    </button>
  );
}
