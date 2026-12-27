// @vitest-environment node
import { expect, it } from "vitest";
import { compiledReadProblems } from "../vite/compiled-reads";

const runtime = 'import {c as allocate} from "react/compiler-runtime";';

it("checks only values used as source memo inputs, including dead bindings and bookkeeping", () => {
  const source = `
    function Broken() {
      const title=useTitleWidthVersion();
      const size=useSizeTick();
      const read=useReadVersion();
      const pane=usePaneRevision();
      return useMemo(draw, [title, size, read, pane]);
    }
    function Live() {
      useLongPressTick();
      const version=useReadRevision();
      useEffect(notify, [version]);
      return useMemo(draw, [version]);
    }
  `;
  const output = `
    ${runtime}
    function Broken() {
      const memo=allocate(3);
      useTitleWidthVersion();
      const dropped=useSizeTick();
      const bookkeeping=useReadVersion();
      memo[2] = bookkeeping;
      const ignored=usePaneRevision();
      void ignored;
      return "dropped";
    }
    function Live() {
      const memo=allocate(2);
      useLongPressTick();
      const version=useReadRevision();
      useEffect(notify, [version]);
      if(memo[0]!==version){
        memo[1]=draw();
        memo[0]=version;
      }
      return memo[1];
    }
  `;
  expect(compiledReadProblems("fixture.ts", output, source)).toEqual([
    "Broken: discarded useTitleWidthVersion",
    "Broken: discarded useSizeTick",
    "Broken: discarded useReadVersion",
    "Broken: discarded usePaneRevision",
  ]);
});

function cached(file: string, name: string, expression: string) {
  const output = `
    ${runtime}
    import {jsx as render} from "react/jsx-runtime";
    function ${name}(client) {
      const memo=allocate(2);
      if (memo[0]!==client) {
        memo[1]=${expression};
        memo[0]=client;
      }
      return memo[1];
    }
  `;
  return compiledReadProblems(file, output, "");
}

it("checks immediate host calls and ignores string literals and deferred handlers", () => {
  const check = (expression: string) =>
    cached("probe.tsx", "Probe", expression);
  expect(
    check(
      'render("span", {title: ".getActiveHostId()", onClick: () => client.getActiveHost()})',
    ),
  ).toEqual([]);
  expect(
    check(
      'render("span", {title: "function", id: client?.getActiveHostId(), onClick: () => tick()})',
    ),
  ).toEqual(["Probe: cached active host"]);
  expect(check("(() => client.getActiveHost())()")).toEqual([
    "Probe: cached active host",
  ]);
});

it("exempts only the requester argument of the History routing decision", () => {
  const check = (plan: string) =>
    cached(
      "use-pool-tier.ts",
      "useAnsweringHostClient",
      `hostRpcServingTierHostId(method, surfaceClient?.getActiveHostId() ?? null, ${plan}, null, serving, null)`,
    );
  expect(check("plan")).toEqual([]);
  expect(check("surfaceClient.getActiveHostId()")).toEqual([
    "useAnsweringHostClient: cached active host",
  ]);
});

it("exempts only the extra hostId invalidation prop of the team secrets list", () => {
  const check = (name: string) =>
    cached(
      "secrets-settings-panel.tsx",
      "TeamSecretsSettingsPanel",
      `render(SecretsListPanel, {hostId: client.getActiveHostId(), teamName: ${name}})`,
    );
  expect(check("name")).toEqual([]);
  expect(check("client.getActiveHostId()")).toEqual([
    "TeamSecretsSettingsPanel: cached active host",
  ]);
});
