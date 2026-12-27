import {
  useEffect,
  useMemo,
  useRef,
  type ReactNode,
  type RefObject,
} from "react";
import type { ProviderCliState } from "@traycer/protocol/host/provider-schemas";
import type { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { TeamReadFailed } from "@/components/settings/environment/team-read-failed";
import {
  HostReadFailure,
  HostScopeGate,
} from "@/components/settings/host-scope/host-scope-gate";
import {
  useHostScopeFor,
  type HostScope,
} from "@/components/settings/host-scope/use-host-scope";
import type { HostScopeOption } from "@/components/settings/host-scope/host-scope-model";
import { viewPickerHosts } from "@/components/settings/host-scope/view-host-choices";
import { useAntigravityAccountTabsAllowed } from "@/components/settings/panels/antigravity-account-selection";
import { MutedAgentSpinner } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { useGlobalSkillsQueries } from "@/hooks/providers/use-global-skills-queries";
import { useProvidersListForClient } from "@/hooks/providers/use-providers-list-query";
import { useEnvironmentPick } from "@/stores/settings/settings-environment-pick-store";
import { focusOpenTab } from "./focus-open-tab";
import { InstalledComputerPicker } from "./installed-computer-picker";
import {
  installedSkills,
  namesOf,
  providersWithout,
  skillsAsks,
} from "./installed-skills";
import { InstalledTable, ProvidersWithoutSkills } from "./installed-table";
import type { KeptInstalledView } from "./use-kept-tables";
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

/** The skills on the computer of `scope`, once it has said which providers are on. */
function ComputerSkills(props: {
  readonly scope: HostScope;
  readonly kept: KeptRowsView;
}): ReactNode {
  const { scope } = props;
  const catalog = useProvidersListForClient(scope.client, {
    enabled: true,
    subscribed: true,
  });
  if (catalog.data !== undefined)
    return (
      <FoundSkills
        scope={scope}
        providers={catalog.data.providers}
        kept={props.kept}
      />
    );
  if (catalog.isError)
    return (
      <NothingRead
        scope={scope}
        error={catalog.error}
        onRetry={() => void catalog.refetch()}
      />
    );
  return <Reading />;
}

function FoundSkills(props: {
  readonly scope: HostScope;
  readonly providers: readonly ProviderCliState[];
  readonly kept: KeptRowsView;
}): ReactNode {
  const { scope, providers } = props;
  const listsAccounts = useAntigravityAccountTabsAllowed(scope.hostId);
  const asks = skillsAsks(providers, listsAccounts);
  const reads = useGlobalSkillsQueries(scope.client, asks);
  const pending = reads.some((read) => read.isPending);
  const found = reads.flatMap(({ data }, index) =>
    data === undefined
      ? []
      : [{ providerId: asks[index].providerId, skills: data.skills }],
  );
  // Rows go in by name, so they wait for the last provider: they would move
  // under the pointer as each one answers. One read again leaves them there.
  if (reads.some((read) => !read.isFetched) || (pending && found.length === 0))
    return <Reading />;
  const failed = reads.flatMap((read, index) =>
    read.isError ? [{ read, providerId: asks[index].providerId }] : [],
  );
  const retry = () => {
    for (const { read } of failed) void read.refetch();
  };
  if (found.length === 0 && failed.length > 0)
    return (
      <NothingRead scope={scope} error={failed[0].read.error} onRetry={retry} />
    );
  const skills = installedSkills(found);
  if (skills.length === 0 && failed.length === 0 && !pending)
    return (
      <p className="text-ui-sm text-muted-foreground">
        Your providers have no skills here.
      </p>
    );
  return (
    <>
      {pending ? <Reading /> : null}
      {failed.length === 0 ? null : (
        <TeamReadFailed
          message={`Couldn't read the skills of ${namesOf([
            ...new Set(failed.map(({ providerId }) => providerId)),
          ])}.`}
          onRetry={retry}
        />
      )}
      {skills.length === 0 ? null : (
        <>
          <InstalledTable skills={skills} kept={props.kept} />
          <ProvidersWithoutSkills
            providers={providersWithout(
              found,
              skills,
              failed.map(({ providerId }) => providerId),
            )}
          />
        </>
      )}
    </>
  );
}

/** In place of the table when the computer answered nothing: that it is away, or that the read failed. */
function NothingRead(props: {
  readonly scope: HostScope;
  readonly error: HostRpcError | null;
  readonly onRetry: () => void;
}): ReactNode {
  const { scope } = props;
  return (
    <HostReadFailure
      scope={scope}
      error={props.error}
      form="notice"
      retry={
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={props.onRetry}
        >
          Try again
        </Button>
      }
    >
      <TeamReadFailed
        message={`Couldn't read the skills on ${scope.hostLabel}.`}
        onRetry={props.onRetry}
      />
    </HostReadFailure>
  );
}
