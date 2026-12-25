import { selectionAsync } from "expo-haptics";
import { useState } from "react";
import { SectionList } from "react-native";
import { THEME_PRESETS, type ThemePreset } from "@/lib/theme-presets";
import type { ThemeColors } from "@/lib/themes/theme-definition";
import { useThemeLibraryStore } from "@/stores/settings/theme-library-store";
import { Card, Heading, Note, Row, useListProps } from "../../controls";
import { usePageSearch } from "../../frame";
import { pickedTheme } from "./current";
import type { Appearance } from "./palette";
import { Swatch } from "./Swatch";

interface Option {
  readonly id: string;
  readonly name: string;
  readonly pack: string;
  readonly base: ThemePreset;
  readonly colors: ThemeColors | undefined;
}

// Neutral is this app's own default; Traycer Green is not offered in it.
const builtIn: readonly Option[] = THEME_PRESETS.filter(
  ({ id }) => id !== "traycer-green",
).map(({ id, label }) => ({
  id,
  name: label,
  pack: "",
  base: id,
  colors: undefined,
}));

/** Every theme a mode can have, the person's own first. */
export function ThemePicker({ appearance }: { appearance: Appearance }) {
  const list = useListProps();
  const themes = useThemeLibraryStore((state) => state.themes);
  const current = useThemeLibraryStore(
    (state) => pickedTheme(state, appearance).id,
  );
  const selectTheme = useThemeLibraryStore((state) => state.selectTheme);
  const error = useThemeLibraryStore((state) => state.error);
  const [query, setQuery] = useState("");
  usePageSearch("Search themes", setQuery);

  const wanted = query.trim().toLowerCase();
  const matching = (options: readonly Option[]) =>
    options.filter(({ name, pack }) =>
      `${name} ${pack}`.toLowerCase().includes(wanted),
    );
  const own = themes
    .filter((theme) => theme.appearance === appearance)
    .map((theme) => ({
      id: theme.id,
      name: theme.name,
      pack: theme.collection?.name ?? "",
      base: theme.base,
      colors: theme.colors,
    }));
  const sections = [
    { title: "Your themes", data: matching(own) },
    { title: "Built-in", data: matching(builtIn) },
  ].filter(({ data }) => data.length > 0);
  return (
    <SectionList
      {...list}
      sections={sections}
      keyExtractor={({ id }) => id}
      extraData={current}
      stickySectionHeadersEnabled={false}
      ListHeaderComponent={error === null ? undefined : <Note>{error}</Note>}
      ListEmptyComponent={<Note>No matching themes.</Note>}
      renderSectionHeader={({ section }) => <Heading>{section.title}</Heading>}
      renderItem={({ item, index, section }) => (
        <Card first={index === 0} last={index === section.data.length - 1}>
          <Row
            label={item.name}
            detail={item.pack || undefined}
            checked={item.id === current}
            chevron={false}
            onPress={() => {
              void selectionAsync();
              void selectTheme(appearance, item.id);
            }}
          >
            <Swatch
              base={item.base}
              appearance={appearance}
              custom={item.colors}
            />
          </Row>
        </Card>
      )}
    />
  );
}
