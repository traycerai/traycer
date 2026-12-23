import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { ArrowLeft } from "lucide-react";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { HostRpcRegistry } from "@/lib/host";
import { SettingsMasterDetail } from "@/components/settings/settings-master-detail";
import { Button } from "@/components/ui/button";
import { useIsMobileViewport } from "@/hooks/ui/use-mobile-viewport";
import {
  addTier,
  discardBlankTiers,
  editTierCandidates,
  moveTier,
  newTier,
  removeTier,
  restoreCandidate,
  restoreTier,
  tierDisplayName,
  type RoutingDraft,
  type RoutingTier,
} from "./routing-draft";
import { modelsIn, rowLabel, useRoutingCatalogs } from "./routing-catalogs";
import { RoutingSelect } from "./routing-select";
import { RoutingTierDetail } from "./routing-tier-detail";
import { RoutingTierRail } from "./routing-tier-rail";
import type { ProviderNotice } from "./use-provider-notice";

/** What the page offers to take back after a delete. */
export interface RoutingUndo {
  readonly text: string;
  readonly undo: () => void;
}

/** The rail's row for the tier shown. */
const SELECTED_ROW = 'ul[data-sort-list] [aria-current="true"]';

/** Focuses the first of `selectors` that is on the page. */
function focusFirst(root: HTMLElement, ...selectors: readonly string[]): void {
  for (const selector of selectors) {
    const target = root.querySelector<HTMLElement>(selector);
    if (target !== null) {
      target.focus();
      return;
    }
  }
}

/** Focuses the shown tier's row, or the search that hides it. */
function focusList(page: HTMLElement): void {
  focusFirst(
    page,
    SELECTED_ROW,
    '[aria-label="Search tiers"]',
    "[data-new-tier]",
  );
}

const NO_DEFAULT_TIER = "none";
const TIER_VALUE_PREFIX = "tier:";

/** The "Tiers" tab: the list beside one tier, and the tier for unlisted models. */
export function RoutingTiersTab(props: {
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly draft: RoutingDraft;
  readonly readOnly: boolean;
  readonly providerNotice: ProviderNotice;
  readonly selectedKey: string | null;
  /** The selected tier is to be brought into view and take the focus. */
  readonly revealing: boolean;
  readonly onRevealed: () => void;
  readonly onSelect: (key: string) => void;
  readonly onEdit: (change: (draft: RoutingDraft) => RoutingDraft) => void;
  readonly onUndoable: (undo: RoutingUndo) => void;
  readonly onShowSteps: () => void;
}): ReactNode {
  const { draft, readOnly, onEdit, onSelect } = props;
  const catalogs = useRoutingCatalogs();
  const mobile = useIsMobileViewport();
  // On a phone the list and one tier take turns.
  const [open, setOpen] = useState(false);
  const { revealing, onRevealed } = props;
  if (revealing && !open) setOpen(true);
  // Held here because the list is gone while a phone shows a tier.
  const [query, setQuery] = useState("");
  const root = useRef<HTMLDivElement>(null);
  // Where focus goes once the change just made is on the page.
  const afterRender = useRef<((page: HTMLElement) => void) | null>(null);
  useLayoutEffect(() => {
    const move = afterRender.current;
    if (move === null || root.current === null) return;
    afterRender.current = null;
    move(root.current);
  });
  useLayoutEffect(() => {
    if (!revealing || root.current === null) return;
    // Not the field on a phone, where it would raise the keyboard.
    if (mobile) focusFirst(root.current, "[data-tier-back]");
    else
      focusFirst(
        root.current,
        '[aria-label="Tier name"]:enabled',
        SELECTED_ROW,
      );
    onRevealed();
  }, [revealing, mobile, onRevealed]);
  const selected =
    draft.tiers.find((tier) => tier.key === props.selectedKey) ??
    draft.tiers.at(0) ??
    null;

  const select = (key: string): void => {
    // Takes focus only on a phone, where the list it was in is gone: on a wide
    // page there is no such button.
    afterRender.current = (page) => focusFirst(page, "[data-tier-back]");
    onEdit((current) => discardBlankTiers(current, key));
    onSelect(key);
    setOpen(true);
  };

  const deleteTier = (tier: RoutingTier): void => {
    const index = draft.tiers.indexOf(tier);
    const wasDefault = tier.saved && draft.defaultTierGroupId === tier.name;
    const rest = removeTier(draft, tier.key).tiers;
    // With no tier left, the page starts a new one to write in.
    const blank = newTier();
    const next = rest.at(Math.min(index, rest.length - 1)) ?? blank;
    afterRender.current = focusList;
    onEdit((current) => {
      const removed = removeTier(current, tier.key);
      return removed.tiers.length > 0 ? removed : addTier(removed, blank);
    });
    onSelect(next.key);
    setOpen(false);
    props.onUndoable({
      text: `${tier.name === "" ? "Tier" : tierDisplayName(tier.name)} deleted`,
      undo: () => {
        afterRender.current = focusList;
        onEdit((current) =>
          restoreTier(
            discardBlankTiers(current, null),
            { tier, index },
            wasDefault,
          ),
        );
        onSelect(tier.key);
      },
    });
  };

  const removeModel = (tier: RoutingTier, index: number): void => {
    const candidate = tier.candidates[index];
    // The row that took its place; past the last one there is none.
    const row = `ol [data-sort-focus="${String(index)}"]`;
    afterRender.current = (page) => focusFirst(page, row, "[data-add-model]");
    onEdit((current) =>
      editTierCandidates(current, tier.key, (candidates) =>
        candidates.toSpliced(index, 1),
      ),
    );
    props.onUndoable({
      text: `${rowLabel(candidate, modelsIn(catalogs, candidate.harnessId))} removed`,
      undo: () => {
        afterRender.current = (page) => focusFirst(page, row);
        onEdit((current) =>
          restoreCandidate(current, tier.key, candidate, index),
        );
      },
    });
  };

  const list = (
    <RoutingTierRail
      tiers={draft.tiers}
      query={query}
      onQueryChange={setQuery}
      selectedKey={selected?.key ?? null}
      readOnly={readOnly}
      onSelect={select}
      onMove={(from, to) => onEdit((current) => moveTier(current, from, to))}
      onNewTier={() => {
        const tier = newTier();
        setQuery("");
        afterRender.current = (page) => {
          page
            .querySelector(SELECTED_ROW)
            ?.scrollIntoView({ block: "nearest" });
          focusFirst(page, '[aria-label="Tier name"]');
        };
        onEdit((current) => addTier(current, tier));
        onSelect(tier.key);
        setOpen(true);
      }}
    />
  );
  const back = (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      data-tier-back
      onClick={() => {
        afterRender.current = focusList;
        onEdit((current) => discardBlankTiers(current, null));
        setOpen(false);
      }}
    >
      <ArrowLeft aria-hidden />
      Tiers
    </Button>
  );
  const phoneNav = open ? back : list;

  return (
    <div ref={root} className="flex flex-col md:h-full md:min-h-0">
      <div className="md:min-h-0 md:flex-1">
        <SettingsMasterDetail
          railLabel="Tiers"
          rail={mobile ? null : list}
          mobileSelect={mobile ? phoneNav : null}
          phoneDetailHidden={!open}
        >
          {selected === null ? null : (
            <RoutingTierDetail
              key={selected.key}
              client={props.client}
              draft={draft}
              tier={selected}
              readOnly={readOnly}
              providerNotice={props.providerNotice}
              onEdit={onEdit}
              onDelete={() => deleteTier(selected)}
              onRemoveModel={(index) => removeModel(selected, index)}
              onShowSteps={props.onShowSteps}
            />
          )}
        </SettingsMasterDetail>
      </div>
      <div className="flex shrink-0 flex-wrap items-center gap-2 border-t border-border/60 px-5 py-3 text-ui-sm">
        If a model isn’t in any tier, use
        <RoutingSelect
          label="Tier for a model that isn’t in any tier"
          value={
            draft.defaultTierGroupId === null
              ? NO_DEFAULT_TIER
              : `${TIER_VALUE_PREFIX}${draft.defaultTierGroupId}`
          }
          options={[
            ...draft.tiers
              .filter((tier) => tier.saved)
              .map((tier) => ({
                value: `${TIER_VALUE_PREFIX}${tier.name}`,
                label: tierDisplayName(tier.name),
              })),
            { value: NO_DEFAULT_TIER, label: "no tier, skip this step" },
          ]}
          disabled={readOnly}
          align="start"
          onChange={(value) =>
            onEdit((current) => ({
              ...current,
              defaultTierGroupId:
                value === NO_DEFAULT_TIER
                  ? null
                  : value.slice(TIER_VALUE_PREFIX.length),
            }))
          }
        />
      </div>
    </div>
  );
}
