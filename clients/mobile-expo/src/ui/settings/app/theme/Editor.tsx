import { useEffect, useState } from "react";
import {
  themeTokens,
  type ThemeDefinition,
} from "@/lib/themes/theme-definition";
import { useThemeLibraryStore } from "@/stores/settings/theme-library-store";
import { Field, Group, Note, Page, Segments } from "../../controls";
import { useBarButtons, useSettings, type SettingsFrame } from "../../frame";
import { ColorRow } from "../fields";
import {
  draftColor,
  themesToSave,
  withAppearance,
  withColor,
  type Variants,
} from "./draft";
import { contrastRatio, drawnTokens } from "./palette";

const appearances = ["light", "dark"] as const;
const scopes = ["basic", "all"] as const;
const tokens = themeTokens.filter(({ key }) => drawnTokens.has(key));
const groups = [...new Set(tokens.map(({ group }) => group))];
const basic = tokens.filter(
  ({ key }) => key === "background" || key === "primary",
);

/** Opens `theme` for editing. The whole app shows it until the page closes. */
export function editTheme(push: SettingsFrame["push"], theme: ThemeDefinition) {
  useThemeLibraryStore.getState().setDraft(theme);
  push({ title: "Theme editor", body: <ThemeEditor /> });
}

function contrastNote(draft: ThemeDefinition): string {
  const background = draftColor(draft, "background");
  const text = draftColor(draft, "foreground");
  if (!background.endsWith("ff") || !text.endsWith("ff"))
    return "These colors use transparency. Main text contrast depends on the underlying surface.";
  const contrast = contrastRatio(background, text);
  return contrast >= 4.5
    ? `Main text contrast ${contrast.toFixed(2)}:1. Meets the 4.5:1 target for normal text.`
    : `Main text contrast ${contrast.toFixed(2)}:1. Increase text or background contrast for easier reading.`;
}

function ThemeEditor() {
  const { back } = useSettings();
  const draft = useThemeLibraryStore((state) => state.draft);
  const setDraft = useThemeLibraryStore((state) => state.setDraft);
  const error = useThemeLibraryStore((state) => state.error);
  const [variants, setVariants] = useState<Variants>({});
  const [scope, setScope] = useState<(typeof scopes)[number]>("basic");
  const [copied, setCopied] = useState(false);
  const [saving, setSaving] = useState(false);
  // Leaving without saving puts the chosen theme back.
  useEffect(() => () => useThemeLibraryStore.getState().cancelDraft(), []);

  useBarButtons("right", [
    {
      label: "Save theme",
      symbol: null,
      disabled: saving || draft === null || draft.name.trim() === "",
      menu: null,
      onPress: () => {
        if (draft === null) return;
        setSaving(true);
        void useThemeLibraryStore
          .getState()
          .saveThemes(themesToSave(draft, variants))
          .then((saved) => (saved ? back() : setSaving(false)));
      },
    },
  ]);
  if (draft === null) return <Page>{null}</Page>;

  const all = scope === "all";
  const colorRow = ({ key, label }: (typeof tokens)[number]) => (
    <ColorRow
      key={`${draft.appearance}/${key}`}
      label={label}
      name={label}
      value={draftColor(draft, key).slice(0, 7)}
      onChange={(color) => setDraft(withColor(draft, key, color, all))}
    />
  );
  return (
    <Page>
      <Note>
        Changes preview immediately. Save theme keeps and selects your changes;
        going back restores your previous theme.
      </Note>
      {error !== null && <Note>{error}</Note>}
      <Group title="Theme name">
        <Field
          label="Theme name"
          placeholder="e.g. Aurora"
          value={draft.name}
          onChange={(name) => setDraft({ ...draft, name: name.slice(0, 100) })}
        />
      </Group>
      <Segments
        label="Theme appearance"
        options={appearances}
        value={draft.appearance}
        display={(value) => (value === "light" ? "Light" : "Dark")}
        onChange={(appearance) => {
          const next = withAppearance(
            draft,
            appearance,
            variants,
            useThemeLibraryStore.getState().themes,
            () => crypto.randomUUID(),
          );
          setVariants(next.variants);
          if (next.copied) setCopied(true);
          setDraft(next.draft);
        }}
      />
      {copied && (
        <Note>
          You’re editing a copy with light and dark versions. The imported theme
          is unchanged.
        </Note>
      )}
      <Segments
        label="Color editing mode"
        options={scopes}
        value={scope}
        display={(value) => (value === "basic" ? "Basic colors" : "All colors")}
        onChange={setScope}
      />
      {all ? (
        groups.map((group) => (
          <Group key={group} title={group}>
            {tokens.filter((token) => token.group === group).map(colorRow)}
          </Group>
        ))
      ) : (
        <Group footer="Changing either basic color regenerates the other theme colors and replaces individual color edits. Use All colors to edit one color at a time.">
          {basic.map(colorRow)}
        </Group>
      )}
      <Note>{contrastNote(draft)}</Note>
    </Page>
  );
}
