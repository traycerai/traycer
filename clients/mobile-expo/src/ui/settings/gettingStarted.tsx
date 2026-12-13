import Feather from "@expo/vector-icons/Feather";
import { Alert, Linking, Pressable, Text, View } from "react-native";
import type { ComputerClient } from "../../client";
import { useAppearance } from "../appearance";
import type { Icon } from "../parts";
import { Note, Read, rpc } from "./controls";
import type { Section } from "./sections";

interface Card {
  label: string;
  detail: string;
  icon: Icon;
  action: string;
  onPress: () => void;
  done: boolean | null;
}

export function GettingStarted({
  computer,
  bound,
  personalId,
  onStart,
  open,
}: {
  computer: ComputerClient;
  bound: string | null;
  personalId: string | null;
  onStart: () => void;
  open: (page: Section) => void;
}) {
  const { colors } = useAppearance();
  const { remote } = computer;
  return (
    <Read
      label="setup checklist"
      load={async () => {
        if (remote === null)
          return {
            provider: true,
            task: (await computer.tasks()).length > 0,
            secret: false,
            install: false,
          };
        // A missing optional method leaves that card unscored.
        const [provider, task, secret, install] = await Promise.all([
          rpc(remote, "providers.list", { native: null }).then(
            ({ providers }) =>
              providers.some(
                (p) =>
                  (p.apiKey.configured && p.apiKey.source === "stored") ||
                  p.profiles.some(
                    (profile) =>
                      profile.kind === "managed" &&
                      profile.auth.status === "authenticated",
                  ),
              ),
            () => null,
          ),
          computer.tasks().then(
            (tasks) => tasks.length > 0,
            () => null,
          ),
          bound !== null && bound !== "local"
            ? rpc(remote, "environment.secrets.list", {
                environmentId: bound,
              }).then(
                (result) => result.secrets.some((s) => !s.revoked),
                () => null,
              )
            : null,
          personalId
            ? rpc(remote, "environment.host.list", {
                environmentId: personalId,
              }).then(
                (result) =>
                  result.hosts.filter((h) => h.kind === "personal").length >= 2,
                () => null,
              )
            : null,
        ]);
        return { provider, task, secret, install };
      }}
    >
      {(facts) => {
        const cards: Card[] = [
          {
            icon: "key",
            label: "Add a key or sign in to a coding agent",
            detail: "So a coding agent can run.",
            action: "Open Providers",
            done: facts.provider,
            onPress: () => open("Providers"),
          },
          {
            icon: "edit",
            label: "Start a task",
            detail: "Begin a piece of work.",
            action: "Start a task",
            done: facts.task,
            onPress: onStart,
          },
          {
            icon: "lock",
            label: "Add a secret if agents need one",
            detail: "A deploy key or a login.",
            action: "Open Secrets",
            done: facts.secret,
            onPress: () => open("Secrets"),
          },
          {
            icon: "download",
            label: "Install Traycer on another computer",
            detail: "So your settings follow you to it.",
            action: "Download",
            done: facts.install,
            onPress: () =>
              void Linking.openURL("https://traycer.ai/download").catch(() =>
                Alert.alert("Couldn’t open the download page."),
              ),
          },
        ];
        const scored = cards.filter((card) => card.done !== null);
        return (
          <>
            {scored.length > 0 && (
              <Note>
                {scored.filter((card) => card.done).length} of {scored.length}{" "}
                complete
              </Note>
            )}
            {cards.map((card) => (
              <Pressable
                key={card.label}
                accessibilityRole="button"
                onPress={card.onPress}
                style={({ pressed }) => ({
                  padding: 16,
                  borderRadius: 12,
                  borderWidth: 1,
                  gap: 8,
                  backgroundColor: pressed ? colors.selected : colors.card,
                  borderColor: colors.border,
                })}
              >
                <View
                  style={{
                    flexDirection: "row",
                    justifyContent: "space-between",
                    alignItems: "center",
                  }}
                >
                  <Feather name={card.icon} size={19} color={colors.muted} />
                  {card.done !== null && (
                    <Text
                      style={{
                        color: card.done ? colors.success : colors.muted,
                        fontSize: 12,
                      }}
                    >
                      {card.done ? "Complete" : "Not started"}
                    </Text>
                  )}
                </View>
                <Text
                  style={{
                    fontSize: 15,
                    fontWeight: "600",
                    color: colors.text,
                  }}
                >
                  {card.label}
                </Text>
                <Note>{card.detail}</Note>
                <View
                  style={{
                    flexDirection: "row",
                    justifyContent: "space-between",
                    marginTop: 10,
                  }}
                >
                  <Text style={{ fontSize: 13, color: colors.muted }}>
                    {card.action}
                  </Text>
                  <Feather name="arrow-right" size={16} color={colors.muted} />
                </View>
              </Pressable>
            ))}
          </>
        );
      }}
    </Read>
  );
}
