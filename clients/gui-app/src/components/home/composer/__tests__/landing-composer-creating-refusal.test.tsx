import { it } from "vitest";
import { sendWhileCreating } from "./landing-composer-staged-placement-fixture";
// Transform the composer at collection. Each case loads fresh stores after installing the desktop bridge.
import "../landing-composer";

it("preserves changed text and explains why it was not sent", ({ signal }) =>
  sendWhileCreating("differentText", signal));

it("keeps the draft and explains the change of computer", ({ signal }) =>
  sendWhileCreating("differentHost", signal));

it("shows recovery while an unconfirmed send owns the message", ({ signal }) =>
  sendWhileCreating("recover", signal));
