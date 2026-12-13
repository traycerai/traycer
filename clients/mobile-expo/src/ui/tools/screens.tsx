import Feather from "@expo/vector-icons/Feather";
import { useEffect, useState } from "react";
import {
  Image,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import type { ComputerClient } from "../../client";
import { Action, common, useAppearance } from "../appearance";
import { Choices } from "../parts";
import {
  Bar,
  Detail,
  Heading,
  Note,
  Read,
  Row,
  Search,
  Tool,
} from "../resources/controls";
import { browserImage, type BrowserTab } from "./browsers";
import { deviceImage, deviceLabel, type Device } from "./simulators";
import { sampleDevices, sampleTabs } from "./sample";

export interface ListProps<T> {
  computer: ComputerClient;
  epicId: string;
  initial: T;
  refresh: () => void;
}

function grouped<T extends { hostId: string }>(rows: T[]) {
  const groups = new Map<string, T[]>();
  for (const row of rows) {
    const group = groups.get(row.hostId) ?? [];
    group.push(row);
    groups.set(row.hostId, group);
  }
  return [...groups];
}

function Driver() {
  const { colors } = useAppearance();
  return (
    <Feather
      name="cpu"
      accessibilityLabel="Driven by an agent"
      size={16}
      color={colors.primary}
    />
  );
}

function Preview({
  uri,
  refresh,
  name,
}: {
  uri: string;
  refresh: () => void;
  name: string;
}) {
  const [failed, setFailed] = useState(false);
  return (
    <>
      {failed ? (
        <Note>Couldn’t show this screen.</Note>
      ) : (
        <Image
          accessibilityLabel={name}
          style={common.fill}
          source={{ uri }}
          resizeMode="contain"
          onError={() => setFailed(true)}
        />
      )}
      <Action label="Refresh" onPress={refresh} />
    </>
  );
}

function SampleScreen({ title }: { title: string }) {
  const { colors } = useAppearance();
  return (
    <ScrollView contentContainerStyle={{ padding: 18 }}>
      <View
        style={{
          borderWidth: StyleSheet.hairlineWidth,
          borderColor: colors.border,
          borderRadius: 12,
          padding: 22,
          gap: 18,
          backgroundColor: colors.card,
        }}
      >
        <Feather name="shopping-bag" size={22} color={colors.text} />
        <Text style={{ fontSize: 24, fontWeight: "600", color: colors.text }}>
          {title}
        </Text>
        <Text style={{ fontSize: 16, color: colors.text }}>
          Canvas travel bag
        </Text>
        <Text style={{ color: colors.muted }}>Olive · Quantity 1</Text>
        <View
          style={{
            borderTopWidth: StyleSheet.hairlineWidth,
            borderColor: colors.border,
          }}
        />
        <Text style={{ color: colors.text, fontWeight: "600" }}>
          Order total $48.00
        </Text>
      </View>
    </ScrollView>
  );
}

function tabKey(tab: BrowserTab) {
  return JSON.stringify([tab.hostId, tab.sessionId, tab.tabId]);
}

export function BrowserList({
  computer,
  epicId,
  initial,
  refresh,
}: ListProps<BrowserTab[]>) {
  const { colors } = useAppearance();
  const { remote } = computer;
  const [tabs, setTabs] = useState(initial);
  const [query, setQuery] = useState("");
  const [selected, select] = useState<BrowserTab | null>(null);
  const [menu, setMenu] = useState<"add" | "filter" | null>(null);
  const [other, setOther] = useState(true);
  const [collapsed, collapse] = useState<string[]>([]);
  const local = remote?.hostId ?? "sample";
  const term = query.trim().toLowerCase();
  const groups = grouped(
    tabs.filter(
      (tab) =>
        (other || tab.hostId === local) &&
        (tab.title + " " + tab.url).toLowerCase().includes(term),
    ),
  );
  function add() {
    const tab: BrowserTab = {
      hostId: "sample",
      sessionId: "store",
      tabId: globalThis.crypto.randomUUID(),
      url: "about:blank",
      title: "New tab",
      status: "ready",
      driven: false,
      isolated: false,
    };
    setTabs([...tabs, tab]);
    setQuery("");
    collapse([]);
    select(tab);
  }
  if (selected)
    return (
      <Detail title={selected.title} back={() => select(null)}>
        <Note>{selected.url}</Note>
        {remote === null ? (
          selected.url === "about:blank" ? (
            <ScrollView>
              {sampleTabs
                .filter((tab) => tab.hostId === "sample")
                .map((tab) => (
                  <Row
                    icon="globe"
                    key={tabKey(tab)}
                    label={tab.title}
                    description={tab.url}
                    onPress={() => {
                      const next = {
                        ...selected,
                        title: tab.title,
                        url: tab.url,
                      };
                      setTabs(
                        tabs.map((item) =>
                          tabKey(item) === tabKey(selected) ? next : item,
                        ),
                      );
                      select(next);
                    }}
                  />
                ))}
            </ScrollView>
          ) : (
            <SampleScreen title={selected.title} />
          )
        ) : selected.status === "ready" ? (
          <Read
            remote={remote}
            load={async (source) => {
              if (!source) throw new Error("Disconnected");
              return browserImage({ remote: source, epicId }, selected);
            }}
          >
            {(uri, reload) => (
              <Preview name={selected.title} uri={uri} refresh={reload} />
            )}
          </Read>
        ) : (
          <Note>
            {selected.status === "dormant"
              ? "Browser asleep"
              : selected.status === "crashed"
                ? "Browser failed"
                : "Browser preview unavailable."}
          </Note>
        )}
      </Detail>
    );
  return (
    <>
      <Bar>
        <Search value={query} set={setQuery} placeholder="Search browsers…" />
        {remote === null ? (
          <Tool
            icon="plus"
            label="Add browser"
            onPress={() => setMenu("add")}
          />
        ) : (
          <Tool icon="refresh-cw" label="Refresh browsers" onPress={refresh} />
        )}
        <Tool
          icon="sliders"
          label="Browser view options"
          onPress={() => setMenu("filter")}
        />
      </Bar>
      <ScrollView keyboardShouldPersistTaps="handled">
        {groups.length === 0 && (
          <>
            <Note>{term ? "No matching browsers." : "No browsers yet."}</Note>
            {!!term && (
              <Action label="Clear search" onPress={() => setQuery("")} />
            )}
          </>
        )}
        {groups.map(([hostId, rows]) => {
          const available = hostId === local;
          const closed = collapsed.includes(hostId);
          const name = available
            ? computer.name
            : remote === null
              ? "Sample laptop"
              : "Other computer";
          return (
            <View key={hostId}>
              <Pressable
                accessibilityRole="button"
                accessibilityState={{ expanded: !closed }}
                style={styles.group}
                onPress={() =>
                  collapse(
                    closed
                      ? collapsed.filter((id) => id !== hostId)
                      : [...collapsed, hostId],
                  )
                }
              >
                <Feather
                  name={closed ? "chevron-right" : "chevron-down"}
                  size={14}
                  color={colors.muted}
                />
                <Text
                  numberOfLines={1}
                  style={[common.fill, { color: colors.muted, fontSize: 13 }]}
                >
                  {name} · {rows.length}
                </Text>
                {!available && (
                  <Text style={{ color: colors.muted, fontSize: 12 }}>
                    {remote === null ? "Offline" : "Not connected"}
                  </Text>
                )}
              </Pressable>
              {!closed &&
                rows.map((tab) => (
                  <View key={tabKey(tab)} style={styles.line}>
                    <View style={common.fill}>
                      <Row
                        icon={tab.isolated ? "shield" : "globe"}
                        label={tab.title}
                        description={tab.url}
                        onPress={available ? () => select(tab) : undefined}
                        tail={
                          tab.status === "crashed" ? (
                            <Feather
                              name="alert-triangle"
                              size={16}
                              color={colors.error}
                              accessibilityLabel="Browser failed"
                            />
                          ) : tab.status === "dormant" ? (
                            <Feather
                              name="moon"
                              size={16}
                              color={colors.muted}
                              accessibilityLabel="Browser asleep"
                            />
                          ) : tab.driven ? (
                            <Driver />
                          ) : null
                        }
                      />
                    </View>
                    {remote === null && available && (
                      <Tool
                        icon="x"
                        label={"Close " + tab.title}
                        onPress={() =>
                          setTabs(tabs.filter((t) => tabKey(t) !== tabKey(tab)))
                        }
                      />
                    )}
                  </View>
                ))}
            </View>
          );
        })}
      </ScrollView>
      {menu === "filter" && (
        <Choices
          title="View"
          close={() => setMenu(null)}
          options={[
            {
              title:
                remote === null ? "Show offline hosts" : "Show other computers",
              icon: other ? "check-square" : "square",
              action: () => setOther(!other),
            },
          ]}
        />
      )}
      {menu === "add" && remote === null && (
        <Choices
          title="New browser on"
          close={() => setMenu(null)}
          options={[{ title: computer.name, icon: "monitor", action: add }]}
        />
      )}
    </>
  );
}

export function SimulatorList({
  computer,
  epicId,
  initial,
  refresh,
}: ListProps<Device[] | null>) {
  const { remote } = computer;
  const [devices, setDevices] = useState(initial ?? []);
  const [selected, select] = useState<Device | null>(null);
  const [picking, pick] = useState(false);
  const [query, setQuery] = useState("");
  const [now, setNow] = useState(Date.now);
  const countdown = devices.some((d) => d.idleUntil !== null);
  useEffect(() => {
    if (!countdown) return;
    const timer = setInterval(() => setNow(Date.now()), 15000);
    return () => clearInterval(timer);
  }, [countdown]);
  if (initial === null)
    return (
      <>
        <Note>Simulators on {computer.name} are off.</Note>
        <Action label="Refresh" onPress={refresh} />
      </>
    );
  if (selected)
    return (
      <Detail title={selected.name} back={() => select(null)}>
        <Note>{deviceLabel(selected, now)}</Note>
        {remote === null ? (
          <SampleScreen title="Checkout" />
        ) : (
          <Read
            remote={remote}
            load={async (source) => {
              if (!source) throw new Error("Disconnected");
              return deviceImage({ remote: source, epicId }, selected);
            }}
          >
            {(uri, reload) => (
              <Preview name={selected.name} uri={uri} refresh={reload} />
            )}
          </Read>
        )}
      </Detail>
    );
  if (picking && remote === null) {
    const candidates = sampleDevices.filter((d) =>
      d.name.toLowerCase().includes(query.trim().toLowerCase()),
    );
    return (
      <Detail title="Open simulator" back={() => pick(false)}>
        <Bar>
          <Search value={query} set={setQuery} placeholder="Search devices" />
          <Note>{computer.name}</Note>
        </Bar>
        <ScrollView keyboardShouldPersistTaps="handled">
          {[true, false].map((running) => {
            const items = candidates.filter(
              (item) =>
                running === devices.some((d) => d.id === item.id && !d.ended),
            );
            return (
              items.length > 0 && (
                <View key={String(running)}>
                  <Heading>{running ? "Running" : "Not running"}</Heading>
                  {items.map((item) => {
                    const device = { ...item, ended: null };
                    return (
                      <Row
                        key={device.id}
                        icon="smartphone"
                        label={device.name}
                        description={deviceLabel(device, now)}
                        onPress={() => {
                          setDevices([
                            ...devices.filter((d) => d.id !== device.id),
                            device,
                          ]);
                          pick(false);
                          select(device);
                        }}
                      />
                    );
                  })}
                </View>
              )
            );
          })}
          {!candidates.length && <Note>No matching devices.</Note>}
        </ScrollView>
      </Detail>
    );
  }
  return (
    <>
      <Bar>
        <View style={common.fill} />
        {remote === null ? (
          <Tool
            icon="plus"
            label="Open simulator"
            onPress={() => {
              setQuery("");
              pick(true);
            }}
          />
        ) : (
          <Tool
            icon="refresh-cw"
            label="Refresh simulators"
            onPress={refresh}
          />
        )}
      </Bar>
      <ScrollView>
        {!devices.length && <Note>No simulator open.</Note>}
        {grouped(devices).map(([hostId, rows]) => {
          const connected = hostId === (remote?.hostId ?? "sample");
          return (
            <View key={hostId}>
              <Note>
                {connected ? computer.name : "Other computer · Not connected"}
              </Note>
              {rows.map((device) => (
                <View key={device.id} style={styles.line}>
                  <View style={common.fill}>
                    <Row
                      icon="smartphone"
                      label={device.name}
                      description={deviceLabel(device, now)}
                      onPress={
                        connected && !device.booting && !device.ended
                          ? () => select(device)
                          : undefined
                      }
                      tail={device.driven && !device.ended ? <Driver /> : null}
                    />
                  </View>
                  {remote === null && (
                    <Tool
                      icon="x"
                      label={
                        (device.ended ? "Dismiss " : "Close ") + device.name
                      }
                      onPress={() =>
                        setDevices(devices.filter((d) => d.id !== device.id))
                      }
                    />
                  )}
                </View>
              ))}
            </View>
          );
        })}
      </ScrollView>
    </>
  );
}

const styles = StyleSheet.create({
  line: { flexDirection: "row", alignItems: "center" },
  group: {
    flexDirection: "row",
    alignItems: "center",
    minHeight: 44,
    paddingHorizontal: 12,
    gap: 6,
  },
});
