import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  FlatList,
  Image,
  Linking,
  View,
} from "react-native";
import { useDebouncedValue } from "@/hooks/ui/use-debounced-value";
import { queryClient } from "@/lib/query-client";
import { themeQueryKeys } from "@/lib/query-keys/theme-query-keys";
import {
  searchOpenVsxThemes,
  type OpenVsxExtension,
} from "@/lib/themes/open-vsx";
import { useThemeLibraryStore } from "@/stores/settings/theme-library-store";
import { useAppearance } from "../../../appearance";
import { MenuButton } from "../../../shell/menu";
import { toast } from "../../../shell/toast";
import {
  Card,
  Field,
  Group,
  Heading,
  MainButton,
  Note,
  Page,
  Row,
  Symbol,
  useListProps,
} from "../../controls";
import {
  useBarButtons,
  usePageSearch,
  useSettings,
  type SettingsFrame,
} from "../../frame";
import {
  install,
  pickThemeFiles,
  replacedBy,
  stageImport,
  type ImportSource,
  type StagedImport,
} from "./staging";
import { Swatch } from "./Swatch";

const sorts = [
  { value: "downloadCount", label: "Most downloaded" },
  { value: "rating", label: "Highest rated" },
  { value: "timestamp", label: "Recently updated" },
  { value: "relevance", label: "Most relevant" },
] as const;

const compact = new Intl.NumberFormat(undefined, {
  notation: "compact",
  maximumFractionDigits: 1,
});

const count = (themes: number) =>
  `${themes} ${themes === 1 ? "theme" : "themes"}`;

/** Reads one import at a time, then shows it for review. */
function useImport(present: SettingsFrame["present"]) {
  const [reading, setReading] = useState<ImportSource | null>(null);
  const current = useRef<AbortController | null>(null);
  useEffect(() => () => current.current?.abort(), []);
  const load = async (source: ImportSource) => {
    if (reading !== null) return;
    const controller = new AbortController();
    current.current = controller;
    setReading(source);
    try {
      const staged = await stageImport(source, controller.signal);
      if (controller.signal.aborted) return;
      present({
        title: `${count(staged.themes.length)} ready to import`,
        detents: [0.6, 1],
        body: <Review staged={staged} />,
      });
    } catch (error) {
      if (controller.signal.aborted) return;
      Alert.alert(
        "Couldn’t read the theme",
        error instanceof Error ? error.message : "Try again.",
      );
    } finally {
      setReading(null);
    }
  };
  return { reading, load };
}

/** Community themes, and the ways in for a theme the person already has. */
export function ThemeImport() {
  const { push, present } = useSettings();
  const list = useListProps();
  const { colors } = useAppearance();
  const themes = useThemeLibraryStore((state) => state.themes);
  const [query, setQuery] = useState("");
  const [sort, setSort] =
    useState<(typeof sorts)[number]["value"]>("downloadCount");
  const { reading, load } = useImport(present);
  usePageSearch("Search by theme name or publisher", setQuery);
  useBarButtons("right", [
    {
      label: "Sort themes",
      symbol: "arrow.up.arrow.down",
      disabled: false,
      onPress: () => undefined,
      menu: sorts.map(({ value, label }) => ({
        label,
        symbol: null,
        checked: value === sort,
        destructive: false,
        disabled: false,
        onPress: () => setSort(value),
      })),
    },
  ]);
  const wanted = useDebouncedValue(query.trim(), 300);
  const search = useQuery(
    {
      queryKey: themeQueryKeys.search(wanted, sort),
      queryFn: ({ signal }) => searchOpenVsxThemes(wanted, sort, signal),
      staleTime: 5 * 60 * 1000,
      retry: 1,
    },
    queryClient,
  );
  const found = search.data ?? [];
  return (
    <FlatList
      {...list}
      data={found}
      keyExtractor={({ id }) => id}
      extraData={[reading, themes]}
      ListHeaderComponent={
        <>
          <Group footer="Traycer and VS Code themes, including entire extension packs: .json, .jsonc or .vsix.">
            <Row
              label="Choose files"
              symbol="folder"
              chevron={false}
              busy={reading?.kind === "files"}
              disabled={reading !== null}
              onPress={() =>
                void pickThemeFiles().then((files) => {
                  if (files.length > 0) void load({ kind: "files", files });
                })
              }
            />
            <Row
              label="Paste theme JSON"
              symbol="doc.on.clipboard"
              onPress={() =>
                push({ title: "Paste theme JSON", body: <PasteTheme /> })
              }
            />
          </Group>
          <Heading>Color themes from Open VSX</Heading>
        </>
      }
      ListEmptyComponent={
        search.isPending ? (
          <ActivityIndicator
            style={{ padding: 24 }}
            accessibilityLabel="Loading community themes"
            color={colors.muted}
          />
        ) : search.isError ? (
          <Card first last>
            <Row
              label="Couldn’t load community themes."
              detail="Try again"
              symbol="arrow.clockwise"
              chevron={false}
              busy={search.isFetching}
              onPress={() => void search.refetch()}
            />
          </Card>
        ) : (
          <Note>No themes found. Try a different name or choose files.</Note>
        )
      }
      renderItem={({ item, index }) => (
        <Card first={index === 0} last={index === found.length - 1}>
          <Extension
            extension={item}
            installed={themes.some(
              (theme) => theme.collection?.id === `open-vsx:${item.id}`,
            )}
            busy={
              reading?.kind === "extension" && reading.extension.id === item.id
            }
            disabled={reading !== null}
            onPress={() => void load({ kind: "extension", extension: item })}
          />
        </Card>
      )}
    />
  );
}

function Extension({
  extension,
  installed,
  busy,
  disabled,
  onPress,
}: {
  extension: OpenVsxExtension;
  installed: boolean;
  busy: boolean;
  disabled: boolean;
  onPress: () => void;
}) {
  const { colors } = useAppearance();
  const page = `https://open-vsx.org/extension/${extension.id
    .split(".")
    .map(encodeURIComponent)
    .join("/")}`;
  return (
    <Row
      label={extension.name}
      detail={[
        ...(installed ? ["Installed"] : []),
        extension.publisher,
        `${compact.format(extension.downloadCount)} downloads`,
        extension.version,
      ].join(" · ")}
      busy={busy}
      disabled={disabled}
      chevron={false}
      onPress={onPress}
    >
      {extension.iconUrl !== null && (
        <Image
          accessible={false}
          source={{ uri: extension.iconUrl }}
          resizeMode="contain"
          style={{ width: 28, height: 28, borderRadius: 6 }}
        />
      )}
      <MenuButton
        items={[
          {
            title: installed ? "Review update" : "Preview themes",
            symbol: "arrow.down.circle",
            onPress,
          },
          {
            title: "View on Open VSX",
            symbol: "safari",
            onPress: () => void Linking.openURL(page).catch(() => undefined),
          },
        ]}
      >
        <View
          accessible
          accessibilityRole="button"
          accessibilityLabel={`More for ${extension.name}`}
          style={{
            width: 44,
            height: 32,
            marginRight: -12,
            alignItems: "center",
            justifyContent: "center",
          }}
        >
          <Symbol name="ellipsis.circle" size={20} color={colors.muted} />
        </View>
      </MenuButton>
    </Row>
  );
}

function PasteTheme() {
  const { present } = useSettings();
  const [text, setText] = useState("");
  const { reading, load } = useImport(present);
  return (
    <Page>
      <Group>
        <Field
          label="Theme JSON"
          placeholder="Paste exported Traycer theme JSON or a VS Code color theme…"
          multiline
          autoFocus
          value={text}
          onChange={setText}
        />
      </Group>
      <MainButton
        label="Preview import"
        busy={reading !== null}
        disabled={text.trim() === ""}
        onPress={() => void load({ kind: "json", text })}
      />
    </Page>
  );
}

function Review({ staged }: { staged: StagedImport }) {
  const { back } = useSettings();
  const list = useListProps();
  const saved = useThemeLibraryStore((state) => state.themes);
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const { themes } = staged;
  const replacing = replacedBy(staged, saved);
  const save = async (copy: boolean) => {
    setSaving(true);
    const failure = await install(staged, copy);
    setSaving(false);
    setProblem(failure);
    if (failure !== null) return;
    back();
    toast({
      message: `${count(themes.length)} added. Choose one under Light theme or Dark theme.`,
      tone: "success",
    });
  };
  return (
    <FlatList
      {...list}
      data={themes}
      keyExtractor={({ id }) => id}
      renderItem={({ item, index }) => (
        <Card first={index === 0} last={index === themes.length - 1}>
          <Row
            label={item.name}
            value={item.appearance === "light" ? "Light" : "Dark"}
          >
            <Swatch
              base={item.base}
              appearance={item.appearance}
              custom={item.colors}
            />
          </Row>
        </Card>
      )}
      ListFooterComponent={
        <View style={{ gap: 16, paddingTop: 20 }}>
          {problem !== null && <Note>{problem}</Note>}
          {replacing > 0 && (
            <Note>
              {`Updating replaces ${replacing} installed ${replacing === 1 ? "theme" : "themes"}, including your color edits. Import as copies to keep your existing themes and their edits.`}
            </Note>
          )}
          <MainButton
            label={replacing > 0 ? "Update themes" : "Add to library"}
            busy={saving}
            disabled={false}
            onPress={() => void save(false)}
          />
          {(replacing > 0 || staged.baseline !== "[]" || problem !== null) && (
            <Group>
              <Row
                label="Import as copies"
                symbol="plus.square.on.square"
                chevron={false}
                disabled={saving}
                onPress={() => void save(true)}
              />
            </Group>
          )}
        </View>
      }
    />
  );
}
