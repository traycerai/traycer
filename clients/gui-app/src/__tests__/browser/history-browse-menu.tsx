import { useState, type ReactElement, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { Book, Box, Folder, Laptop, Monitor } from "lucide-react";
import { Dialog as DialogPrimitive } from "radix-ui";
import { HistoryFilterChips } from "@/components/epics/history-filter-chips";
import { HistoryFilterDrawer } from "@/components/epics/history-filter-drawer";
import { HistoryFilterList } from "@/components/epics/history-filter-list";
import type {
  HistoryFilterGroup,
  HistoryFilterOption,
  HistoryFilterSection,
} from "@/components/epics/history-filter-sections";
import type { HistoryMatchMode } from "@/components/home/data/home-page.data";
import { PromotableModalFrame } from "@/components/layout/dialogs/promotable-modal-frame";
import { OrganizationDot } from "@/components/organization/organization-metadata";
import { TooltipProvider } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import "@/lib/theme-applier";
import "@/index.css";

/**
 * History's filters over 500 computers, 40 labels, 60 repositories and 80
 * folders, inside a frame inset from the window as the History dialog is.
 * `?cover` puts them in the drawer, as the narrow window does, and `?dialog`
 * in the modal frame History opens in.
 */
const ICON = "size-4 shrink-0 text-muted-foreground";

function option(
  value: string,
  icon: ReactElement,
  rest: Partial<HistoryFilterOption>,
): HistoryFilterOption {
  return {
    value,
    label: value,
    icon,
    count: null,
    detail: null,
    host: null,
    ...rest,
  };
}

const NAMED = ["MacBook Air", "Linux workstation", "bench-linux-01"];
const computers = Array.from({ length: 500 }, (_, index) => {
  const removed = index >= 260;
  const sandbox = index >= NAMED.length && index % 4 !== 0;
  const local = index === 0;
  let icon = <Monitor className={ICON} />;
  if (local) icon = <Laptop className={ICON} />;
  else if (sandbox) icon = <Box className={ICON} />;
  return option(`host-${index}`, icon, {
    label: NAMED[index] ?? `sandbox-review-${7431 - index * 3}`,
    count: Math.max(1, 500 - index),
    host: { kind: sandbox ? "sandbox" : "computer", local, removed },
  });
});
const DOTS = ["red", "blue", "green", "yellow", "purple"] as const;
const OPTIONS: ReadonlyArray<
  readonly [HistoryFilterGroup, string, ReadonlyArray<HistoryFilterOption>]
> = [
  [
    "label",
    "Labels",
    Array.from({ length: 40 }, (_, index) =>
      option(
        `Label ${index}`,
        <OrganizationDot color={DOTS[index % DOTS.length]} />,
        {},
      ),
    ),
  ],
  ["host", "Computers", computers],
  [
    "repo",
    "Repositories",
    Array.from({ length: 60 }, (_, index) =>
      option(`traycerai/repository-${index}`, <Book className={ICON} />, {
        label: `repository-${index}`,
        detail: `traycerai/repository-${index}`,
        count: 60 - index,
      }),
    ),
  ],
  [
    "folder",
    "Folders",
    Array.from({ length: 80 }, (_, index) =>
      option(`folder-${index}`, <Folder className={ICON} />, {
        label: `/Users/someone/Developer/clients/projects/workspace-${index}`,
        detail: index % 2 === 0 ? "MacBook Air" : "Linux workstation",
        count: 80 - index,
      }),
    ),
  ],
];

const params = new URLSearchParams(window.location.search);

function Surface(props: { readonly children: ReactNode }): ReactElement {
  if (!params.has("dialog"))
    return (
      <div className="flex h-safe-dvh items-center justify-center bg-canvas p-6">
        {props.children}
      </div>
    );
  return (
    <DialogPrimitive.Root defaultOpen>
      <PromotableModalFrame
        icon={null}
        title="History"
        contentClassName="h-[80vh] w-[80vw]"
        dataAttributes={{ "data-testid": "history-dialog" }}
        headerActions={null}
        promote={null}
        closeTestId="close-history"
        onClose={() => undefined}
        onEscapeKeyDown={() => undefined}
        focusOnOpen
      >
        <div className="flex min-h-0 flex-1">{props.children}</div>
      </PromotableModalFrame>
    </DialogPrimitive.Root>
  );
}

export function Fixture(): ReactElement {
  const cover = params.has("cover");
  const [frame, setFrame] = useState<HTMLElement | null>(null);
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [mode, setMode] = useState<HistoryMatchMode>("any");
  const sections = OPTIONS.map(
    ([group, heading, options]): HistoryFilterSection => ({
      group,
      heading,
      options,
      selected: new Set(
        options
          .map(({ value }) => value)
          .filter((value) => selected.has(value)),
      ),
      mode,
      canAdd: true,
      note: null,
      onModeChange: setMode,
      onToggle: (value) =>
        setSelected((now) => {
          const next = new Set(now);
          if (!next.delete(value)) next.add(value);
          return next;
        }),
    }),
  );
  const onClear = (): void => setSelected(new Set());
  return (
    <TooltipProvider>
      <Surface>
        <div
          ref={setFrame}
          data-testid="frame"
          className={cn(
            "relative flex size-full overflow-hidden rounded-xl border bg-background text-foreground",
            // The drawer closes itself where the sidebar has room.
            cover && "max-w-180",
          )}
        >
          {cover ? null : (
            <div
              data-testid="sidebar"
              className="w-58 shrink-0 overflow-y-auto border-e p-2"
            >
              <HistoryFilterList
                sections={sections}
                place={{ kind: "beside", frame }}
              />
            </div>
          )}
          <div className="flex min-w-0 flex-col items-start gap-2 p-4">
            {cover ? (
              <HistoryFilterDrawer
                frame={frame}
                sections={sections}
                count={selected.size}
                onClear={onClear}
              />
            ) : null}
            <HistoryFilterChips
              sections={sections}
              onClear={onClear}
              onFocusSearch={() => undefined}
            />
          </div>
        </div>
      </Surface>
    </TooltipProvider>
  );
}

const root = document.querySelector("#root");
if (root === null) throw new Error("history browse menu fixture root missing");
createRoot(root).render(<Fixture />);
