import { useRef, useState } from "react";
import { Check, ChevronDown, Ellipsis, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { KEEPS_CANVAS_TOUCHES_ATTRIBUTE } from "@/lib/canvas-page";
import { cn } from "@/lib/utils";
import type { CanvasLayoutSnapshot } from "@traycer/protocol/persistence/epic/canvas-layout";
import { useIsMobileViewport } from "@/hooks/ui/use-mobile-viewport";
import {
  boardName,
  preserveFocusOnCanvasMenuClose,
  type CanvasPageItems,
} from "./canvas-model";
import { OutsidePressCatcher } from "./canvas-phone-controls";

/**
 * Pages and the current page's reading order share one dropdown, so the canvas
 * keeps a single toolbar row under the tile's own tab strip.
 */
export function CanvasPageMenu({
  pages,
  viewOnly,
  page,
  boards,
  onSelect,
  onRename,
  onAdd,
  onRemove,
  onCenterBoard,
}: {
  readonly viewOnly: boolean;
  readonly pages: CanvasLayoutSnapshot["pages"];
  readonly page: string;
  readonly boards: CanvasPageItems["boards"];
  readonly onSelect: (id: string) => void;
  readonly onRename: (id: string, name: string) => void;
  readonly onAdd: () => void;
  readonly onRemove: (id: string) => void;
  readonly onCenterBoard: (path: string) => void;
}) {
  const phone = useIsMobileViewport();
  const [open, setOpen] = useState(false);
  const [renaming, setRenaming] = useState<string | null>(null);
  const current = pages.find((item) => item.id === page);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <OutsidePressCatcher open={open} />
      <PopoverTrigger asChild>
        <Button
          variant="ghost"
          size="sm"
          className="min-w-0 max-w-full shrink"
          aria-label="Pages"
        >
          <span className="max-w-40 truncate">{current?.name ?? "Page"}</span>
          <ChevronDown />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        onCloseAutoFocus={preserveFocusOnCanvasMenuClose}
        align="start"
        className={cn(
          "overflow-hidden",
          phone ? "w-[min(88vw,22rem)]" : "w-64",
        )}
        {...{ [KEEPS_CANVAS_TOUCHES_ATTRIBUTE]: "" }}
      >
        <ul
          aria-label="Canvas pages"
          className="-m-1 flex min-h-0 flex-col overflow-y-auto p-1"
        >
          {pages.map((item) => (
            <li key={item.id}>
              <div className="group flex items-center gap-1 rounded-md hover:bg-foreground/5">
                {renaming === item.id ? (
                  <PageNameInput
                    value={item.name}
                    onDone={(name) => {
                      if (name !== null) onRename(item.id, name);
                      setRenaming(null);
                    }}
                  />
                ) : (
                  <Button
                    variant="ghost"
                    size="sm"
                    className="min-w-0 flex-1 pointer-coarse:min-h-11"
                    aria-current={item.id === page ? "page" : undefined}
                    onClick={() => {
                      onSelect(item.id);
                      setOpen(false);
                    }}
                  >
                    <Check
                      className={cn(item.id === page ? "visible" : "invisible")}
                    />
                    <span className="min-w-0 flex-1 truncate text-left">
                      {item.name}
                    </span>
                  </Button>
                )}
                {viewOnly || renaming === item.id ? null : (
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <Button
                        variant="ghost"
                        size="icon-xs"
                        aria-label={`Actions for ${item.name}`}
                      >
                        <Ellipsis />
                      </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end">
                      <DropdownMenuItem onSelect={() => setRenaming(item.id)}>
                        Rename
                      </DropdownMenuItem>
                      <DropdownMenuItem
                        disabled={pages.length <= 1}
                        variant="destructive"
                        onSelect={() => onRemove(item.id)}
                      >
                        Delete
                      </DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                )}
              </div>
              {item.id === page && boards.length > 0 ? (
                <ReadingOrder
                  boards={boards}
                  onCenter={(path) => {
                    onCenterBoard(path);
                    setOpen(false);
                  }}
                />
              ) : null}
            </li>
          ))}
        </ul>
        {viewOnly ? null : (
          <Button
            variant="ghost"
            size="sm"
            className="w-full shrink-0"
            onClick={() => {
              onAdd();
              setOpen(false);
            }}
          >
            <Plus />
            <span className="min-w-0 flex-1 text-left">New page</span>
          </Button>
        )}
      </PopoverContent>
    </Popover>
  );
}

function PageNameInput({
  value,
  onDone,
}: {
  readonly value: string;
  readonly onDone: (name: string | null) => void;
}) {
  const cancelled = useRef(false);
  return (
    <Input
      className="touch-auto"
      data-canvas-page-name=""
      aria-label="Page name"
      size="xs"
      defaultValue={value}
      ref={(node) => node?.focus()}
      onBlur={(event) => {
        const name = event.currentTarget.value.trim();
        onDone(
          !cancelled.current && name.length > 0 && name !== value ? name : null,
        );
      }}
      onKeyDown={(event) => {
        event.stopPropagation();
        if (event.code === "Escape") {
          cancelled.current = true;
          event.currentTarget.blur();
        }
        if (event.code === "Enter") event.currentTarget.blur();
      }}
    />
  );
}

/**
 * The boards of the current page in reading order: click jumps. The order is
 * the agent's to write, in `canvas.json`.
 */
function ReadingOrder({
  boards,
  onCenter,
}: {
  readonly boards: CanvasPageItems["boards"];
  readonly onCenter: (path: string) => void;
}) {
  return (
    <ol aria-label="Board reading order" className="mb-1 ml-6 flex flex-col">
      {boards.map(([path, board], index) => (
        <li
          key={path}
          className="flex items-center rounded-md hover:bg-foreground/5"
        >
          <Button
            variant="ghost"
            size="xs"
            className="min-w-0 flex-1 pointer-coarse:min-h-11"
            onClick={() => onCenter(path)}
          >
            <span className="w-4 shrink-0 text-muted-foreground tabular-nums">
              {index + 1}
            </span>
            <span className="min-w-0 flex-1 truncate text-left">
              {board.title || boardName(path)}
            </span>
          </Button>
        </li>
      ))}
    </ol>
  );
}
