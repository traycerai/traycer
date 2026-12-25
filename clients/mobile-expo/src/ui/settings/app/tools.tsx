import { useEffect, useState } from "react";
import {
  ActivityIndicator,
  FlatList,
  Pressable,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { useShallow } from "zustand/react/shallow";
import { SETTINGS_ROW_CHANGED } from "@/components/settings/appearance/appearance-changes";
import { APPEARANCE } from "@/components/settings/panels/appearance-settings.definitions";
import {
  fetchCuratedWallpaperManifest,
  type CuratedWallpaper,
} from "@/lib/appearance/curated-wallpapers";
import {
  OFFICE_VIEW_CHOICES,
  OFFICE_VIEW_LABELS,
} from "@/lib/comm-graph/office/office-view-vocabulary";
import {
  GIT_DIFF_INDICATOR_STYLE_LABELS,
  type DiffViewerPreferencesPatch,
} from "@/lib/diff/diff-viewer-preferences";
import {
  useSettingsStore,
  type StartPageWallpaperStyle,
  type TerminalCursorStyle,
} from "@/stores/settings/settings-store";
import { useAppearance } from "../../appearance";
import { toast } from "../../parts";
import {
  Choice,
  Group,
  Note,
  Page,
  Pending,
  Row,
  Symbol,
  Toggle,
  useListProps,
  useReading,
  type Reading,
} from "../controls";
import { useSettings } from "../frame";
import { NumberRow, Revert, SliderRow } from "./fields";
import {
  applyCurated,
  chooseWallpaper,
  removeWallpaper,
  useWallpaper,
} from "./wallpaper";
import { WallpaperPicture } from "./WallpaperPicture";

const rows = APPEARANCE.definitions;

const styles: readonly StartPageWallpaperStyle[] = ["photo", "dither", "grain"];
const styleLabels: Readonly<Record<StartPageWallpaperStyle, string>> = {
  photo: "Photo",
  dither: "Dot pattern",
  grain: "Film grain",
};

/** Wallpapers shown on the page itself; the rest are behind "View N more". */
const COMPACT_SLOTS = 6;

function useCatalog(): Reading<readonly CuratedWallpaper[]> {
  return useReading("wallpapers", () =>
    fetchCuratedWallpaperManifest(new AbortController().signal),
  );
}

function failed(error: unknown, fallback: string) {
  toast({
    message: error instanceof Error ? error.message : fallback,
    tone: "error",
  });
}

export function StartPageSection() {
  const { push } = useSettings();
  const { wallpaper, uri } = useWallpaper();
  const settings = useSettingsStore(
    useShallow((state) => ({
      set: state.setStartPageWallpaper,
      showGreeting: state.showGreeting,
      setShowGreeting: state.setShowGreeting,
      greetingChanged: SETTINGS_ROW_CHANGED.showGreeting(state),
      showTasks: state.showRecentHistory,
      setShowTasks: state.setShowRecentHistory,
      tasksChanged: SETTINGS_ROW_CHANGED.showRecentTasks(state),
    })),
  );
  const [choosing, setChoosing] = useState(false);
  const catalog = useCatalog();
  const curated = catalog.data;
  const capped = curated !== null && curated.length > COMPACT_SLOTS;
  const shown = capped ? curated.slice(0, COMPACT_SLOTS - 1) : curated;
  const hidden = capped ? curated.length - (COMPACT_SLOTS - 1) : 0;
  const choose = () => {
    setChoosing(true);
    void chooseWallpaper()
      .catch((error: unknown) =>
        failed(error, "That image could not be used as a wallpaper."),
      )
      .finally(() => setChoosing(false));
  };
  return (
    <Page refresh={catalog.refresh}>
      <Group>
        <Row
          label={rows.wallpaper.label}
          anchor={rows.wallpaper.anchor}
          detail={
            wallpaper === null ? "None" : (wallpaper.name ?? "Custom image")
          }
        >
          {uri !== null && (
            <View style={sheet.thumb}>
              <WallpaperPicture
                wallpaper={wallpaper}
                uri={uri}
                surface="preview"
              />
            </View>
          )}
        </Row>
        <Row
          label="Choose image…"
          symbol="photo.on.rectangle"
          chevron={false}
          busy={choosing}
          onPress={choose}
        />
        {wallpaper !== null && (
          <Row
            label="Remove"
            symbol="trash"
            destructive
            onPress={removeWallpaper}
          />
        )}
      </Group>
      <Group
        title={rows.curatedWallpapers.label}
        footer={rows.curatedWallpapers.description}
        anchor={rows.curatedWallpapers.anchor}
      >
        {shown === null ? (
          <Pending label="wallpapers" reading={catalog} />
        ) : shown.length === 0 ? (
          <Row label="No wallpapers available." />
        ) : (
          <View style={sheet.grid}>
            {shown.map((entry) => (
              <CuratedTile key={entry.id} entry={entry} />
            ))}
          </View>
        )}
        {hidden > 0 && curated !== null && (
          <Row
            label={`View ${hidden} more`}
            onPress={() =>
              push({
                title: "Curated wallpapers",
                body: <CatalogPage catalog={curated} />,
              })
            }
          />
        )}
      </Group>
      {wallpaper !== null && (
        <Group>
          <Choice
            label={rows.wallpaperEffect.label}
            detail={rows.wallpaperEffect.description ?? undefined}
            options={styles}
            value={wallpaper.style}
            display={(option) => styleLabels[option]}
            onChange={(style) => settings.set({ ...wallpaper, style })}
          />
          <SliderRow
            label={rows.effectStrength.label}
            detail={rows.effectStrength.description}
            anchor={null}
            value={Math.round(wallpaper.intensity * 100)}
            min={0}
            max={100}
            ends={["Subtle", "Strong"]}
            onChange={(next) =>
              settings.set({ ...wallpaper, intensity: next / 100 })
            }
            onRevert={null}
          />
          {wallpaper.style === "dither" && (
            <Toggle
              label={rows.tintWallpaper.label}
              value={wallpaper.tintWithAccent}
              onChange={(tintWithAccent) =>
                settings.set({ ...wallpaper, tintWithAccent })
              }
            />
          )}
        </Group>
      )}
      <Group>
        <Toggle
          label={rows.showGreeting.label}
          anchor={rows.showGreeting.anchor}
          value={settings.showGreeting}
          onChange={settings.setShowGreeting}
          accessory={
            <Revert
              label={rows.showGreeting.label}
              onPress={
                settings.greetingChanged
                  ? () =>
                      settings.setShowGreeting(
                        useSettingsStore.getInitialState().showGreeting,
                      )
                  : null
              }
            />
          }
        />
        <Toggle
          label={rows.showRecentTasks.label}
          anchor={rows.showRecentTasks.anchor}
          value={settings.showTasks}
          onChange={settings.setShowTasks}
          accessory={
            <Revert
              label={rows.showRecentTasks.label}
              onPress={
                settings.tasksChanged
                  ? () =>
                      settings.setShowTasks(
                        useSettingsStore.getInitialState().showRecentHistory,
                      )
                  : null
              }
            />
          }
        />
      </Group>
    </Page>
  );
}

function CatalogPage({ catalog }: { catalog: readonly CuratedWallpaper[] }) {
  return (
    <FlatList
      {...useListProps()}
      data={catalog}
      numColumns={2}
      columnWrapperStyle={{ gap: 12, marginBottom: 14 }}
      keyExtractor={(entry) => entry.id}
      renderItem={({ item }) => <CuratedTile entry={item} />}
      ListHeaderComponent={
        <View style={{ paddingBottom: 14 }}>
          <Note>{rows.curatedWallpapers.description}</Note>
        </View>
      }
    />
  );
}

function CuratedTile({ entry }: { entry: CuratedWallpaper }) {
  const { colors } = useAppearance();
  const { wallpaper, pending } = useWallpaper();
  const applied = wallpaper?.curatedId === entry.id;
  const busy = pending === entry.id;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={entry.title}
      accessibilityState={{ selected: applied, busy }}
      disabled={busy}
      onPress={() => {
        if (applied) return;
        applyCurated(entry).catch((error: unknown) =>
          failed(error, "The wallpaper could not be downloaded."),
        );
      }}
      style={({ pressed }) => [sheet.tile, pressed && { opacity: 0.7 }]}
    >
      <View
        style={[
          sheet.picture,
          {
            backgroundColor: colors.fill,
            borderColor: applied ? colors.accent : colors.border,
            borderWidth: applied ? 2 : StyleSheet.hairlineWidth,
          },
        ]}
      >
        <WallpaperPicture
          wallpaper={wallpaper}
          uri={entry.thumbUrl}
          surface="preview"
        />
        {applied && (
          <View style={sheet.check}>
            <Symbol
              name="checkmark.circle.fill"
              size={20}
              color={colors.accent}
            />
          </View>
        )}
        {busy && (
          <View style={sheet.busy}>
            <ActivityIndicator color="#ffffff" />
          </View>
        )}
      </View>
      <Text numberOfLines={1} style={{ color: colors.muted, fontSize: 13 }}>
        {entry.title}
      </Text>
    </Pressable>
  );
}

const cursors: readonly TerminalCursorStyle[] = ["bar", "block", "underline"];
const cursorLabels: Readonly<Record<TerminalCursorStyle, string>> = {
  bar: "Bar",
  block: "Block",
  underline: "Underline",
};

export function TerminalSection() {
  const state = useSettingsStore(
    useShallow((held) => ({
      codeFontSize: held.codeFontSize,
      fontSize: held.terminalFontSize,
      setFontSize: held.setTerminalFontSize,
      cursor: held.terminalCursorStyle,
      setCursor: held.setTerminalCursorStyle,
      cursorChanged: SETTINGS_ROW_CHANGED.terminalCursor(held),
      blink: held.terminalCursorBlink,
      setBlink: held.setTerminalCursorBlink,
      blinkChanged: SETTINGS_ROW_CHANGED.blinkCursor(held),
    })),
  );
  const shipped = useSettingsStore.getInitialState();
  return (
    <Page>
      <TerminalPreview
        fontSize={state.fontSize ?? state.codeFontSize}
        cursor={state.cursor}
        blink={state.blink}
      />
      <Group>
        <NumberRow
          label={rows.terminalFont.label}
          detail="Follows the code font size until you set it."
          anchor={rows.terminalFont.anchor ?? null}
          value={state.fontSize ?? state.codeFontSize}
          unit="px"
          min={10}
          max={24}
          onChange={state.setFontSize}
          onRevert={
            state.fontSize === null ? null : () => state.setFontSize(null)
          }
        />
        <Choice
          label={rows.terminalCursor.label}
          detail={rows.terminalCursor.description ?? undefined}
          anchor={rows.terminalCursor.anchor}
          options={cursors}
          value={state.cursor}
          display={(option) => cursorLabels[option]}
          onChange={state.setCursor}
          accessory={
            <Revert
              label={rows.terminalCursor.label}
              onPress={
                state.cursorChanged
                  ? () => state.setCursor(shipped.terminalCursorStyle)
                  : null
              }
            />
          }
        />
        <Toggle
          label={rows.blinkCursor.label}
          detail={rows.blinkCursor.description ?? undefined}
          anchor={rows.blinkCursor.anchor}
          value={state.blink}
          onChange={state.setBlink}
          accessory={
            <Revert
              label={rows.blinkCursor.label}
              onPress={
                state.blinkChanged
                  ? () => state.setBlink(shipped.terminalCursorBlink)
                  : null
              }
            />
          }
        />
      </Group>
    </Page>
  );
}

function TerminalPreview({
  fontSize,
  cursor,
  blink,
}: {
  fontSize: number;
  cursor: TerminalCursorStyle;
  blink: boolean;
}) {
  const { colors } = useAppearance();
  const [lit, setLit] = useState(true);
  useEffect(() => {
    if (!blink) return;
    const timer = setInterval(() => setLit((held) => !held), 530);
    return () => {
      clearInterval(timer);
      setLit(true);
    };
  }, [blink]);
  const text = {
    color: colors.text,
    fontSize,
    lineHeight: Math.round(fontSize * 1.4),
    fontFamily: "Menlo",
  } as const;
  const cell = { width: fontSize * 0.6, height: fontSize * 1.2 };
  const shape = {
    block: cell,
    bar: { ...cell, width: 2 },
    underline: { width: cell.width, height: 2, marginTop: cell.height - 2 },
  }[cursor];
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={[
        sheet.terminal,
        { backgroundColor: colors.background, borderColor: colors.border },
      ]}
    >
      <Text style={text}>
        <Text style={{ color: colors.success }}>$</Text> git status
      </Text>
      <Text style={text}>On branch main</Text>
      <Text style={[text, { color: colors.success }]}>
        {"  modified: src/index.css"}
      </Text>
      <Text style={[text, { color: colors.error }]}>
        {"  deleted:  legacy/old.ts"}
      </Text>
      <View style={{ flexDirection: "row", alignItems: "center" }}>
        <Text style={text}>
          <Text style={{ color: colors.success }}>$</Text>{" "}
        </Text>
        <View style={cell}>
          <View
            style={[
              shape,
              { backgroundColor: colors.text, opacity: lit ? 1 : 0 },
            ]}
          />
        </View>
      </View>
    </View>
  );
}

const marks = ["bars", "classic", "none"] as const;

export function DiffViewerSection() {
  const { preferences, patch } = useSettingsStore(
    useShallow((state) => ({
      preferences: state.diffViewerPreferences,
      patch: state.patchDiffViewerPreferences,
    })),
  );
  const held = { diffViewerPreferences: preferences };
  const shipped = useSettingsStore.getInitialState().diffViewerPreferences;
  const revert = (
    label: string,
    changed: boolean,
    next: DiffViewerPreferencesPatch,
  ) => <Revert label={label} onPress={changed ? () => patch(next) : null} />;
  return (
    <Page>
      <Group>
        <Toggle
          label={rows.diffLineNumbers.label}
          detail={rows.diffLineNumbers.description ?? undefined}
          anchor={rows.diffLineNumbers.anchor}
          value={preferences.lineNumbers}
          onChange={(lineNumbers) => patch({ lineNumbers })}
          accessory={revert(
            rows.diffLineNumbers.label,
            SETTINGS_ROW_CHANGED.diffLineNumbers(held),
            { lineNumbers: shipped.lineNumbers },
          )}
        />
        <Toggle
          label={rows.diffBackgrounds.label}
          detail={rows.diffBackgrounds.description ?? undefined}
          anchor={rows.diffBackgrounds.anchor}
          value={preferences.backgrounds}
          onChange={(backgrounds) => patch({ backgrounds })}
          accessory={revert(
            rows.diffBackgrounds.label,
            SETTINGS_ROW_CHANGED.diffBackgrounds(held),
            { backgrounds: shipped.backgrounds },
          )}
        />
        <Choice
          label={rows.diffGutterMarks.label}
          detail={rows.diffGutterMarks.description ?? undefined}
          anchor={rows.diffGutterMarks.anchor}
          options={marks}
          value={preferences.indicatorStyle}
          display={(option) => GIT_DIFF_INDICATOR_STYLE_LABELS[option]}
          onChange={(indicatorStyle) => patch({ indicatorStyle })}
          accessory={revert(
            rows.diffGutterMarks.label,
            SETTINGS_ROW_CHANGED.diffGutterMarks(held),
            { indicatorStyle: shipped.indicatorStyle },
          )}
        />
        <Toggle
          label={rows.diffWordWrap.label}
          detail={rows.diffWordWrap.description ?? undefined}
          anchor={rows.diffWordWrap.anchor}
          value={preferences.wordWrap}
          onChange={(wordWrap) => patch({ wordWrap })}
          accessory={revert(
            rows.diffWordWrap.label,
            SETTINGS_ROW_CHANGED.diffWordWrap(held),
            { wordWrap: shipped.wordWrap },
          )}
        />
        <Toggle
          label={rows.diffIgnoreWhitespace.label}
          detail={rows.diffIgnoreWhitespace.description ?? undefined}
          anchor={rows.diffIgnoreWhitespace.anchor}
          value={preferences.ignoreWhitespace}
          onChange={(ignoreWhitespace) => patch({ ignoreWhitespace })}
          accessory={revert(
            rows.diffIgnoreWhitespace.label,
            SETTINGS_ROW_CHANGED.diffIgnoreWhitespace(held),
            { ignoreWhitespace: shipped.ignoreWhitespace },
          )}
        />
      </Group>
    </Page>
  );
}

export function WorkerOfficeSection() {
  const { view, setView, changed } = useSettingsStore(
    useShallow((state) => ({
      view: state.agentOfficeDefaultView,
      setView: state.setAgentOfficeDefaultView,
      changed: SETTINGS_ROW_CHANGED.agentOfficeDefaultView(state),
    })),
  );
  const row = rows.agentOfficeDefaultView;
  return (
    <Page>
      <Group footer={row.description}>
        <Choice
          label={row.label}
          anchor={row.anchor}
          options={OFFICE_VIEW_CHOICES}
          value={view}
          display={(option) => OFFICE_VIEW_LABELS[option]}
          onChange={setView}
          accessory={
            <Revert
              label={row.label}
              onPress={
                changed
                  ? () =>
                      setView(
                        useSettingsStore.getInitialState()
                          .agentOfficeDefaultView,
                      )
                  : null
              }
            />
          }
        />
      </Group>
    </Page>
  );
}

const sheet = StyleSheet.create({
  thumb: {
    width: 56,
    height: 36,
    borderRadius: 8,
    borderCurve: "continuous",
    overflow: "hidden",
  },
  grid: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 12,
    padding: 14,
  },
  tile: { flexGrow: 1, flexBasis: "45%", maxWidth: "48%", gap: 5 },
  picture: {
    aspectRatio: 1.6,
    borderRadius: 12,
    borderCurve: "continuous",
    overflow: "hidden",
  },
  check: { position: "absolute", top: 6, right: 6 },
  busy: {
    ...StyleSheet.absoluteFill,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "#00000066",
  },
  terminal: {
    borderRadius: 14,
    borderCurve: "continuous",
    borderWidth: StyleSheet.hairlineWidth,
    padding: 14,
    overflow: "hidden",
  },
});
