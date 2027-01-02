import { vi } from "vitest";
import { describeSweep } from "./settings-cloud-sweep-support";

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

describeSweep(
  "Environment, second half",
  ["personal"],
  [
    "fallback",
    "shell",
    "secrets",
    "sandboxes",
    "storage",
    "members",
    "credits",
    "usage",
  ],
);
