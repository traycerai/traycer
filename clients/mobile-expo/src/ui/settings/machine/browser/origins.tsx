import { Pressable, Text } from "react-native";
import { BROWSER } from "@/components/settings/panels/browser-settings.definitions";
import { useSettingsStore } from "@/stores/settings/settings-store";
import { useAppearance } from "../../../appearance";
import { Group, Row } from "../../controls";

const definition = BROWSER.definitions.detectedDevOrigins;

/** Shown once a terminal has printed a local address. */
export function DevOrigins() {
  const { colors } = useAppearance();
  const origins = useSettingsStore((state) => state.browserDevOrigins);
  const remove = useSettingsStore((state) => state.removeBrowserDevOrigin);
  if (origins.length === 0) return null;
  return (
    <Group
      title={definition.label}
      footer={definition.description}
      anchor={definition.anchor}
    >
      {origins.map((origin) => (
        <Row key={origin} label={origin}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`Remove ${origin}`}
            hitSlop={12}
            onPress={() => remove(origin)}
          >
            <Text style={{ color: colors.error, fontSize: 17 }}>Remove</Text>
          </Pressable>
        </Row>
      ))}
    </Group>
  );
}
