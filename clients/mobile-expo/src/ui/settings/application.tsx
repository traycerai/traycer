import { createContext, useContext } from "react";
import { Alert, Linking, Platform, View } from "react-native";
import {
  setStartPage,
  useStartPage,
  setColorMode,
  setPalette,
  useColorMode,
  usePalette,
} from "../appearance";
import {
  Group,
  Note,
  Picker,
  Read,
  Row,
  Toggle,
  rpc,
  useSave,
  type Remote,
} from "./controls";

export const SamplePreferences = createContext<{
  values: Record<string, string | boolean>;
  update: (key: string, value: string | boolean) => void;
} | null>(null);

export function Preference({
  label,
  options,
  detail,
  checked,
}: {
  label: string;
  options?: readonly string[];
  detail?: string;
  checked?: boolean;
}) {
  const sample = useContext(SamplePreferences);
  const prefs = useStartPage();
  if (label === "Show greeting" || label === "Show tasks on the start page") {
    const key = label === "Show greeting" ? "greeting" : "history";
    return (
      <Toggle
        label={label}
        value={prefs[key]}
        onChange={(next) => setStartPage(key, next)}
      />
    );
  }
  if (!sample) return <Row label={label} detail="Unavailable on this device" />;
  const stored = sample.values[label];
  if (!options)
    return (
      <Toggle
        label={label}
        detail={detail}
        value={typeof stored === "boolean" ? stored : (checked ?? false)}
        onChange={(next) => sample.update(label, next)}
      />
    );
  return (
    <View style={{ paddingHorizontal: 14, paddingBottom: 14, gap: 6 }}>
      <Row label={label} detail={detail} />
      <Picker
        label={label}
        options={options}
        value={typeof stored === "string" ? stored : options[0]}
        onChange={(next) => sample.update(label, next)}
      />
    </View>
  );
}

export function Archive({ remote }: { remote: Remote | null }) {
  const label = "Archive idle agents automatically";
  const { save, saving } = useSave();
  if (remote === null) return <Preference label={label} />;
  return (
    <Read
      label="auto-archive settings"
      load={() => rpc(remote, "chatAutoArchive.get", {})}
    >
      {({ policy, bounds }, refresh) => {
        const enabled = policy?.enabled ?? false;
        const includeUserCreated = policy?.includeUserCreated ?? false;
        const idleSeconds =
          policy?.idleSeconds ??
          Math.min(bounds.maxSeconds, Math.max(bounds.minSeconds, 3600));
        const durations = [
          ...new Set(
            [idleSeconds, 900, 1800, 3600, 14400, 86400, 604800].filter(
              (n) => n >= bounds.minSeconds && n <= bounds.maxSeconds,
            ),
          ),
        ]
          .sort((a, b) => a - b)
          .map(String);
        const update = (change: {
          enabled?: boolean;
          includeUserCreated?: boolean;
          idleSeconds?: number;
        }) => {
          void save(
            () =>
              rpc(remote, "chatAutoArchive.set", {
                enabled,
                includeUserCreated,
                idleSeconds,
                ...change,
              }),
            refresh,
          );
        };
        return (
          <View pointerEvents={saving ? "none" : "auto"}>
            <Toggle
              label={label}
              value={enabled}
              onChange={(value) => update({ enabled: value })}
            />
            {enabled && (
              <>
                <Toggle
                  label="Include agents you started"
                  value={includeUserCreated}
                  onChange={(value) => update({ includeUserCreated: value })}
                />
                <Row label="When">
                  <Picker
                    label="Idle for"
                    value={String(idleSeconds)}
                    options={durations}
                    display={(value) =>
                      Number(value) % 3600 === 0
                        ? Number(value) / 3600 + " h"
                        : Number(value) % 60 === 0
                          ? Number(value) / 60 + " min"
                          : value + " s"
                    }
                    onChange={(value) => update({ idleSeconds: Number(value) })}
                  />
                </Row>
              </>
            )}
          </View>
        );
      }}
    </Read>
  );
}

function Themes() {
  const mode = useColorMode();
  const palette = usePalette();
  return (
    <Group>
      <Row label="Theme mode">
        <Picker
          label="Theme mode"
          value={mode}
          options={["system", "light", "dark"] as const}
          display={(value) =>
            ({ system: "System", light: "Light", dark: "Dark" })[value]
          }
          onChange={setColorMode}
        />
      </Row>
      <Row label="Color palette" detail="AMOLED applies in dark mode.">
        <Picker
          label="Color palette"
          value={palette}
          options={["neutral", "amoled"] as const}
          display={(value) => (value === "neutral" ? "Neutral" : "AMOLED")}
          onChange={setPalette}
        />
      </Row>
    </Group>
  );
}

type Setting = readonly [string, readonly string[] | boolean];
const fonts = ["System Default", "Sans serif", "Serif", "Monospace"];
const appearance: Record<string, Setting[]> = {
  "Start page": [
    ["Wallpaper", ["None", "Traycer team curated wallpapers"]],
    ["Wallpaper effect", ["None", "Blur"]],
    ["Effect strength", ["Low", "Medium", "High"]],
    ["Tint wallpaper with theme accent color", false],
    ["Show greeting", true],
    ["Show tasks on the start page", true],
  ],
  Interface: [
    ["Show a hand cursor over clickable controls", true],
    ["Panel animations", true],
    ["Animation duration", ["Normal", "Fast", "Slow"]],
    ["Text and border contrast", ["Default", "High"]],
  ],
  "Fonts and text": [
    ["Interface font", fonts],
    ["Code font", fonts],
    ["Prompt font", fonts],
    ["Use font ligatures", true],
  ],
  Terminal: [
    ["Terminal font", fonts],
    ["Terminal cursor", ["Block", "Underline", "Bar"]],
    ["Blink cursor", true],
  ],
  "Diff viewer": [
    ["Layout", ["Unified", "Split"]],
    ["Line numbers", true],
    ["Backgrounds", true],
    ["Gutter marks", true],
    ["Word wrap", false],
    ["Ignore whitespace", false],
  ],
  Tasks: [
    ["Worker office default view", ["List", "Grid"]],
    ["Color icons by type", true],
  ],
};
const layout: Record<string, Setting[]> = {
  Presets: [["Presets", ["Default", "Compact", "Detailed"]]],
  "Task tabs": [
    ["Placement", ["Top", "Side"]],
    ["Side tab view", ["Expanded", "Compact"]],
    ["Tab overflow", ["Scroll", "Wrap"]],
  ],
  Sidebar: [
    ["Side", ["Left", "Right"]],
    ["Collapsed in new tasks", false],
    ["Readings on agent rows", true],
  ],
  Agent: [["Reading width", ["Default", "Full width"]]],
  Composer: [["Toolbar style", ["Icons and labels", "Icons only"]]],
  "Usage and resources": [["Status bar on small screens", true]],
};

export function Application({
  section,
  area,
  remote,
}: {
  section:
    | "General"
    | "Appearance"
    | "Layout"
    | "Browser"
    | "Opening behavior"
    | "Alerts";
  area: string;
  remote: Remote | null;
}) {
  const sample = useContext(SamplePreferences);
  const pane = ["In this pane", "In a new split"];
  const links = ["In Traycer", "In default browser"];
  switch (section) {
    case "General":
      return (
        <>
          <Note>App behavior, agent activity, and local data controls.</Note>
          <Group title="Messages & composer">
            <Preference
              label="Swipe for back and forward"
              detail="When off, swipes open the task sidebar and tile selector."
            />
            <Preference label="Quote reply on text selection" checked />
            <Preference
              label={
                Platform.OS === "ios"
                  ? "Steer with ⌘+Enter"
                  : "Steer with Ctrl+Enter"
              }
            />
          </Group>
          <Group title="Agents">
            <Preference
              label="Worktree branch prefix"
              options={["Default", "None"]}
            />
            <Archive remote={remote} />
          </Group>
          <Group title="Danger Zone">
            <Row
              label="Local app state"
              detail="Reset the theme and palette on this device."
              destructive
              onPress={() =>
                Alert.alert(
                  "Reset appearance?",
                  "Theme mode and color palette will return to their defaults.",
                  [
                    { text: "Cancel", style: "cancel" },
                    {
                      text: "Reset",
                      style: "destructive",
                      onPress: () => {
                        setColorMode("system");
                        setPalette("neutral");
                      },
                    },
                  ],
                )
              }
            />
          </Group>
        </>
      );
    case "Layout":
    case "Appearance": {
      if (area === "Themes") return <Themes />;
      const settings = section === "Appearance" ? appearance : layout;
      return (
        <Group title={area}>
          {settings[area]?.map(([label, value]) =>
            typeof value === "boolean" ? (
              <Preference key={label} label={label} checked={value} />
            ) : (
              <Preference key={label} label={label} options={value} />
            ),
          )}
        </Group>
      );
    }
    case "Browser":
      return (
        <>
          <Note>Search, tab placement, and saved website sessions.</Note>
          <Group title="Browsing">
            <Preference
              label="Default search engine"
              options={["Google", "DuckDuckGo", "Bing", "Kagi"]}
            />
            <Preference
              label="Open browser tabs"
              options={[...pane, "Picture in picture"]}
            />
          </Group>
          <Group title="Agents">
            <Preference
              label="Agent-opened tabs"
              options={["Like any browser tile", "Leave in the sidebar"]}
            />
          </Group>
        </>
      );
    case "Opening behavior":
      return (
        <>
          <Note>Where links and tiles land when you open them.</Note>
          <Group title="Links">
            <Preference
              label="Open links"
              options={[...links, "Per link type"]}
            />
            {sample?.values["Open links"] === "Per link type" &&
              ["Markdown", "Terminal", "GitHub", "Images"].map((label) => (
                <Preference key={label} label={label} options={links} />
              ))}
          </Group>
          <Group title="Tile placement">
            <Preference
              label="Open new tiles"
              options={[...pane, "Per tile type"]}
            />
            {sample?.values["Open new tiles"] === "Per tile type" &&
              [
                "Files, diffs & artifacts",
                "Agents & terminals",
                "Side conversations",
              ].map((label) => (
                <Preference key={label} label={label} options={pane} />
              ))}
          </Group>
          <Note>
            Narrow windows show one tile at a time, so everything opens in this
            pane.
          </Note>
        </>
      );
    case "Alerts":
      return (
        <>
          <Note>
            What interrupts you on this computer or phone. Every notification
            still appears in the bell.
          </Note>
          <Group title="Notifications">
            <Preference
              label="Needs action"
              detail="Approvals and interviews."
              checked
            />
            <Preference
              label="Failure"
              detail="Errored turns, stalls, crashes, and rate limits."
              checked
            />
            <Preference
              label="Done"
              detail="Completed or intentionally stopped turns."
              checked
            />
            <Preference
              label="Info"
              detail="Sharing, comments, and access changes."
            />
          </Group>
          <Group title="System">
            <Row
              label="Push notifications"
              detail="Open device settings"
              icon="bell"
              onPress={() =>
                void Linking.openSettings().catch(() =>
                  Alert.alert("Couldn’t open device settings."),
                )
              }
            />
          </Group>
        </>
      );
  }
}
