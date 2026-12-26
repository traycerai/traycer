import userEvent, { type UserEvent } from "@testing-library/user-event";

// Connector setup clicks need the press and focus sequence, without pointer travel.
export function setupConnectorUser(): UserEvent {
  return userEvent.setup({ delay: null, skipHover: true });
}
