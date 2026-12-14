import Feather from "@expo/vector-icons/Feather";
import { useCallback, useEffect, useState } from "react";
import {
  BackHandler,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  Text,
  View,
} from "react-native";
import type { ComputerClient } from "../../client";
import { common, useAppearance } from "../appearance";
import { AccountPanel } from "./account";
import { Application, SamplePreferences } from "./application";
import { Note, Picker, Row, rpc } from "./controls";
import { Search } from "../parts";
import { GettingStarted } from "./gettingStarted";
import { EnvironmentPanel } from "./environment";
import { HostPanel } from "./host";
import {
  areas,
  initialArea,
  sections,
  visibleSections,
  type Section,
} from "./sections";

interface Props {
  initialSection: Section | undefined;
  computer: ComputerClient;
  name: string;
  onSwitch: () => void;
  onSignOut: () => void;
  onStart: () => void;
  onClose: () => void;
}
interface Environment {
  id: string;
  label: string;
  kind: "team" | "personal" | "local";
}

const demoEnvironments: Environment[] = [
  { id: "personal", kind: "personal", label: "Personal" },
  { id: "team", kind: "team", label: "Design team" },
];

export function SettingsPage(props: Props) {
  return (
    <Settings
      key={
        props.computer.remote
          ? [props.computer.remote.userId, props.computer.remote.hostId].join(
              "/",
            )
          : "sample"
      }
      {...props}
    />
  );
}

function Settings({
  initialSection,
  computer,
  name,
  onSwitch,
  onSignOut,
  onClose,
  onStart,
}: Props) {
  const { colors } = useAppearance();
  const remote = computer.remote;
  const [section, setSection] = useState<Section | null>(
    initialSection ?? null,
  );
  const [area, setArea] = useState(
    initialSection ? initialArea(initialSection, "") : "",
  );
  const [query, setQuery] = useState("");
  const [environments, setEnvironments] = useState<Environment[]>(
    remote === null ? demoEnvironments : [],
  );
  const [bound, setBound] = useState<string | null>(
    remote === null ? "personal" : null,
  );
  const [pick, setPick] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [failed, setFailed] = useState(false);
  const [samples, setSamples] = useState<Record<string, string | boolean>>({});
  const retryEnvironments = () => {
    setFailed(false);
    setAttempt((n) => n + 1);
  };
  useEffect(() => {
    if (!remote) return;
    let current = true;
    void Promise.all([
      rpc(remote, "environment.list", {}),
      rpc(remote, "environment.host.read", {}),
      rpc(remote, "environment.status", {}),
    ]).then(
      ([list, host, status]) => {
        if (!current) return;
        const options: Environment[] = list.environments.map((e) => ({
          id: e.environmentId,
          label: e.label,
          kind: e.kind,
        }));
        if (status.principal === null)
          options.push({ id: "local", label: name, kind: "local" });
        setEnvironments(options);
        setBound(
          status.principal === null ? "local" : host.environment.environmentId,
        );
      },
      () => {
        if (current) setFailed(true);
      },
    );
    return () => {
      current = false;
    };
  }, [remote, name, attempt]);

  const selected =
    environments.find((e) => e.id === (pick ?? bound)) ?? environments[0];
  const group = sections.find(([label]) => label === section)?.[2];
  const open = (next: Section) => {
    setArea(initialArea(next, section === null ? query : ""));
    setSection(next);
  };
  const back = useCallback(() => {
    if (section !== null) setSection(null);
    else if (query) setQuery("");
    else onClose();
  }, [section, query, onClose]);
  useEffect(() => {
    const sub = BackHandler.addEventListener("hardwareBackPress", () => {
      back();
      return true;
    });
    return () => sub.remove();
  }, [back]);

  const options = visibleSections(selected?.kind === "team", query);
  const choices = section ? areas[section] : undefined;
  const groups = [...new Set(options.map(([, , g]) => g))];
  const page = (current: Section) => {
    switch (current) {
      case "Getting started":
        return (
          <GettingStarted
            key={bound}
            computer={computer}
            bound={bound}
            personalId={
              environments.find((e) => e.kind === "personal")?.id ?? null
            }
            onStart={onStart}
            open={(next) => {
              setPick(null);
              open(next);
            }}
          />
        );
      case "General":
      case "Appearance":
      case "Browser":
      case "Opening behavior":
      case "Alerts":
      case "Layout":
        return <Application section={current} area={area} remote={remote} />;
      case "Sessions":
      case "Usage":
      case "Credits":
      case "Delete account":
        return (
          <AccountPanel
            section={current}
            computer={computer}
            onSignOut={onSignOut}
          />
        );
      case "Overview":
      case "Worktrees":
      case "Diagnostics":
        return (
          <HostPanel
            section={current}
            remote={remote}
            area={area}
            name={name}
            onSwitch={onSwitch}
          />
        );
      default:
        return (
          <EnvironmentPanel
            section={current}
            remote={remote}
            area={area}
            environmentId={selected?.id ?? null}
            matchesHost={selected?.id === bound}
            open={open}
          />
        );
    }
  };
  return (
    <KeyboardAvoidingView
      behavior={Platform.OS === "ios" ? "padding" : undefined}
      style={[common.fill, { backgroundColor: colors.background }]}
    >
      <View
        style={{
          flexDirection: "row",
          alignItems: "center",
          paddingHorizontal: 8,
          borderBottomWidth: 1,
          borderColor: colors.border,
          minHeight: 50,
        }}
      >
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={section ? "Back to Settings" : "Close settings"}
          onPress={section ? back : onClose}
          style={({ pressed }) => [
            common.action,
            { flexDirection: "row", gap: 6, paddingHorizontal: 8 },
            pressed && common.pressed,
          ]}
        >
          <Feather name="chevron-left" size={20} color={colors.text} />
          <Text
            style={{
              color: section ? colors.muted : colors.text,
              fontSize: 16,
              fontWeight: "600",
            }}
          >
            Settings
          </Text>
        </Pressable>
        {section && (
          <>
            <Feather name="chevron-right" size={15} color={colors.muted} />
            <Text
              numberOfLines={1}
              style={{
                flex: 1,
                color: colors.text,
                fontSize: 16,
                fontWeight: "600",
                marginLeft: 8,
              }}
            >
              {section}
            </Text>
            <Pressable
              style={common.action}
              onPress={onClose}
              accessibilityLabel="Close settings"
              accessibilityRole="button"
            >
              <Feather name="x" size={19} color={colors.text} />
            </Pressable>
          </>
        )}
        {!section && remote === null && (
          <Text
            style={{
              color: colors.muted,
              fontSize: 11,
              marginLeft: "auto",
              marginRight: 8,
            }}
          >
            Sample
          </Text>
        )}
      </View>
      <SamplePreferences.Provider
        value={
          remote === null
            ? {
                values: samples,
                update: (key, value) =>
                  setSamples((old) => ({ ...old, [key]: value })),
              }
            : null
        }
      >
        <ScrollView
          keyboardShouldPersistTaps="handled"
          style={section ? { display: "none" } : common.fill}
          contentContainerStyle={{ padding: 16, paddingBottom: 36, gap: 12 }}
        >
          <Search
            value={query}
            change={setQuery}
            placeholder="Search settings"
          />
          {groups.map((g) => (
            <View key={g} style={{ gap: 3 }}>
              {g !== "Guide" && (
                <Text
                  accessibilityRole="header"
                  style={{
                    fontSize: 12,
                    fontWeight: "600",
                    letterSpacing: 0.7,
                    textTransform: "uppercase",
                    paddingHorizontal: 12,
                    color: colors.muted,
                    marginBottom: 5,
                  }}
                >
                  {g}
                </Text>
              )}
              {g === "Environment" &&
                !query &&
                (selected ? (
                  <Picker
                    label="Environment"
                    options={environments.map((e) => e.id)}
                    value={selected.id}
                    display={(id) =>
                      environments.find((e) => e.id === id)?.label ?? ""
                    }
                    onChange={setPick}
                  />
                ) : failed ? (
                  <Row
                    label="Retry loading environments"
                    icon="refresh-cw"
                    onPress={retryEnvironments}
                  />
                ) : (
                  <Note>Loading environments…</Note>
                ))}
              {g === "Hosts" && !query && (
                <Row icon="monitor" label={name} onPress={onSwitch} />
              )}
              <View style={{ marginLeft: g === "Hosts" && !query ? 16 : 0 }}>
                {options
                  .filter(([, , group]) => group === g)
                  .map(([label, icon]) => (
                    <Row
                      key={label}
                      icon={icon}
                      label={label}
                      onPress={() => open(label)}
                    />
                  ))}
              </View>
              {!query && g !== "Hosts" && g !== "Environment" && (
                <View
                  style={{
                    marginHorizontal: -16,
                    marginTop: 6,
                    height: 1,
                    backgroundColor: colors.border,
                  }}
                />
              )}
            </View>
          ))}
          {options.length === 0 && <Note>No settings found.</Note>}
        </ScrollView>
        {section && (
          <ScrollView
            key={section}
            keyboardShouldPersistTaps="handled"
            style={common.fill}
            contentContainerStyle={{
              paddingHorizontal: 16,
              paddingTop: 24,
              paddingBottom: 48,
              gap: 20,
            }}
          >
            <View style={{ gap: 6 }}>
              <Text
                accessibilityRole="header"
                style={{ fontSize: 24, fontWeight: "600", color: colors.text }}
              >
                {section}
              </Text>
              {group === "Environment" && selected && (
                <Note>{selected.label}</Note>
              )}
              {group === "Hosts" && (
                <Note>
                  {[environments.find((e) => e.id === bound)?.label, name]
                    .filter(Boolean)
                    .join(" › ")}
                </Note>
              )}
            </View>
            {choices && (
              <Picker
                label={section + " area"}
                options={choices}
                value={area}
                onChange={setArea}
              />
            )}
            {group === "Environment" && !selected ? (
              failed ? (
                <Row
                  label="Retry loading environments"
                  icon="refresh-cw"
                  onPress={retryEnvironments}
                />
              ) : (
                <Note>Loading environments…</Note>
              )
            ) : (
              page(section)
            )}
          </ScrollView>
        )}
      </SamplePreferences.Provider>
    </KeyboardAvoidingView>
  );
}
