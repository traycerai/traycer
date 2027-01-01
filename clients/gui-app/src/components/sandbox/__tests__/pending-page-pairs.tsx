import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, onTestFinished, vi } from "vitest";
import type { ReactNode } from "react";
import type { IRunnerHost } from "@traycer-clients/shared/platform/runner-host";
import type { EpicReadArtifactObjectResponse } from "@traycer/protocol/host/epic/artifact-objects";
import { TabBodySelectedContext } from "@/components/epic-canvas/canvas/tab-body-selected-context";
import type { ArtifactReadSpan } from "@/lib/sandbox/artifact-serving";
import { createHostObjectReader } from "@/lib/sandbox/artifact-serving/host-object-reader";
import {
  advance,
  flush,
  latestServer,
  onScreen,
} from "./served-page-test-support";

// At a notice deadline, a read failure shows an error. A late registration
// can show one even without a failed read. Only Retry or new bytes clear it.
const rules = [
  { event: "failed read", failed: true, shown: null },
  { event: "overdue registration", failed: null, shown: true },
  { event: "hidden 16 s", failed: null, shown: null },
  { event: "sibling edit", failed: null, shown: null },
  { event: "new bytes", failed: false, shown: false },
  { event: "Retry", failed: false, shown: false },
  { event: "late answer", failed: null, shown: true },
] as const;
const errorText = "Couldn't load this page from its host.";
const pairs = rules.flatMap((first) =>
  rules.map((second) => ({ first, second })),
);

export function testPendingPairs(
  host: IRunnerHost,
  title: string,
  bytes: EpicReadArtifactObjectResponse,
  frame: (sha: string, sibling: string, reader: ArtifactReadSpan) => ReactNode,
) {
  it.each(pairs)(
    "pending $first.event, then $second.event",
    async ({ first, second }) => {
      const shell = host.sandboxArtifacts;
      if (!shell) throw new Error("missing serving bridge");
      let registration: PromiseWithResolvers<void> | undefined;
      let read = Promise.withResolvers<EpicReadArtifactObjectResponse>();
      let reading: AbortSignal | undefined;
      let live = () => false;
      let overlap = false;
      const register = vi
        .spyOn(shell, "register")
        .mockImplementation(async () => {
          // A disposed mount can still be waiting for the shell to answer.
          overlap ||= live() || reading?.aborted === false;
          const dispose = vi.spyOn(latestServer(), "dispose");
          live = () => dispose.mock.calls.length === 0;
          await registration?.promise;
        });
      onTestFinished(() => register.mockRestore());
      const reader = createHostObjectReader({
        epicId: "task",
        request: async (_method, _params, signal) => {
          overlap ||= registration !== undefined || reading?.aborted === false;
          reading = signal;
          read = Promise.withResolvers<EpicReadArtifactObjectResponse>();
          const answer = await read.promise;
          if (reading === signal) reading = undefined;
          return answer;
        },
      });
      let version = 0;
      let sibling = 0;
      const tab = (visible: boolean) => (
        <TabBodySelectedContext value={visible}>
          {frame(String(version), String(sibling), reader)}
        </TabBodySelectedContext>
      );
      const view = render(tab(true));
      const answer = async () => {
        registration?.resolve();
        registration = undefined;
        await flush();
      };
      const fail = async () => {
        await answer();
        expect(reading?.aborted).toBe(false);
        read.resolve({ kind: "unavailable", reason: "failed" });
        await flush();
      };
      const replace = async (hold: boolean) => {
        const retired = registration;
        const prepare = vi.spyOn(latestServer(), "prepareDocument");
        registration = hold ? Promise.withResolvers<void>() : undefined;
        const before = register.mock.calls.length;
        view.rerender(tab(true));
        await flush();
        expect(register).toHaveBeenCalledTimes(before + 1);
        if (!retired) return;
        const notice = screen.queryByText(errorText);
        const current = read;
        retired.resolve();
        await flush();
        expect(prepare).not.toHaveBeenCalled();
        expect(read).toBe(current);
        expect(screen.queryByText(errorText)).toBe(notice);
      };
      const edit = async (delay: number) => {
        sibling++;
        await replace(true);
        await advance(delay);
      };
      const overdue = async () => {
        if (!registration) await edit(15000);
        else await advance(15000);
      };
      const changeWhileHidden =
        first.event === "hidden 16 s" && second.event === "new bytes";
      const actions = {
        "failed read": fail,
        "overdue registration": overdue,
        "sibling edit": () => edit(1100),
        "late answer": async () => {
          await overdue();
          await answer();
        },
        "hidden 16 s": async () => {
          view.rerender(tab(false));
          await advance(16000);
        },
        "new bytes": async () => {
          version++;
          if (changeWhileHidden) {
            view.rerender(tab(false));
            await advance(16000);
          }
          await replace(false);
        },
        Retry: async () => {
          const previous = reading;
          const before = register.mock.calls.length;
          const retired = registration;
          registration = undefined;
          fireEvent.click(screen.getByRole("button", { name: "Retry" }));
          await flush();
          expect(register).toHaveBeenCalledTimes(before + 1);
          if (previous) expect(previous.aborted).toBe(true);
          expect(reading).not.toBe(previous);
          expect(reading?.aborted).toBe(false);
          retired?.resolve();
          await flush();
        },
      };
      // Cross the notice deadline with a failed read and its replacement pending.
      let failed =
        first.event === "hidden 16 s" || first.event === "sibling edit";
      let shown = false;
      await flush();
      if (failed) await fail();
      await advance(failed ? 14000 : 15000);
      for (const rule of [first, second]) {
        await actions[rule.event]();
        if (rule.event === "hidden 16 s") {
          if (changeWhileHidden) continue;
          view.rerender(tab(true));
          await flush();
        }
        expect(overlap).toBe(false);
        if (rule.event !== "sibling edit") await advance(15000);
        failed = rule.failed ?? failed;
        shown = (rule.shown ?? shown) || failed;
        expect(screen.queryByText(errorText) !== null).toBe(shown);
        expect(screen.queryByText("Loading…") !== null).toBe(!shown);
        expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
        if (rule.event === "sibling edit") await answer();
      }
      await answer();
      read.resolve(bytes);
      await flush();
      expect(onScreen(title)).toBeTruthy();
      expect(screen.queryByText(errorText)).toBeNull();
      expect(screen.queryByText("Loading…")).toBeNull();
      expect(overlap).toBe(false);
    },
  );
}
