import { selectionAsync } from "expo-haptics";
import { useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  FlatList,
  Pressable,
  StyleSheet,
  Text,
  View,
} from "react-native";
import {
  sandboxSetupRepositoryKey,
  type SandboxSetupRepository,
} from "@/components/sandbox-setup/sandbox-setup-account";
import { setupErrorText } from "@/components/sandbox-setup/sandbox-setup-error-text";
import {
  approvedSetupBuild,
  approvedSetupFailed,
  type PlatformSetupSettings,
} from "@/components/sandbox-setup/sandbox-setup-platforms";
import {
  readGithubRepositoryPage,
  type GithubRepositoryCursor,
} from "@/lib/sandboxes/github-repository-source";
import type { SandboxSetupBuild } from "@traycer-clients/shared/platform/sandbox-setup-builds";
import { useAppearance } from "../../../../appearance";
import type { MenuItem } from "../../../../shell/bar";
import { useNavigator } from "../../../../shell/navigator";
import {
  Group,
  Note,
  Row,
  Symbol,
  confirmDestructive,
  useGrouped,
  useListProps,
} from "../../../controls";
import { usePageSearch, useSettings } from "../../../frame";
import { useHeld } from "../../cell";
import { Refusal } from "../parts";
import type { FixWithAgent } from "./agent";
import { openLog } from "./log";
import { More, Standing, type Tone } from "./parts";
import { useSetup, useUnsaved, type SetupStore } from "./store";

const TONES = {
  Waiting: "warning",
  Included: "success",
  Removing: "quiet",
  Adding: "quiet",
  "Build failed": "destructive",
} satisfies Record<string, Tone>;

interface Listed {
  readonly repository: SandboxSetupRepository;
  readonly state: keyof typeof TONES;
  /** The build that failed, on the first system whose setup did not build. */
  readonly failedBuild: SandboxSetupBuild | undefined;
  /** Some system's approved setup still has it. */
  readonly removable: boolean;
}

const nameOf = ({ owner, repo }: SandboxSetupRepository) => `${owner}/${repo}`;

function without(
  repositories: readonly SandboxSetupRepository[],
  others: readonly SandboxSetupRepository[],
): readonly SandboxSetupRepository[] {
  const keys = new Set(others.map(sandboxSetupRepositoryKey));
  return repositories.filter(
    (repository) => !keys.has(sandboxSetupRepositoryKey(repository)),
  );
}

/**
 * The repositories the setup covers or will cover, one row each across the
 * systems. A system with no approved setup keeps what it runs.
 */
function listed(
  platforms: readonly PlatformSetupSettings[],
): readonly (readonly [string, Listed])[] {
  const versions = platforms.map((platform) => {
    const running = platform.settings.running?.repositories ?? [];
    const approved = platform.settings.approved?.repositories ?? running;
    return {
      platform,
      approved,
      added: without(approved, running),
      removed: without(running, approved),
    };
  });
  const approvedKeys = new Set(
    platforms.flatMap(({ settings }) =>
      (settings.approved?.repositories ?? []).map(sandboxSetupRepositoryKey),
    ),
  );
  const rows = new Map<string, Listed>();
  const place = (
    repositories: readonly SandboxSetupRepository[],
    state: Listed["state"],
    failedBuild: SandboxSetupBuild | undefined,
  ) => {
    for (const repository of repositories) {
      const key = sandboxSetupRepositoryKey(repository);
      const removable = approvedKeys.has(key);
      rows.set(key, { repository, state, failedBuild, removable });
    }
  };
  // A later state replaces an earlier one, on any system.
  for (const { settings } of platforms)
    place(
      settings.waitingRepositories ??
        settings.waiting.flatMap(({ repositories }) => repositories),
      "Waiting",
      undefined,
    );
  for (const { approved } of versions) place(approved, "Included", undefined);
  for (const { removed } of versions) place(removed, "Removing", undefined);
  for (const { added } of versions) place(added, "Adding", undefined);
  // Reversed, so the first system that failed is the one a row opens.
  for (const { platform, approved, removed } of versions.toReversed())
    if (approvedSetupFailed(platform))
      place(
        [...approved, ...removed],
        "Build failed",
        approvedSetupBuild(platform),
      );
  return [...rows.entries()].sort(([a], [b]) => a.localeCompare(b));
}

/** The repositories a new sandbox is set up for. */
export function Repositories({
  store,
  platforms,
  unread,
  fix,
}: {
  store: SetupStore;
  platforms: readonly PlatformSetupSettings[];
  /** Some system's settings have not answered, and a change names them all. */
  unread: boolean;
  fix: FixWithAgent;
}) {
  const { present } = useSettings();
  const navigator = useNavigator();
  const { pending, failure } = useHeld(store.repositories);
  const unsaved = useUnsaved(store);
  const canEdit = platforms.some(({ settings }) => settings.canEdit);
  const rows = listed(platforms);
  if (rows.length === 0 && !canEdit) return null;
  const scripted = platforms.some(({ settings }) => settings.approved !== null);
  const reason = !scripted
    ? "Set up a script first."
    : unsaved
      ? "Save or undo your script changes first."
      : null;
  const blocked = unread || reason !== null || pending !== null;

  const menuOf = (row: Listed): readonly MenuItem[] => {
    const { failedBuild, removable, repository, state } = row;
    if (!canEdit || state === "Removing") return [];
    const onFix =
      failedBuild?.failureKind === "script" ? fix.fixFor(failedBuild) : null;
    return [
      ...(onFix === null
        ? []
        : [
            {
              title: "Fix with an agent",
              symbol: "wand.and.stars" as const,
              disabled: fix.pendingBuildId !== null,
              onPress: onFix,
            },
          ]),
      ...(failedBuild === undefined
        ? []
        : [
            {
              title: "Open log",
              symbol: "doc.text" as const,
              onPress: () => openLog(navigator, store, failedBuild.buildId),
            },
          ]),
      ...(removable
        ? [
            {
              title: "Remove",
              symbol: "trash" as const,
              destructive: true,
              disabled: blocked,
              onPress: () =>
                confirmDestructive({
                  title: `Remove ${nameOf(repository)}?`,
                  message:
                    "New sandboxes will no longer be set up for this repository.",
                  action: "Remove",
                  onConfirm: () =>
                    void store.changeRepository("remove", repository),
                }),
            },
          ]
        : []),
    ];
  };

  return (
    <Group
      title="Repositories"
      footer={
        failure !== null ? (
          <Refusal>{setupErrorText[failure]}</Refusal>
        ) : (
          canEdit && reason
        )
      }
    >
      {rows.map(([key, row]) => {
        const items = menuOf(row);
        return (
          <Row
            key={key}
            label={nameOf(row.repository)}
            detail={
              <Standing
                tone={TONES[row.state]}
                state={row.state}
                about={null}
              />
            }
            busy={
              pending?.key === key ||
              (row.failedBuild !== undefined &&
                row.failedBuild.buildId === fix.pendingBuildId)
            }
          >
            {items.length > 0 && (
              <More
                label={`Actions for ${nameOf(row.repository)}`}
                items={items}
              />
            )}
          </Row>
        );
      })}
      {canEdit && (
        <Row
          label="Add repository"
          symbol="plus"
          chevron={false}
          busy={pending !== null && !rows.some(([key]) => key === pending.key)}
          disabled={blocked}
          onPress={() => {
            store.forgetRepositoryFailure();
            present({
              title: "Add repository",
              body: <RepositoryPicker store={store} />,
              detents: [0.6, 1],
            });
          }}
        />
      )}
    </Group>
  );
}

interface Pages {
  readonly repositories: ReadonlyMap<string, SandboxSetupRepository>;
  /** False while this person has no GitHub account linked. */
  readonly linked: boolean;
  readonly next: GithubRepositoryCursor | null;
}

/** Fewer than this on screen leaves nothing to scroll for the next page. */
const ENOUGH = 20;

/** The repositories this person's GitHub account reaches, read as they scroll. */
function useGithubRepositories({ account, environmentId }: SetupStore) {
  const [pages, setPages] = useState<Pages | null>(null);
  const [state, setState] = useState<"reading" | "failed" | "idle">("reading");
  const reading = useRef<AbortController | null>(null);

  const read = (after: Pages | null) => {
    if (reading.current !== null) return;
    const abort = new AbortController();
    reading.current = abort;
    setState("reading");
    void readGithubRepositoryPage(
      account.cloud,
      environmentId,
      after?.next ?? null,
      abort.signal,
    ).then(
      ({ linked, repositories, next }) => {
        if (abort.signal.aborted) return;
        reading.current = null;
        // One created between two reads can move another onto both pages.
        const all = new Map(after?.repositories);
        for (const repository of repositories)
          all.set(sandboxSetupRepositoryKey(repository), repository);
        setPages({ repositories: all, linked, next });
        setState("idle");
      },
      () => {
        if (abort.signal.aborted) return;
        reading.current = null;
        setState("failed");
      },
    );
  };
  const first = useRef(() => read(null));
  useEffect(() => {
    first.current();
    return () => {
      reading.current?.abort();
      reading.current = null;
    };
  }, []);

  return {
    pages,
    state,
    more: () => {
      if (state === "idle" && pages !== null && pages.next !== null)
        read(pages);
    },
    retry: () => read(pages),
  };
}

function RepositoryPicker({ store }: { store: SetupStore }) {
  const { colors } = useAppearance();
  const { card } = useGrouped();
  const list = useListProps();
  const { back, open } = useSettings();
  const { platforms } = useSetup(store);
  const { pending, failure } = useHeld(store.repositories);
  const [search, setSearch] = useState("");
  usePageSearch("Search repositories", setSearch);
  const { pages, state, more, retry } = useGithubRepositories(store);
  const shown = useRef(true);
  useEffect(() => {
    shown.current = true;
    return () => {
      shown.current = false;
    };
  }, []);

  const approved = platforms.flatMap(({ settings }) =>
    settings.approved === null
      ? []
      : [
          new Set(
            settings.approved.repositories.map(sandboxSetupRepositoryKey),
          ),
        ],
  );
  const wanted = search.trim().toLowerCase();
  const rows = [...(pages?.repositories ?? [])].filter(([key]) =>
    key.includes(wanted),
  );
  // A search can leave too few rows to scroll, with matches on later pages.
  const short = rows.length < ENOUGH;
  const fill = useRef(more);
  useEffect(() => {
    fill.current = more;
  });
  useEffect(() => {
    if (short && state === "idle") fill.current();
  }, [short, state, pages]);

  const reproposes = platforms.some(
    ({ settings }) => settings.approved !== null && settings.waiting.length > 0,
  );
  const add = async (repository: SandboxSetupRepository) => {
    void selectionAsync();
    if ((await store.changeRepository("add", repository)) && shown.current)
      back();
  };
  return (
    <FlatList
      {...list}
      data={rows}
      extraData={[pending, approved]}
      keyExtractor={([key]) => key}
      onEndReached={more}
      onEndReachedThreshold={0.5}
      ListHeaderComponent={
        failure !== null || reproposes ? (
          <View style={styles.above}>
            {failure !== null && <Refusal>{setupErrorText[failure]}</Refusal>}
            {reproposes && (
              <Note>Waiting proposals will need proposing again.</Note>
            )}
          </View>
        ) : undefined
      }
      renderItem={({ item: [key, repository], index }) => {
        const included = approved.every((keys) => keys.has(key));
        const adding = pending?.key === key;
        const disabled = included || pending !== null;
        return (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={nameOf(repository)}
            accessibilityState={{ checked: included, busy: adding, disabled }}
            disabled={disabled}
            onPress={() => void add(repository)}
            style={({ pressed }) => [
              styles.row,
              { backgroundColor: pressed ? colors.selected : card },
              index === 0 && styles.first,
              index === rows.length - 1 && styles.last,
            ]}
          >
            <Text
              style={[
                styles.name,
                {
                  color: colors.text,
                  opacity: disabled && !adding ? 0.45 : 1,
                },
              ]}
            >
              {nameOf(repository)}
            </Text>
            {adding ? (
              <ActivityIndicator color={colors.muted} />
            ) : (
              included && (
                <Symbol name="checkmark" size={16} color={colors.muted} />
              )
            )}
            {index < rows.length - 1 && (
              <View style={[styles.line, { backgroundColor: colors.border }]} />
            )}
          </Pressable>
        );
      }}
      ListFooterComponent={
        <View style={styles.below}>
          {state === "failed" ? (
            <Group>
              <Row
                label="Couldn't load repositories."
                detail="Try again"
                symbol="arrow.clockwise"
                chevron={false}
                onPress={retry}
              />
            </Group>
          ) : state === "reading" || (pages !== null && pages.next !== null) ? (
            <ActivityIndicator color={colors.muted} />
          ) : (
            rows.length === 0 && (
              <Note>
                {pages?.linked === false
                  ? "Link your GitHub account to see repositories."
                  : wanted !== ""
                    ? "No matches"
                    : "No repositories available. Check your access."}
              </Note>
            )
          )}
          <Group>
            <Row
              label="Manage GitHub access"
              onPress={() => {
                back();
                open("mcp-servers", null);
              }}
            />
          </Group>
        </View>
      }
    />
  );
}

const styles = StyleSheet.create({
  above: { gap: 8, paddingBottom: 16 },
  below: { gap: 26, paddingTop: 20 },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    minHeight: 48,
    paddingHorizontal: 16,
    paddingVertical: 12,
    overflow: "hidden",
    borderCurve: "continuous",
  },
  first: { borderTopLeftRadius: 22, borderTopRightRadius: 22 },
  last: { borderBottomLeftRadius: 22, borderBottomRightRadius: 22 },
  name: { flex: 1, fontSize: 17, lineHeight: 22 },
  line: {
    position: "absolute",
    bottom: 0,
    right: 0,
    left: 16,
    height: StyleSheet.hairlineWidth,
  },
});
