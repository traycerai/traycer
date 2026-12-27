// @vitest-environment node
import { expect, it } from "vitest";
import { compiledReadProblems } from "../vite/compiled-reads";

it("reports a dropped hook, a dead binding and a host lookup cached on the client", () => {
  // Same emitted shapes with arbitrary names for the cache and allocator.
  const output = `
    import {c as allocate} from "react/compiler-runtime";
    function Broken(client) {
      const memo=allocate(2);
      useTitleWidthVersion();
      const dropped=useSizeTick();
      const bookkeeping=useReadVersion();
      memo[2] = bookkeeping;
      const ignored=usePaneRevision();
      void ignored;
      let id;
      if (memo[0]!==client) {
        id=client?.getActiveHostId();
        memo[0]=client;
        memo[1]=id;
      } else id=memo[1];
      return id;
    }
    function Live(client) {
      const memo=allocate(2);
      const version=useReadRevision();
      useEffect(notify, [version]);
      if(memo[0]!==version){
        memo[1]=()=>client.getActiveHost();
        memo[0]=version;
      }
      return memo[1];
    }
  `;
  expect(compiledReadProblems("fixture.ts", output)).toEqual([
    "Broken: discarded useTitleWidthVersion",
    "Broken: discarded useSizeTick",
    "Broken: discarded useReadVersion",
    "Broken: discarded usePaneRevision",
    "Broken: cached active host",
  ]);
});
