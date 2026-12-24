import { useEffect, useRef } from "react";
import type { ReactNode } from "react";
import type { WorktreeBindingSelectorRowV12 } from "@traycer/protocol/host";
import { WorktreeRowStatusBadge } from "@/components/worktree/worktree-row-status-badge";
import type { WorktreeFolderRowBadge } from "@/lib/worktree/worktree-folder-disabled-reason";
import {
  Command,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandNoMatch,
} from "@/components/ui/command";
import { DropdownMenuLabel } from "@/components/ui/dropdown-menu";
import { StartTruncatedText } from "@/components/ui/start-truncated-text";
import {
  FilePathReveal,
  FilePathRevealProvider,
} from "@/components/file-path-tooltip";
import { formatGitWorktreeLabel } from "@/lib/git/worktree-label";
import { cn } from "@/lib/utils";
import { worktreeRowKey } from "@/lib/worktree/worktree-row-key";
import { WorktreeFolderNoMatchReporter } from "@/components/worktree/worktree-folder-no-match";

/**
 * Searchable "Folders" list over an epic's worktree bindings, shared by every
 * surface that picks a worktree (git diff panel, terminal creation, file
 * tree). Rows are rendered in the order given - callers own sorting and the
 * per-row filesystem path (`secondaryLabel`).
 */
export interface WorktreeFolderListProps {
  readonly rows: ReadonlyArray<WorktreeBindingSelectorRowV12>;
  readonly selectedRow: WorktreeBindingSelectorRowV12 | null;
  readonly secondaryLabel: (row: WorktreeBindingSelectorRowV12) => string;
  /**
   * Status badge for a row. `disabled` independently controls selection, so a
   * failed setup can remain visible without blocking its usable directory.
   */
  readonly rowBadge: (
    row: WorktreeBindingSelectorRowV12,
  ) => WorktreeFolderRowBadge | null;
  readonly onSelect: (row: WorktreeBindingSelectorRowV12) => void;
  /**
   * Focus the search input when the list mounts. Because the list mounts only
   * after the bindings query resolves, this grabs focus even when the list
   * appears *after* the popover opens. cmdk then owns arrow-key navigation and
   * Enter-to-select while focus stays in the input.
   */
  readonly autoFocusSearch: boolean;
  /** Shown when `rows` is empty. Callers own the copy since "no rows" means something different per surface (e.g. no worktrees at all vs. no directories in this epic). */
  readonly emptyMessage: string;
}

export function WorktreeFolderList(props: WorktreeFolderListProps): ReactNode {
  const selectedRowContentRef = useRef<HTMLDivElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const selectedRowKey =
    props.selectedRow === null ? null : worktreeRowKey(props.selectedRow);
  const selectedRow = props.rows.find(
    (row) =>
      worktreeRowKey(row) === selectedRowKey &&
      props.rowBadge(row)?.disabled !== true,
  );
  const initialValue =
    selectedRow === undefined
      ? undefined
      : `${formatGitWorktreeLabel(selectedRow)} ${props.secondaryLabel(selectedRow)} ${selectedRow.runningDir}`;

  useEffect(() => {
    if (selectedRowKey === null) return;
    selectedRowContentRef.current?.scrollIntoView({
      block: "nearest",
      inline: "nearest",
    });
  }, [selectedRowKey]);

  // Imperative focus (not the `autoFocus` JSX prop, which jsx-a11y forbids) on
  // mount. Since the list only mounts once bindings resolve, this also focuses
  // the input when the list appears *after* the popover opens.
  const { autoFocusSearch } = props;
  useEffect(() => {
    if (!autoFocusSearch) return;
    searchInputRef.current?.focus();
  }, [autoFocusSearch]);

  return (
    <section
      aria-label="Folders"
      className="p-2.5"
      data-testid="worktree-folder-list"
    >
      <DropdownMenuLabel>Folders</DropdownMenuLabel>
      <FilePathRevealProvider>
        <Command
          variant="embedded"
          selection="flat"
          defaultValue={initialValue}
        >
          <CommandInput
            ref={searchInputRef}
            placeholder="Search repo, branch, or path…"
          />
          <WorktreeFolderNoMatchReporter selectedValue={initialValue} />
          <CommandList>
            <CommandNoMatch things="folders" empty={props.emptyMessage} />
            <CommandGroup>
              {props.rows.map((row) => {
                const label = formatGitWorktreeLabel(row);
                const secondary = props.secondaryLabel(row);
                const badge = props.rowBadge(row);
                const disabled = badge?.disabled ?? false;
                const selected =
                  selectedRowKey !== null &&
                  worktreeRowKey(row) === selectedRowKey;

                return (
                  <CommandItem
                    key={worktreeRowKey(row)}
                    value={`${label} ${secondary} ${row.runningDir}`}
                    disabled={disabled}
                    data-checked={selected ? "true" : undefined}
                    onSelect={() => {
                      if (disabled) return;
                      props.onSelect(row);
                    }}
                    className={cn(!disabled && "cursor-pointer")}
                  >
                    <div
                      ref={selected ? selectedRowContentRef : null}
                      className="min-w-0 flex-1"
                    >
                      <div className="truncate font-medium">{label}</div>
                      {/* `pointer-events-auto` re-opens the one hole this row
                        needs. A disabled CommandItem takes
                        `pointer-events-none` for the whole row, and a
                        `checking`/`missing` worktree - still visible, and the
                        row whose location someone most wants to read - would
                        otherwise have no reachable trigger. Selection stays
                        shut: `onSelect` returns early while disabled. */}
                      <FilePathReveal content={secondary} side="bottom">
                        <StartTruncatedText className="pointer-events-auto block min-w-0 text-ui-xs text-muted-foreground">
                          {secondary}
                        </StartTruncatedText>
                      </FilePathReveal>
                    </div>
                    {badge === null ? null : (
                      <WorktreeRowStatusBadge
                        label={badge.label}
                        pending={badge.pending}
                        tone={badge.tone}
                        detail={badge.detail}
                      />
                    )}
                  </CommandItem>
                );
              })}
            </CommandGroup>
          </CommandList>
        </Command>
      </FilePathRevealProvider>
    </section>
  );
}
