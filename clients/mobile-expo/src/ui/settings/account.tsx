import { useState } from "react";
import { Alert, Linking, Text, View } from "react-native";
import type { ComputerClient } from "../../client";
import { useAppearance } from "../appearance";
import { Group, Note, Picker, Read, Row, rpc } from "./controls";

export function Usage({
  computer,
  taskId,
}: {
  computer: ComputerClient;
  taskId?: string;
}) {
  const { remote } = computer;
  const [period, setPeriod] = useState("7 days");
  const [host, setHost] = useState("All hosts");
  const [metric, setMetric] = useState("Tokens");
  const days = Number.parseInt(period, 10);
  const { colors } = useAppearance();
  return (
    <>
      <Note>Token and cost usage across agents.</Note>
      <Picker
        label="Host"
        options={["All hosts", computer.name]}
        value={host}
        onChange={setHost}
      />
      <View style={{ flexDirection: "row", gap: 10, flexWrap: "wrap" }}>
        <Picker
          label="Period"
          options={["1 day", "7 days", "30 days", "90 days"]}
          value={period}
          onChange={setPeriod}
        />
        <Picker
          label="Measure"
          options={["Tokens", "Cost"]}
          value={metric}
          onChange={setMetric}
        />
      </View>
      <Read
        key={period + host}
        label="usage"
        load={async () => {
          if (remote === null)
            return {
              local: false,
              tasks: taskId ? 1 : Math.min(days * 2, 12),
              agents: days * 3,
              unpriced: 0,
              rows: [
                { name: "Codex", tokens: 8430 * days, cost: days * 0.09 },
                { name: "Claude Code", tokens: 4510 * days, cost: days * 0.05 },
              ],
            };
          const { summary, servedBy, coverage } = await rpc(
            remote,
            "host.usage.summary",
            {
              windowDays: days,
              timezone:
                Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC",
              epicId: taskId ?? null,
              owner: { kind: "mine" },
              hostId: host === "All hosts" ? null : remote.hostId,
            },
          );
          const byModel = new Map<
            string,
            { name: string; tokens: number; cost: number }
          >();
          for (const bucket of summary.buckets) {
            const name = bucket.harnessId + " · " + bucket.model;
            const row = byModel.get(name) ?? { name, tokens: 0, cost: 0 };
            row.tokens += Object.values(bucket.tokens).reduce(
              (a, b) => a + b,
              0,
            );
            row.cost += bucket.knownCostUsd;
            byModel.set(name, row);
          }
          return {
            local: servedBy === "local",
            tasks: summary.distinctEpicCount,
            agents: summary.distinctChatCount,
            unpriced: coverage.unpricedTokenCount,
            rows: [...byModel.values()],
          };
        }}
      >
        {({ local, tasks, agents, unpriced, rows }, refresh) => {
          const measure = (row: { cost: number; tokens: number }) =>
            metric === "Cost" ? row.cost : row.tokens;
          const format = (value: number) =>
            metric === "Cost" ? "$" + value.toFixed(2) : value.toLocaleString();
          const total = rows.reduce((sum, row) => sum + measure(row), 0);
          return (
            <>
              {local && <Note>Showing usage from {computer.name} only.</Note>}
              <Group>
                <View style={{ padding: 16, gap: 8 }}>
                  <Note>
                    {metric === "Cost" ? "Known cost" : "Total tokens"}
                  </Note>
                  <Text
                    style={{
                      fontSize: 30,
                      fontWeight: "600",
                      color: colors.text,
                    }}
                  >
                    {format(total)}
                  </Text>
                  <Note>
                    {tasks} {tasks === 1 ? "task" : "tasks"} · {agents} agents
                  </Note>
                  {unpriced > 0 && (
                    <Note>
                      {unpriced.toLocaleString()} tokens have no price.
                    </Note>
                  )}
                </View>
              </Group>
              <Group title="By model">
                {rows.length === 0 && <Row label="No usage in this period." />}
                {rows.map((row) => (
                  <View key={row.name} style={{ padding: 14, gap: 8 }}>
                    <Note>
                      {row.name} · {format(measure(row))}
                    </Note>
                    <View
                      style={{
                        backgroundColor: colors.surface,
                        borderRadius: 4,
                        height: 6,
                      }}
                    >
                      <View
                        style={{
                          backgroundColor: colors.primary,
                          borderRadius: 4,
                          height: 6,
                          width: `${total ? (measure(row) / total) * 100 : 0}%`,
                        }}
                      />
                    </View>
                  </View>
                ))}
              </Group>
              <Row label="Refresh usage" icon="refresh-cw" onPress={refresh} />
            </>
          );
        }}
      </Read>
    </>
  );
}

function DeleteAccount({ computer }: { computer: ComputerClient }) {
  const request = () =>
    Alert.alert(
      "Request account deletion?",
      "We will open a short form to confirm your request. Your account stays active until our team completes the deletion.",
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Continue",
          style: "destructive",
          onPress: () => {
            if (computer.remote === null) {
              Alert.alert("Sample account", "No request was sent.");
              return;
            }
            // The form is external. Leave the address fields for the person to fill in.
            void Linking.openURL(
              "https://docs.google.com/forms/d/e/1FAIpQLScT3D5fygNGY-sg3ZJh682itv_YBXGUSsacBG3_RXocL5wG4g/viewform",
            ).catch(() => Alert.alert("Couldn’t open the request form."));
          },
        },
      ],
    );
  return (
    <>
      <Note>
        Permanently delete your Traycer account and all associated data.
      </Note>
      <Group>
        <View style={{ padding: 16, gap: 14 }}>
          <Note>
            Deleting your account removes your profile, sessions, tasks, agents
            and generated documents from Traycer. This cannot be undone.
          </Note>
          <Note>
            Requests are processed by our team within 30 days. You will receive
            a confirmation email at the address on your account when the
            deletion is complete.
          </Note>
        </View>
        <Row label="Request account deletion" destructive onPress={request} />
        {computer.remote && computer.accountReads && (
          <Read load={computer.accountReads.user} label="account">
            {(user) =>
              user.user.email ? (
                <Row label={`Signed in as ${user.user.email}`} />
              ) : null
            }
          </Read>
        )}
      </Group>
    </>
  );
}

export function AccountPanel({
  section,
  computer,
  onSignOut,
}: {
  section: "Usage" | "Credits" | "Sessions" | "Delete account";
  computer: ComputerClient;
  onSignOut: () => void;
}) {
  const { remote, accountReads } = computer;
  if (section === "Usage") return <Usage computer={computer} />;
  if (section === "Delete account")
    return <DeleteAccount computer={computer} />;
  if (section === "Sessions")
    return (
      <>
        <Note>
          Review where your account is signed in and remove access you no longer
          recognize.
        </Note>
        <Group title="Signed-in sessions">
          {remote === null ? (
            <>
              <Row label="This session" detail="Mobile" icon="smartphone" />
              <Row label={computer.name} detail="Desktop" icon="monitor" />
            </>
          ) : accountReads ? (
            <Read load={accountReads.sessions} label="sessions">
              {(sessions, refresh) => (
                <>
                  {!sessions.length && (
                    <Row label="No signed-in sessions found." />
                  )}
                  {[...sessions]
                    .sort(
                      (a, b) =>
                        Number(b.current) - Number(a.current) ||
                        Date.parse(b.lastSeenAt) - Date.parse(a.lastSeenAt),
                    )
                    .map((session) => (
                      <Row
                        key={session.familyId}
                        label={
                          session.current
                            ? "This session"
                            : session.displayLabel || "Session"
                        }
                        icon={
                          session.clientKind === "mobile"
                            ? "smartphone"
                            : "monitor"
                        }
                        detail={[
                          session.platform ?? session.clientKind,
                          session.location,
                          session.revoked
                            ? "Signed out"
                            : new Date(session.lastSeenAt).toLocaleString(),
                        ]
                          .filter(Boolean)
                          .join(" · ")}
                      />
                    ))}
                  <Row
                    label="Refresh sessions"
                    icon="refresh-cw"
                    onPress={refresh}
                  />
                </>
              )}
            </Read>
          ) : (
            <Row label="Sessions unavailable" />
          )}
        </Group>
        <Group>
          <Row
            label="Sign out on this device"
            icon="log-out"
            onPress={onSignOut}
          />
        </Group>
      </>
    );
  return (
    <>
      <Note>Credits pay for your sandboxes.</Note>
      {remote === null ? (
        <Group>
          <Row label="120 credits left" icon="database" />
        </Group>
      ) : accountReads ? (
        <Read label="credits" load={accountReads.user}>
          {(user, refresh) => {
            const sub = user.userSubscription;
            const plan = Math.max(
              0,
              (sub?.totalPlanCredits ?? 0) -
                (sub?.credit?.consumedFromPlan ?? 0),
            );
            const bonus =
              (sub?.credit?.bonusCredits ?? 0) -
              (sub?.credit?.consumedFromBonus ?? 0);
            const bundle = sub?.bundleSummary;
            const balance = Math.max(
              0,
              plan +
                bonus +
                Math.min(
                  bundle?.bundleTotal ?? 0,
                  bundle?.bundleRemaining ?? 0,
                ),
            );
            const held = user.campaignCredits ?? [];
            return (
              <>
                <Group>
                  <Row
                    label={`${balance.toLocaleString()} credits left`}
                    icon="database"
                  />
                  <Row
                    label="Refresh credits"
                    icon="refresh-cw"
                    onPress={refresh}
                  />
                </Group>
                <Read label="credit offers" load={accountReads.offers}>
                  {(offers) => {
                    const available = offers.filter(
                      (offer) =>
                        offer.claim !== "revoked" &&
                        !held.some((item) => item.campaignId === offer.id),
                    );
                    if (!available.length && !held.length) return null;
                    return (
                      <Group title="Credit offers">
                        {held.map((offer) => (
                          <Row
                            key={offer.campaignId}
                            label={offer.name}
                            detail={`${offer.remainingCredits} of ${offer.grantCredits} credits`}
                          />
                        ))}
                        {available.map((offer) => (
                          <Row
                            key={offer.id}
                            label={offer.name}
                            detail={
                              offer.claim === "sold_out"
                                ? "Sold out"
                                : `${offer.remainingCredits ?? offer.grantCredits} credits · Ends ${new Date(offer.endsAt).toLocaleDateString()}`
                            }
                          />
                        ))}
                      </Group>
                    );
                  }}
                </Read>
              </>
            );
          }}
        </Read>
      ) : (
        <Note>Couldn’t read your credits.</Note>
      )}
    </>
  );
}
