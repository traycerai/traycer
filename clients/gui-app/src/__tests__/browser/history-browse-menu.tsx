import { useRef, useState, type ReactElement } from "react";
import { createRoot } from "react-dom/client";
import { Book, Box, Folder, Laptop, Monitor } from "lucide-react";
import {
  HistoryBrowseCover,
  HistoryBrowseMenu,
} from "@/components/epics/history-browse-menu";
import type {
  HistoryFilterGroup,
  HistoryFilterOption,
  HistoryFilterSection,
} from "@/components/epics/history-filter-sections";
import { OrganizationDot } from "@/components/organization/organization-metadata";
import { TooltipProvider } from "@/components/ui/tooltip";
import "@/lib/theme-applier";
import "@/index.css";

/**
 * The browse menu beside a stand-in sidebar: 500 computers, 40 labels, 60
 * repositories and 80 folders, inside a frame inset from the window as the
 * History dialog is. `?cover` shows it over a drawer, as the narrow window does.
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

function Section(props: {
  readonly section: HistoryFilterSection;
  readonly frame: HTMLElement | null;
  readonly cover: boolean;
}): ReactElement {
  const { section, cover } = props;
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const top = section.options.slice(0, 3);
  const picked = section.options.filter(
    ({ value }) =>
      section.selected.has(value) && !top.some((one) => one.value === value),
  );
  return (
    <section ref={anchor} aria-label={section.heading} className="pb-4">
      <h2 className="px-2 py-1 text-ui-xs text-muted-foreground">
        {section.heading}
      </h2>
      {[...top, ...picked].map(({ value, label }) => (
        <button
          key={value}
          type="button"
          aria-pressed={section.selected.has(value)}
          className="block w-full truncate rounded-md px-2 py-1 text-start text-ui-sm aria-pressed:bg-foreground/8"
          onClick={() => section.onToggle(value)}
        >
          {label}
        </button>
      ))}
      <button
        ref={trigger}
        type="button"
        aria-expanded={open}
        className="block w-full rounded-md px-2 py-1 text-start text-ui-sm text-muted-foreground"
        onClick={() => setOpen(!open)}
      >
        Browse all
      </button>
      {cover ? null : (
        <HistoryBrowseMenu
          section={section}
          open={open}
          onOpenChange={setOpen}
          trigger={trigger}
          anchor={anchor}
          frame={props.frame}
        />
      )}
      {cover && open ? (
        <HistoryBrowseCover
          section={section}
          trigger={trigger}
          onBack={() => setOpen(false)}
        />
      ) : null}
    </section>
  );
}

export function Fixture(): ReactElement {
  const cover = new URLSearchParams(window.location.search).has("cover");
  const [frame, setFrame] = useState<HTMLElement | null>(null);
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  return (
    <TooltipProvider>
      <div className="flex h-dvh items-center justify-center bg-canvas p-6">
        <div
          ref={setFrame}
          data-testid="frame"
          className="relative flex size-full overflow-hidden rounded-xl border bg-background text-foreground"
        >
          <div
            data-testid="sidebar"
            className={
              cover
                ? "absolute inset-y-0 start-0 w-80 border-e bg-popover"
                : "w-58 border-e"
            }
          >
            <div className="h-full overflow-y-auto p-2">
              {OPTIONS.map(([group, heading, options]) => (
                <Section
                  key={group}
                  frame={frame}
                  cover={cover}
                  section={{
                    group,
                    heading,
                    options,
                    selected,
                    mode: "any",
                    canAdd: true,
                    note: null,
                    onModeChange: null,
                    onToggle: (value) =>
                      setSelected((now) => {
                        const next = new Set(now);
                        if (!next.delete(value)) next.add(value);
                        return next;
                      }),
                  }}
                />
              ))}
            </div>
          </div>
        </div>
      </div>
    </TooltipProvider>
  );
}

const root = document.querySelector("#root");
if (root === null) throw new Error("history browse menu fixture root missing");
createRoot(root).render(<Fixture />);
