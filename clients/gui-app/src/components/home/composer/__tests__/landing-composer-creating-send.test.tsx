import { it } from "vitest";
import { sendWhileCreating } from "./landing-composer-staged-placement-fixture";
// Transform the composer at collection. Each case loads fresh stores after installing the desktop bridge.
import "../landing-composer";

it("answers Send while creating when the same sandbox reaches settings", ({
  signal,
}) => sendWhileCreating("progress", signal));

it("answers Send while creating when the provider list answers again", ({
  signal,
}) => sendWhileCreating("provider", signal));

it("answers Send while creating when the host echoes the saved draft", ({
  signal,
}) => sendWhileCreating("mirror", signal));

it("answers Send while creating when the caret moves", ({ signal }) =>
  sendWhileCreating("caret", signal));
