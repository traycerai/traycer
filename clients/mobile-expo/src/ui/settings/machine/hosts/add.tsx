import * as Clipboard from "expo-clipboard";
import { notificationAsync, NotificationFeedbackType } from "expo-haptics";
import { useEffect, useMemo, useState } from "react";
import { View } from "react-native";
import { CLI_NPM_PACKAGE_NAME } from "@traycer-clients/shared/cli-install/package-manager-upgrade-command";
import {
  formatPlatform,
  type HostScopeOption,
} from "@/components/settings/host-scope/host-scope-model";
import { Group, MainButton, Note, Page, Row, Segments } from "../../controls";
import { useSettings } from "../../frame";
import { useScopeHosts } from "../inventory";
import type { OpenHost } from "./open";

const COMMANDS = {
  npm: `npm install -g ${CLI_NPM_PACKAGE_NAME}`,
  Homebrew: "brew install traycerai/traycer/traycer",
} as const;
type Method = keyof typeof COMMANDS;
const METHODS: readonly Method[] = ["npm", "Homebrew"];
const NOTES: Readonly<Record<Method, string>> = {
  npm: "Requires Node 22.13.0 or newer.",
  Homebrew: "Available on macOS and Linux.",
};
/** The account's clock and this phone's may differ by this much. */
const CLOCK_SLACK_MS = 2 * 60_000;

function Command({ command }: { command: string }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1600);
    return () => clearTimeout(timer);
  }, [copied]);
  return (
    <Row
      label={command}
      detail={copied ? "Copied" : "Tap to copy"}
      symbol={copied ? "checkmark" : "doc.on.doc"}
      chevron={false}
      onPress={() => {
        void Clipboard.setStringAsync(command).then(() => {
          setCopied(true);
          void notificationAsync(NotificationFeedbackType.Success);
        });
      }}
    />
  );
}

/** The first computer enrolled since this sheet opened. */
function useArrival(): HostScopeOption | null {
  const { hosts, state, refresh } = useScopeHosts();
  const [openedAt] = useState(() => Date.now());
  const [known, setKnown] = useState<ReadonlySet<string> | null>(null);
  if (known === null && state === "ready")
    setKnown(new Set(hosts.map((host) => host.hostId)));
  useEffect(() => {
    const timer = setInterval(() => void refresh(), 15_000);
    return () => clearInterval(timer);
  }, [refresh]);
  return useMemo(() => {
    if (known === null) return null;
    return (
      hosts.find((host) => {
        if (!host.registered || host.item === null) return false;
        if (!known.has(host.hostId)) return true;
        return Date.parse(host.item.createdAt) >= openedAt - CLOCK_SLACK_MS;
      }) ?? null
    );
  }, [hosts, known, openedAt]);
}

export function AddHost({ onOpen }: { onOpen: OpenHost }) {
  const { back } = useSettings();
  const [method, setMethod] = useState<Method>("npm");
  const arrived = useArrival();
  if (arrived !== null)
    return (
      <Page>
        <Group
          title={arrived.connectable ? "Host connected" : "Host registered"}
          footer={
            arrived.connectable
              ? "It registered itself and is ready to run agents."
              : "It’s in your account. This app has no live connection to it yet."
          }
        >
          <Row
            label={arrived.name}
            detail={[arrived.health.label, formatPlatform(arrived.platform)]
              .filter(Boolean)
              .join(" · ")}
            symbol="checkmark.circle"
          />
        </Group>
        <MainButton
          label="Set up host"
          busy={false}
          disabled={false}
          onPress={() => {
            back();
            onOpen(arrived.hostId, arrived.name, null);
          }}
        />
      </Page>
    );
  return (
    <Page>
      <Note>
        Run these commands on the computer you want to reach. This page shows it
        when it connects.
      </Note>
      <View style={{ gap: 10 }}>
        <Segments
          label="Install method"
          options={METHODS}
          value={method}
          onChange={setMethod}
          display={(option) => option}
        />
        <Group title="1. Install the Traycer CLI" footer={NOTES[method]}>
          <Command command={COMMANDS[method]} />
        </Group>
      </View>
      <Group
        title="2. Sign in"
        footer="Open the link on any device, enter the code, and approve sign-in."
      >
        <Command command="traycer login" />
      </Group>
      <Group
        title="3. Install and start the host"
        footer="Installs, registers, and starts the host. Safe to run again."
      >
        <Command command="traycer host ensure" />
      </Group>
    </Page>
  );
}
