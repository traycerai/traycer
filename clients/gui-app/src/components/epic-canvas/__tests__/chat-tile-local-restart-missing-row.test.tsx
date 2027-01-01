import "./chat-tile-evicted-send-stubs";
import { act, screen } from "@testing-library/react";
import { expect, it, onTestFinished, vi } from "vitest";
import { settleLegendList } from "@/components/chat/__tests__/legend-list-test-environment";
import { chatDraftKey } from "@/lib/drafts/chat-draft-address";
import { useComposerDraftStore } from "@/stores/composer/composer-draft-store";
import { installDeliveryFixture } from "./chat-tile-reconnect-delivery-support";
import {
  ADMITTED_SAVED_CREATOR_ACCESS,
  CHAT_ADDRESS,
  draftOf,
  mountPersonalLocalChat,
  openStream,
  putInComposer,
  streams,
  type ChatSourceFixture,
} from "./chat-tile-evicted-send-support";
import {
  HOST_ID,
  MOCK_HOST_DIRECTORY,
  publishMockHostDirectoryChange,
  SAVED_CREATOR_USER_ID,
} from "./chat-tile-evicted-send-mock-state";

const PERSONAL_CHAT: ChatSourceFixture = {
  ownerUserId: SAVED_CREATOR_USER_ID,
  starterUserId: SAVED_CREATOR_USER_ID,
};

installDeliveryFixture();

it.each(["pool ready, no qualified copy", "pool disabled"] as const)(
  "keeps a mounted personal local chat through a missing-row restart (%s)",
  async (mode) => {
    const pool =
      mode === "pool ready, no qualified copy" ? "ready" : "disabled";
    const { authority } = await mountPersonalLocalChat(PERSONAL_CHAT, pool);
    const stream = streams[0];
    const editor = screen.getByTestId("composer-editor");
    const draftText = "Keep this draft during the restart";
    const draftContent = () =>
      useComposerDraftStore.getState().drafts[chatDraftKey(CHAT_ADDRESS)]
        ?.content;
    putInComposer(draftText);
    await settleLegendList();
    const sendDisabled = () =>
      screen.getByRole("button", { name: "Send" }).hasAttribute("disabled");
    expect(sendDisabled()).toBe(false);
    expect(screen.getByText("An earlier message")).toBeTruthy();

    // The directory loses its only row first while selection still knows the
    // local host. The stream reports the process restart on the next render.
    const readHost = MOCK_HOST_DIRECTORY.findById.bind(MOCK_HOST_DIRECTORY);
    const findHost = vi
      .spyOn(MOCK_HOST_DIRECTORY, "findById")
      .mockImplementation((id) => (id === HOST_ID ? null : readHost(id)));
    onTestFinished(() => findHost.mockRestore());
    act(() => publishMockHostDirectoryChange());
    await settleLegendList();
    expect(MOCK_HOST_DIRECTORY.findById(HOST_ID)).toBeNull();
    expect(
      authority.fleetComputers().some((host) => host.hostId === HOST_ID),
    ).toBe(true);
    expect(screen.getByTestId("composer-editor")).toBe(editor);

    act(() => {
      authority.loseSession(HOST_ID);
      stream.callbacks.onConnectionStatus("reconnecting", null, null, null);
    });
    await settleLegendList();

    expect(screen.getByTestId("composer-editor")).toBe(editor);
    expect(draftContent()).toEqual(draftOf(draftText));
    expect(screen.getByText("An earlier message")).toBeTruthy();
    expect(screen.getByText(/is offline — sending is paused/)).toBeTruthy();
    expect(sendDisabled()).toBe(true);
    expect(screen.queryByText(/Waiting for the host to start/)).toBeNull();
    expect(
      screen.queryByText(/Couldn't load this task from the host/),
    ).toBeNull();
    act(() => {
      authority.publishFleet([], null);
      publishMockHostDirectoryChange();
    });
    findHost.mockRestore();
    act(() => {
      authority.publishFleet(
        [
          {
            hostId: HOST_ID,
            kind: "local",
            teamOwned: false,
            route: "direct",
          },
        ],
        HOST_ID,
      );
      publishMockHostDirectoryChange();
      authority.connectComputer(HOST_ID);
    });
    openStream(
      stream,
      {
        ...ADMITTED_SAVED_CREATOR_ACCESS,
        ownerUserId: PERSONAL_CHAT.ownerUserId,
      },
      undefined,
      PERSONAL_CHAT.ownerUserId,
    );
    await settleLegendList();

    expect(screen.getByTestId("composer-editor")).toBe(editor);
    expect(draftContent()).toEqual(draftOf(draftText));
    expect(screen.getByText("An earlier message")).toBeTruthy();
    expect(screen.queryByTestId("chat-composer-offline")).toBeNull();
    expect(sendDisabled()).toBe(false);
  },
);
