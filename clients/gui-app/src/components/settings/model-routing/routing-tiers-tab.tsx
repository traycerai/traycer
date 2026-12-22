import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { GuiHarnessId } from "@traycer/protocol/host/agent/shared";
import type { HostRpcRegistry } from "@/lib/host";
import { cn } from "@/lib/utils";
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

const NO_DEFAULT_TIER = "none";
const TIER_VALUE_PREFIX = "tier:";

/** The "Tiers" tab: the list beside one tier, and the tier for unlisted models. */
export function RoutingTiersTab(props: {
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly draft: RoutingDraft;
  readonly readOnly: boolean;
  readonly signedIn: ReadonlySet<GuiHarnessId> | null;
  readonly turnedOff: ReadonlySet<GuiHarnessId>;
  readonly selectedKey: string | null;
  readonly onSelect: (key: string) => void;
  readonly onEdit: (change: (draft: RoutingDraft) => RoutingDraft) => void;
  readonly onUndoable: (undo: RoutingUndo) => void;
  readonly onShowSteps: () => void;
}): ReactNode {
  const { draft, readOnly, onEdit, onSelect } = props;
  const catalogs = useRoutingCatalogs();
  // On a narrow page the list and one tier take turns.
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  // Where focus goes once the change just made is on the page.
  const afterRender = useRef<((page: HTMLElement) => void) | null>(null);
  useLayoutEffect(() => {
    const move = afterRender.current;
    if (move === null || root.current === null) return;
    afterRender.current = null;
    move(root.current);
  });
  const selected =
    draft.tiers.find((tier) => tier.key === props.selectedKey) ??
    draft.tiers.at(0) ??
    null;

  const select = (key: string): void => {
    // Takes focus only on a narrow page, where the list it was in is hidden:
    // on a wide one the button is not shown.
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
    afterRender.current = (page) =>
      focusFirst(page, SELECTED_ROW, "[data-new-tier]");
    onEdit((current) => {
      const removed = removeTier(current, tier.key);
      return removed.tiers.length > 0 ? removed : addTier(removed, blank);
    });
    onSelect(next.key);
    setOpen(false);
    props.onUndoable({
      text: `${tier.name === "" ? "Tier" : tierDisplayName(tier.name)} deleted`,
      undo: () => {
        afterRender.current = (page) => focusFirst(page, SELECTED_ROW);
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

  return (
    <div ref={root} className="@container flex flex-col">
      <div className="flex flex-col @2xl:grid @2xl:h-[60dvh] @2xl:grid-cols-[minmax(0,1fr)_minmax(0,2.5fr)]">
        <RoutingTierRail
          tiers={draft.tiers}
          selectedKey={selected?.key ?? null}
          readOnly={readOnly}
          className={cn(
            "@max-2xl:max-h-[60dvh] @2xl:border-r @2xl:border-border",
            open && "@max-2xl:hidden",
          )}
          onSelect={select}
          onMove={(from, to) =>
            onEdit((current) => moveTier(current, from, to))
          }
          onNewTier={() => {
            const tier = newTier();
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
        <div
          className={cn(
            "min-w-0 overflow-y-auto p-4",
            !open && "@max-2xl:hidden",
          )}
        >
          {selected === null ? null : (
            <RoutingTierDetail
              key={selected.key}
              client={props.client}
              draft={draft}
              tier={selected}
              readOnly={readOnly}
              signedIn={props.signedIn}
              turnedOff={props.turnedOff}
              backClassName="@2xl:hidden"
              onBack={() => {
                afterRender.current = (page) => focusFirst(page, SELECTED_ROW);
                onEdit((current) => discardBlankTiers(current, null));
                setOpen(false);
              }}
              onEdit={onEdit}
              onDelete={() => deleteTier(selected)}
              onRemoveModel={(index) => removeModel(selected, index)}
              onShowSteps={props.onShowSteps}
            />
          )}
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-2 border-t border-border px-4 py-3 text-ui-sm">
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
