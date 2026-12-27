import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { HarnessModelTrigger } from "@/components/home/pickers/harness-model-trigger";

afterEach(cleanup);

it("names a remembered initial only as the last known sign-in", () => {
  render(
    <HarnessModelTrigger
      selection={{ harnessId: "claude", modelSlug: "m", profileId: null }}
      label="Model"
      reasoningLabel={null}
      reasoningStep={null}
      reasoningIndicator="bars"
      serviceTierLabel={null}
      serviceTierActive={false}
      ultracode={null}
      maxModeRequired={false}
      profileLabel={null}
      profileAccentDot={null}
      lastSignIn={{ initial: "L", color: "#ff0099" }}
      isLoading={false}
      disabled={false}
      labelDisplay="responsive"
    />,
  );
  const trigger = screen.getByRole("button", { name: /last known sign-in/i });
  expect(trigger.textContent).toContain("L");
  expect(trigger.getAttribute("title")).toBeNull();
});
