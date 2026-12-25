import { useNavigation } from "@react-navigation/native";
import type { NativeStackNavigationProp } from "@react-navigation/native-stack";
import { useLayoutEffect, useState } from "react";
import {
  modelsIn,
  rowLabel,
  type RoutingCatalogs,
} from "@/components/settings/model-routing/routing-catalogs";
import {
  addTier,
  moveTier,
  newTier,
  tierDisplayName,
  type RoutingTier,
} from "@/components/settings/model-routing/routing-draft";
import { ReorderPage } from "../../app/fields";
import { Choice, Group, Note, Row } from "../../controls";
import type { Routes } from "../../frame";
import { useSettings } from "../../frame";
import { useRouting, useRoutingPages } from "./session";
import { TierPage } from "./TierPage";

/** Above this many tiers the list gets a search box. */
const SEARCH_ABOVE = 8;
const NO_DEFAULT_TIER = "none";
const TIER_VALUE_PREFIX = "tier:";

export const tierTitle = (tier: RoutingTier): string =>
  tier.name === "" ? "New tier" : tierDisplayName(tier.name);

const modelNames = (
  tier: RoutingTier,
  catalogs: RoutingCatalogs,
): readonly string[] =>
  tier.candidates.map((candidate) =>
    rowLabel(candidate, modelsIn(catalogs, candidate.harnessId)),
  );

export function Tiers() {
  const { draft, edit, readOnly, catalogs } = useRouting();
  const pages = useRoutingPages();
  const { push } = useSettings();
  const [query, setQuery] = useState("");
  const { tiers } = draft;
  const searchable = tiers.length > SEARCH_ABOVE;
  const needle = searchable ? query.trim().toLowerCase() : "";
  const shown = tiers
    .map((tier) => ({ tier, models: modelNames(tier, catalogs) }))
    .filter(
      ({ tier, models }) =>
        needle === "" ||
        [tierDisplayName(tier.name), ...models]
          .join(" ")
          .toLowerCase()
          .includes(needle),
    );
  const open = (tier: RoutingTier) =>
    pages.push(tierTitle(tier), <TierPage tierKey={tier.key} />);

  return (
    <>
      {searchable && <TierSearch onChange={setQuery} />}
      {shown.length > 0 && (
        <Group>
          {shown.map(({ tier, models }) => (
            <Row
              key={tier.key}
              label={tierTitle(tier)}
              detail={models.join(", ") || "No models yet"}
              onPress={() => open(tier)}
            />
          ))}
        </Group>
      )}
      {shown.length === 0 && needle !== "" && <Note>No tiers match.</Note>}
      {!readOnly && (
        <Group>
          <Row
            label="New tier"
            symbol="plus"
            chevron={false}
            disabled={tiers.some(
              (tier) => tier.name === "" && tier.candidates.length === 0,
            )}
            onPress={() => {
              const tier = newTier();
              edit((current) => addTier(current, tier));
              open(tier);
            }}
          />
          {tiers.length > 1 && (
            <Row
              label="Reorder"
              symbol="arrow.up.arrow.down"
              onPress={() =>
                push({
                  title: "Reorder tiers",
                  body: (
                    <ReorderPage
                      items={tiers.map((tier) => ({
                        id: tier.key,
                        label: tierTitle(tier),
                      }))}
                      onMove={(key, to) =>
                        pages.now().edit((current) =>
                          moveTier(
                            current,
                            current.tiers.findIndex((tier) => tier.key === key),
                            to,
                          ),
                        )
                      }
                    />
                  ),
                })
              }
            />
          )}
        </Group>
      )}
      <DefaultTier />
    </>
  );
}

function DefaultTier() {
  const { draft, edit, readOnly } = useRouting();
  const names = new Map([
    ...draft.tiers
      .filter((tier) => tier.saved)
      .map(
        (tier) =>
          [
            `${TIER_VALUE_PREFIX}${tier.name}`,
            tierDisplayName(tier.name),
          ] as const,
      ),
    [NO_DEFAULT_TIER, "No tier, skip this step"] as const,
  ]);
  return (
    <Group>
      <Choice
        label="If a model isn’t in any tier, use"
        menuTitle="Tier for a model that isn’t in any tier"
        options={[...names.keys()]}
        value={
          draft.defaultTierGroupId === null
            ? NO_DEFAULT_TIER
            : `${TIER_VALUE_PREFIX}${draft.defaultTierGroupId}`
        }
        display={(value) => names.get(value) ?? value}
        disabled={readOnly}
        onChange={(value) =>
          edit((current) => ({
            ...current,
            defaultTierGroupId:
              value === NO_DEFAULT_TIER
                ? null
                : value.slice(TIER_VALUE_PREFIX.length),
          }))
        }
      />
    </Group>
  );
}

/** The page's search field, there only while its list is long. */
function TierSearch({ onChange }: { onChange: (query: string) => void }) {
  const navigation = useNavigation<NativeStackNavigationProp<Routes>>();
  useLayoutEffect(() => {
    navigation.setOptions({
      headerSearchBarOptions: {
        placeholder: "Search tiers",
        placement: "stacked",
        autoCapitalize: "none",
        onChangeText: (event) => onChange(event.nativeEvent.text),
        onCancelButtonPress: () => onChange(""),
      },
    });
    return () => {
      onChange("");
      navigation.setOptions({ headerSearchBarOptions: undefined });
    };
  }, [navigation, onChange]);
  return null;
}
