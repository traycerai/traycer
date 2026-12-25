import { useEffect, useMemo, useState } from "react";
import { ActivityIndicator, FlatList, View } from "react-native";
import { narrowTitle } from "@/components/settings/skill-store/skill-dialog-words";
import { placeValue } from "@/components/settings/skill-store/skill-table-model";
import { useSkillPlacesQuery } from "@/hooks/skill-store/use-skill-places-query";
import {
  useSkillAppliesTo,
  type ChangeableSkill,
} from "@/hooks/skill-store/use-skill-store-writes";
import {
  appliesToOf,
  consequenceLine,
  isOpenable,
  isTicked,
  openablePart,
  placesByTask,
  placesOf,
  sameAppliesTo,
  taskOrBotKey,
  taskOrBotOf,
  tick,
  type AppliesTo,
  type AppliesToBox,
} from "@/lib/skill-store/skill-applies-to";
import type { SkillInUse } from "@/lib/skill-store/skill-store-answers";
import {
  reachWords,
  type TaskOrBotPlace,
} from "@/lib/skill-store/skill-store-words";
import type { SkillsPickEnvironment } from "@/lib/skill-store/skills-pick";
import { useAppearance } from "../../appearance";
import {
  Card,
  Field,
  Group,
  Heading,
  Note,
  Row,
  useListProps,
} from "../../settings/controls";
import { useBarButtons } from "../../settings/frame";
import { confirm } from "./leave";
import { useSkillPages } from "./scope";

/** Each search goes to the server, so typing sends one once the person pauses. */
const SEARCH_PAUSE_MS = 200;

function useSettled(value: string): string {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), SEARCH_PAUSE_MS);
    return () => clearTimeout(timer);
  }, [value]);
  return settled;
}

type Item =
  | { readonly kind: "under"; readonly key: string; readonly label: string }
  | {
      readonly kind: "place";
      readonly key: string;
      readonly place: TaskOrBotPlace;
      readonly first: boolean;
      readonly last: boolean;
    };

function placeItems(places: readonly TaskOrBotPlace[]): readonly Item[] {
  return places.map((place, index) => ({
    kind: "place",
    key: taskOrBotKey(place),
    place,
    first: index === 0,
    last: index === places.length - 1,
  }));
}

/**
 * Picks where a skill applies, starting from `start`. `appliesNow` is where it
 * applies now, for who would lose it; null for a skill nobody has yet.
 */
export function AppliesToPicker({
  environment,
  start,
  appliesNow,
  onApply,
}: {
  environment: SkillsPickEnvironment;
  start: AppliesTo;
  appliesNow: AppliesTo | null;
  onApply: (appliesTo: AppliesTo) => void;
}) {
  const { back } = useSkillPages();
  const { colors } = useAppearance();
  const listProps = useListProps();
  const [selection, setSelection] = useState(() => openablePart(start));
  // Kept on top until the sheet closes: the list may load them pages later.
  const [onTop] = useState(() => placesByTask(start));
  const [search, setSearch] = useState("");
  const query = useSettled(search.trim());
  const list = useSkillPlacesQuery({
    query,
    kind: "all",
    environmentId: environment.environmentId,
    taskId: null,
  });
  const { data } = list;
  const items = useMemo((): readonly Item[] => {
    const top = query === "" ? onTop : [];
    const shown = new Set(
      top.flatMap(({ places }) => places.map(taskOrBotKey)),
    );
    const others = (data?.pages ?? [])
      .flatMap((page) => page.rows)
      .flatMap((row) => taskOrBotOf(row) ?? [])
      .filter((place) => !shown.has(taskOrBotKey(place)));
    return [
      ...top.flatMap(({ under, places }): readonly Item[] => [
        {
          kind: "under",
          key: `under:${taskOrBotKey(places[0])}`,
          label: under ?? "",
        },
        ...placeItems(places),
      ]),
      ...(top.length > 0 && others.length > 0
        ? [{ kind: "under", key: "others", label: "" } as const]
        : []),
      ...placeItems(others),
    ];
  }, [data, onTop, query]);
  const line =
    selection === null || appliesNow === null
      ? null
      : consequenceLine(appliesNow, selection, environment.name);
  useBarButtons("left", [
    {
      label: "Cancel",
      symbol: null,
      onPress: back,
      disabled: false,
      menu: null,
    },
  ]);
  useBarButtons("right", [
    {
      label: "Apply",
      symbol: null,
      disabled: selection === null,
      menu: null,
      onPress: () => {
        if (selection !== null) onApply(selection);
      },
    },
  ]);
  const toggle = (box: AppliesToBox) =>
    setSelection((now) => tick(now, box, !isTicked(now, box)));
  const wide = (box: { readonly kind: "environment" | "all_users" }) => {
    const words = reachWords([box], environment.name);
    return (
      <Row
        label={words.text}
        detail={words.tooltip}
        symbol={
          box.kind === "all_users"
            ? "globe"
            : environment.personal
              ? "person"
              : "person.2"
        }
        chevron={false}
        checked={isTicked(selection, box)}
        onPress={() => toggle(box)}
      />
    );
  };
  return (
    <FlatList
      {...listProps}
      data={items}
      keyExtractor={(item) => item.key}
      onEndReachedThreshold={0.5}
      onEndReached={() => {
        if (list.hasNextPage && !list.isFetchNextPageError)
          void list.fetchNextPage({ cancelRefetch: false });
      }}
      ListHeaderComponent={
        <View style={{ gap: 20, paddingBottom: 12 }}>
          {line !== null && <Note>{line}</Note>}
          <Group>
            {wide({ kind: "environment" })}
            {!environment.personal && wide({ kind: "all_users" })}
          </Group>
          <Group>
            <Field
              label="Search for specific bots and tasks"
              value={search}
              onChange={setSearch}
            />
          </Group>
        </View>
      }
      ListEmptyComponent={
        data !== undefined && query !== "" ? <Note>No matches</Note> : undefined
      }
      renderItem={({ item }) => {
        if (item.kind === "under")
          return item.label === "" ? (
            <View style={{ height: 14 }} />
          ) : (
            <Heading>{item.label}</Heading>
          );
        const { place } = item;
        return (
          <Card first={item.first} last={item.last}>
            <Row
              label={placeValue(environment, place).label}
              symbol={
                place.kind === "bot" ? "bubble.left" : "square.stack.3d.up"
              }
              chevron={false}
              disabled={!isOpenable(place)}
              checked={isTicked(selection, place)}
              onPress={() => toggle(place)}
            />
          </Card>
        );
      }}
      ListFooterComponent={
        list.isPending || list.isFetchingNextPage ? (
          <ActivityIndicator
            accessibilityLabel="Loading"
            style={{ padding: 20 }}
            color={colors.muted}
          />
        ) : list.isError ? (
          <View style={{ paddingTop: 14 }}>
            <Group>
              <Row
                label="Couldn't load."
                detail="Try again"
                symbol="arrow.clockwise"
                chevron={false}
                onPress={() =>
                  void (list.isLoadingError
                    ? list.refetch()
                    : list.fetchNextPage())
                }
              />
            </Group>
          </View>
        ) : undefined
      }
    />
  );
}

/**
 * Changes where a skill in use applies. `skill` and `places` are what the
 * person saw when it opened, so a change made meanwhile makes this one stale.
 */
export function ChangeAppliesTo({
  environment,
  skill,
  places,
}: {
  environment: SkillsPickEnvironment;
  skill: ChangeableSkill;
  places: SkillInUse["places"];
}) {
  const { back } = useSkillPages();
  const apply = useSkillAppliesTo(environment, skill);
  const now = appliesToOf(places);
  return (
    <AppliesToPicker
      environment={environment}
      start={now}
      appliesNow={now}
      onApply={(to) => {
        if (sameAppliesTo(now, to)) {
          back();
          return;
        }
        const send = () => {
          apply.mutate({ appliesTo: to, base: skill.base, places });
          back();
        };
        const line = consequenceLine(now, to, environment.name);
        if (line === null) send();
        else
          confirm({
            title: narrowTitle(skill.name),
            message: line,
            action: "Narrow",
            onConfirm: send,
          });
      }}
    />
  );
}

/** "All of Acme", or the tasks and bots a choice names. */
export function appliesToText(
  appliesTo: AppliesTo,
  environment: SkillsPickEnvironment,
): string {
  return reachWords(placesOf(appliesTo), environment.name).text;
}
