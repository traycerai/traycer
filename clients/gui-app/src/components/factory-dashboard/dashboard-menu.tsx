import {
  Fragment,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import { Ellipsis } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

/** What the open tab lets a person do to it. */
export interface DashboardTabMenuActions {
  readonly onRename: () => void;
  /** `null` at that end of the row. */
  readonly onMoveLeft: (() => void) | null;
  readonly onMoveRight: (() => void) | null;
  /** `null` for the last tab, which stays. */
  readonly onRemove: (() => void) | null;
  readonly onResetAll: () => void;
}

interface DashboardMenuProps {
  readonly trigger: RefObject<HTMLButtonElement | null>;
  /** On a phone these lead the menu; elsewhere the row has them. */
  readonly onChange: (() => void) | null;
  readonly onNewTab: (() => void) | null;
  /** `null` on a tab with no chart a label narrows. */
  readonly onFilter: (() => void) | null;
  /** `null` for a viewer, and on a computer that cannot save it. */
  readonly tab: DashboardTabMenuActions | null;
  /** `null` for a tab without a default to go back to. */
  readonly onReset: (() => void) | null;
  readonly onCopyImage: (() => void) | null;
  readonly onShareImage: (() => void) | null;
  readonly onDownloadImage: (() => void) | null;
  /** `null` in the tile. */
  readonly onOpenAsTile: (() => void) | null;
  readonly onAccountUsage: () => void;
  /** Finds the field a choice opened, else the open tab, to take the focus. */
  readonly fieldFor: () => HTMLElement | null;
}

interface MenuGroup {
  readonly name: string;
  readonly entries: readonly ReactNode[];
}

/** Everything about the dashboard that is not on a chart. */
export function DashboardMenu(props: DashboardMenuProps): ReactNode {
  const movesFocus = useRef(false);
  const {
    trigger,
    fieldFor,
    tab,
    onAccountUsage,
    onChange,
    onCopyImage,
    onDownloadImage,
    onFilter,
    onNewTab,
    onOpenAsTile,
    onReset,
    onShareImage,
  } = props;
  const groups: readonly MenuGroup[] = [
    {
      name: "open tab",
      entries: [
        item("Change dashboard", onChange),
        item("New tab", onNewTab),
        onFilter === null ? null : (
          <DropdownMenuItem
            key="filter"
            onSelect={() => {
              movesFocus.current = true;
              onFilter();
            }}
          >
            Filter by label
          </DropdownMenuItem>
        ),
      ],
    },
    {
      name: "arrange",
      entries:
        tab === null
          ? []
          : [
              <DropdownMenuItem
                key="rename"
                onSelect={() => {
                  movesFocus.current = true;
                  tab.onRename();
                }}
              >
                Rename tab
              </DropdownMenuItem>,
              <MoveTab key="move" tab={tab} />,
              <RemoveTab
                key="remove"
                movesFocusRef={movesFocus}
                onRemove={tab.onRemove}
              />,
            ],
    },
    {
      name: "reset",
      entries: [
        item("Reset this tab to default", onReset),
        item("Reset all tabs to default", tab === null ? null : tab.onResetAll),
      ],
    },
    {
      name: "image",
      entries: [
        item("Copy image", onCopyImage),
        item("Share image", onShareImage),
        item("Download image", onDownloadImage),
      ],
    },
    {
      name: "elsewhere",
      entries: [
        item("Open as tile", onOpenAsTile),
        item("Account usage", onAccountUsage),
      ],
    },
  ];
  const drawn = groups.filter((group) =>
    group.entries.some((entry) => entry !== null),
  );
  return (
    <DropdownMenu
      onOpenChange={(open) => {
        if (open) movesFocus.current = false;
      }}
    >
      <DropdownMenuTrigger asChild>
        <Button
          ref={trigger}
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label="Dashboard menu"
          data-testid="dashboard-menu"
        >
          <Ellipsis />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        className="w-auto min-w-56"
        onCloseAutoFocus={(event) => {
          // The closing menu takes the focus back to its button, from a field a
          // choice opened and after a removed tab alike.
          if (!movesFocus.current) return;
          const field = fieldFor();
          if (field === null) return;
          event.preventDefault();
          field.focus();
        }}
      >
        {drawn.map((group, at) => (
          <Fragment key={group.name}>
            {at === 0 ? null : <DropdownMenuSeparator />}
            {group.entries}
          </Fragment>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function item(label: string, onSelect: (() => void) | null): ReactNode {
  return onSelect === null ? null : (
    <DropdownMenuItem key={label} onSelect={onSelect}>
      {label}
    </DropdownMenuItem>
  );
}

function MoveTab(props: { readonly tab: DashboardTabMenuActions }): ReactNode {
  const { onMoveLeft, onMoveRight } = props.tab;
  return (
    <DropdownMenuSub>
      <DropdownMenuSubTrigger
        disabled={onMoveLeft === null && onMoveRight === null}
      >
        Move tab
      </DropdownMenuSubTrigger>
      <DropdownMenuSubContent>
        <DropdownMenuItem
          disabled={onMoveLeft === null}
          onSelect={() => onMoveLeft?.()}
        >
          Left
        </DropdownMenuItem>
        <DropdownMenuItem
          disabled={onMoveRight === null}
          onSelect={() => onMoveRight?.()}
        >
          Right
        </DropdownMenuItem>
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  );
}

/**
 * Removes on the second press, and says so on the first. The state is the
 * menu's content's own, so closing the menu forgets the first press.
 */
function RemoveTab(props: {
  readonly movesFocusRef: RefObject<boolean>;
  readonly onRemove: (() => void) | null;
}): ReactNode {
  const { movesFocusRef, onRemove } = props;
  const [armed, setArmed] = useState(false);
  return (
    <>
      <DropdownMenuItem
        variant={armed ? "destructive" : "default"}
        disabled={onRemove === null}
        data-testid="dashboard-remove-tab"
        // A double click and a held key are one press.
        onClick={(event) => {
          if (event.detail > 1) event.preventDefault();
        }}
        onKeyDown={(event) => {
          if (event.repeat) event.preventDefault();
        }}
        onBlur={() => setArmed(false)}
        onSelect={(event) => {
          if (armed) {
            movesFocusRef.current = true;
            onRemove?.();
            return;
          }
          event.preventDefault();
          setArmed(true);
        }}
      >
        {armed ? "Click again to remove" : "Remove tab"}
      </DropdownMenuItem>
      <span role="status" className="sr-only">
        {armed ? "Click again to remove" : ""}
      </span>
    </>
  );
}
