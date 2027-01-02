import { describe, expect, it, vi } from "vitest";
import { reads } from "./settings-cloud-sweep-record";
import {
  describeSweep,
  renderSection,
  signInSweepAccount,
  sweepHarness,
} from "./settings-cloud-sweep-support";

vi.mock(
  "@traycer-clients/shared/host-client/host-rpc-routing",
  async (original) => {
    const actual =
      await original<
        typeof import("@traycer-clients/shared/host-client/host-rpc-routing")
      >();
    const { recordingRouting } = await import("./settings-cloud-sweep-record");
    return { ...actual, ...recordingRouting(actual) };
  },
);
vi.mock("@/hooks/host/use-host-stream-client-for", async (original) => {
  const actual =
    await original<typeof import("@/hooks/host/use-host-stream-client-for")>();
  const { recordingStreamBinding } =
    await import("./settings-cloud-sweep-record");
  return {
    ...actual,
    useHostStreamClientFor: recordingStreamBinding(
      actual.useHostStreamClientFor,
    ),
  };
});
vi.mock("@/hooks/host/use-host-queries", async (original) => {
  const actual =
    await original<typeof import("@/hooks/host/use-host-queries")>();
  const { recordingQueries } = await import("./settings-cloud-sweep-record");
  return {
    ...actual,
    useHostQueries: recordingQueries(actual.useHostQueries),
    useHostQueriesWithResponseMap: recordingQueries(
      actual.useHostQueriesWithResponseMap,
    ),
  };
});
vi.mock("@/hooks/host/use-host-query", async (original) => {
  const actual = await original<typeof import("@/hooks/host/use-host-query")>();
  const { recordingRead } = await import("./settings-cloud-sweep-record");
  return {
    ...actual,
    useHostQuery: recordingRead(actual.useHostQuery),
    useHostQueryWithResponseMap: recordingRead(
      actual.useHostQueryWithResponseMap,
    ),
  };
});
vi.mock("@/components/settings/host-scope/use-host-options", async () => {
  const { sweepHostOptions } = await import("./settings-cloud-sweep-hosts");
  const options = sweepHostOptions();
  return { useHostOptions: () => options };
});
vi.mock("@/hooks/chats/use-cloud-chat-queries", async (original) => ({
  ...(await original<typeof import("@/hooks/chats/use-cloud-chat-queries")>()),
  useCloudChatViewerId: () => "user-me",
}));

describeSweep("Application", ["guide", "app"], null);

describe("settings cloud sweep, Application: account reads", () => {
  it.each(["general", "appearance"] as const)(
    "%s sends no usage, transaction or referral read for a signed-in account",
    async (section) => {
      signInSweepAccount();
      const listCreditTransactions = vi.spyOn(
        sweepHarness().auth,
        "listCreditTransactions",
      );
      const readReferrals = vi.spyOn(sweepHarness().auth, "readReferrals");

      await renderSection(section);

      expect(
        reads.filter((read) => read.method.startsWith("host.usage.")),
      ).toEqual([]);
      expect(listCreditTransactions).not.toHaveBeenCalled();
      expect(readReferrals).not.toHaveBeenCalled();
    },
  );
});
