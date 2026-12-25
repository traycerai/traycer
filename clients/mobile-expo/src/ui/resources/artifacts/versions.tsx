import { useEffect, useEffectEvent, useState } from "react";
import { FlatList, StyleSheet, View } from "react-native";
import { Loading, useAppearance } from "../../appearance";
import { AppText, EmptyState, IconButton, Row } from "../../parts";
import { useNavigator, type Navigator } from "../../shell/navigator";

export interface Version {
  readonly id: string;
  readonly number: number;
  readonly capturedAt: number;
}
export interface VersionPage<V> {
  readonly versions: readonly V[];
  readonly nextCursor: string | null;
  readonly currentVersionNumber: number | null;
}

export function versionTime(at: number): string {
  return new Date(at).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

/** The versions of an artifact, newest first, with the one on show ticked. */
export function openVersions<V extends { readonly id: string }>(
  go: Pick<Navigator, "present">,
  options: VersionListOptions<V>,
): void {
  go.present({
    title: "Version history",
    detents: "half",
    render: () => <VersionList {...options} />,
  });
}

interface VersionListOptions<V> {
  readonly load: (before: string | null) => Promise<VersionPage<V>>;
  readonly describe: (version: V) => Omit<Version, "id">;
  /** `null` while the latest is on show. */
  readonly isShown: ((version: V) => boolean) | null;
  readonly onSelect: (version: V | null) => void;
}

function VersionList<V extends { readonly id: string }>({
  load,
  describe,
  isShown,
  onSelect,
}: VersionListOptions<V>) {
  const go = useNavigator();
  const [rows, setRows] = useState<readonly V[]>([]);
  const [current, setCurrent] = useState<number | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [state, setState] = useState<"loading" | "failed" | "idle">("loading");
  const [attempt, setAttempt] = useState(0);
  const [before, setBefore] = useState<string | null>(null);
  const read = useEffectEvent(() => load(before));
  useEffect(() => {
    let open = true;
    void read().then(
      (page) => {
        if (!open) return;
        setRows((held) =>
          before === null ? page.versions : [...held, ...page.versions],
        );
        if (before === null) setCurrent(page.currentVersionNumber);
        setCursor(page.nextCursor);
        setState("idle");
      },
      () => {
        if (open) setState("failed");
      },
    );
    return () => {
      open = false;
    };
  }, [before, attempt]);
  const retry = (): void => {
    setState("loading");
    setAttempt((count) => count + 1);
  };
  const choose = (version: V | null): void => {
    onSelect(version);
    go.back();
  };
  if (rows.length === 0 && state === "loading")
    return <Loading label="Loading versions…" />;
  if (rows.length === 0 && state === "failed")
    return (
      <EmptyState
        symbol="clock.arrow.circlepath"
        title="Couldn’t load versions."
        action={{ label: "Retry", onPress: retry }}
      />
    );
  const latest = rows.find((row) => describe(row).number === current);
  return (
    <FlatList
      data={rows.filter((row) => row !== latest)}
      keyExtractor={(row) => row.id}
      contentContainerStyle={styles.list}
      onEndReachedThreshold={0.5}
      onEndReached={() => {
        if (state !== "idle" || cursor === null) return;
        setState("loading");
        setBefore(cursor);
      }}
      ListHeaderComponent={
        <Row
          title={current === null ? "Latest" : `Version ${current} · Latest`}
          subtitle={latest && versionTime(describe(latest).capturedAt)}
          trailing={isShown === null ? "check" : undefined}
          onPress={() => choose(null)}
        />
      }
      ListFooterComponent={
        state === "failed" ? (
          <Row title="Couldn’t load versions. Retry" onPress={retry} />
        ) : undefined
      }
      renderItem={({ item }) => {
        const { number, capturedAt } = describe(item);
        return (
          <Row
            title={`Version ${number}`}
            subtitle={versionTime(capturedAt)}
            trailing={isShown?.(item) === true ? "check" : undefined}
            onPress={() => choose(item)}
          />
        );
      }}
    />
  );
}

/** Says that an older version is on show, with the way back. */
export function VersionBanner({
  version,
  detail,
  onLatest,
}: {
  version: Omit<Version, "id">;
  detail: string | null;
  onLatest: () => void;
}) {
  const { colors } = useAppearance();
  return (
    <View style={[styles.banner, { backgroundColor: colors.surface }]}>
      <View style={styles.words}>
        <AppText kind="footnote" tone="notice" weight="600">
          {`Version ${version.number} · ${versionTime(version.capturedAt)}`}
        </AppText>
        {detail !== null && (
          <AppText kind="caption" tone="muted">
            {detail}
          </AppText>
        )}
      </View>
      <IconButton label="Latest" tone="accent" onPress={onLatest} />
    </View>
  );
}

const styles = StyleSheet.create({
  list: { paddingBottom: 32 },
  banner: {
    flexDirection: "row",
    alignItems: "center",
    paddingLeft: 16,
    paddingRight: 8,
    gap: 8,
  },
  words: { flex: 1, paddingVertical: 6 },
});
