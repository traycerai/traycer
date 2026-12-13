import { useState } from "react";
import { Alert, TextInput, View } from "react-native";
import { useAppearance } from "../appearance";
import { Archive, Preference } from "./application";
import {
  Group,
  Note,
  Read,
  Row,
  Toggle,
  rpc,
  useSave,
  type Remote,
} from "./controls";
import { Providers } from "./providers";
import type { Section } from "./sections";

function Permissions({
  area,
  remote,
}: {
  area: string;
  remote: Remote | null;
}) {
  const { save, saving } = useSave();
  switch (area) {
    case "Judge":
      return (
        <Group title="Auto mode judge">
          {remote === null ? (
            <Preference
              label="Judge"
              options={["Automatic", "Codex", "Claude Code"]}
            />
          ) : (
            <Read label="judge" load={() => rpc(remote, "autoJudge.get", {})}>
              {({ selection, blocked }) => (
                <Row
                  label={selection ? selection.model : "Automatic"}
                  detail={blocked ? "Unavailable" : selection?.harnessId}
                />
              )}
            </Read>
          )}
        </Group>
      );
    case "Rules":
      return (
        <Group title="Your rules">
          {remote === null ? (
            <Row label="No rules added." />
          ) : (
            <Read label="rules" load={() => rpc(remote, "autoPolicy.get", {})}>
              {(data) => (
                <Row
                  label="Auto mode"
                  detail={data.body || "No rules added."}
                />
              )}
            </Read>
          )}
        </Group>
      );
    case "Activity":
      return (
        <Group title="Recent decisions">
          {remote === null ? (
            <Row label="No recent decisions." />
          ) : (
            <Read
              load={() => rpc(remote, "autoJudge.listRecent", { limit: 30 })}
              label="recent decisions"
            >
              {({ entries }) =>
                entries.length ? (
                  entries.map((entry) => (
                    <Row
                      key={entry.id}
                      label={entry.toolName + " · " + entry.outcome}
                      detail={[
                        entry.chatTitle,
                        entry.reason,
                        new Date(entry.at).toLocaleString(),
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                    />
                  ))
                ) : (
                  <Row label="No recent decisions." />
                )
              }
            </Read>
          )}
        </Group>
      );
    case "Browser":
      return (
        <Group title="Browser">
          {remote === null ? (
            <Preference label="Allow agents to use the browser" />
          ) : (
            <Read
              label="browser permissions"
              load={() => rpc(remote, "config.browser.get", {})}
            >
              {(data, refresh) => (
                <View pointerEvents={saving ? "none" : "auto"}>
                  <Toggle
                    label="Allow agents to use the browser"
                    detail="Applies to agents on this computer."
                    value={data.agentAccess}
                    onChange={(agentAccess) =>
                      void save(
                        () =>
                          rpc(remote, "config.browser.set", { agentAccess }),
                        refresh,
                      )
                    }
                  />
                </View>
              )}
            </Read>
          )}
        </Group>
      );
    default:
      return (
        <>
          <Group>
            <Preference
              label="New conversations start in"
              detail="This app only"
              options={["Auto", "Full access"]}
            />
          </Group>
          <Group title="What each mode runs without asking">
            <Row
              label="Auto"
              detail="A judge reviews commands before they run."
            />
            <Row
              label="Full access"
              detail="Agents can run commands without asking."
            />
          </Group>
        </>
      );
  }
}

function Routing({ remote, area }: { remote: Remote | null; area: string }) {
  const { save, saving } = useSave();
  return (
    <Read
      label="model routing"
      load={async () =>
        remote === null ? null : rpc(remote, "providers.fallbackPolicy.get", {})
      }
    >
      {(data, refresh) => {
        if (data?.storedPolicyUnreadable)
          return <Note>Couldn’t read your model routing settings.</Note>;
        const policy = data?.policy;
        return (
          <>
            <Group>
              {remote === null ? (
                <Preference label="Route automatically" checked />
              ) : (
                policy &&
                (data?.source === "team" ? (
                  <Row
                    label="Route automatically"
                    detail={
                      policy.enabled ? "On · Team policy" : "Off · Team policy"
                    }
                  />
                ) : (
                  <View pointerEvents={saving ? "none" : "auto"}>
                    <Toggle
                      label="Route automatically"
                      value={policy.enabled}
                      onChange={(enabled) =>
                        void save(
                          () =>
                            rpc(remote, "providers.fallbackPolicy.set", {
                              policy: { ...policy, enabled },
                            }),
                          refresh,
                        )
                      }
                    />
                  </View>
                ))
              )}
            </Group>
            {area === "Plan" && (
              <>
                <Group title="Plan">
                  {(
                    policy?.ladder ?? ["profile", "tier", "wait", "notify"]
                  ).map((step) => (
                    <Row
                      key={step}
                      label={
                        step === "profile"
                          ? "Switch to another profile"
                          : step === "tier"
                            ? "Try an equivalent model"
                            : step === "wait"
                              ? "Wait for the limit to reset"
                              : "Notify me"
                      }
                    />
                  ))}
                  {policy?.ladder.length === 0 && (
                    <Row label="No steps configured." />
                  )}
                </Group>
                <Group title="Behavior">
                  {policy ? (
                    <>
                      <Row
                        label="Time to cancel a switch"
                        detail={policy.graceWindowSeconds + " seconds"}
                      />
                      <Row
                        label="Longest wait for a usage limit to reset"
                        detail={policy.maxWaitMinutes + " min"}
                      />
                    </>
                  ) : (
                    <>
                      <Preference
                        label="Time to cancel a switch"
                        options={["30 seconds", "60 seconds"]}
                      />
                      <Preference
                        label="Longest wait for a usage limit to reset"
                        options={["1 hour", "2 hours"]}
                      />
                    </>
                  )}
                </Group>
              </>
            )}
            {area === "Equivalent models" && (
              <Group title={area}>
                {policy?.tierGroups.length ? (
                  policy.tierGroups.map((tier) => (
                    <Row
                      key={tier.id}
                      label={tier.id}
                      detail={tier.candidates
                        .map((c) => c.modelFamily)
                        .join(" · ")}
                    />
                  ))
                ) : (
                  <Row label="No equivalent models configured." />
                )}
              </Group>
            )}
            {area === "Overrides" && (
              <Group title={area}>
                {Object.keys(policy?.reasonOverrides ?? {}).length ? (
                  Object.entries(policy?.reasonOverrides ?? {}).map(
                    ([reason, steps]) => (
                      <Row
                        key={reason}
                        label={reason}
                        detail={
                          Array.isArray(steps) ? steps.join(" · ") : "Off"
                        }
                      />
                    ),
                  )
                ) : (
                  <Row label="No overrides." />
                )}
              </Group>
            )}
          </>
        );
      }}
    </Read>
  );
}

function GuideEditor({
  content,
  remote,
  refresh,
}: {
  content: string;
  remote: Remote | null;
  refresh: () => void;
}) {
  const [draft, setDraft] = useState(content);
  const [saved, setSaved] = useState(content);
  const { colors } = useAppearance();
  const { save, saving } = useSave();
  return (
    <Group>
      <TextInput
        multiline
        accessibilityLabel="Agent selection guide"
        value={draft}
        editable={!saving}
        onChangeText={setDraft}
        style={{
          color: colors.text,
          padding: 16,
          minHeight: 210,
          textAlignVertical: "top",
          fontSize: 15,
          lineHeight: 22,
        }}
      />
      {draft !== saved && (
        <Row
          label={saving ? "Saving…" : "Save changes"}
          icon="save"
          onPress={() => {
            if (!remote) {
              setSaved(draft);
              return;
            }
            Alert.alert(
              "Save selection guide?",
              "This replaces the guide agents use for new work.",
              [
                { text: "Cancel", style: "cancel" },
                {
                  text: "Save",
                  onPress: () =>
                    void save(
                      () =>
                        rpc(remote, "agent.selectionGuide.setGlobal", {
                          content: draft,
                        }),
                      refresh,
                    ),
                },
              ],
            );
          }}
        />
      )}
    </Group>
  );
}

function EnvironmentDirectory({
  section,
  remote,
  environmentId,
}: {
  section: "Secrets" | "Sandboxes" | "Members";
  remote: Remote | null;
  environmentId: string;
}) {
  const [cursor, setCursor] = useState<string | null>(null);
  if (section === "Secrets")
    return (
      <Group title="Secrets">
        {remote === null ? (
          <Row label="No secrets added." />
        ) : (
          <Read
            label="secrets"
            load={() =>
              rpc(remote, "environment.secrets.list", { environmentId })
            }
          >
            {({ secrets }) =>
              secrets.length ? (
                secrets.map((secret) => (
                  <Row
                    label={secret.name}
                    key={secret.secretId}
                    icon="lock"
                    detail={secret.kind}
                  />
                ))
              ) : (
                <Row label="No secrets added." />
              )
            }
          </Read>
        )}
      </Group>
    );
  if (section === "Members")
    return (
      <Group title="Members">
        {remote === null ? (
          <>
            <Row label="You" detail="Admin" />
            <Row label="Designer" detail="Editor" />
          </>
        ) : (
          <Read
            key={cursor}
            label="members"
            load={() =>
              rpc(remote, "environment.members", { environmentId, cursor })
            }
          >
            {({ members, nextCursor }) => (
              <>
                {members.map((member) => (
                  <Row
                    key={member.userId}
                    icon="user"
                    label={member.displayName ?? member.email ?? "Member"}
                    detail={[
                      member.effectiveRole,
                      member.inviteState === "pending" ? "Invited" : null,
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  />
                ))}
                {cursor !== null && (
                  <Row label="First page" onPress={() => setCursor(null)} />
                )}
                {nextCursor !== null && (
                  <Row
                    label="Next page"
                    onPress={() => setCursor(nextCursor)}
                  />
                )}
              </>
            )}
          </Read>
        )}
      </Group>
    );
  return (
    <Group title="Sandboxes">
      {remote === null ? (
        <Row label="Development" detail="Stopped" icon="cloud" />
      ) : (
        <Read
          label="sandboxes"
          load={() => rpc(remote, "environment.host.list", { environmentId })}
        >
          {({ hosts }) => {
            const sandboxes = hosts.filter((host) => host.kind === "sandbox");
            return sandboxes.length ? (
              sandboxes.map((host) => (
                <Row
                  key={host.hostId}
                  label={host.hostLabel ?? "Sandbox"}
                  detail={host.reachable ? "Online" : "Offline"}
                  icon="cloud"
                />
              ))
            ) : (
              <Row label="No sandboxes." />
            );
          }}
        </Read>
      )}
    </Group>
  );
}

export function EnvironmentPanel({
  section,
  remote,
  area,
  environmentId,
  matchesHost,
  open,
}: {
  section: Section;
  remote: Remote | null;
  area: string;
  environmentId: string | null;
  matchesHost: boolean;
  open: (section: Section) => void;
}) {
  const { save, saving } = useSave();
  const [progress, setProgress] = useState<string | null>(null);
  if (
    environmentId === "local" &&
    ["Connectors", "Skills", "Sandboxes", "Storage", "Secrets"].includes(
      section,
    )
  )
    return (
      <Group>
        <Row
          label="Move this computer to Personal"
          detail="So your settings follow you to every computer and sandbox."
          onPress={() => open("Overview")}
        />
      </Group>
    );
  if (
    environmentId !== null &&
    (section === "Members" || section === "Secrets" || section === "Sandboxes")
  )
    return (
      <EnvironmentDirectory
        section={section}
        remote={remote}
        environmentId={environmentId}
      />
    );
  if (
    remote &&
    !matchesHost &&
    !(section === "Permissions" && area === "Modes")
  )
    return (
      <Note>Choose a computer in this environment to view these settings.</Note>
    );
  switch (section) {
    case "Providers":
    case "Skills":
    case "Connectors":
      return <Providers section={section} remote={remote} />;
    case "Permissions":
      return <Permissions key={area} area={area} remote={remote} />;
    case "Model routing":
      return <Routing area={area} remote={remote} />;
    case "Agents":
      return (
        <>
          <Note>
            The guide agents read when they pick a coding agent, model and
            effort for work they hand off.
          </Note>
          <Read
            label="agent selection guide"
            load={async () =>
              remote === null
                ? "Choose an agent based on the task and the models available."
                : (await rpc(remote, "agent.selectionGuide.getGlobal", {}))
                    .content
            }
          >
            {(content, refresh) => (
              <GuideEditor
                content={content}
                refresh={refresh}
                remote={remote}
              />
            )}
          </Read>
        </>
      );
    case "Memories": {
      const label = "Let agents use and update common memory";
      return (
        <>
          <Note>What your agents carry from one task to the next.</Note>
          <Group>
            {remote === null ? (
              <Preference label={label} checked />
            ) : (
              <Read
                label="memories"
                load={() => rpc(remote, "config.agentMemories.get", {})}
              >
                {(data, refresh) => (
                  <View pointerEvents={saving ? "none" : "auto"}>
                    <Toggle
                      label={label}
                      detail="Turning this off keeps saved memories."
                      value={data.enabled}
                      onChange={(enabled) =>
                        void save(async () => {
                          const result = await rpc(
                            remote,
                            "config.agentMemories.set",
                            { enabled },
                          );
                          setProgress(
                            result.state === "queued"
                              ? "Waiting to sync."
                              : result.state === "saved"
                                ? "Saved. Waiting for this computer to apply the change."
                                : null,
                          );
                        }, refresh)
                      }
                    />
                  </View>
                )}
              </Read>
            )}
          </Group>
          {progress && <Note>{progress}</Note>}
          <Group>
            <Row label="Provider memories" onPress={() => open("Providers")} />
          </Group>
        </>
      );
    }
    case "Variables & shells":
      return (
        <>
          <Group title="Terminal shell · New terminals">
            {remote === null ? (
              <Preference
                label="Shell"
                options={["System default", "zsh", "bash"]}
              />
            ) : (
              <Read
                label="terminal shell"
                load={() => rpc(remote, "config.shell.get", {})}
              >
                {(settings) => (
                  <Row
                    label={settings.path}
                    detail={
                      settings.synthesised
                        ? "System default"
                        : settings.args.join(" ")
                    }
                  />
                )}
              </Read>
            )}
          </Group>
          <Group title="Variables · After restart">
            {remote === null ? (
              <Row label="No variables." />
            ) : (
              <Read
                label="variables"
                load={() => rpc(remote, "config.env.list", {})}
              >
                {({ entries }) =>
                  entries.length ? (
                    entries.map((entry) => (
                      <Row
                        key={entry.key}
                        label={entry.key}
                        detail={entry.value === null ? "Unset" : "Set"}
                      />
                    ))
                  ) : (
                    <Row label="No variables." />
                  )
                }
              </Read>
            )}
          </Group>
        </>
      );
    case "Storage":
      return (
        <>
          <Group title="Tasks you haven't used lately">
            <Preference
              label="When"
              options={["30 days", "60 days", "90 days"]}
            />
          </Group>
          <Group title="Agents">
            <Archive remote={remote} />
            <Preference label="Archived agents" options={["Keep", "Remove"]} />
          </Group>
          <Group title="File edit snapshots">
            <Row label="File edit snapshots" onPress={() => open("Overview")} />
          </Group>
        </>
      );
    default:
      return <Note>Choose an environment in Settings.</Note>;
  }
}
