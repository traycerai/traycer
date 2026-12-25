import { useState } from "react";
import { Alert, SectionList, View } from "react-native";
import type { ThemeDefinition } from "@/lib/themes/theme-definition";
import { useThemeLibraryStore } from "@/stores/settings/theme-library-store";
import { shareText } from "../../../../native/files";
import { useAppearance } from "../../../appearance";
import type { MenuItem } from "../../../shell/bar";
import { MenuButton } from "../../../shell/menu";
import {
  Card,
  Heading,
  Note,
  Row,
  Symbol,
  confirmDestructive,
  useListProps,
} from "../../controls";
import { usePageSearch, useSettings } from "../../frame";
import { editTheme } from "./Editor";
import { Swatch } from "./Swatch";

function exportThemes(themes: readonly ThemeDefinition[]) {
  const [first] = themes;
  if (first === undefined) return;
  const name = themes.length === 1 ? first.name : "traycer-themes";
  void shareText({
    name: `${name.replace(/[^a-zA-Z0-9_-]/g, "-")}.json`,
    text: JSON.stringify(themes.length === 1 ? first : themes, null, 2),
  }).catch(() => Alert.alert("Couldn’t export the theme", "Try again."));
}

/** The person's own themes, by the pack they came in. */
export function ThemeManager() {
  const { push } = useSettings();
  const list = useListProps();
  const themes = useThemeLibraryStore((state) => state.themes);
  const selected = useThemeLibraryStore((state) => state.selected);
  const selectTheme = useThemeLibraryStore((state) => state.selectTheme);
  const deleteTheme = useThemeLibraryStore((state) => state.deleteTheme);
  const error = useThemeLibraryStore((state) => state.error);
  const [query, setQuery] = useState("");
  usePageSearch("Filter saved themes", setQuery);

  const wanted = query.trim().toLowerCase();
  const packs = new Map<string, ThemeDefinition[]>();
  for (const theme of themes) {
    const id = theme.collection?.id ?? "custom";
    const pack = packs.get(id);
    if (pack === undefined) packs.set(id, [theme]);
    else pack.push(theme);
  }
  const sections = [...packs.values()].flatMap((pack) => {
    const data = pack.filter((theme) =>
      `${theme.name} ${theme.collection?.name ?? ""}`
        .toLowerCase()
        .includes(wanted),
    );
    return data.length === 0
      ? []
      : [{ pack, name: pack[0]?.collection?.name ?? null, data }];
  });

  const actions = (theme: ThemeDefinition): readonly MenuItem[] => [
    {
      title: "Edit theme",
      symbol: "pencil",
      onPress: () => editTheme(push, theme),
    },
    {
      title: "Duplicate theme",
      symbol: "plus.square.on.square",
      onPress: () =>
        editTheme(push, {
          ...theme,
          id: crypto.randomUUID(),
          name: `${theme.name} copy`,
          collection: undefined,
        }),
    },
    {
      title: "Export theme",
      symbol: "square.and.arrow.up",
      onPress: () => exportThemes([theme]),
    },
    {
      title: "Delete theme",
      symbol: "trash",
      destructive: true,
      onPress: () =>
        confirmDestructive({
          title: `Delete ${theme.name}?`,
          message:
            "If selected, its light or dark mode switches back to a built-in theme.",
          action: "Delete theme",
          onConfirm: () => void deleteTheme(theme.id),
        }),
    },
  ];
  return (
    <SectionList
      {...list}
      sections={sections}
      keyExtractor={({ id }) => id}
      extraData={selected}
      stickySectionHeadersEnabled={false}
      ListHeaderComponent={error === null ? undefined : <Note>{error}</Note>}
      ListEmptyComponent={
        <Note>
          {themes.length > 0
            ? "No matching themes."
            : "Create or import a theme to add it here."}
        </Note>
      }
      renderSectionHeader={({ section: { name } }) => (
        <Heading>{name ?? "Custom themes"}</Heading>
      )}
      renderSectionFooter={({ section: { name, pack } }) =>
        name === null ? null : (
          <View style={{ paddingTop: 12 }}>
            <Card first last>
              <Row
                label={`Export ${name}`}
                symbol="square.and.arrow.up"
                chevron={false}
                onPress={() => exportThemes(pack)}
              />
            </Card>
          </View>
        )
      }
      renderItem={({ item, index, section }) => (
        <Card first={index === 0} last={index === section.data.length - 1}>
          <Row
            label={item.name}
            detail={[
              item.appearance === "light" ? "Light" : "Dark",
              ...(selected[item.appearance] === item.id ? ["Selected"] : []),
            ].join(" · ")}
            chevron={false}
            onPress={() => void selectTheme(item.appearance, item.id)}
          >
            <Swatch
              base={item.base}
              appearance={item.appearance}
              custom={item.colors}
            />
            <Actions name={item.name} items={actions(item)} />
          </Row>
        </Card>
      )}
    />
  );
}

function Actions({
  name,
  items,
}: {
  name: string;
  items: readonly MenuItem[];
}) {
  const { colors } = useAppearance();
  return (
    <MenuButton items={items}>
      <View
        accessible
        accessibilityRole="button"
        accessibilityLabel={`Manage ${name}`}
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
  );
}
