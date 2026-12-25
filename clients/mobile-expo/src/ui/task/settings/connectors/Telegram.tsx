import { ActivityIndicator, Linking, ScrollView } from "react-native";
import { useAppearance } from "../../../appearance";
import { Group, Row } from "../../../shell/rows";
import { useConnectorView } from "./forms";
import { CopyRow, pageProps } from "./parts";

/** Makes the bot's Telegram bot, then holds its link and its switch. */
export function TelegramPage() {
  const { channels: form, saving, sandboxRemoved } = useConnectorView();
  const { colors } = useAppearance();
  const entry = form.channels.data?.find((row) => row.provider === "telegram");
  const removeLocked = !form.canEdit || saving;
  const locked = removeLocked || sandboxRemoved;
  if (entry?.state === "connected" && entry.provider === "telegram") {
    const handle = entry.handle.replace(/^@/u, "");
    return (
      <ScrollView {...pageProps}>
        <Group>
          <CopyRow
            title={`@${handle}`}
            subtitle="Copy link"
            copy={`https://t.me/${handle}`}
          />
          <Row
            title="Direct messages"
            // The switch is also how a running Telegram bot is turned off.
            disabled={entry.enabled ? removeLocked : locked}
            toggle={{
              on: form.installs.telegram?.enabled ?? entry.enabled,
              onChange: (enabled) =>
                form.setInstall(entry, {
                  provider: "telegram",
                  installKey: entry.installKey,
                  enabled,
                }),
            }}
          />
        </Group>
      </ScrollView>
    );
  }
  const url = form.claimUrl;
  if (url !== null)
    return (
      <ScrollView {...pageProps}>
        <Group footer="Waiting for Telegram">
          <Row
            title="Open Telegram"
            symbol="arrow.up.right"
            tone="accent"
            onPress={() => void Linking.openURL(url)}
          />
        </Group>
      </ScrollView>
    );
  return (
    <ScrollView {...pageProps}>
      <Group>
        <Row
          title="Create bot"
          symbol="plus"
          tone="accent"
          trailing={
            form.claimPending ? (
              <ActivityIndicator size="small" color={colors.muted} />
            ) : undefined
          }
          disabled={locked || form.claimPending}
          onPress={form.pressTelegram}
        />
        {form.claimFailed && (
          <Row title="Couldn’t create bot. Try again." tone="error" />
        )}
      </Group>
    </ScrollView>
  );
}
