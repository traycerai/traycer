import { useNavigation } from "@react-navigation/native";
import type { NativeStackNavigationProp } from "@react-navigation/native-stack";
import type { TierCandidate } from "@traycer/protocol/host/fallback-policy";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  isPatternRow,
  modelsIn,
  rowEffort,
  rowLabel,
  rowModels,
} from "@/components/settings/model-routing/routing-catalogs";
import { waitLabel } from "@/components/settings/model-routing/routing-copy";
import {
  discardBlankTiers,
  editTierCandidates,
  moveInList,
  removeTier,
  renameTier,
  restoreCandidate,
  restoreTier,
  sameCandidate,
  stepIsOn,
  tierDisplayName,
  tierNameProblem,
  waitsAfterTier,
  type RoutingTier,
} from "@/components/settings/model-routing/routing-draft";
import { ReorderPage } from "../../app/fields";
import { Field, Group, Note, Page, Row } from "../../controls";
import { useSettings, type Routes } from "../../frame";
import { Line } from "./Line";
import { ModelPicker } from "./ModelPicker";
import { SavedMark, SaveProblem } from "./SaveStatus";
import { useRouting, useRoutingPages, type Routing } from "./session";

const LEAD = 50;

/** One tier: its name and the models a chat moves through, in order. */
export function TierPage({ tierKey }: { tierKey: string }) {
  const { draft } = useRouting();
  const tier = draft.tiers.find(({ key }) => key === tierKey);
  // A deleted tier stays drawn while its page leaves.
  const [last, setLast] = useState(tier);
  if (tier !== undefined && tier !== last) setLast(tier);
  const [deleted, setDeleted] = useState(false);
  const shown = tier ?? (deleted ? last : undefined);
  return (
    <Page>
      {shown === undefined ? (
        <Note>This tier isn’t here anymore.</Note>
      ) : (
        <Tier tier={shown} onDelete={() => setDeleted(true)} />
      )}
    </Page>
  );
}

function Tier({ tier, onDelete }: { tier: RoutingTier; onDelete: () => void }) {
  const { draft, readOnly, showSteps } = useRouting();
  const { back } = useSettings();
  const pages = useRoutingPages();
  const count = tier.candidates.length;
  const openSteps = () => {
    showSteps();
    back();
  };
  return (
    <>
      <SaveProblem />
      <Name tier={tier} />
      <SavedMark />
      {!stepIsOn(draft, "tier") && (
        <Group>
          <Row
            label="Moving to the next model is turned off"
            value={readOnly ? undefined : "Change"}
            onPress={openSteps}
          />
        </Group>
      )}
      <Group title="Models, in the order tried">
        {tier.candidates.map((candidate, index) => (
          <Candidate
            key={index}
            tier={tier}
            candidate={candidate}
            index={index}
          />
        ))}
        {!readOnly && (
          <Row
            label="Add model"
            symbol="plus"
            chevron={false}
            onPress={() => {
              let added: number | null = null;
              pages.present(
                "Add model",
                <ModelPicker
                  patterns
                  read={({ draft: { tiers } }) =>
                    added === null
                      ? null
                      : (tiers.find(({ key }) => key === tier.key)?.candidates[
                          added
                        ] ?? null)
                  }
                  write={({ edit }, next, replaces) =>
                    edit((current) =>
                      editTierCandidates(current, tier.key, (candidates) => {
                        const at =
                          added !== null &&
                          sameCandidate(candidates[added], replaces)
                            ? added
                            : candidates.length;
                        added = at;
                        return candidates.toSpliced(at, 1, next);
                      }),
                    )
                  }
                />,
              );
            }}
          />
        )}
        {!readOnly && count > 1 && <Reorder tier={tier} />}
      </Group>
      {count > 0 && (
        <Group title="If none of them can be used">
          <Row
            label={
              waitsAfterTier(draft)
                ? `Wait for the first reset, up to ${waitLabel(draft.maxWaitMinutes)}`
                : "Stop and notify you"
            }
            value={readOnly ? undefined : "Change"}
            onPress={readOnly ? undefined : openSteps}
          />
        </Group>
      )}
      {!readOnly && (
        <Group>
          <Row
            label="Delete tier"
            symbol="trash"
            destructive
            onPress={() => {
              onDelete();
              deleteTier(pages.now(), tier);
              back();
            }}
          />
        </Group>
      )}
    </>
  );
}

function deleteTier({ draft, edit, offerUndo }: Routing, tier: RoutingTier) {
  const index = draft.tiers.findIndex(({ key }) => key === tier.key);
  const wasDefault = tier.saved && draft.defaultTierGroupId === tier.name;
  edit((current) => removeTier(current, tier.key));
  offerUndo({
    text: `${tier.name === "" ? "Tier" : tierDisplayName(tier.name)} deleted`,
    undo: () =>
      edit((current) =>
        restoreTier(
          discardBlankTiers(current, null),
          { tier, index },
          wasDefault,
        ),
      ),
  });
}

function Name({ tier }: { tier: RoutingTier }) {
  const { draft, edit, readOnly } = useRouting();
  const navigation = useNavigation<NativeStackNavigationProp<Routes>>();
  const [typed, setTyped] = useState<string | null>(null);
  const [isNew] = useState(tier.name === "");
  const problem =
    typed === null ? null : tierNameProblem(draft, tier.key, typed);
  const shownProblem =
    problem !== null && (tier.saved || typed?.trim() !== "") ? problem : null;

  // A name still being typed is kept however the page closes, and a tier left
  // blank goes with it.
  const latest = useRef({ edit, typed });
  useLayoutEffect(() => {
    latest.current = { edit, typed };
  }, [edit, typed]);
  useEffect(
    () => () => {
      const { edit: change, typed: name } = latest.current;
      change((current) =>
        discardBlankTiers(
          name === null ? current : renameTier(current, tier.key, name),
          null,
        ),
      );
    },
    [tier.key],
  );
  const title = tier.name === "" ? "New tier" : tierDisplayName(tier.name);
  useLayoutEffect(() => navigation.setOptions({ title }), [navigation, title]);

  const commit = () => {
    if (typed === null) return;
    if (problem !== null) {
      if (typed.trim() === "") setTyped(null);
      return;
    }
    edit((current) => renameTier(current, tier.key, typed));
    setTyped(null);
  };
  return (
    <Group title="Name" footer={shownProblem}>
      <Field
        label="Tier name"
        placeholder="Name this tier"
        value={typed ?? tierDisplayName(tier.name)}
        autoFocus={isNew && !readOnly}
        disabled={readOnly}
        onChange={setTyped}
        onSubmit={commit}
        onBlur={commit}
      />
    </Group>
  );
}

function matchesNote(
  candidate: TierCandidate,
  { catalogs }: Routing,
): string | null {
  const catalog = catalogs.get(candidate.harnessId);
  if (!isPatternRow(candidate) || catalog === undefined) return null;
  const matches = rowModels(candidate, catalog.models).map(
    (model) => model.label,
  );
  if (matches.length === 0) return catalog.complete ? "matches nothing" : null;
  return matches.length <= 3
    ? `matches ${matches.join(", ")}`
    : `matches ${matches[0]} +${String(matches.length - 1)} more`;
}

function Candidate({
  tier,
  candidate,
  index,
}: {
  tier: RoutingTier;
  candidate: TierCandidate;
  index: number;
}) {
  const routing = useRouting();
  const pages = useRoutingPages();
  const { readOnly, catalogs, providerNotice } = routing;
  const models = modelsIn(catalogs, candidate.harnessId);
  const label = rowLabel(candidate, models);
  const details = [
    rowEffort(candidate, models),
    matchesNote(candidate, routing),
  ].filter((part) => part !== null);
  return (
    <Line
      lead={index === 0 ? "First" : "Then"}
      leadWidth={LEAD}
      harnessId={candidate.harnessId}
      title={label}
      details={details.length === 0 ? null : details.join(" · ")}
      notice={providerNotice(candidate.harnessId)}
      dim={false}
      trailing={null}
      actions={
        readOnly
          ? null
          : [
              {
                title: "Remove",
                symbol: "trash",
                destructive: true,
                onPress: () => {
                  const { edit, offerUndo } = pages.now();
                  edit((current) =>
                    editTierCandidates(current, tier.key, (candidates) =>
                      candidates.toSpliced(index, 1),
                    ),
                  );
                  offerUndo({
                    text: `${label} removed`,
                    undo: () =>
                      edit((current) =>
                        restoreCandidate(current, tier.key, candidate, index),
                      ),
                  });
                },
              },
            ]
      }
      onPress={
        readOnly
          ? null
          : () =>
              pages.present(
                "Model",
                <ModelPicker
                  patterns
                  read={({ draft: { tiers } }) =>
                    tiers.find(({ key }) => key === tier.key)?.candidates[
                      index
                    ] ?? null
                  }
                  write={({ edit }, next, replaces) =>
                    edit((current) =>
                      editTierCandidates(current, tier.key, (candidates) =>
                        sameCandidate(candidates[index], replaces)
                          ? candidates.with(index, next)
                          : candidates,
                      ),
                    )
                  }
                />,
              )
      }
    />
  );
}

function Reorder({ tier }: { tier: RoutingTier }) {
  const { catalogs } = useRouting();
  const pages = useRoutingPages();
  const { push } = useSettings();
  return (
    <Row
      label="Reorder"
      symbol="arrow.up.arrow.down"
      onPress={() => {
        const items = tier.candidates.map((candidate, index) => {
          const models = modelsIn(catalogs, candidate.harnessId);
          const effort = rowEffort(candidate, models);
          const label = rowLabel(candidate, models);
          return {
            id: String(index),
            candidate,
            label: effort === null ? label : `${label} · ${effort}`,
          };
        });
        let order: readonly (typeof items)[number][] = items;
        push({
          title: "Reorder models",
          body: (
            <ReorderPage
              items={items}
              onMove={(id, to) => {
                const from = order.findIndex((item) => item.id === id);
                const moved = order[from]?.candidate ?? null;
                order = moveInList(order, from, to);
                pages
                  .now()
                  .edit((current) =>
                    editTierCandidates(current, tier.key, (candidates) =>
                      sameCandidate(candidates[from], moved)
                        ? moveInList(candidates, from, to)
                        : candidates,
                    ),
                  );
              }}
            />
          ),
        });
      }}
    />
  );
}
