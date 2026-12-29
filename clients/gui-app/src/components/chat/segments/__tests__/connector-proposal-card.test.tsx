import { markedLine } from "@/components/chat/__tests__/marked-line-matcher";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Offer } from "@/components/chat/segments/answer-offer";
import { ConnectorProposalCard } from "@/components/chat/segments/connector-proposal-card";

afterEach(cleanup);

function renderCard(props: {
  readonly connected: boolean;
  readonly dismissed: boolean;
  readonly connectOffer: Offer;
  readonly connectDisabled: boolean;
  readonly dismissDisabled: boolean;
  readonly onConnect: () => void;
  readonly onDismiss: () => void;
}) {
  return render(
    <ConnectorProposalCard
      blockId="proposal-block"
      catalogueId="slack"
      name="Slack"
      addedBot={undefined}
      place={undefined}
      standing={null}
      waiting={false}
      workspace={null}
      connected={props.connected}
      dismissed={props.dismissed}
      connectOffer={props.connectOffer}
      showDismiss
      reconnect={false}
      connectDisabled={props.connectDisabled}
      dismissDisabled={props.dismissDisabled}
      onConnect={props.onConnect}
      onDismiss={props.onDismiss}
      environmentLabel={undefined}
      readOnly={false}
      renderRequest={undefined}
    />,
  );
}

function renderTitled(props: {
  readonly toolsAlone?: boolean;
  readonly reconnect: boolean;
  readonly readOnly: boolean;
}) {
  return render(
    <ConnectorProposalCard
      blockId="proposal-block"
      catalogueId="slack"
      name="Slack"
      addedBot={undefined}
      place={undefined}
      standing={null}
      waiting={false}
      workspace={null}
      connected={false}
      dismissed={false}
      connectOffer={props.readOnly ? "gone" : "ready"}
      showDismiss
      reconnect={props.reconnect}
      toolsAlone={props.toolsAlone}
      connectDisabled={false}
      dismissDisabled={false}
      onConnect={() => undefined}
      onDismiss={() => undefined}
      environmentLabel="Personal"
      readOnly={props.readOnly}
      renderRequest={undefined}
    />,
  );
}

describe("ConnectorProposalCard", () => {
  it.each([
    ["Reconnect", true],
    ["Connect", false],
  ])("says %s in its title and on its button", (verb, reconnect) => {
    renderTitled({ reconnect, readOnly: false });

    expect(
      screen.getByText(markedLine(`${verb} Slack to Personal`)),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: verb })).toBeTruthy();
  });

  it.each([
    ["Connect tools for Slack", false],
    ["Reconnect Slack to Personal", true],
  ])("with bots there by themselves says %s", (title, reconnect) => {
    renderTitled({ toolsAlone: true, reconnect, readOnly: false });

    expect(screen.getByText(markedLine(title))).toBeTruthy();
  });

  it("titles a read-only card by the service's name alone", () => {
    renderTitled({ reconnect: true, readOnly: true });

    expect(screen.getByText("Slack", { exact: true })).toBeTruthy();
    expect(screen.queryByText(/connect/iu)).toBeNull();
  });

  it("runs Connect only after the person clicks it", () => {
    const onConnect = vi.fn();
    const onDismiss = vi.fn();
    renderCard({
      connected: false,
      dismissed: false,
      connectOffer: "ready",
      connectDisabled: false,
      dismissDisabled: false,
      onConnect,
      onDismiss,
    });

    expect(onConnect).not.toHaveBeenCalled();
    expect(onDismiss).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Connect" }));

    expect(onConnect).toHaveBeenCalledTimes(1);
    expect(onDismiss).not.toHaveBeenCalled();
  });

  it("runs Not now only after the person clicks it", () => {
    const onConnect = vi.fn();
    const onDismiss = vi.fn();
    renderCard({
      connected: false,
      dismissed: false,
      connectOffer: "ready",
      connectDisabled: false,
      dismissDisabled: false,
      onConnect,
      onDismiss,
    });

    expect(onConnect).not.toHaveBeenCalled();
    expect(onDismiss).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Not now" }));

    expect(onConnect).not.toHaveBeenCalled();
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  it("does not run either action while the card is disabled", () => {
    const onConnect = vi.fn();
    const onDismiss = vi.fn();
    renderCard({
      connected: false,
      dismissed: false,
      connectOffer: "ready",
      connectDisabled: true,
      dismissDisabled: true,
      onConnect,
      onDismiss,
    });

    const connect = screen.getByRole("button", { name: "Connect" });
    const dismiss = screen.getByRole("button", { name: "Not now" });
    expect(connect).toHaveProperty("disabled", true);
    expect(dismiss).toHaveProperty("disabled", true);
    fireEvent.click(connect);
    fireEvent.click(dismiss);

    expect(onConnect).not.toHaveBeenCalled();
    expect(onDismiss).not.toHaveBeenCalled();
  });

  it("shows Connected without actions", () => {
    const onConnect = vi.fn();
    const onDismiss = vi.fn();
    renderCard({
      connected: true,
      dismissed: false,
      connectOffer: "ready",
      connectDisabled: false,
      dismissDisabled: false,
      onConnect,
      onDismiss,
    });

    expect(screen.getByText("Connected")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Connect" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Not now" })).toBeNull();
    expect(onConnect).not.toHaveBeenCalled();
    expect(onDismiss).not.toHaveBeenCalled();
  });

  it("renders nothing for a dismissed proposal", () => {
    const onConnect = vi.fn();
    const onDismiss = vi.fn();
    renderCard({
      connected: false,
      dismissed: true,
      connectOffer: "ready",
      connectDisabled: false,
      dismissDisabled: false,
      onConnect,
      onDismiss,
    });

    expect(screen.queryByTestId("connector-proposal")).toBeNull();
    expect(screen.queryByText("Slack")).toBeNull();
    expect(onConnect).not.toHaveBeenCalled();
    expect(onDismiss).not.toHaveBeenCalled();
  });

  it("renders Not now and no Connect when there is none", () => {
    const onConnect = vi.fn();
    const onDismiss = vi.fn();
    renderCard({
      connected: false,
      dismissed: false,
      connectOffer: "gone",
      connectDisabled: false,
      dismissDisabled: false,
      onConnect,
      onDismiss,
    });

    expect(screen.getByText("Slack")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Not now" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Connect" })).toBeNull();
    expect(screen.queryByText("Connected")).toBeNull();
    expect(onConnect).not.toHaveBeenCalled();
    expect(onDismiss).not.toHaveBeenCalled();
  });
});
