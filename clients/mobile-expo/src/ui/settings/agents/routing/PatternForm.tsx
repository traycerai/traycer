import type { TierCandidate } from "@traycer/protocol/host/fallback-policy";
import type { GuiHarnessId } from "@traycer/protocol/host/index";
import type { GuiAgentModelOption } from "@traycer/protocol/host/agent/gui/unary-schemas";
import type { ReactNode } from "react";
import type { HarnessModelRow } from "@/components/home/data/harness-model-search";
import {
  effortUnion,
  examplePattern,
  matchedModels,
  patternEffort,
} from "@/components/settings/model-routing/routing-pattern";
import { Choice, Field, Group, MainButton, Page, Row } from "../../controls";
import { AccountsPending } from "./AccountsPending";

/** What is typed, kept while the person looks at the other half of the sheet. */
export interface PatternDraft {
  readonly text: string;
  /** The effort picked here, or null while nobody has. */
  readonly effort: string | null;
}

export function PatternForm({
  header,
  draft,
  onDraft,
  harnessId,
  providerLabel,
  models,
  rows,
  listComplete,
  accountsPending,
  current,
  onUse,
}: {
  header: ReactNode;
  draft: PatternDraft;
  onDraft: (next: PatternDraft) => void;
  harnessId: GuiHarnessId;
  providerLabel: string;
  models: readonly GuiAgentModelOption[];
  rows: readonly HarnessModelRow[];
  listComplete: boolean;
  accountsPending: number;
  current: TierCandidate | null;
  onUse: (candidate: TierCandidate) => void;
}) {
  const example = examplePattern(harnessId);
  const pattern = draft.text.trim();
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
    chosen: draft.effort,
    stored,
  });
  const disabled =
    pattern === "" ||
    (listComplete && found.length === 0) ||
    (stored !== null && stored.reasoningEffort === effort);
  const efforts = effortUnion(found);
  const use = () => {
    if (!disabled)
      onUse({ harnessId, modelFamily: pattern, reasoningEffort: effort });
  };
  return (
    <Page>
      {header}
      <Group
        footer={note({
          count: matches.length,
          noMatch: listComplete && pattern !== "",
          providerLabel,
          example,
        })}
      >
        <Field
          label="Pattern"
          placeholder={example}
          value={draft.text}
          onChange={(text) => onDraft({ ...draft, text })}
          onSubmit={use}
        />
        {efforts.length > 0 && (
          <Choice
            label="Thinking effort"
            options={efforts.map(({ id }) => id)}
            value={effort ?? found[0]?.defaultReasoningEffort ?? ""}
            display={(id) =>
              efforts.find((option) => option.id === id)?.label ?? id
            }
            onChange={(next) => onDraft({ ...draft, effort: next })}
          />
        )}
      </Group>
      {matches.length > 0 && (
        <Group title="Models this pattern matches">
          {matches.map((row, index) => (
            <Row
              key={row.id}
              label={`${String(index + 1)}. ${row.browseLabel}`}
              detail={row.providerGroupLabel ?? undefined}
            />
          ))}
        </Group>
      )}
      <AccountsPending count={accountsPending} />
      <MainButton
        label={current === null ? "Add this pattern" : "Use this pattern"}
        busy={false}
        disabled={disabled}
        onPress={use}
      />
    </Page>
  );
}

function note({
  count,
  noMatch,
  providerLabel,
  example,
}: {
  readonly count: number;
  readonly noMatch: boolean;
  readonly providerLabel: string;
  readonly example: string;
}): string {
  if (count === 1) return "Matches 1 model";
  if (count > 1) return `Matches ${String(count)} models, tried in this order`;
  const help = `* stands for any text, as in ${example}`;
  return noMatch ? `No ${providerLabel} model matches. ${help}` : help;
}
