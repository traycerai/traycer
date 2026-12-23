import { useEffect, useRef, useState, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import type { VirtuosoHandle } from "react-virtuoso";
import type { HarnessModelRow } from "@/components/home/data/harness-model-search";
import { HarnessModelPickerList } from "@/components/home/pickers/harness-model-picker-list";
import { TooltipProvider } from "@/components/ui/tooltip";
import "@/lib/theme-applier";
import "@/index.css";

/**
 * The REAL model list in a box whose height the page sets, as the popover sets
 * it: `browser-tests/model-rows-view.spec.ts` reads which rows it cuts. Two
 * groups, the second with a break just above the last page of rows.
 * `?selected=` is the model it opens on.
 */

const GROUPS = ["Anthropic", "OpenAI"] as const;

function modelRow(index: number): HarnessModelRow {
  const group = GROUPS[index < 4 ? 0 : 1];
  const label = `Model ${index}`;
  return {
    id: `m${index}`,
    value: `m${index}`,
    harnessId: "opencode",
    harnessLabel: "OpenCode",
    label,
    browseLabel: label,
    providerGroupId: group,
    providerGroupLabel: group,
    capacityLabel: null,
    deprecationNotice: null,
    model: {
      harnessId: "opencode",
      slug: `m${index}`,
      label,
      description: null,
      contextWindow: null,
      maxOutputTokens: null,
      defaultReasoningEffort: null,
      supportedReasoningEfforts: [],
      defaultServiceTier: null,
      supportedServiceTiers: [],
      deprecationNotice: null,
      metadata: {},
    },
    searchLabel: label,
    searchSlug: `m${index}`,
    searchProviderLabel: group,
    searchProviderId: group,
    searchOpenCodeProviderLabel: group,
    searchOpenCodeProviderId: group,
  };
}

const ROWS = Array.from({ length: 11 }, (_unused, index) => modelRow(index));

interface ModelRowsProbe {
  readonly setHeight: (px: number) => void;
  /** Moves the keyboard's row, bringing it into view as the picker does. */
  readonly moveTo: (index: number) => void;
}

declare global {
  interface Window {
    __modelRows: ModelRowsProbe | undefined;
  }
}

export function ModelRowsPage(props: { readonly selected: number }): ReactNode {
  const [height, setHeight] = useState(200);
  const [active, setActive] = useState(props.selected);
  const listRef = useRef<VirtuosoHandle | null>(null);
  useEffect(() => {
    window.__modelRows = {
      setHeight,
      moveTo: (index) => {
        setActive(index);
        listRef.current?.scrollIntoView({ index, behavior: "auto" });
      },
    };
  }, []);
  return (
    <div className="w-80" style={{ height }}>
      <HarnessModelPickerList
        idPrefix="models"
        listboxId="models"
        listRef={listRef}
        listKey="models"
        rows={ROWS}
        maxModeContextKind="none"
        selectedRowId={`m${props.selected}`}
        activeRowId={`m${active}`}
        hoveredRowId=""
        hasQuery={false}
        query=""
        onClearQuery={() => undefined}
        initialTopMostItemIndex={{
          index: props.selected,
          align: "center",
          behavior: "auto",
        }}
        catalogLoading={false}
        catalogError={false}
        hostUnavailableLabel={null}
        activeProvider={null}
        activeProviderState={null}
        localSignInShown={false}
        hiddenModelProviders={new Set()}
        onHover={() => undefined}
        onActive={() => undefined}
        onSelect={() => undefined}
        onOpenProviderSettings={() => undefined}
        onOpenHostUpdates={() => undefined}
        terminalLoginSurface={null}
        runTargetHostId={null}
        onClosePicker={() => undefined}
        onSignInProfile={null}
        onChooseAccount={null}
        onRetryModels={null}
      />
    </div>
  );
}

const root = document.getElementById("root");
if (root === null) throw new Error("missing #root");
const selected = Number(
  new URLSearchParams(window.location.search).get("selected") ?? "0",
);
createRoot(root).render(
  <TooltipProvider>
    <ModelRowsPage selected={selected} />
  </TooltipProvider>,
);
