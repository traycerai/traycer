import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import { HostScopeGate } from "@/components/settings/host-scope/host-scope-gate";
import {
  useHostScopeFor,
  type HostScope,
} from "@/components/settings/host-scope/use-host-scope";
import type { HostScopeOption } from "@/components/settings/host-scope/host-scope-model";
import { viewPickerHosts } from "@/components/settings/host-scope/view-host-choices";
import { useAntigravityAccountTabsAllowed } from "@/components/settings/panels/antigravity-account-selection";
import { MutedAgentSpinner } from "@/components/ui/agent-spinning-dots";
import { useGlobalSkillsQueries } from "@/hooks/providers/use-global-skills-queries";
import { useProvidersListForClient } from "@/hooks/providers/use-providers-list-query";
import { useEnvironmentPick } from "@/stores/settings/settings-environment-pick-store";
import { focusOpenTab } from "./focus-open-tab";
import { InstalledComputerPicker } from "./installed-computer-picker";
import { InstalledReadFailed } from "./installed-read-failed";
import {
  installedSkills,
  providersWithout,
  skillsAsks,
} from "./installed-skills";
import { InstalledTable, ProvidersWithoutSkills } from "./installed-table";
import type { KeptInstalledView } from "./use-kept-tables";
import { useReadAgain } from "./use-read-again";
import type { KeptRowsView } from "./use-table-rows";

/**
 * The Installed tab: the skills that the providers of one computer read from
 * folders on it, outside of projects. It only lists them. It opens on the
 * computer Settings is picked to, else on the one that serves the app, else on
 * the first there is.
 */
export function InstalledTab(props: {
  readonly kept: KeptInstalledView;
}): ReactNode {
  const { kept } = props;
  const { computer, onComputer } = kept;
  const pick = useEnvironmentPick();
  const pickedHostId = pick.kind === "local" ? pick.hostId : null;
  const hostId =
    computer?.over === pickedHostId ? computer.hostId : pickedHostId;
  const { picker, page, scope } = useFocusOnceBack(
    useHostScopeFor(
      useMemo(
        () => ({
          scopedHostId: hostId,
          setScopedHostId: (picked: string | null) => {
            onComputer({ over: pickedHostId, hostId: picked });
            return true;
          },
          defaultsToFirstHost: true,
        }),
        [hostId, onComputer, pickedHostId],
      ),
    ),
  );
  const { host } = scope;
  const hosts = useMemo(
    () => viewPickerHosts(scope.hosts, scope.hostId),
    [scope.hosts, scope.hostId],
  );
  const picks =
    host === null
      ? scope.vanishedHostId !== null && hosts.length > 0
      : scope.listsFailed ||
        hosts.some((other) => other.hostId !== host.hostId);
  return (
    <div ref={page} className="flex min-w-0 flex-col gap-4">
      <p className="max-w-[72ch] min-w-0 text-ui-sm text-pretty text-muted-foreground">
        Skills in folders on {computerInLine(host)}. Only agents on it use them.
      </p>
      {/* The picker stands beside the table's search and is not part of it:
          the table goes while another computer is read, and the picker that
          has the keyboard then has to stay. */}
      <div className="flex min-w-0 flex-wrap items-start gap-x-2 gap-y-4">
        {picks ? (
          <InstalledComputerPicker ref={picker} scope={scope} hosts={hosts} />
        ) : null}
        <HostScopeGate
          scope={scope}
          skeleton={<Reading />}
          loading={<Reading />}
        >
          <ComputerSkills scope={scope} kept={kept} />
        </HostScopeGate>
      </div>
    </div>
  );
}

/**
 * `scope`, whose "Back to" goes with the notice it stands in: the keyboard goes
 * on from the picker then, or from the open tab where one computer is left and
 * there is nothing to pick.
 */
function useFocusOnceBack(scope: HostScope): {
  readonly picker: RefObject<HTMLDivElement | null>;
  readonly page: RefObject<HTMLDivElement | null>;
  readonly scope: HostScope;
} {
  const picker = useRef<HTMLDivElement>(null);
  const page = useRef<HTMLDivElement>(null);
  const isBack = useRef(false);
  const { hostId, returnToActive } = scope;
  useEffect(() => {
    if (!isBack.current) return;
    isBack.current = false;
    const button = picker.current?.querySelector("button") ?? null;
    if (button === null) focusOpenTab(page.current);
    else button.focus();
  }, [hostId]);
  return {
    picker,
    page,
    scope: {
      ...scope,
      returnToActive: () => {
        isBack.current = true;
        returnToActive();
      },
    },
  };
}

function computerInLine(host: HostScopeOption | null): string {
  if (host === null) return "a computer";
  return host.isLocalMachine ? "this computer" : host.name;
}

function Reading(): ReactNode {
  return (
    <p role="status" className="flex items-center">
      <MutedAgentSpinner />
      <span className="sr-only">Reading installed skills</span>
    </p>
  );
}

/** The skills on the computer of `scope`. */
function ComputerSkills(props: {
  readonly scope: HostScope;
  readonly kept: KeptRowsView;
}): ReactNode {
  const { scope } = props;
  const { isFirst, found, unanswered, failedProviders, isLeftOut } =
    useComputerSkills(scope);
  const failed = !isFirst && unanswered.length > 0;
  // What failed stays said until all of it is read, also where the providers
  // come after all and their skills are then read for the first time.
  const [saysFailed, setSaysFailed] = useState(failed);
  if (!isFirst && saysFailed !== failed) setSaysFailed(failed);
  // The page reads again by itself too, which shows nothing: only a Retry does.
  const [isRetry, setIsRetry] = useState(false);
  const isRetrying =
    isRetry && (isFirst || unanswered.some(({ isFetching }) => isFetching));
  if (isRetry && !isRetrying) setIsRetry(false);
  if (isFirst && !saysFailed) return <Reading />;
  const skills = installedSkills(found);
  if (skills.length === 0 && unanswered.length === 0)
    return (
      <p className="text-ui-sm text-muted-foreground">
        {isLeftOut
          ? "No installed skills to show."
          : "Your providers have no skills here."}
      </p>
    );
  return (
    <>
      <InstalledTable
        skills={skills}
        kept={props.kept}
        over={
          unanswered.length === 0 ? null : (
            <InstalledReadFailed
              scope={scope}
              error={unanswered[0].error}
              providers={found.length === 0 ? null : failedProviders}
              isRetrying={isRetrying}
              onRetry={() => {
                setIsRetry(true);
                for (const read of unanswered)
                  void read.refetch({ cancelRefetch: false });
              }}
            />
          )
        }
      />
      {skills.length === 0 ? null : (
        <ProvidersWithoutSkills
          providers={providersWithout(found, skills, failedProviders)}
        />
      )}
    </>
  );
}

/**
 * Asks the computer of `scope` which providers are on, and each of them for its
 * skills, again and again while the tab is open.
 */
function useComputerSkills(scope: HostScope) {
  const catalog = useProvidersListForClient(scope.client, {
    enabled: true,
    subscribed: true,
  });
  const listsAccounts = useAntigravityAccountTabsAllowed(scope.hostId);
  const asks = skillsAsks(catalog.data?.providers ?? [], listsAccounts);
  const reads = useGlobalSkillsQueries(scope.client, asks);
  // Which providers are on comes by itself as it changes, but not after a failure.
  useReadAgain(
    scope.client,
    catalog.isError || catalog.data === undefined ? [catalog, ...reads] : reads,
  );
  if (catalog.data === undefined)
    return {
      isFirst: !catalog.isFetched,
      found: [],
      unanswered: [catalog],
      failedProviders: [],
      isLeftOut: false,
    };
  // Rows go in by name, so they wait for the last provider: they would move
  // under the pointer as each one answers. One read again leaves them there.
  const isFirst = reads.some((read) => !read.isFetched);
  // One without an answer is no error while it is read again.
  const isUnanswered = (read: (typeof reads)[number]) =>
    read.isError || read.data === undefined;
  return {
    isFirst,
    found: isFirst
      ? []
      : reads.flatMap(({ data }, index) =>
          data === undefined || data === null
            ? []
            : [{ providerId: asks[index].providerId, skills: data.skills }],
        ),
    unanswered: reads.filter(isUnanswered),
    failedProviders: reads.flatMap((read, index) =>
      isUnanswered(read) ? [asks[index].providerId] : [],
    ),
    isLeftOut: reads.some(({ data }) => data === null),
  };
}
