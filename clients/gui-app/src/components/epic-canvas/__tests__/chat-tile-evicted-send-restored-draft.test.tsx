import "./chat-tile-evicted-send-stubs";
import { afterEach, beforeAll, beforeEach, expect, it } from "vitest";
import { screen, waitFor } from "@testing-library/react";
import { settleLegendList } from "@/components/chat/__tests__/legend-list-test-environment";
import { TEAM_ENVIRONMENT_OWNER_ID } from "./chat-tile-evicted-send-mock-state";
import {
  ADMITTED_SAVED_CREATOR_ACCESS,
  FIRST_TEXT,
  POOL_VIEWER_ACCESS,
  TEAM_CREATOR_CHAT_SOURCE,
  answerHydrate,
  clickSend,
  hydrates,
  mountRestoredOnThePool,
  openStream,
  putInComposer,
  resetEvictedSendFixture,
  sendFramesOf,
  settleEvictedSendHostTier,
  streams,
  teardownEvictedSendFixture,
  textInContent,
} from "./chat-tile-evicted-send-support";

beforeAll(settleEvictedSendHostTier);

beforeEach(resetEvictedSendFixture);

afterEach(teardownEvictedSendFixture);

it("sends the draft a restarted window holds for a chat its computer dropped, once, from one message box", async () => {
  putInComposer(FIRST_TEXT);
  const editor = await mountRestoredOnThePool(
    POOL_VIEWER_ACCESS,
    TEAM_CREATOR_CHAT_SOURCE,
  );
  await waitFor(() => expect(editor.textContent).toContain(FIRST_TEXT));
  await waitFor(() =>
    expect(
      screen.getByRole("button", { name: "Send" }).hasAttribute("disabled"),
    ).toBe(false),
  );

  clickSend();
  await waitFor(() => expect(hydrates).toHaveLength(1));
  expect(screen.getByTestId("composer-editor")).toBe(editor);

  await answerHydrate(0);
  await waitFor(() => expect(streams).toHaveLength(2));
  openStream(
    streams[1],
    ADMITTED_SAVED_CREATOR_ACCESS,
    undefined,
    TEAM_ENVIRONMENT_OWNER_ID,
  );
  await waitFor(() => expect(sendFramesOf(streams[1])).toHaveLength(1));
  await settleLegendList();

  expect(textInContent(sendFramesOf(streams[1])[0].content)).toBe(FIRST_TEXT);
  expect(streams.flatMap(sendFramesOf)).toHaveLength(1);
  expect(hydrates).toHaveLength(1);
});
