import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { ArrowDown, ChevronDown, Plus, Trash2, X } from "lucide-react";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { TierCandidate } from "@traycer/protocol/host/fallback-policy";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { HarnessIcon } from "@/components/home/pickers/harness-icon";
import { harnessLabel } from "@/components/settings/panels/fallback/fallback-harness-label";
import type { HostRpcRegistry } from "@/lib/host";
import { cn } from "@/lib/utils";
import {
  editTierCandidates,
  moveInList,
  renameTier,
  sameCandidate,
  stepIsOn,
  tierDisplayName,
  tierNameProblem,
  waitsAfterTier,
  type RoutingDraft,
  type RoutingTier,
} from "./routing-draft";
import {
  isPatternRow,
  rowEffort,
  rowLabel,
  rowModels,
  useRoutingCatalog,
  useRoutingModels,
} from "./routing-catalogs";
import { waitLabel } from "./routing-copy";
import { RoutingModelPicker } from "./routing-model-picker";
import {
  REORDER_HINT,
  reorderOnKey,
  useRoutingSortRow,
} from "./routing-sort-row";
import { RoutingSortable } from "./routing-sortable";
import type { ProviderNotice } from "./use-provider-notice";

type EditRouting = (change: (draft: RoutingDraft) => RoutingDraft) => void;

/** A tier's name, saved on blur or Enter, and when the page closes. */
function TierNameInput(props: {
  readonly draft: RoutingDraft;
  readonly tier: RoutingTier;
  readonly readOnly: boolean;
  readonly onEdit: EditRouting;
}): ReactNode {
  const { draft, tier, readOnly, onEdit } = props;
  const [typed, setTyped] = useState<string | null>(null);
  const problemId = useId();
  const problem =
    typed === null ? null : tierNameProblem(draft, tier.key, typed);
  const pending = useRef<() => void>(() => {});
  useLayoutEffect(() => {
    pending.current =
      typed === null
        ? () => {}
        : () => onEdit((current) => renameTier(current, tier.key, typed));
  }, [onEdit, tier.key, typed]);
  useEffect(() => () => pending.current(), []);

  const commit = (): void => {
    if (typed === null) return;
    if (problem !== null) {
      // A saved tier keeps its name when the box is left empty.
      if (typed.trim() === "") setTyped(null);
      return;
    }
    onEdit((current) => renameTier(current, tier.key, typed));
    setTyped(null);
  };
  const shownProblem =
    problem !== null && (tier.saved || typed?.trim() !== "") ? problem : null;
  return (
    <div className="flex min-w-0 flex-1 flex-col gap-1">
      <Input
        type="text"
        variant="title"
        aria-label="Tier name"
        placeholder="Name this tier"
        readOnly={readOnly}
        aria-invalid={shownProblem !== null}
        aria-describedby={shownProblem === null ? undefined : problemId}
        value={typed ?? tierDisplayName(tier.name)}
        onChange={(event) => setTyped(event.target.value)}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.key === "Enter" && !event.nativeEvent.isComposing) commit();
        }}
      />
      {shownProblem === null ? null : (
        <p id={problemId} className="text-ui-xs text-warning-foreground">
          {shownProblem}
        </p>
      )}
    </div>
  );
}

function ChipContent(props: { readonly candidate: TierCandidate }): ReactNode {
  const { candidate } = props;
  const models = useRoutingModels(candidate.harnessId);
  const effort = rowEffort(candidate, models);
  return (
    <>
      <HarnessIcon harnessId={candidate.harnessId} className={undefined} />
      <span className="sr-only">{harnessLabel(candidate.harnessId)}</span>
      {isPatternRow(candidate) ? (
        <code className="truncate">{candidate.modelFamily}</code>
      ) : (
        <span className="truncate">{rowLabel(candidate, models)}</span>
      )}
      {effort === null ? null : (
        <span className="shrink-0 text-muted-foreground">· {effort}</span>
      )}
    </>
  );
}

/** What a pattern reaches now, and whether anybody can run the row. */
function CandidateNotes(props: {
  readonly candidate: TierCandidate;
  readonly providerNotice: ProviderNotice;
}): ReactNode {
  const { candidate } = props;
  const catalog = useRoutingCatalog(candidate.harnessId);
  const matches =
    isPatternRow(candidate) && catalog !== null
      ? rowModels(candidate, catalog.models).map((model) => model.label)
      : null;
  const notice = props.providerNotice(candidate.harnessId);
  let matchLine: string | null = null;
  if (matches !== null) {
    // With an account still unheard from, an empty list proves nothing.
    if (matches.length === 0)
      matchLine = catalog?.complete === true ? "matches nothing" : null;
    else if (matches.length <= 3) matchLine = `matches ${matches.join(", ")}`;
    else
      matchLine = `matches ${matches[0]} +${String(matches.length - 1)} more`;
  }
  return (
    <>
      {matchLine === null ? null : (
        <TooltipWrapper
          label={matches?.join(", ")}
          side="top"
          sideOffset={undefined}
          align={undefined}
        >
          <span className="min-w-0 truncate text-ui-sm text-muted-foreground">
            {matchLine}
          </span>
        </TooltipWrapper>
      )}
      {notice === null ? null : (
        <span className="text-ui-sm text-warning-foreground">{notice}</span>
      )}
    </>
  );
}

/** Leads from the card above to the one it is drawn on. */
function NextArrow(): ReactNode {
  return (
    <ArrowDown
      aria-hidden
      className="absolute -top-4.5 left-15 size-3.5 text-muted-foreground"
    />
  );
}

const CARD =
  "flex min-h-14 min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border border-border px-2.5 py-2";

function CandidateRow(props: {
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly candidate: TierCandidate;
  readonly sortId: string;
  readonly index: number;
  readonly count: number;
  readonly readOnly: boolean;
  readonly providerNotice: ProviderNotice;
  readonly hintId: string;
  readonly onChange: (
    candidate: TierCandidate,
    replaces: TierCandidate | null,
  ) => void;
  readonly onRemove: () => void;
  readonly onMove: (from: number, to: number) => void;
}): ReactNode {
  const { candidate, index, count, readOnly, onMove } = props;
  const models = useRoutingModels(candidate.harnessId);
  const { setNodeRef, transform, isDragging, drag } = useRoutingSortRow(
    props.sortId,
    readOnly,
  );
  return (
    <li
      ref={setNodeRef}
      style={{ transform }}
      className={cn(
        "relative flex items-center gap-2 transition-transform motion-reduce:transition-none",
        isDragging && "opacity-40",
      )}
    >
      {index === 0 ? null : <NextArrow />}
      <span className="w-10 shrink-0 text-ui-sm text-muted-foreground">
        {index === 0 ? "First" : "Then"}
      </span>
      <div className={CARD} {...drag}>
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-1">
          {readOnly ? (
            <span className="flex min-w-0 items-center gap-2 text-ui-sm font-medium">
              <ChipContent candidate={candidate} />
            </span>
          ) : (
            <RoutingModelPicker
              client={props.client}
              tabs="model-and-pattern"
              value={candidate}
              onCommit={props.onChange}
              trigger={
                <Button
                  type="button"
                  variant="outline"
                  className="max-w-full"
                  data-sort-focus={index}
                  aria-describedby={props.hintId}
                  onKeyDown={(event) =>
                    reorderOnKey(event, index, count, onMove)
                  }
                >
                  <ChipContent candidate={candidate} />
                  <ChevronDown aria-hidden />
                </Button>
              }
            />
          )}
          <CandidateNotes
            candidate={candidate}
            providerNotice={props.providerNotice}
          />
        </div>
        {readOnly ? null : (
          <Button
            type="button"
            variant="muted"
            size="icon-sm"
            aria-label={`Remove ${rowLabel(candidate, models)}`}
            onClick={props.onRemove}
          >
            <X aria-hidden />
          </Button>
        )}
      </div>
    </li>
  );
}

/** Names each row for a drag by its model, counting from the top where one repeats. */
function candidateSortIds(
  candidates: readonly TierCandidate[],
): readonly string[] {
  return candidates.map((candidate, index) => {
    const repeats = candidates
      .slice(0, index)
      .filter((earlier) => sameCandidate(earlier, candidate)).length;
    return JSON.stringify([
      candidate.harnessId,
      candidate.modelFamily,
      candidate.reasoningEffort,
      repeats,
    ]);
  });
}

/** "+ Add model". The picker stays open after a pick, so it stays mounted here. */
function AddModelRow(props: {
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly tier: RoutingTier;
  readonly onEdit: EditRouting;
}): ReactNode {
  const { tier, onEdit } = props;
  const added = useRef<number | null>(null);
  return (
    <div className="flex items-center gap-2">
      <span className="w-10 shrink-0 text-ui-sm text-muted-foreground">
        {tier.candidates.length === 0 ? "First" : null}
      </span>
      <div className={cn(CARD, "border-dashed")}>
        <RoutingModelPicker
          client={props.client}
          tabs="model-and-pattern"
          value={null}
          onCommit={(candidate, replaces) =>
            onEdit((current) =>
              editTierCandidates(current, tier.key, (candidates) => {
                // Another window may have moved or changed the row this added.
                const at =
                  added.current !== null &&
                  sameCandidate(candidates[added.current], replaces)
                    ? added.current
                    : candidates.length;
                added.current = at;
                return candidates.toSpliced(at, 1, candidate);
              }),
            )
          }
          trigger={
            <Button type="button" variant="muted" size="sm" data-add-model>
              <Plus aria-hidden />
              Add model
            </Button>
          }
        />
      </div>
    </div>
  );
}

/** One tier: its name, its models in the order tried, and what follows them. */
export function RoutingTierDetail(props: {
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly draft: RoutingDraft;
  readonly tier: RoutingTier;
  readonly readOnly: boolean;
  readonly providerNotice: ProviderNotice;
  readonly onEdit: EditRouting;
  readonly onDelete: () => void;
  readonly onRemoveModel: (index: number) => void;
  readonly onShowSteps: () => void;
}): ReactNode {
  const { draft, tier, readOnly, onEdit } = props;
  const hintId = useId();
  const count = tier.candidates.length;
  // A row is its place in the list, so a change of model or effort keeps the
  // row, and the picker open on it.
  const places = tier.candidates.map((candidate, index) => ({
    place: String(index),
    candidate,
    index,
  }));
  const sortIds = candidateSortIds(tier.candidates);
  const editModels = (
    change: (candidates: readonly TierCandidate[]) => readonly TierCandidate[],
  ): void => onEdit((current) => editTierCandidates(current, tier.key, change));
  const move = (from: number, to: number): void =>
    editModels((candidates) => moveInList(candidates, from, to));
  return (
    <div className="flex min-w-0 flex-1 flex-col md:min-h-0">
      <div className="flex shrink-0 items-start gap-2">
        <TierNameInput
          draft={draft}
          tier={tier}
          readOnly={readOnly}
          onEdit={onEdit}
        />
        {readOnly ? null : (
          <TooltipWrapper
            label="Delete tier"
            side="top"
            sideOffset={undefined}
            align={undefined}
          >
            <Button
              type="button"
              variant="muted-destructive"
              size="icon"
              aria-label="Delete tier"
              onClick={props.onDelete}
            >
              <Trash2 aria-hidden />
            </Button>
          </TooltipWrapper>
        )}
      </div>
      <div className="-mx-5 flex min-w-0 flex-col gap-3.5 px-5 pt-4 pb-5 md:min-h-0 md:flex-1 md:overflow-y-auto">
        {stepIsOn(draft, "tier") ? null : (
          <p className="text-ui-sm text-muted-foreground">
            Moving to the next model is turned off.{" "}
            <Button
              type="button"
              variant="link"
              size="inline"
              onClick={props.onShowSteps}
            >
              Change
            </Button>
          </p>
        )}
        {readOnly ? null : (
          <span id={hintId} className="sr-only">
            {REORDER_HINT}
          </span>
        )}
        <RoutingSortable ids={sortIds} onMove={move}>
          <ol
            data-sort-list
            aria-label="Models, in the order tried"
            className={cn("flex flex-col gap-5.5", count === 0 && "hidden")}
          >
            {places.map(({ place, candidate, index }) => (
              <CandidateRow
                key={place}
                client={props.client}
                candidate={candidate}
                sortId={sortIds[index]}
                index={index}
                count={count}
                readOnly={readOnly}
                providerNotice={props.providerNotice}
                hintId={hintId}
                onMove={move}
                onRemove={() => props.onRemoveModel(index)}
                onChange={(next, replaces) =>
                  editModels((candidates) =>
                    // Changed in another window since: that change stands.
                    sameCandidate(candidates[index], replaces)
                      ? candidates.with(index, next)
                      : candidates,
                  )
                }
              />
            ))}
          </ol>
        </RoutingSortable>
        {readOnly ? null : (
          <AddModelRow client={props.client} tier={tier} onEdit={onEdit} />
        )}
        {count === 0 ? null : (
          <div className="relative mt-2 flex items-center gap-2">
            <NextArrow />
            <span className="w-10 shrink-0 text-ui-sm text-muted-foreground">
              Finally
            </span>
            <div className={CARD}>
              <span className="flex-1 text-ui-sm">
                {waitsAfterTier(draft)
                  ? `Wait for the first reset, up to ${waitLabel(draft.maxWaitMinutes)}`
                  : "Stop and notify you"}
              </span>
              {readOnly ? null : (
                <Button
                  type="button"
                  variant="link"
                  size="sm"
                  onClick={props.onShowSteps}
                >
                  Change
                </Button>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
