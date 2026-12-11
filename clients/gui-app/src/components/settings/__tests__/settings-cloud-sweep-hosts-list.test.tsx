import { vi } from "vitest";
import type { ReactNode } from "react";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createElement } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { EnvironmentPicker } from "@/components/settings/environment-picker";
import { usePersonalHostScope } from "@/components/settings/host-scope/use-host-scope";
import {
  refusalReport,
  registerSweepHarness,
  settle,
  sweepTree,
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

function Picker(): ReactNode {
  return createElement(EnvironmentPicker, { scope: usePersonalHostScope() });
}

registerSweepHarness("phone");
afterEach(cleanup);

describe("Settings' computers list, served by Traycer cloud", () => {
  it("lists both computers from the cloud's answer and sends no computer-only method to it", async () => {
    render(sweepTree(createElement(Picker)));
    await settle();
    await userEvent.click(screen.getAllByRole("button")[0]);

    expect({
      studio: document.body.textContent.includes("Studio"),
      laptop: document.body.textContent.includes("Laptop"),
      refusals: refusalReport(),
    }).toEqual({ studio: true, laptop: true, refusals: [] });
  });
});
