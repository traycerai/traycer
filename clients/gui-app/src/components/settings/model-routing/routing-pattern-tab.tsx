import type { RefObject } from "react";
import type { GuiHarnessId } from "@traycer/protocol/host/index";
import type { TierCandidate } from "@traycer/protocol/host/fallback-policy";
import type { GuiAgentModelOption } from "@traycer/protocol/host/agent/gui/unary-schemas";
import type { HarnessModelRow } from "@/components/home/data/harness-model-search";
import { HarnessModelPickerModelSettingsFooter } from "@/components/home/pickers/harness-model-picker-footers";
import {
  effortUnion,
  examplePattern,
  matchedModels,
  patternEffort,
} from "@/components/settings/model-routing/routing-pattern";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

/** What is typed in the tab, kept while the person looks at the other one. */
export interface PatternDraft {
  readonly text: string;
  /** The level the slider was moved to; null until it is. */
  readonly effort: string | null;
}

interface RoutingPatternTabProps {
  readonly inputRef: RefObject<HTMLInputElement | null>;
  readonly patternDraft: PatternDraft;
  readonly onPatternDraftChange: (next: PatternDraft) => void;
  readonly harnessId: GuiHarnessId;
  readonly providerLabel: string;
  readonly models: readonly GuiAgentModelOption[];
  readonly rows: ReadonlyArray<HarnessModelRow>;
  /** Every account has answered, so no match means no model matches. */
  readonly listComplete: boolean;
  /** The row as it stands, `null` while there is none. */
  readonly current: TierCandidate | null;
  readonly onUse: (candidate: TierCandidate) => void;
}

export function RoutingPatternTab({
  inputRef,
  patternDraft,
  onPatternDraftChange,
  harnessId,
  providerLabel,
  models,
  rows,
  listComplete,
  current,
  onUse,
}: RoutingPatternTabProps) {
  const example = examplePattern(harnessId);
  const pattern = patternDraft.text.trim();
  const found = matchedModels(models, pattern);
  const matches = found.flatMap((model) =>
    rows.filter((row) => row.value === model.slug),
  );
  const stored =
    current?.harnessId === harnessId && current.modelFamily === pattern
      ? current
      : null;
  const effort = patternEffort({
    matches: found,
    chosen: patternDraft.effort,
    stored,
  });
  const unchanged = stored !== null && stored.reasoningEffort === effort;
  const disabled =
    pattern === "" || (listComplete && found.length === 0) || unchanged;
  const efforts = effortUnion(found);
  const noMatch = listComplete && pattern !== "";
  const save = (): void => {
    if (disabled) return;
    onUse({
      harnessId,
      modelFamily: pattern,
      reasoningEffort: effort,
    });
  };
  const reasoning =
    efforts.length === 0
      ? null
      : {
          value: effort ?? found[0].defaultReasoningEffort ?? "",
          options: efforts,
          disabled: false,
          onChange: (next: string) =>
            onPatternDraftChange({ ...patternDraft, effort: next }),
        };
  return (
    <div className="flex min-h-0 min-w-0 flex-col overflow-hidden">
      <div className="flex shrink-0 flex-col gap-1.5 p-2">
        <Input
          ref={inputRef}
          value={patternDraft.text}
          aria-label="Pattern"
          placeholder={example}
          autoComplete="off"
          spellCheck={false}
          onChange={(event) =>
            onPatternDraftChange({ ...patternDraft, text: event.target.value })
          }
          onKeyDown={(event) => {
            if (event.key !== "Enter") return;
            event.preventDefault();
            save();
          }}
        />
        <p role="status" className="text-ui-xs text-muted-foreground">
          <PatternNote
            count={matches.length}
            noMatch={noMatch}
            providerLabel={providerLabel}
            example={example}
          />
        </p>
      </div>
      {/* Numbered text, not options: a pattern never looks like a picked model. */}
      <ol
        aria-label="Models this pattern matches"
        className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-3 pb-2"
      >
        {matches.map((row, index) => (
          <li key={row.id}>
            {row.providerGroupLabel === null ||
            (matches.at(index - 1)?.providerGroupId === row.providerGroupId &&
              index > 0) ? null : (
              <p className="pb-1 pt-2 text-overline font-medium uppercase text-muted-foreground/70">
                {row.providerGroupLabel}
              </p>
            )}
            <span className="flex gap-2 py-1 text-ui-sm">
              <span className="w-4 shrink-0 text-right text-muted-foreground">
                {index + 1}
              </span>
              <span className="min-w-0 truncate">{row.browseLabel}</span>
            </span>
          </li>
        ))}
      </ol>
      <HarnessModelPickerModelSettingsFooter
        reasoning={reasoning}
        serviceTier={null}
        maxMode={false}
        pickerOpen
      />
      <div className="flex shrink-0 justify-end border-t p-2">
        <Button type="button" size="sm" disabled={disabled} onClick={save}>
          {patternActionLabel(current !== null, unchanged)}
        </Button>
      </div>
    </div>
  );
}

/** A disabled button says why: the pattern shown is the one in use. */
function patternActionLabel(replaces: boolean, unchanged: boolean): string {
  if (unchanged) return "Current pattern";
  return replaces ? "Use this pattern" : "Add this pattern";
}

function PatternNote(props: {
  readonly count: number;
  /** Matching nothing is a fact about the pattern, so say it. */
  readonly noMatch: boolean;
  readonly providerLabel: string;
  readonly example: string;
}) {
  const { count, noMatch, providerLabel, example } = props;
  if (count === 1) return "Matches 1 model";
  if (count > 1) return `Matches ${count} models, tried in this order`;
  return (
    <>
      {noMatch ? `No ${providerLabel} model matches. ` : null}
      <code>*</code> stands for any text, as in <code>{example}</code>
    </>
  );
}
