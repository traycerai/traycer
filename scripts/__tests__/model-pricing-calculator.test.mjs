// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { runInNewContext } from "node:vm";
import { resolve } from "node:path";
import ts from "typescript";
import { afterEach, expect, it } from "vitest";

const requireFromGui = createRequire(resolve("clients/gui-app/package.json"));
const React = requireFromGui("react");
const { cleanup, fireEvent, render } = requireFromGui(
  "@testing-library/react/pure",
);

afterEach(() => {
  cleanup();
  localStorage.clear();
});

function loadCalculator() {
  const docs = resolve("mintlify");
  const source = readFileSync(
    resolve(docs, "snippets/model-pricing-calculator.jsx"),
    "utf8",
  );
  const { outputText: code } = ts.transpileModule(source, {
    fileName: "model-pricing-calculator.jsx",
    compilerOptions: { jsx: ts.JsxEmit.React, module: ts.ModuleKind.CommonJS },
  });
  // Mintlify provides React and resolves /snippets from the docs root.
  const scope = {
    React,
    window,
    localStorage,
    exports: {},
    require: (path) => {
      expect(path).toBe("/snippets/model-pricing-catalog.generated.js");
      const catalog = resolve(
        docs,
        "snippets/model-pricing-catalog.generated.js",
      );
      runInNewContext(readFileSync(catalog, "utf8"), scope);
    },
  };
  runInNewContext(code, scope);
  const calculator = React.createElement(scope.exports.ModelPricingCalculator);
  return { calculator, profiles: scope.MODEL_PRICING_CATALOG.systemProfiles };
}

it("renders Frontier's saved plan model after reload", () => {
  const { calculator, profiles } = loadCalculator();
  const initial = render(calculator);
  fireEvent.click(initial.getByRole("button", { name: "Frontier" }));
  const plan = (view) => {
    const select = view.getByLabelText("Plan generation model");
    const credits = [...select.closest("tr").querySelectorAll("code")].map(
      (cell) => cell.textContent,
    );
    return { model: select.value, credits };
  };
  const selected = plan(initial);
  expect(selected.model).toBe(profiles.frontier.steps.planGeneration);
  initial.unmount();
  expect(plan(render(calculator))).toEqual(selected);
});

it.each(["constructor", "retired-profile"])(
  "uses Balanced when the saved profile id is %s",
  (profileId) => {
    const { calculator, profiles } = loadCalculator();
    localStorage.setItem("traycer-model-profile-active", profileId);
    localStorage.setItem(
      "traycer-model-profile-custom",
      JSON.stringify(profiles.frontier.steps),
    );
    const view = render(calculator);
    const plan = view.getByLabelText("Plan generation model");

    expect(plan.value).toBe(profiles.balanced.steps.planGeneration);
  },
);
