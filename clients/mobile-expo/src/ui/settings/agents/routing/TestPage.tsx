import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import {
  ROUTING_PROBLEMS,
  type RoutingProblem,
} from "@/components/settings/model-routing/routing-test-model";
import type { HostRpcRegistry } from "@/lib/host";
import { useAppearance } from "../../../appearance";
import { Choice, Group, Note, Page, Row } from "../../controls";
import { Line } from "./Line";
import { ModelPicker } from "./ModelPicker";
import { useRouting, useRoutingPages, type Routing } from "./session";
import { defaultTestCandidate, useTestAnswer } from "./test-answer";

const LOCAL_ACCOUNT = "computer";
const ACCOUNT_PREFIX = "account:";
const accountValue = (profileId: string | null): string =>
  profileId === null ? LOCAL_ACCOUNT : `${ACCOUNT_PREFIX}${profileId}`;

const testedCandidate = ({ tested, draft, catalogs }: Routing) =>
  tested ?? defaultTestCandidate(draft, catalogs);

/** Where a chat would go, if its model had a problem now. */
export function TestPage() {
  const { computer } = useRouting();
  return (
    <Page>
      {computer.client === null || !computer.canSimulate ? (
        <Note>No computer is online</Note>
      ) : (
        <Test client={computer.client} />
      )}
    </Page>
  );
}

function Test({ client }: { client: HostClient<HostRpcRegistry> }) {
  const routing = useRouting();
  const pages = useRoutingPages();
  const [account, setAccount] = useState<string | null | undefined>(undefined);
  const [problem, setProblem] = useState<RoutingProblem>("rate_limit");
  const candidate = testedCandidate(routing);
  const answer = useTestAnswer({
    client,
    routing,
    candidate,
    accountId: account,
    problem,
  });
  const accounts = new Map(
    answer.accounts.map((entry) => [accountValue(entry.profileId), entry]),
  );
  return (
    <>
      <Group footer={answer.lead}>
        <Row
          label="Model"
          value={
            candidate === null
              ? "Pick a model"
              : (answer.model?.label ?? candidate.modelFamily)
          }
          onPress={() =>
            pages.present(
              "Model",
              <ModelPicker
                patterns={false}
                read={testedCandidate}
                write={({ setTested }, next) => setTested(next)}
              />,
            )
          }
        />
        {answer.account !== null && (
          <Choice
            label="Account"
            options={[...accounts.keys()]}
            value={accountValue(answer.account.profileId)}
            display={(value) => accounts.get(value)?.name ?? value}
            onChange={(value) => setAccount(accounts.get(value)?.profileId)}
          />
        )}
        <Choice
          label="Problem"
          options={ROUTING_PROBLEMS.map(({ value }) => value)}
          value={problem}
          display={(value) =>
            ROUTING_PROBLEMS.find((option) => option.value === value)?.label ??
            value
          }
          onChange={setProblem}
        />
      </Group>
      {answer.rows.length > 0 && (
        <Group title="Order tried">
          {answer.rows.map((row) => (
            <Line
              key={row.key}
              lead={row.number === null ? "" : String(row.number)}
              leadWidth={16}
              harnessId={row.harnessId}
              title={row.name}
              details={row.note}
              notice={null}
              dim={row.number === null}
              trailing={row.goesHere && <GoesHere />}
              actions={null}
              onPress={null}
            />
          ))}
        </Group>
      )}
    </>
  );
}

function GoesHere() {
  const { colors } = useAppearance();
  return (
    <View style={[styles.here, { borderColor: colors.success }]}>
      <Text style={{ color: colors.success, fontSize: 13, lineHeight: 18 }}>
        Goes here
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  here: {
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 8,
    borderCurve: "continuous",
    paddingHorizontal: 8,
    paddingVertical: 1,
  },
});
