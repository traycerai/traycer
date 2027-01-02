import { useEffect, useRef } from "react";
import { Archive } from "lucide-react";
import { PaletteItemRow } from "@/components/command-palette/palette-item-row";
import type { ArchivedPaletteSearch } from "@/components/command-palette/use-archived-palette-search";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { CommandGroup } from "@/components/ui/command";
import type { CommandItem } from "@/lib/commands/types";

export function ArchivedPaletteResults(props: {
  readonly search: ArchivedPaletteSearch;
  readonly onSelect: (item: CommandItem) => void;
}) {
  const { search, onSelect } = props;
  const more = useRef<HTMLDivElement>(null);
  const loadMore = search.loadMore;
  useEffect(() => {
    const row = more.current;
    if (
      row === null ||
      search.status !== "ready" ||
      typeof IntersectionObserver === "undefined"
    )
      return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.at(0)?.isIntersecting) loadMore();
      },
      { root: row.closest("[cmdk-list]") },
    );
    observer.observe(row);
    return () => observer.disconnect();
  }, [loadMore, search.hasMore, search.status]);

  if (
    search.status === "idle" ||
    (search.status === "ready" && search.items.length === 0)
  )
    return null;
  return (
    <>
      <CommandGroup forceMount heading="Archived">
        {search.items.map((item) => (
          <PaletteItemRow
            key={item.id}
            value={item.id}
            forceMount
            onSelect={() => onSelect(item)}
          >
            <Archive aria-hidden />
            <span className="min-w-0 truncate">{item.label}</span>
          </PaletteItemRow>
        ))}
        {search.status === "loading" ? (
          <div
            role="status"
            className="flex items-center gap-2 px-2 py-2 text-ui-sm text-muted-foreground"
          >
            <AgentSpinningDots
              className={undefined}
              testId={undefined}
              variant={undefined}
            />
            Searching…
          </div>
        ) : null}
        {search.status === "error" ? (
          <div
            role="status"
            className="flex items-center gap-2 px-2 py-2 text-ui-sm text-muted-foreground"
          >
            Search failed.
            <button type="button" className="underline" onClick={search.retry}>
              Retry
            </button>
          </div>
        ) : null}
      </CommandGroup>
      {search.hasMore ? <div ref={more} className="h-px" aria-hidden /> : null}
    </>
  );
}
