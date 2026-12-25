import type { TierCandidate } from "@traycer/protocol/host/fallback-policy";
import type { GuiHarnessId } from "@traycer/protocol/host/index";
import type { GuiAgentModelOption } from "@traycer/protocol/host/agent/gui/unary-schemas";
import { useNavigation } from "@react-navigation/native";
import type { NativeStackNavigationProp } from "@react-navigation/native-stack";
import {
  memo,
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  ActivityIndicator,
  FlatList,
  Pressable,
  StyleSheet,
  View,
  type ListRenderItemInfo,
} from "react-native";
import type { HarnessModelRow } from "@/components/home/data/harness-model-search";
import { visibleRailEntries } from "@/components/home/pickers/harness-rail-providers";
import { offeredEffort } from "@/components/settings/model-routing/routing-catalogs";
import { sameCandidate } from "@/components/settings/model-routing/routing-draft";
import { isModelPattern } from "@/components/settings/model-routing/routing-pattern";
import { useProviderModels } from "@/components/settings/model-routing/use-provider-models";
import { useRoutingPickerProviders } from "@/components/settings/model-routing/use-routing-picker-providers";
import { useRoutingPickerRows } from "@/components/settings/model-routing/use-routing-picker-rows";
import { useProvidersFocusStore } from "@/stores/settings/providers-focus-store";
import { useAppearance } from "../../../appearance";
import { ProviderTabs } from "../../../chat/pickers/ProviderTabs";
import { tabProblem, type Problem } from "../../../chat/pickers/problems";
import type { ProviderTab } from "../../../chat/pickers/use-picker";
import { AppText, EmptyState, haptic } from "../../../shell/controls";
import { toast } from "../../../shell/toast";
import {
  Card,
  Choice,
  Group,
  Heading,
  Segments,
  Symbol,
  useListProps,
} from "../../controls";
import { useBarButtons, useSettings, type Routes } from "../../frame";
import { AccountsPending } from "./AccountsPending";
import { PatternForm, type PatternDraft } from "./PatternForm";
import { useRouting, type Routing } from "./session";

const KINDS = ["model", "pattern"] as const;
type Kind = (typeof KINDS)[number];
const KIND_LABELS: Readonly<Record<Kind, string>> = {
  model: "One model",
  pattern: "Pattern",
};
const NO_REMOVED_PROFILES: ReadonlyMap<GuiHarnessId, never> = new Map<
  GuiHarnessId,
  never
>();
const NO_PROFILE_IDS: ReadonlyMap<GuiHarnessId, string | null> = new Map();

interface Target {
  /** Whether a pattern can be used in place of one model. */
  readonly patterns: boolean;
  readonly read: (routing: Routing) => TierCandidate | null;
  /** `replaces` is what the sheet last left there, or null. */
  readonly write: (
    routing: Routing,
    candidate: TierCandidate,
    replaces: TierCandidate | null,
  ) => void;
}

/**
 * The value as this sheet has it. It is what the sheet picked last until the
 * saved one changes under it.
 */
function useCommits({ read, write }: Target) {
  const routing = useRouting();
  const value = read(routing);
  const [draft, setDraft] = useState(value);
  const [seen, setSeen] = useState(value);
  if (seen !== value) {
    setSeen(value);
    if (value !== null && !sameCandidate(value, draft)) setDraft(value);
  }
  const left = useRef(value);
  useLayoutEffect(() => {
    left.current = draft;
  }, [draft]);
  const commit = (candidate: TierCandidate) => {
    const replaces = left.current;
    left.current = candidate;
    setDraft(candidate);
    write(routing, candidate, replaces);
  };
  return { draft, commit };
}

export function ModelPicker(target: Target) {
  const { computer } = useRouting();
  const { client } = computer;
  const { back, open } = useSettings();
  const { draft, commit } = useCommits(target);
  const [opened] = useState(draft);
  const stored =
    opened !== null && isModelPattern(opened.modelFamily)
      ? opened.modelFamily
      : null;
  const [kind, setKind] = useState<Kind>(
    stored !== null && target.patterns ? "pattern" : "model",
  );
  const [pattern, setPattern] = useState<PatternDraft>({
    text: stored ?? "",
    effort: null,
  });
  const [browsed, setBrowsed] = useState<GuiHarnessId | null>(null);
  const [query, setQuery] = useState("");
  const providers = useRoutingPickerProviders(
    client,
    browsed ?? draft?.harnessId ?? null,
  );
  const harnessId = providers.activeHarnessId;
  const list = useProviderModels(
    client,
    harnessId,
    providers.activeHarness?.available === true,
  );
  const rows = useRoutingPickerRows({
    harness: providers.activeHarness,
    list,
    draft,
    query,
    activeRowId: "",
    hiddenModelProviders: providers.hiddenModelProviders,
  });
  const tabs = useMemo(
    () =>
      visibleRailEntries({
        harnesses: providers.harnesses,
        fallbackHarnesses: providers.harnesses,
        degradedHarnessIds: providers.signedOutLocally,
        preparingByHarnessId: providers.preparingByHarnessId,
        profilesByHarnessId: providers.profilesByHarnessId,
        removedProfilesByHarnessId: NO_REMOVED_PROFILES,
        activeProfileIdByHarnessId: NO_PROFILE_IDS,
      }),
    [
      providers.harnesses,
      providers.signedOutLocally,
      providers.preparingByHarnessId,
      providers.profilesByHarnessId,
    ],
  );
  const refresh = useRefresh(async () => {
    await providers.refresh();
    list.refresh();
  });
  useBar(kind === "model" ? setQuery : null, client === null ? null : refresh);

  const header = (
    <Header
      kind={target.patterns ? kind : null}
      onKind={(next) => {
        setKind(next);
        setQuery("");
      }}
      tabs={tabs}
      active={harnessId}
      onProvider={(next) => {
        setBrowsed(next);
        setQuery("");
      }}
    />
  );
  if (kind === "pattern")
    return (
      <PatternForm
        header={header}
        draft={pattern}
        onDraft={setPattern}
        harnessId={harnessId}
        providerLabel={rows.activeProvider?.label ?? ""}
        models={list.models}
        rows={rows.allRows}
        listComplete={rows.listComplete}
        accountsPending={list.accountsPending}
        current={draft}
        onUse={(candidate) => {
          commit(candidate);
          back();
        }}
      />
    );
  const problem =
    client === null
      ? OFFLINE
      : (tabProblem(
          tabs.find((tab) => tab.harness.id === harnessId) ?? null,
          { loading: providers.loading, failed: providers.failed },
          refresh.run,
        ) ??
        (list.error === null
          ? null
          : {
              symbol: "exclamationmark.triangle" as const,
              title: "Couldn’t load models",
              detail: list.error,
              fix: { kind: "retry" as const, run: list.refresh },
            }));
  return (
    <ModelList
      header={
        <>
          {header}
          <Effort
            draft={draft}
            model={rows.pickedModel}
            onChange={(reasoningEffort) => {
              if (draft !== null) commit({ ...draft, reasoningEffort });
            }}
          />
        </>
      }
      rows={rows.visibleRows}
      searching={query.trim() !== ""}
      selectedId={rows.selectedRowId}
      waiting={providers.loading || rows.activeProvider?.modelsLoading === true}
      problem={problem}
      accountsPending={list.accountsPending}
      onPick={(row) => {
        if (row.id === rows.selectedRowId) return;
        haptic("selection");
        commit({
          harnessId,
          modelFamily: row.value,
          reasoningEffort: row.model.defaultReasoningEffort,
        });
      }}
      onFix={(fix) => {
        const focus = useProvidersFocusStore.getState();
        focus.setProfileFocus({
          harnessId,
          hostId: providers.hostId,
          profileId: "ambient",
          startSignIn: false,
        });
        focus.setFocusTab(fix.tab);
        back();
        open("providers", null);
      }}
    />
  );
}

const OFFLINE: Problem = {
  symbol: "wifi.slash",
  title: "No computer is online",
  detail: undefined,
  fix: undefined,
};

function useRefresh(ask: () => Promise<void>) {
  const [busy, setBusy] = useState(false);
  return {
    busy,
    run: () => {
      setBusy(true);
      void ask()
        .catch(() =>
          toast({ message: "Couldn’t refresh providers", tone: "error" }),
        )
        .finally(() => setBusy(false));
    },
  };
}

/** The sheet's bar: Done, refresh, and the search field while there is a list. */
function useBar(
  onQuery: ((query: string) => void) | null,
  refresh: { readonly busy: boolean; readonly run: () => void } | null,
) {
  const navigation = useNavigation<NativeStackNavigationProp<Routes>>();
  const { back } = useSettings();
  useBarButtons("right", [
    {
      label: "Refresh providers and models",
      symbol: "arrow.clockwise",
      disabled: refresh === null || refresh.busy,
      onPress: () => refresh?.run(),
      menu: null,
    },
  ]);
  useBarButtons("left", [
    {
      label: "Close",
      symbol: "xmark",
      disabled: false,
      onPress: back,
      menu: null,
    },
  ]);
  useLayoutEffect(() => {
    navigation.setOptions({
      headerSearchBarOptions:
        onQuery === null
          ? undefined
          : {
              placeholder: "Search models",
              placement: "stacked",
              hideWhenScrolling: false,
              autoCapitalize: "none",
              onChangeText: (event) => onQuery(event.nativeEvent.text),
              onCancelButtonPress: () => onQuery(""),
            },
    });
  }, [navigation, onQuery]);
}

function Header({
  kind,
  onKind,
  tabs,
  active,
  onProvider,
}: {
  /** Null where only one model can be picked. */
  kind: Kind | null;
  onKind: (kind: Kind) => void;
  tabs: readonly ProviderTab[];
  active: GuiHarnessId;
  onProvider: (harnessId: GuiHarnessId) => void;
}) {
  const { colors } = useAppearance();
  return (
    <View style={{ gap: 10 }}>
      {kind !== null && (
        <Segments
          label="What to use"
          options={KINDS}
          value={kind}
          onChange={onKind}
          display={(value) => KIND_LABELS[value]}
        />
      )}
      {tabs.length > 0 && (
        <View style={styles.wide}>
          <ProviderTabs
            tabs={tabs}
            active={active}
            background={colors.surface}
            onPick={(tab) => onProvider(tab.harness.id)}
          />
        </View>
      )}
    </View>
  );
}

function Effort({
  draft,
  model,
  onChange,
}: {
  draft: TierCandidate | null;
  model: GuiAgentModelOption | null;
  onChange: (effort: string) => void;
}) {
  if (draft === null || model === null) return null;
  const efforts = model.supportedReasoningEfforts;
  if (efforts.length === 0) return null;
  const value = offeredEffort(draft.reasoningEffort, model) ?? "";
  return (
    <Group>
      <Choice
        label="Thinking effort"
        options={efforts.map((effort) => effort.id)}
        value={value}
        display={(id) =>
          efforts.find((effort) => effort.id === id)?.label ?? id
        }
        onChange={onChange}
      />
    </Group>
  );
}

interface Item {
  readonly row: HarnessModelRow;
  /** Its group's name, on the first row of a group. */
  readonly heading: string | null;
  readonly first: boolean;
  readonly last: boolean;
}

function ModelList({
  header,
  rows,
  searching,
  selectedId,
  waiting,
  problem,
  accountsPending,
  onPick,
  onFix,
}: {
  header: React.ReactElement;
  rows: readonly HarnessModelRow[];
  searching: boolean;
  selectedId: string;
  waiting: boolean;
  problem: Problem | null;
  accountsPending: number;
  onPick: (row: HarnessModelRow) => void;
  onFix: (fix: { readonly tab: string }) => void;
}) {
  const props = useListProps();
  const { colors } = useAppearance();
  const items = useMemo(
    () =>
      rows.map((row, at): Item => {
        const first = rows[at - 1]?.providerGroupId !== row.providerGroupId;
        return {
          row,
          heading: first ? row.providerGroupLabel : null,
          first,
          last: rows[at + 1]?.providerGroupId !== row.providerGroupId,
        };
      }),
    [rows],
  );
  const latest = useRef(onPick);
  useLayoutEffect(() => {
    latest.current = onPick;
  });
  const pick = useCallback((row: HarnessModelRow) => latest.current(row), []);
  const renderItem = useCallback(
    ({ item }: ListRenderItemInfo<Item>) => (
      <ModelRow
        item={item}
        searching={searching}
        selected={item.row.id === selectedId}
        onPick={pick}
      />
    ),
    [searching, selectedId, pick],
  );
  const { fix } = problem ?? { fix: undefined };
  return (
    <FlatList
      {...props}
      data={items}
      keyExtractor={(item) => item.row.id}
      renderItem={renderItem}
      initialNumToRender={16}
      ListHeaderComponent={<View style={styles.header}>{header}</View>}
      ListFooterComponent={<AccountsPending count={accountsPending} />}
      ListEmptyComponent={
        problem === null && waiting ? (
          <ActivityIndicator
            accessibilityLabel="Loading models"
            color={colors.muted}
            style={{ paddingVertical: 48 }}
          />
        ) : (
          <EmptyState
            symbol={problem?.symbol ?? "magnifyingglass"}
            title={
              problem?.title ??
              (searching ? "No models match" : "No models available")
            }
            detail={problem?.detail}
            action={
              fix &&
              (fix.kind === "settings"
                ? { label: fix.label, onPress: () => onFix(fix) }
                : { label: "Try again", onPress: fix.run })
            }
          />
        )
      }
    />
  );
}

const ModelRow = memo(function ModelRow({
  item: { row, heading, first, last },
  searching,
  selected,
  onPick,
}: {
  item: Item;
  searching: boolean;
  selected: boolean;
  onPick: (row: HarnessModelRow) => void;
}) {
  const { colors } = useAppearance();
  const label = searching ? row.label : row.browseLabel;
  return (
    <>
      {heading !== null && (
        <View style={styles.heading}>
          <Heading>{heading}</Heading>
        </View>
      )}
      <Card first={first} last={last}>
        <Pressable
          accessibilityRole="radio"
          accessibilityState={{ checked: selected }}
          accessibilityLabel={[label, row.capacityLabel, row.deprecationNotice]
            .filter(Boolean)
            .join(", ")}
          onPress={() => onPick(row)}
          style={({ pressed }) => [
            styles.row,
            pressed && { backgroundColor: colors.selected },
          ]}
        >
          <View style={styles.words}>
            <AppText kind="body">{label}</AppText>
            {row.capacityLabel !== null && (
              <AppText kind="footnote" tone="muted">
                {row.capacityLabel}
              </AppText>
            )}
            {row.deprecationNotice && (
              <AppText kind="footnote" tone="notice">
                {row.deprecationNotice}
              </AppText>
            )}
          </View>
          {selected && (
            <Symbol name="checkmark" size={16} color={colors.accent} />
          )}
          {!last && (
            <View
              style={[styles.line, { backgroundColor: colors.border }]}
              pointerEvents="none"
            />
          )}
        </Pressable>
      </Card>
    </>
  );
});

const styles = StyleSheet.create({
  wide: { marginHorizontal: -16 },
  header: { gap: 16, paddingBottom: 16 },
  heading: { paddingTop: 18, paddingBottom: 7 },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    minHeight: 50,
    paddingHorizontal: 16,
    paddingVertical: 12,
  },
  words: { flex: 1, gap: 2 },
  line: {
    position: "absolute",
    left: 16,
    right: 0,
    bottom: 0,
    height: StyleSheet.hairlineWidth,
  },
});
