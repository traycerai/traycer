import { useQueries, useQuery } from "@tanstack/react-query";
import {
  memo,
  type ReactNode,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { FlatList, Pressable, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useStore } from "zustand";
import {
  buildHarnessModelRows,
  createModelRowSearchIndex,
  filterModelRows,
  flattenModelRowSections,
  sectionModelRowsByProviderRank,
  selectedModelRowId,
  type HarnessModelRow,
} from "@/components/home/data/harness-model-search";
import {
  findReasoningLabel,
  findReasoningOptionsForModel,
  modelDisplayLabel,
  selectableServiceTiersForModel,
  selectedServiceTierOption,
  serviceTierControlForModel,
  standardServiceTierLabel,
} from "@/components/home/data/landing-options";
import { maxModeOnlyRow } from "@/components/home/data/model-max-mode";
import {
  profileDisplayLabel,
  profileDropdownShown,
  removedProfilesForProvider,
  resolvePickerProfilePin,
} from "@/components/providers/provider-profile-model";
import { unlistedProfilePinText } from "@/components/providers/profile-sync-copy";
import {
  hiddenModelProvidersForHarness,
  withoutHiddenModelProviderRows,
} from "@/lib/providers/provider-hidden-model-providers";
import { queryClient } from "@/lib/query-client";
import { guiAgentModelUltracodeSchema } from "@traycer/protocol/host/agent/gui/unary-schemas";
import { useAppearance } from "../../appearance";
import {
  AppText,
  EmptyState,
  Group,
  haptic,
  MenuButton,
  Row,
  SkeletonRows,
  Symbol,
  toast,
} from "../../parts";
import { useBar } from "../../shell/bar";
import { useNavigator } from "../../shell/navigator";
import { AccountPage } from "./AccountPage";
import { modelsOf, refreshAll, refreshModels } from "./catalog";
import { modelsProblem, openProviderSettings, tabProblem } from "./problems";
import { ProviderMark } from "./ProviderMark";
import { ProviderTabs } from "./ProviderTabs";
import type { Run } from "./run";
import { listedModel, usePicker, type Picker } from "./use-picker";

type Item =
  | { readonly kind: "heading"; readonly id: string; readonly text: string }
  | {
      readonly kind: "model";
      readonly id: string;
      readonly row: HarnessModelRow;
      readonly first: boolean;
      readonly last: boolean;
      readonly found: boolean;
    };

const NO_ROWS: readonly HarnessModelRow[] = [];

/** The model sheet's content, for whoever presents the sheet. */
export function ModelSheet({
  run,
  disabled,
  footer,
}: {
  run: Run;
  disabled: boolean;
  /**
   * What confirms the pick, when picking alone does not. It stays in view at
   * the bottom, and the sheet then offers no speed and no Ultracode.
   */
  footer: ReactNode | null;
}) {
  const { colors } = useAppearance();
  const { bottom } = useSafeAreaInsets();
  const go = useNavigator();
  const [query, setQuery] = useState("");
  const [refreshing, setRefreshing] = useState(false);
  const remote = useStore(run.scope, (scope) => scope.remote);
  const source = useStore(run.scope, (scope) => scope.models);
  const selection = useStore(run.store, (state) => state.selection);
  const draft = footer !== null;
  const picker = usePicker(run, draft);
  const { tab, tabs, activeId, provider, providers } = picker;
  const searching = query.trim().length > 0;

  const list = useQuery(
    {
      ...modelsOf(source, activeId, picker.accountOf(activeId)),
      enabled: tab?.harness.available === true,
    },
    queryClient,
  );
  // Reading a list can start that provider on the computer, so the others are
  // read when a search needs them, and then kept.
  const others = useMemo(
    () =>
      tabs.filter(
        (other) =>
          other.harness.id !== activeId &&
          other.harness.available &&
          !other.degraded,
      ),
    [tabs, activeId],
  );
  const otherLists = useQueries(
    {
      queries: others.map(({ harness }) => ({
        ...modelsOf(source, harness.id, picker.accountOf(harness.id)),
        enabled: searching,
      })),
      combine: combineModels,
    },
    queryClient,
  );

  const models = list.data?.models;
  const rows = useMemo(() => {
    if (!tab?.harness.available || models === undefined) return NO_ROWS;
    const all = buildHarnessModelRows(tab.harness, models);
    return withoutHiddenModelProviderRows(
      all.filter((row) => listedModel(row.harnessId, row.value)),
      hiddenModelProvidersForHarness(providers?.providers, activeId),
      selectedModelRowId(selection, all),
    );
  }, [tab, models, providers, activeId, selection]);
  const searchable = useMemo(() => {
    if (!searching) return NO_ROWS;
    const elsewhere = others.flatMap(({ harness }, index) =>
      withoutHiddenModelProviderRows(
        buildHarnessModelRows(harness, otherLists.models[index] ?? []).filter(
          (row) => listedModel(row.harnessId, row.value),
        ),
        hiddenModelProvidersForHarness(providers?.providers, harness.id),
        "",
      ),
    );
    return [...rows, ...elsewhere];
  }, [searching, rows, others, otherLists, providers]);
  const index = useMemo(
    () => createModelRowSearchIndex(searchable),
    [searchable],
  );
  const items = useMemo(
    () =>
      searching
        ? foundItems(filterModelRows(searchable, index, query))
        : browseItems(rows),
    [searching, searchable, index, query, rows],
  );
  const selectedId = selectedModelRowId(
    selection,
    searching ? searchable : rows,
  );

  const pick = useRef(picker.pickModel);
  useLayoutEffect(() => {
    pick.current = picker.pickModel;
  });
  const [choose] = useState(() => (row: HarnessModelRow) => {
    haptic("selection");
    pick.current(row.harnessId, row.value);
  });

  useLayoutEffect(() => {
    refreshModels(source, selection.harnessId, selection.profileId);
  }, [source, selection.harnessId, selection.profileId]);

  useBar({
    title: "Model",
    search: { placeholder: "Search all models", onChange: setQuery },
    ...(remote !== null && {
      right: [
        {
          label: "Refresh providers and models",
          symbol: "arrow.clockwise" as const,
          disabled: refreshing,
          onPress: () => {
            setRefreshing(true);
            void refreshAll(remote).then(
              () => setRefreshing(false),
              () => {
                setRefreshing(false);
                toast({ message: "Couldn’t refresh providers", tone: "error" });
              },
            );
          },
        },
      ],
    }),
  });

  const problem = searching
    ? null
    : (tabProblem(tab, picker, () => void list.refetch()) ??
      (models === undefined && list.isError
        ? modelsProblem(list.error, () => void list.refetch())
        : null));
  const waiting = searching
    ? otherLists.pending && items.length === 0
    : picker.loading || (list.isLoading && models === undefined);
  const page = (
    <FlatList
      data={items}
      keyExtractor={(item) => item.id}
      contentInsetAdjustmentBehavior="automatic"
      automaticallyAdjustKeyboardInsets
      keyboardDismissMode="interactive"
      keyboardShouldPersistTaps="handled"
      initialNumToRender={16}
      contentContainerStyle={{ paddingBottom: draft ? 24 : bottom + 24 }}
      style={{ backgroundColor: colors.sheet }}
      extraData={selectedId}
      ListHeaderComponent={
        searching ? undefined : (
          <>
            {tabs.length > 0 && (
              <ProviderTabs
                tabs={tabs}
                active={activeId}
                background={colors.sheet}
                onPick={picker.openTab}
              />
            )}
            <Settings
              run={run}
              picker={picker}
              disabled={disabled}
              draft={draft}
            />
          </>
        )
      }
      ListEmptyComponent={
        waiting ? (
          <SkeletonRows count={6} />
        ) : (
          <EmptyState
            symbol={problem?.symbol ?? "magnifyingglass"}
            title={
              problem?.title ??
              (searching ? "No models match" : "No models available")
            }
            detail={problem?.detail}
            action={
              problem?.fix &&
              (problem.fix.kind === "settings"
                ? {
                    label: problem.fix.label,
                    onPress: settingsFix(problem.fix),
                  }
                : { label: "Try again", onPress: problem.fix.run })
            }
          />
        )
      }
      renderItem={({ item }) =>
        item.kind === "heading" ? (
          <AppText
            kind="footnote"
            tone="muted"
            accessibilityRole="header"
            style={styles.heading}
          >
            {item.text}
          </AppText>
        ) : (
          <ModelRow
            row={item.row}
            first={item.first}
            last={item.last}
            found={item.found}
            selected={item.row.id === selectedId}
            disabled={disabled}
            onPick={choose}
          />
        )
      }
    />
  );
  return draft ? (
    <View style={styles.sheet}>
      {page}
      {footer}
    </View>
  ) : (
    page
  );

  function settingsFix(fix: { tab: string; signIn: boolean }) {
    return () =>
      openProviderSettings(go, {
        hostId: remote?.hostId ?? null,
        harnessId: activeId,
        profileId: provider === null ? null : picker.accountOf(activeId),
        tab: fix.tab,
        signIn: fix.signIn,
      });
  }
}

function combineModels(
  results: readonly {
    readonly data: { readonly models: HarnessModelRow["model"][] } | undefined;
    readonly isLoading: boolean;
  }[],
) {
  return {
    models: results.map((result) => result.data?.models),
    pending: results.some((result) => result.isLoading),
  };
}

function browseItems(rows: readonly HarnessModelRow[]): readonly Item[] {
  return rows.flatMap((row, at) => {
    const before = rows[at - 1];
    const after = rows[at + 1];
    const first =
      before === undefined || before.providerGroupId !== row.providerGroupId;
    const model: Item = {
      kind: "model",
      id: row.id,
      row,
      first,
      last:
        after === undefined || after.providerGroupId !== row.providerGroupId,
      found: false,
    };
    return first && row.providerGroupLabel !== null
      ? [
          {
            kind: "heading" as const,
            id: `group:${row.providerGroupId}`,
            text: row.providerGroupLabel,
          },
          model,
        ]
      : [model];
  });
}

function foundItems(rows: readonly HarnessModelRow[]): readonly Item[] {
  const ranked = flattenModelRowSections(sectionModelRowsByProviderRank(rows));
  return ranked.map((row, at) => ({
    kind: "model",
    id: row.id,
    row,
    first: at === 0,
    last: at === ranked.length - 1,
    found: true,
  }));
}

/** The account, and how the chosen model runs. */
function Settings({
  run,
  picker,
  disabled,
  draft,
}: {
  run: Run;
  picker: Picker;
  disabled: boolean;
  draft: boolean;
}) {
  const { colors } = useAppearance();
  const go = useNavigator();
  const { store } = run;
  const { activeId, provider, providers } = picker;
  const chosen = useStore(store, (state) => state.selection.harnessId);
  const model = useStore(store, (state) => state.selectedModel);
  const reasoning = useStore(store, (state) => state.reasoning);
  const tier = useStore(store, (state) => state.serviceTier);
  const ultracode = useStore(store, (state) => state.ultracode);
  const carried = useStore(store, (state) => state.catalog.ultracodeCarried);
  const { setReasoning, setServiceTier, setUltracode } = store.getState();

  const accountId = picker.accountOf(activeId);
  const providerId = provider?.providerId ?? null;
  const removed = removedProfilesForProvider(providers, providerId);
  const pin = profileDropdownShown(
    providerId,
    provider?.profiles,
    removed,
    accountId,
  )
    ? resolvePickerProfilePin(
        provider?.profiles ?? [],
        removed,
        accountId,
        null,
      )
    : null;
  const shown = activeId === chosen ? model : null;
  const efforts = findReasoningOptionsForModel(shown);
  const speeds = selectableServiceTiersForModel(shown);
  const control = draft ? "none" : serviceTierControlForModel(shown);
  const ultracodeShown = activeId === "claude" && !draft;
  const [fast] = speeds;
  const opener = (
    <Symbol name="chevron.up.chevron.down" size={13} color={colors.muted} />
  );
  const offered =
    shown === null
      ? undefined
      : guiAgentModelUltracodeSchema.safeParse(shown.metadata).data
          ?.ultracodeOffered;
  if (
    pin === null &&
    efforts.length === 0 &&
    control === "none" &&
    !ultracodeShown
  )
    return <View style={{ height: 14 }} />;
  return (
    <Group>
      {pin !== null && (
        <Row
          title="Account"
          value={
            pin.kind === "row"
              ? profileDisplayLabel(pin.profile)
              : unlistedProfilePinText(pin.kind)
          }
          trailing="chevron"
          disabled={disabled}
          onPress={() =>
            go.push({
              title: "Account",
              render: () => (
                <AccountPage run={run} harnessId={activeId} draft={draft} />
              ),
            })
          }
        />
      )}
      {efforts.length > 0 && (
        <MenuButton
          items={efforts.map((effort) => ({
            title: effort.label,
            selected: effort.id === reasoning,
            disabled,
            onPress: () => setReasoning(effort.id),
          }))}
        >
          <Row
            title="Thinking effort"
            value={findReasoningLabel(reasoning, efforts)}
            trailing={opener}
          />
        </MenuButton>
      )}
      {control === "toggle" && fast !== undefined && (
        <Row
          title={fast.label}
          subtitle={fast.description ?? undefined}
          disabled={disabled}
          toggle={{
            on: tier === fast.id,
            onChange: (on) => setServiceTier(on ? fast.id : ""),
          }}
        />
      )}
      {control === "menu" && (
        <MenuButton
          items={[
            { id: "", label: standardServiceTierLabel(shown) },
            ...speeds,
          ].map((speed) => ({
            title: speed.label,
            selected: speed.id === tier,
            disabled,
            onPress: () => setServiceTier(speed.id),
          }))}
        >
          <Row
            title="Speed"
            value={
              selectedServiceTierOption(tier, shown)?.label ??
              standardServiceTierLabel(shown)
            }
            trailing={opener}
          />
        </MenuButton>
      )}
      {ultracodeShown && shown !== null && (
        <Row
          title="Ultracode"
          subtitle={
            offered === false
              ? `Not offered for ${modelDisplayLabel(shown)}`
              : "Multi-agent · uses more of your limits"
          }
          disabled={disabled || !carried || offered !== true}
          toggle={{ on: ultracode, onChange: setUltracode }}
        />
      )}
    </Group>
  );
}

const ModelRow = memo(function ModelRow({
  row,
  first,
  last,
  found,
  selected,
  disabled,
  onPick,
}: {
  row: HarnessModelRow;
  first: boolean;
  last: boolean;
  /** A search result, which names its provider. */
  found: boolean;
  selected: boolean;
  disabled: boolean;
  onPick: (row: HarnessModelRow) => void;
}) {
  const { colors } = useAppearance();
  const label = found ? row.label : row.browseLabel;
  const details = [
    found ? row.harnessLabel : null,
    row.capacityLabel,
    maxModeOnlyRow(row.model, "chat") ? "Max Mode" : null,
  ].filter((detail) => detail !== null);
  return (
    <Pressable
      accessibilityRole="radio"
      accessibilityState={{ checked: selected, disabled }}
      accessibilityLabel={[label, ...details, row.deprecationNotice]
        .filter(Boolean)
        .join(", ")}
      disabled={disabled}
      onPress={() => onPick(row)}
      style={({ pressed }) => [
        styles.model,
        { backgroundColor: pressed ? colors.selected : colors.row },
        first && styles.first,
        last && styles.last,
        disabled && styles.off,
      ]}
    >
      {found && <ProviderMark id={row.harnessId} size={20} />}
      <View
        style={[
          styles.words,
          !last && {
            borderBottomWidth: StyleSheet.hairlineWidth,
            borderColor: colors.border,
          },
        ]}
      >
        <View style={styles.text}>
          <AppText kind="body" numberOfLines={2}>
            {label}
          </AppText>
          {details.length > 0 && (
            <AppText kind="footnote" tone="muted" numberOfLines={1}>
              {details.join(" · ")}
            </AppText>
          )}
          {row.deprecationNotice && (
            <AppText kind="footnote" tone="notice" numberOfLines={3}>
              {row.deprecationNotice}
            </AppText>
          )}
        </View>
        {selected && (
          <Symbol
            name="checkmark"
            size={16}
            weight="semibold"
            color={colors.accent}
          />
        )}
      </View>
    </Pressable>
  );
});

const corner = 24;
const styles = StyleSheet.create({
  sheet: { flex: 1 },
  heading: { paddingHorizontal: 32, paddingTop: 16, paddingBottom: 6 },
  model: {
    marginHorizontal: 16,
    paddingLeft: 16,
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
  },
  first: {
    borderTopLeftRadius: corner,
    borderTopRightRadius: corner,
    borderCurve: "continuous",
  },
  last: {
    borderBottomLeftRadius: corner,
    borderBottomRightRadius: corner,
    borderCurve: "continuous",
  },
  off: { opacity: 0.4 },
  words: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    minHeight: 50,
    paddingVertical: 9,
    paddingRight: 16,
  },
  text: { flex: 1, gap: 1 },
});
