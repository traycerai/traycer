import { useState } from "react";
import { View } from "react-native";
import {
  PROVIDER_DISPLAY_NAMES,
  type ProviderCliState,
  type ProviderId,
} from "@traycer/protocol/host/provider-schemas";
import { Preference } from "./application";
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

const labels = {
  account: "Account",
  usage: "Profiles & Limits",
  general: "CLI & Args",
  env: "Env",
  permissions: "Permissions",
  modelProviders: "Model Providers",
  mcp: "MCP",
  plugins: "Plugins",
  skills: "Skills",
};
type Tab = keyof typeof labels;
const order: readonly Tab[] = [
  "account",
  "usage",
  "general",
  "env",
  "permissions",
  "modelProviders",
  "mcp",
  "plugins",
  "skills",
];

function ProviderDetail({
  remote,
  provider,
  tab,
}: {
  remote: Remote;
  provider: ProviderCliState;
  tab: Tab;
}) {
  const { providerId } = provider;
  switch (tab) {
    case "account":
      return (
        <Row
          label="API key"
          detail={provider.apiKey.configured ? "Configured" : "Not configured"}
        />
      );
    case "usage":
      return provider.profiles.length ? (
        <>
          {provider.profiles.map((profile) => (
            <Row
              key={profile.profileId}
              label={profile.label}
              detail={profile.enabled ? "Enabled" : "Disabled"}
            />
          ))}
        </>
      ) : (
        <Row label="No profiles." />
      );
    case "env":
      return provider.envOverrides.length ? (
        <>
          {provider.envOverrides.map((entry) => (
            <Row
              key={entry.key}
              label={entry.key}
              detail={entry.value === null ? "Unset" : "Set"}
            />
          ))}
        </>
      ) : (
        <Row label="No overrides." />
      );
    case "general":
      return provider.candidates.length ? (
        <>
          {provider.candidates.map((entry, index) => (
            <Row
              key={index}
              label={entry.path || entry.kind}
              detail={
                entry.available ? (entry.version ?? "Available") : "Unavailable"
              }
            />
          ))}
        </>
      ) : (
        <Row label="No installations found." />
      );
    case "permissions":
      return <Row label="Auto mode judge" detail={provider.autoJudge} />;
    case "modelProviders":
      return (
        <Read
          label="model providers"
          load={() =>
            rpc(remote, "providers.listModelProviders", { providerId })
          }
        >
          {({ result }) =>
            result.ok ? (
              result.providers.map((item) => (
                <Row
                  key={item.id}
                  label={item.name}
                  detail={item.connected ? "Connected" : "Not connected"}
                />
              ))
            ) : (
              <Row label="Couldn’t load model providers." />
            )
          }
        </Read>
      );
    case "mcp":
    case "plugins":
    case "skills":
      return (
        <Read
          label={labels[tab]}
          load={() =>
            rpc(remote, "providers.list", {
              native: {
                kind: tab,
                providerId,
                scope: "global",
                workspaceRoot: null,
              },
            })
          }
        >
          {({ native }) => {
            if (!native?.ok)
              return <Row label={`Couldn’t load ${labels[tab]}.`} />;
            switch (native.kind) {
              case "mcp":
                return native.servers.length ? (
                  native.servers.map((server) => (
                    <Row
                      key={server.name}
                      label={server.name}
                      detail={
                        server.enabled
                          ? `${server.tools.length} tools`
                          : "Disabled"
                      }
                    />
                  ))
                ) : (
                  <Row label="No MCP servers." />
                );
              case "plugins":
                return native.plugins.length ? (
                  native.plugins.map((plugin) => (
                    <Row
                      key={plugin.id}
                      label={plugin.name}
                      detail={
                        plugin.enabled
                          ? (plugin.version ?? "Enabled")
                          : "Disabled"
                      }
                    />
                  ))
                ) : (
                  <Row label="No plugins." />
                );
              case "skills":
                return native.skills.length ? (
                  native.skills.map((skill) => (
                    <Row
                      key={skill.path}
                      label={skill.name}
                      detail={skill.description}
                    />
                  ))
                ) : (
                  <Row label="No skills." />
                );
              default:
                return <Row label="Unavailable" />;
            }
          }}
        </Read>
      );
  }
}

export function Providers({
  section,
  remote,
}: {
  section: "Providers" | "Connectors" | "Skills";
  remote: Remote | null;
}) {
  const [picked, setPicked] = useState<ProviderId | null>(null);
  const [choice, setChoice] = useState<Tab | null>(null);
  const { save, saving } = useSave();
  const only =
    section === "Connectors" ? "mcp" : section === "Skills" ? "skills" : null;
  const demoIds: ProviderId[] = ["codex", "claude-code", "opencode"];
  return (
    <>
      <Note>
        {section === "Providers"
          ? "Sign-ins, keys and tools for each coding agent."
          : section === "Skills"
            ? "The skills each coding agent can use."
            : "The MCP servers each coding agent can use."}
      </Note>
      <Read
        label="providers"
        load={async () =>
          remote === null
            ? null
            : (await rpc(remote, "providers.list", { native: null })).providers
        }
      >
        {(rows, refresh) => {
          const ids =
            rows === null
              ? demoIds
              : rows
                  .filter(
                    (row) =>
                      only === null ||
                      row.nativeCapabilities.supportedTabs.includes(only),
                  )
                  .map((row) => row.providerId);
          const id = picked && ids.includes(picked) ? picked : ids[0];
          if (!id)
            return <Note>No providers on this host support this page.</Note>;
          const provider = rows?.find((row) => row.providerId === id);
          const tabs = order.filter((tab) => {
            if (only !== null) return tab === only;
            if (!provider) return tab !== "account" && tab !== "modelProviders";
            if (tab === "account") return provider.apiKey.supported;
            if (tab === "permissions") return provider.autoJudge !== undefined;
            return provider.nativeCapabilities.supportedTabs.includes(tab);
          });
          const tab = choice && tabs.includes(choice) ? choice : tabs[0];
          const name = PROVIDER_DISPLAY_NAMES[id];
          return (
            <>
              <Picker
                label="Provider"
                value={id}
                options={ids}
                display={(value) => PROVIDER_DISPLAY_NAMES[value]}
                onChange={setPicked}
              />
              {only === null && (
                <Group>
                  {remote === null ? (
                    <Preference label={name} checked />
                  ) : (
                    provider && (
                      <View pointerEvents={saving ? "none" : "auto"}>
                        <Toggle
                          label={name}
                          value={provider.enabled}
                          onChange={(enabled) =>
                            void save(
                              () =>
                                rpc(remote, "providers.setEnabled", {
                                  providerId: id,
                                  profileAction: null,
                                  enabled,
                                }),
                              refresh,
                            )
                          }
                        />
                      </View>
                    )
                  )}
                </Group>
              )}
              {tabs.length > 1 && (
                <Picker
                  label="Provider settings"
                  value={tab}
                  options={tabs}
                  display={(key) => labels[key]}
                  onChange={setChoice}
                />
              )}
              {tab && (
                <Group title={labels[tab]}>
                  {remote === null ? (
                    <SampleDetail tab={tab} name={name} />
                  ) : (
                    provider && (
                      <ProviderDetail
                        key={id + tab}
                        provider={provider}
                        tab={tab}
                        remote={remote}
                      />
                    )
                  )}
                </Group>
              )}
            </>
          );
        }}
      </Read>
    </>
  );
}

function SampleDetail({ tab, name }: { tab: Tab; name: string }) {
  switch (tab) {
    case "skills":
      return (
        <>
          <Preference label="Review changes" checked />
          <Preference label="Write tests" checked />
        </>
      );
    case "mcp":
      return (
        <>
          <Preference label="GitHub" checked />
          <Preference label="Linear" />
        </>
      );
    case "usage":
      return (
        <Row label="Personal" detail={name + " · Signed in"} icon="user" />
      );
    case "general":
      return <Row label={name} detail="Bundled" />;
    case "permissions":
      return <Preference label="Auto mode judge" options={["Traycer", name]} />;
    case "env":
      return <Row label="No overrides." />;
    default:
      return <Row label="No plugins." />;
  }
}
