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
  /** `null` for a tab that is not built in, which has no default. */
  readonly onReset: (() => void) | null;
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
  /** `null` on a computer that cannot copy it. */
  readonly onCopyLayout: (() => void) | null;
  readonly onCopyImage: (() => void) | null;
  readonly onShareImage: (() => void) | null;
  readonly onDownloadImage: (() => void) | null;
  /** `null` in the tile. */
  readonly onOpenAsTile: (() => void) | null;
  readonly onAccountUsage: () => void;
  /** Finds the field a choice opened, which takes the focus. */
  readonly fieldFor: () => HTMLElement | null;
}

interface MenuGroup {
  readonly name: string;
  readonly entries: readonly ReactNode[];
}

/** Everything about the dashboard that is not on a chart. */
export function DashboardMenu(props: DashboardMenuProps): ReactNode {
  const openedField = useRef(false);
  const {
    trigger,
    fieldFor,
    tab,
    onAccountUsage,
    onChange,
    onCopyImage,
    onCopyLayout,
    onDownloadImage,
    onFilter,
    onNewTab,
    onOpenAsTile,
    onShareImage,
  } = props;
  const groups: readonly MenuGroup[] = [
    {
      name: "open tab",
      entries: [
        onChange === null ? null : (
          <FieldItem
            key="Change dashboard"
            label="Change dashboard"
            openedFieldRef={openedField}
            onSelect={onChange}
          />
        ),
        onNewTab === null ? null : (
          <FieldItem
            key="New tab"
            label="New tab"
            openedFieldRef={openedField}
            onSelect={onNewTab}
          />
        ),
        onFilter === null ? null : (
          <FieldItem
            key="Filter by label"
            label="Filter by label"
            openedFieldRef={openedField}
            onSelect={onFilter}
          />
        ),
      ],
    },
    {
      name: "arrange",
      entries:
        tab === null
          ? []
          : [
              <FieldItem
                key="Rename tab"
                label="Rename tab"
                openedFieldRef={openedField}
                onSelect={tab.onRename}
              />,
              <MoveTab key="move" tab={tab} />,
              <RemoveTab key="remove" onRemove={tab.onRemove} />,
            ],
    },
    {
      name: "reset",
      entries:
        tab === null
          ? []
          : [
              item("Reset this tab to default", tab.onReset),
              item("Reset all tabs to default", tab.onResetAll),
            ],
    },
    {
      name: "layout",
      entries: [item("Copy layout to other tasks", onCopyLayout)],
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
        if (open) openedField.current = false;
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
          // The closing menu takes back the focus the field took as it opened.
          if (!openedField.current) return;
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

/** An entry that opens a field, which takes the focus once the menu closes. */
function FieldItem(props: {
  readonly label: string;
  readonly openedFieldRef: RefObject<boolean>;
  readonly onSelect: () => void;
}): ReactNode {
  const { label, onSelect, openedFieldRef } = props;
  return (
    <DropdownMenuItem
      onSelect={() => {
        openedFieldRef.current = true;
        onSelect();
      }}
    >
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
  readonly onRemove: (() => void) | null;
}): ReactNode {
  const { onRemove } = props;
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
