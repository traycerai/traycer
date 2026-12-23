import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ConnectorProposalCard } from "@/components/chat/segments/connector-proposal-card";

afterEach(cleanup);

function renderCard(props: {
  readonly connected: boolean;
  readonly dismissed: boolean;
  readonly showConnect: boolean;
  readonly connectDisabled: boolean;
  readonly dismissDisabled: boolean;
  readonly onConnect: () => void;
  readonly onDismiss: () => void;
}) {
  return render(
    <ConnectorProposalCard
      name="Slack"
      returnControls={null}
      waiting={false}
      workspace={null}
      connected={props.connected}
      dismissed={props.dismissed}
      showConnect={props.showConnect}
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

describe("ConnectorProposalCard", () => {
  it("runs Connect only after the person clicks it", () => {
    const onConnect = vi.fn();
    const onDismiss = vi.fn();
    renderCard({
      connected: false,
      dismissed: false,
      showConnect: true,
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

  it("runs Dismiss only after the person clicks it", () => {
    const onConnect = vi.fn();
    const onDismiss = vi.fn();
    renderCard({
      connected: false,
      dismissed: false,
      showConnect: true,
      connectDisabled: false,
      dismissDisabled: false,
      onConnect,
      onDismiss,
    });

    expect(onConnect).not.toHaveBeenCalled();
    expect(onDismiss).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));

    expect(onConnect).not.toHaveBeenCalled();
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  it("does not run either action while the card is disabled", () => {
    const onConnect = vi.fn();
    const onDismiss = vi.fn();
    renderCard({
      connected: false,
      dismissed: false,
      showConnect: true,
      connectDisabled: true,
      dismissDisabled: true,
      onConnect,
      onDismiss,
    });

    const connect = screen.getByRole("button", { name: "Connect" });
    const dismiss = screen.getByRole("button", { name: "Dismiss" });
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
      showConnect: true,
      connectDisabled: false,
      dismissDisabled: false,
      onConnect,
      onDismiss,
    });

    expect(screen.getByText("Connected")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Connect" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Dismiss" })).toBeNull();
    expect(onConnect).not.toHaveBeenCalled();
    expect(onDismiss).not.toHaveBeenCalled();
  });

  it("renders nothing for a dismissed proposal", () => {
    const onConnect = vi.fn();
    const onDismiss = vi.fn();
    renderCard({
      connected: false,
      dismissed: true,
      showConnect: true,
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

  it("renders Dismiss and no Connect when showConnect is false", () => {
    const onConnect = vi.fn();
    const onDismiss = vi.fn();
    renderCard({
      connected: false,
      dismissed: false,
      showConnect: false,
      connectDisabled: false,
      dismissDisabled: false,
      onConnect,
      onDismiss,
    });

    expect(screen.getByText("Slack")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Dismiss" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Connect" })).toBeNull();
    expect(screen.queryByText("Connected")).toBeNull();
    expect(onConnect).not.toHaveBeenCalled();
    expect(onDismiss).not.toHaveBeenCalled();
  });
});
