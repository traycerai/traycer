import { it } from "vitest";
import { sendWhileCreating } from "./landing-composer-staged-placement-fixture";
// Transform the composer at collection. Each case loads fresh stores after installing the desktop bridge.
import "../landing-composer";

it("answers Send while creating when the draft begins work before consumption", ({
  signal,
}) => sendWhileCreating("busy", signal));

it("answers Send while creating when an edit is undone", ({ signal }) =>
  sendWhileCreating("edit", signal));

it("answers Send while creating when the editor is replaced with identical text", ({
  signal,
}) => sendWhileCreating("editor", signal));

it("answers Send while creating when the draft loses its tab slot before placement", ({
  signal,
}) => sendWhileCreating("strip", signal));
