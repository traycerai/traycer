import { it } from "vitest";
import { sendWhileCreating } from "./landing-composer-staged-placement-fixture";
// Transform the composer at collection. Each case loads fresh stores after installing the desktop bridge.
import "../landing-composer";

it("sends a second Send pressed after Cancel, during the first check", ({
  signal,
}) => sendWhileCreating("cancelThenSend", signal));

it("says the message was not sent when a Send pressed after Cancel goes stale", ({
  signal,
}) => sendWhileCreating("cancelThenSendEdited", signal));

it("shows only Checking while the Send after Cancel may still go through", ({
  signal,
}) => sendWhileCreating("cancelThenSendHeld", signal));

it("leaves the answer to a Send pressed after choosing another host", ({
  signal,
}) => sendWhileCreating("otherHostThenSend", signal));

it("answers only with the worktree hint when the new host suspends the choice at Send", ({
  signal,
}) => sendWhileCreating("otherHostWorktree", signal));
