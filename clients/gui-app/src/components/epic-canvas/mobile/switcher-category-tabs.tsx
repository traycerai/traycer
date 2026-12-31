import { AttentionDot } from "@/components/task-bots/task-panel/attention-dot";
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { MoreHorizontal } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { TabsList, TabsTrigger } from "@/components/ui/tabs";
import type { SwitcherCategories } from "@/components/epic-canvas/mobile/switcher-categories";
import { type RailPanelId } from "@/lib/left-panel-ids";
import { isMobileApp } from "@/lib/mobile-app";
import { cn } from "@/lib/utils";

interface ScrollEdges {
  readonly left: boolean;
  readonly right: boolean;
}

const NO_EDGES: ScrollEdges = { left: false, right: false };

/**
 * Which horizontal edges of the scroller currently hide content. Tracked from
 * scroll + resize so the edge fades appear only where something is actually
 * cut off (a static both-ends mask would fade the first/last tab even when
 * fully scrolled to that side).
 */
function useHorizontalScrollEdges(
  ref: React.RefObject<HTMLDivElement | null>,
): ScrollEdges {
  const [edges, setEdges] = useState<ScrollEdges>(NO_EDGES);
  useEffect(() => {
    const el = ref.current;
    if (el === null) return;
    const update = () => {
      const maxScroll = el.scrollWidth - el.clientWidth;
      // 1px slack: fractional scroll positions on touch never settle on the
      // exact integer bounds.
      const left = el.scrollLeft > 1;
      const right = el.scrollLeft < maxScroll - 1;
      setEdges((prev) =>
        prev.left === left && prev.right === right ? prev : { left, right },
      );
    };
    update();
    el.addEventListener("scroll", update, { passive: true });
    const observer = new ResizeObserver(update);
    observer.observe(el);
    return () => {
      el.removeEventListener("scroll", update);
      observer.disconnect();
    };
  }, [ref]);
  return edges;
}

/**
 * The row scrolls sideways and opens at its start, and only its tab names a
 * panel. A panel chosen from outside the row (the list opened on it, a
 * reveal, the menu) - or one picked from More, whose tab is added at the
 * row's end - could sit past the row's edge, named nowhere on screen, so the
 * shown tab is brought into the row's view as the header's tab strip brings
 * its active tab. The focus stays where it is, and the scroll is instant, so
 * it never animates against the sheet sliding in.
 *
 * The row or its tabs can change width after the first layout (the web font
 * arriving widens every label), which would leave a tab brought to the row's
 * end partly cut off again, so the shown tab is brought back whenever one of
 * them is resized, and whenever the rail reorders or hides the tabs.
 */
function useShownTabInView(
  ref: React.RefObject<HTMLDivElement | null>,
  activeCategory: RailPanelId | null,
  categories: SwitcherCategories<RailPanelId>,
): void {
  useLayoutEffect(() => {
    const row = ref.current;
    if (row === null) return;
    const reveal = () => {
      row
        .querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')
        ?.scrollIntoView({ block: "nearest", inline: "nearest" });
    };
    reveal();
    const observer = new ResizeObserver(reveal);
    observer.observe(row);
    for (const tab of row.querySelectorAll('[role="tab"]')) {
      observer.observe(tab);
    }
    return () => {
      observer.disconnect();
    };
  }, [activeCategory, categories, ref]);
}

const FADE_BOTH =
  "[-webkit-mask-image:linear-gradient(to_right,transparent,black_1.5rem,black_calc(100%-1.5rem),transparent)] [mask-image:linear-gradient(to_right,transparent,black_1.5rem,black_calc(100%-1.5rem),transparent)]";
const FADE_LEFT =
  "[-webkit-mask-image:linear-gradient(to_right,transparent,black_1.5rem)] [mask-image:linear-gradient(to_right,transparent,black_1.5rem)]";
const FADE_RIGHT =
  "[-webkit-mask-image:linear-gradient(to_right,black_calc(100%-1.5rem),transparent)] [mask-image:linear-gradient(to_right,black_calc(100%-1.5rem),transparent)]";

function fadeClassForEdges(edges: ScrollEdges): string | null {
  if (edges.left && edges.right) return FADE_BOTH;
  if (edges.left) return FADE_LEFT;
  if (edges.right) return FADE_RIGHT;
  return null;
}

/**
 * The category tab bar for the mobile "Switch tab" sheet: a `line`-variant
 * `TabsList` whose triggers take natural width and scroll horizontally when the
 * categories overflow phone width, then - pinned outside the scroller, so it
 * never scrolls away - a "More" menu holding the panels the user turned off in
 * Settings' Layout tab. Rendered inside the sheet's `Tabs` root so chip selection
 * flows through Radix; a More pick goes through `onSelect`, the same handler.
 * A panel picked from More gets its chip at the end of the bar while it is
 * shown, so the shown panel is always a selected tab, named on screen and
 * naming its body; the row scrolls to it. `trailing` ends the row past More,
 * pinned like it.
 */
export function SwitcherCategoryTabs(props: {
  readonly categories: SwitcherCategories<RailPanelId>;
  readonly activeCategory: RailPanelId | null;
  readonly onSelect: (id: RailPanelId) => void;
  readonly trailing: ReactNode;
}) {
  const { categories, activeCategory, onSelect, trailing } = props;
  const listRef = useRef<HTMLDivElement>(null);
  const edges = useHorizontalScrollEdges(listRef);
  useShownTabInView(listRef, activeCategory, categories);
  const shownFromMore =
    categories.more.find((definition) => definition.id === activeCategory) ??
    null;
  const chips =
    shownFromMore === null
      ? categories.bar
      : [...categories.bar, shownFromMore];
  return (
    <div className="flex items-center">
      <TabsList
        ref={listRef}
        variant="line"
        // The sideways drawer must not dismiss while this rail pans.
        data-vaul-no-drag={isMobileApp() ? "" : undefined}
        // This list is a scroll container (`overflow-x-auto`), which makes
        // overflow-y compute to `auto` too - any vertical spill inside it
        // becomes a user-visible vertical scroller rather than clipping. So
        // nothing may exceed the list's height: it sizes to its triggers
        // (`h-auto` on the base height's exact modifier so `cn`
        // replaces the fixed `h-8`), and the triggers themselves carry the full
        // 44px touch height (min-h-[44px] below), which also collapses the
        // coarse-pointer hit-slop `::after` (`height: max(100%, 44px)` in
        // mobile-shell-touch-targets.css) to an exact fit.
        //
        // Every override here has to spell its modifier the way `ui/tabs` spells
        // its own, and the reason is not style. `cn` only drops the
        // base utility when both sides carry the IDENTICAL modifier chain; spell
        // them differently and both ship, at which point the cascade decides -
        // and the bare shadcn variants (`data-horizontal:`, `data-active:`,
        // registered in `shadcn/tailwind.css`) compile `:where()`-wrapped, so
        // they carry ZERO specificity while the `data-[…]` form carries a real
        // attribute. A bare-variant override is therefore safe only while it is
        // the sole rule for that property, and loses outright the moment the
        // primitive states the same property with real specificity. Matching the
        // spelling is what keeps the base out of the class list entirely, which
        // is the only version of this that does not depend on winning a fight.
        // `switcher-category-tabs.test.tsx` derives that coupling from the
        // primitive rather than restating it.
        className={cn(
          "no-scrollbar min-w-0 flex-1 justify-start gap-1 overflow-x-auto px-2 group-data-[orientation=horizontal]/tabs:h-auto",
          fadeClassForEdges(edges),
        )}
        aria-label="Tab categories"
      >
        {chips.map((definition) => {
          const Icon = definition.icon;
          return (
            <TabsTrigger
              key={definition.id}
              value={definition.id}
              // `min-h-[44px]`, not `min-h-11`: this surface's root font is 15px,
              // so a rem-based `11` is 41.25px and would leave the 44px hit-slop
              // `::after` spilling out of the list's exact fit.
              //
              // `data-[state=active]:bg-transparent`: force the active state
              // fill-less, so it paints no box where the active `--background`
              // differs from the sheet surface - e.g. a white box in a light
              // portal. `ui/tabs`' line variant already answers this for a
              // `variant="line"` list, but it answers it by out-specifying the
              // default fill rather than removing it, so the guarantee lasts only
              // as long as this list stays on that variant. Stated here in the
              // primitive's own spelling, `cn` drops the default fill
              // outright and the outcome stops depending on which rule wins.
              //
              // The active indicator is a `::before` underline, NOT ui/tabs'
              // `::after` one: the mobile-shell hit-slop
              // (`mobile-shell-touch-targets.css`) claims every trigger's single
              // `::after` under `@media (pointer: coarse)`, so on touch devices
              // that `::after` is the (now transparent) slop, not the indicator.
              // `::before` is untouched by both ui/tabs and the slop rule, so it
              // renders the underline cleanly with no shared-pseudo collision.
              // ui/tabs' own `::after` still carries a `bottom-[-5px]` offset for
              // the indicator it thinks it owns, which on a fine pointer - a
              // narrow desktop window, where this shell also renders and no slop
              // rule overrides the geometry - hangs 5px below the trigger and
              // reopens the spill; pinning it flush is the same "nothing exceeds
              // the list" rule as the height above.
              className="min-h-[44px] flex-none data-[state=active]:bg-transparent dark:data-[state=active]:bg-transparent group-data-[orientation=horizontal]/tabs:after:bottom-0 before:pointer-events-none before:absolute before:inset-x-0 before:bottom-0 before:h-0.5 before:rounded-full before:bg-foreground before:opacity-0 before:transition-opacity data-[state=active]:before:opacity-100"
              data-testid={`mobile-switcher-tab-${definition.id}`}
            >
              <span className="relative">
                <Icon className="size-4" />
                <AttentionDot panelIds={[definition.id]} />
              </span>
              {definition.title}
            </TabsTrigger>
          );
        })}
      </TabsList>
      {categories.more.length === 0 ? null : (
        <SwitcherMoreMenu panels={categories.more} onSelect={onSelect} />
      )}
      {trailing === null || trailing === undefined ? null : (
        <span className="mr-1 flex shrink-0 items-center">{trailing}</span>
      )}
    </div>
  );
}

/**
 * The trailing "More" entry: the panels turned off in Settings' Layout tab, which
 * stay reachable here because the phone has no other route to their contents.
 * Picking one selects it exactly as its chip would. The button and its items
 * are the 44px touch targets the bar's chips are; `min-h-[44px]` and not
 * `min-h-11`, as the chips explain.
 */
function SwitcherMoreMenu(props: {
  readonly panels: SwitcherCategories<RailPanelId>["more"];
  readonly onSelect: (id: RailPanelId) => void;
}) {
  const { panels, onSelect } = props;
  return (
    <DropdownMenu>
      <span className="mr-1 flex shrink-0 items-center">
        <DropdownMenuTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            size="icon-touch"
            aria-label="More categories"
            data-testid="mobile-switcher-more"
            className="min-h-[44px] min-w-11"
          >
            <MoreHorizontal className="size-4" />
          </Button>
        </DropdownMenuTrigger>
      </span>
      <DropdownMenuContent align="end" className="w-max min-w-40">
        {panels.map((definition) => {
          const Icon = definition.icon;
          return (
            <DropdownMenuItem
              key={definition.id}
              data-testid={`mobile-switcher-more-${definition.id}`}
              className="pointer-coarse:min-h-[44px]"
              onSelect={() => {
                onSelect(definition.id);
              }}
            >
              <Icon />
              {definition.title}
            </DropdownMenuItem>
          );
        })}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
