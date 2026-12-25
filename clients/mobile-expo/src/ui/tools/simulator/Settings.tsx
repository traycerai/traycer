import {
  simulatorSupportsAction,
  type SimulatorAction,
  type SimulatorAppearance,
  type SimulatorColorFilter,
  type SimulatorLiquidGlass,
  type SimulatorPermission,
  type SimulatorSettings as Settings,
  type SimulatorTextSize,
  type SimulatorToggleSetting,
} from "@traycer/protocol/host/simulator/actions";
import type { SimulatorPlatform } from "@traycer/protocol/host/simulator/schemas";
import { type ReactNode, useState } from "react";
import { ActivityIndicator, StyleSheet, View } from "react-native";
import { call, messageOf, type Remote } from "../../../live/directory/rpc";
import { useAppearance } from "../../appearance";
import { AppText } from "../../parts";
import {
  Choice,
  Field,
  Group,
  Page,
  Row,
  Toggle,
} from "../../settings/controls";
import { Cell, useCell } from "../../settings/machine/cell";

const APPEARANCES: Record<SimulatorAppearance, string> = {
  light: "Light",
  dark: "Dark",
};
const TEXT_SIZES: Record<SimulatorTextSize, string> = {
  small: "Small",
  default: "Default",
  large: "Large",
  "extra-large": "Largest",
};
const LIQUID_GLASS: Record<SimulatorLiquidGlass, string> = {
  clear: "Clear",
  tinted: "Tinted",
};
const COLOR_FILTERS: Record<SimulatorColorFilter, string> = {
  none: "None",
  grayscale: "Grayscale",
  "red-green": "Red/green",
  "green-red": "Green/red",
  "blue-yellow": "Blue/yellow",
};
const PERMISSIONS: Record<SimulatorPermission, string> = {
  camera: "Camera",
  microphone: "Microphone",
  photos: "Photos",
  contacts: "Contacts",
  calendar: "Calendar",
  reminders: "Reminders",
  location: "Location",
  notifications: "Notifications",
  motion: "Motion",
  "media-library": "Media library",
  faceid: "Face ID",
};
const TOGGLES: readonly (readonly [SimulatorToggleSetting, string])[] = [
  ["reduceMotion", "Reduce motion"],
  ["increaseContrast", "Increase contrast"],
  ["reduceTransparency", "Reduce transparency"],
  ["showBorders", "Button shapes"],
  ["voiceOver", "VoiceOver"],
  ["networkEnabled", "Network"],
];

/** The protocol's own rule for an app id: one word, never a flag. */
const APP_ID = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
/** The protocol's own rule for a URL: one token with no leading `-`. */
const URL_TOKEN = /^[^\s-]\S*$/;

type Control =
  | Exclude<SimulatorAction["type"], "setToggle">
  | SimulatorToggleSetting;
const controlOf = (action: SimulatorAction): Control =>
  action.type === "setToggle" ? action.setting : action.type;

/** The computer's sentence without the part it leads with for its logs. */
function refusalOf(error: unknown): string {
  const text = messageOf(error)
    .replace(/^simulator action unavailable \([^)]*\): /, "")
    .replace(/^simulator [A-Za-z]+ failed: /, "");
  return text.length === 0
    ? "The simulator didn't take that."
    : text.charAt(0).toUpperCase() + text.slice(1);
}

interface Controls {
  readonly settings: Settings | null;
  readonly busy: boolean;
  readonly send: (action: SimulatorAction) => void;
  readonly can: (
    type: Exclude<SimulatorAction["type"], "setToggle">,
  ) => boolean;
  readonly waiting: (control: Control) => ReactNode;
  readonly refusal: (control: Control) => ReactNode;
}

function useControls({
  remote,
  taskId,
  simulatorId,
  platform,
}: Shown): Controls & { readonly unread: string | null; refresh(): void } {
  const { colors } = useAppearance();
  const [cell] = useState(
    () =>
      new Cell(
        () =>
          call(
            remote,
            "simulator.detail",
            { epicId: taskId, simulatorId },
            null,
          ),
        null,
      ),
  );
  const detail = useCell(cell);
  const [sent, setSent] = useState<{
    readonly control: Control;
    readonly refusal: string | null;
  } | null>(null);
  const busy = sent !== null && sent.refusal === null;

  async function run(action: SimulatorAction) {
    const control = controlOf(action);
    setSent({ control, refusal: null });
    try {
      const answer = await call(
        remote,
        "simulator.action",
        { epicId: taskId, simulatorId, action },
        null,
      );
      cell.set(() => answer);
      setSent(null);
    } catch (error) {
      setSent({ control, refusal: refusalOf(error) });
      // The simulator may have taken an action whose answer was lost.
      void cell.reread();
    }
  }

  return {
    settings: detail.data?.settings ?? null,
    unread: detail.failed ? refusalOf(detail.error) : null,
    refresh: detail.refresh,
    busy,
    send: (action) => void run(action),
    can: (type) => simulatorSupportsAction(platform, { type }),
    waiting: (control) =>
      busy && sent.control === control ? (
        <ActivityIndicator size="small" color={colors.muted} />
      ) : null,
    refusal: (control) =>
      sent !== null && sent.refusal !== null && sent.control === control ? (
        <Refusal text={sent.refusal} />
      ) : null,
  };
}

function Refusal({ text }: { text: string }) {
  return (
    <View style={styles.refusal}>
      <AppText kind="footnote" tone="error" accessibilityRole="alert">
        {text}
      </AppText>
    </View>
  );
}

interface Shown {
  readonly remote: Remote;
  readonly taskId: string;
  readonly simulatorId: string;
  readonly platform: SimulatorPlatform;
}

/**
 * The simulator's own settings. Each control asks the computer for one change
 * and shows what the simulator reports afterwards, never what was asked for.
 */
export function SimulatorSettings(props: Shown) {
  const controls = useControls(props);
  const { platform } = props;
  const { settings, busy, send, can, waiting, refusal, unread } = controls;
  const toggles = TOGGLES.filter(([setting]) =>
    simulatorSupportsAction(platform, { type: "setToggle", setting }),
  );
  return (
    <Page refresh={controls.refresh}>
      {unread !== null && (
        <Refusal text={`Couldn't read this simulator's settings. ${unread}`} />
      )}
      <Group title="Display">
        {can("setAppearance") && (
          <Option
            label="Appearance"
            names={APPEARANCES}
            value={settings?.appearance ?? null}
            disabled={busy}
            waiting={waiting("setAppearance")}
            onChange={(value) => send({ type: "setAppearance", value })}
          />
        )}
        {refusal("setAppearance")}
        {can("setTextSize") && (
          <Option
            label="Text size"
            names={TEXT_SIZES}
            value={settings?.textSize ?? null}
            disabled={busy}
            waiting={waiting("setTextSize")}
            onChange={(value) => send({ type: "setTextSize", value })}
          />
        )}
        {refusal("setTextSize")}
        {can("setLiquidGlass") && (
          <Option
            label="Liquid Glass"
            names={LIQUID_GLASS}
            value={settings?.liquidGlass ?? null}
            disabled={busy}
            waiting={waiting("setLiquidGlass")}
            onChange={(value) => send({ type: "setLiquidGlass", value })}
          />
        )}
        {refusal("setLiquidGlass")}
        {can("setColorFilter") && (
          <Option
            label="Color filter"
            names={COLOR_FILTERS}
            value={settings?.colorFilter ?? null}
            disabled={busy}
            waiting={waiting("setColorFilter")}
            onChange={(value) => send({ type: "setColorFilter", value })}
          />
        )}
        {refusal("setColorFilter")}
      </Group>
      {toggles.length > 0 && (
        <Group title="Accessibility and system">
          {toggles.map(([setting, label]) => {
            const value = settings?.[setting] ?? null;
            return (
              <View key={setting}>
                <Toggle
                  label={label}
                  value={value === true}
                  // A value nobody has read yet is not the same as off.
                  disabled={busy || value === null}
                  accessory={waiting(setting)}
                  onChange={(next) =>
                    send({ type: "setToggle", setting, value: next })
                  }
                />
                {refusal(setting)}
              </View>
            );
          })}
        </Group>
      )}
      {can("setLocation") && <Location {...controls} />}
      {can("openUrl") && <OpenUrl {...controls} />}
      {(can("launchApp") || can("setPermission") || can("sendPush")) && (
        <Apps {...controls} platform={platform} />
      )}
    </Page>
  );
}

function Option<T extends string>({
  label,
  names,
  value,
  disabled,
  waiting,
  onChange,
}: {
  label: string;
  names: Record<T, string>;
  /** Null while the simulator has not said. */
  value: T | null;
  disabled: boolean;
  waiting: ReactNode;
  onChange: (value: T) => void;
}) {
  const isName = (option: string): option is T => Object.hasOwn(names, option);
  return (
    <Choice<string>
      label={label}
      options={Object.keys(names)}
      value={value ?? ""}
      display={(option) => (isName(option) ? names[option] : "Unknown")}
      disabled={disabled}
      accessory={waiting}
      onChange={(option) => {
        if (isName(option)) onChange(option);
      }}
    />
  );
}

/** Null unless `text` is a number between `-limit` and `limit`. */
function coordinate(text: string, limit: number): number | null {
  const value = text.trim() === "" ? NaN : Number(text);
  return Number.isFinite(value) && Math.abs(value) <= limit ? value : null;
}

function Location({ settings, busy, send, can, waiting, refusal }: Controls) {
  const [latitudeText, setLatitude] = useState("");
  const [longitudeText, setLongitude] = useState("");
  const latitude = coordinate(latitudeText, 90);
  const longitude = coordinate(longitudeText, 180);
  const location = settings?.location ?? null;
  return (
    <Group title="Location">
      <Row
        label={
          location === null
            ? "None set from here."
            : `${location.latitude}, ${location.longitude}`
        }
      />
      <Field
        label="Latitude"
        value={latitudeText}
        keyboard="numbers-and-punctuation"
        onChange={setLatitude}
      />
      <Field
        label="Longitude"
        value={longitudeText}
        keyboard="numbers-and-punctuation"
        onChange={setLongitude}
      />
      <Row
        label="Set location"
        chevron={false}
        disabled={busy || latitude === null || longitude === null}
        onPress={() => {
          if (latitude !== null && longitude !== null)
            send({ type: "setLocation", latitude, longitude });
        }}
      >
        {waiting("setLocation")}
      </Row>
      {refusal("setLocation")}
      {can("clearLocation") && (
        <Row
          label="Clear"
          chevron={false}
          disabled={busy || location === null}
          onPress={() => send({ type: "clearLocation" })}
        >
          {waiting("clearLocation")}
        </Row>
      )}
      {refusal("clearLocation")}
    </Group>
  );
}

function OpenUrl({ busy, send, waiting, refusal }: Controls) {
  const [text, setText] = useState("");
  const url = text.trim();
  const ready = !busy && URL_TOKEN.test(url);
  const open = () => {
    if (ready) send({ type: "openUrl", url });
  };
  return (
    <Group title="Open a URL">
      <Field
        label="URL"
        placeholder="https://example.com or myapp://path"
        value={text}
        keyboard="url"
        onChange={setText}
        onSubmit={open}
      />
      <Row label="Open" chevron={false} disabled={!ready} onPress={open}>
        {waiting("openUrl")}
      </Row>
      {refusal("openUrl")}
    </Group>
  );
}

const DECISIONS = [
  ["grant", "Grant"],
  ["revoke", "Revoke"],
  ["reset", "Reset"],
] as const;

function Apps({
  platform,
  busy,
  send,
  can,
  waiting,
  refusal,
}: Controls & { platform: SimulatorPlatform }) {
  const [idText, setIdText] = useState("");
  const [permission, setPermission] = useState<SimulatorPermission>("camera");
  const [message, setMessage] = useState("");
  const appId = idText.trim();
  const blocked = busy || !APP_ID.test(appId);
  const payload = message.trim();
  const push = () => {
    if (!blocked && payload.length > 0)
      send({ type: "sendPush", appId, payload });
  };
  return (
    <>
      <Group title="Apps">
        <Field
          label={platform === "ios" ? "Bundle ID" : "Package name"}
          placeholder="com.example.app"
          value={idText}
          onChange={setIdText}
        />
        {can("launchApp") && (
          <Row
            label="Launch"
            chevron={false}
            disabled={blocked}
            onPress={() => send({ type: "launchApp", appId })}
          >
            {waiting("launchApp")}
          </Row>
        )}
        {refusal("launchApp")}
        {can("terminateApp") && (
          <Row
            label="Terminate"
            chevron={false}
            disabled={blocked}
            onPress={() => send({ type: "terminateApp", appId })}
          >
            {waiting("terminateApp")}
          </Row>
        )}
        {refusal("terminateApp")}
      </Group>
      {can("setPermission") && (
        <Group title="Permission">
          <Option
            label="Permission"
            names={PERMISSIONS}
            value={permission}
            disabled={busy}
            waiting={waiting("setPermission")}
            onChange={setPermission}
          />
          {DECISIONS.map(([decision, label]) => (
            <Row
              key={decision}
              label={label}
              chevron={false}
              disabled={blocked}
              onPress={() =>
                send({ type: "setPermission", appId, permission, decision })
              }
            />
          ))}
          {refusal("setPermission")}
        </Group>
      )}
      {can("sendPush") && (
        <Group title="Push notification">
          <Field
            label="Push message"
            placeholder="Message"
            value={message}
            onChange={setMessage}
            onSubmit={push}
          />
          <Row
            label="Send"
            chevron={false}
            disabled={blocked || payload.length === 0}
            onPress={push}
          >
            {waiting("sendPush")}
          </Row>
          {refusal("sendPush")}
        </Group>
      )}
    </>
  );
}

const styles = StyleSheet.create({
  refusal: { paddingHorizontal: 16, paddingVertical: 8 },
});
