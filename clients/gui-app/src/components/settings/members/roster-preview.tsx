import { useState } from "react";
import { version } from "@/hooks/environment/environment-version";
import { queryOptions, useQuery } from "@tanstack/react-query";
import type { TargetedOperation } from "@traycer/protocol/environment/directory";
import {
  EnvironmentCloudError,
  environmentPath,
} from "@traycer-clients/shared/environment/environment-cloud";
import { rosterPreviewSchema } from "@traycer/protocol/environment/operation-codecs";
import type {
  RosterChange,
  RosterPreview,
} from "@traycer/protocol/environment/environment-operations";
import {
  openCloud,
  useEnvironmentCloud,
} from "@/hooks/environment/use-environment-cloud";
import {
  operationIdentity,
  scopedAuthn,
} from "@/hooks/environment/scoped-authn";
import { rosterConfirmation, validateRosterPreview } from "./people-intent";
import {
  usePeopleWrite,
  useRefreshPeople,
  type HomeEntry,
  type PeopleScope,
} from "./people-service";
import { PeopleDialog, PeopleFailure } from "./people-dialog";
import { PreviewTable } from "./preview-table";

type Proposal<T> = T extends TargetedOperation
  ? Omit<T, keyof TargetedOperation>
  : never;
export interface Review {
  change: Proposal<RosterChange>;
  person: string;
}
interface Props extends Review {
  scope: PeopleScope;
  name: string;
  onClose: () => void;
  currentCount: number;
  everyone: boolean;
}

function labels(
  { change, person, name, scope }: Props,
  preview: RosterPreview,
) {
  switch (change.kind) {
    case "remove":
      return {
        title: "Remove " + person + " from " + name,
        confirm: "Remove from " + name,
      };
    case "leave":
      return {
        title:
          "Leave " +
          name +
          (preview.lastEditorConfirmationRequired
            ? " without an Editor?"
            : "?"),
        confirm: "Leave " + name,
      };
    case "role":
      if (preview.lastEditorConfirmationRequired)
        return {
          title: "Leave " + name + " without an Editor?",
          confirm: "Become a Viewer",
        };
      return { title: person, confirm: "Save" };
    case "add":
      return { title: "Add people", confirm: "Add" };
    case "audience": {
      if (change.audience === "chosen")
        return { title: "People I choose", confirm: "Save" };
      const added = Object.values(preview.joiningRoleCounts).reduce(
        (total, count) => total + count,
        0,
      );
      return {
        title: "Let everyone in " + scope.team + " join " + name + "?",
        confirm: added
          ? "Add " + added + (added === 1 ? " person" : " people")
          : "Save",
      };
    }
  }
}

function Consequences({
  review,
  preview,
}: {
  review: Props;
  preview: RosterPreview;
}) {
  const { change, name, person, currentCount } = review;
  const { team } = review.scope;
  if (change.kind === "remove")
    return (
      <>
        <p>
          {person} loses access to {name} immediately.
        </p>
        <PreviewTable
          testId="environment-remove"
          rows={[
            {
              label: "Open sessions",
              value: person + "’s sessions in " + name + " close immediately.",
            },
            {
              label: "Other access",
              value: "Removing someone here keeps them in " + team + ".",
            },
          ]}
        />
      </>
    );
  if (change.kind === "leave")
    return (
      <p>
        {person} · {team} / {name}
      </p>
    );
  if (change.kind === "audience") {
    const counts = new Map(Object.entries(preview.joiningRoleCounts));
    const editors = counts.get("editor") ?? 0;
    const viewers = counts.get("viewer") ?? 0;
    return (
      <>
        {preview.futureSeats ? (
          <>
            <p>
              {editors} {editors === 1 ? "Editor" : "Editors"} and {viewers}{" "}
              {viewers === 1 ? "Viewer" : "Viewers"} will join {name} now. The{" "}
              {currentCount} people already in {name} keep their roles.
            </p>
            <p>
              New {team} members will join {name} automatically.
            </p>
          </>
        ) : (
          <p>People I choose</p>
        )}
      </>
    );
  }
  if (preview.lastEditorConfirmationRequired)
    return (
      <div>
        <p className="text-muted-foreground">{person}</p>You’ll become a Viewer.
        You can still read {name}’s tasks.
      </div>
    );
  return (
    <PreviewTable
      testId="environment-role"
      rows={[
        {
          label: person,
          value: change.role === "editor" ? "Editor" : "Viewer",
        },
      ]}
    />
  );
}

function AudienceEffects({
  preview,
  review,
}: {
  preview: RosterPreview;
  review: Props;
}) {
  if (
    review.change.kind !== "audience" &&
    !(review.everyone && !preview.futureSeats)
  )
    return null;
  const counts = new Map(Object.entries(preview.roleCounts));
  return (
    <PreviewTable
      testId="environment-audience"
      rows={[
        {
          label: "Who’s in it",
          value: preview.futureSeats
            ? "Everyone in " +
              review.scope.team +
              ", also people who join later"
            : "People I choose",
        },
        { label: "People", value: preview.peopleCount },
        { label: "Editors", value: counts.get("editor") ?? 0 },
        { label: "Viewers", value: counts.get("viewer") ?? 0 },
        { label: "Computers", value: preview.computerCount },
        { label: "Invitations", value: preview.affectedInviteIds.length },
      ]}
    />
  );
}

export function RosterReview(props: Props & { entry: HomeEntry }) {
  const { scope, onClose, name } = props;
  const refresh = useRefreshPeople(scope.identity);
  const [change] = useState<RosterChange>(() => ({
    ...props.change,
    ...operationIdentity(scope.identity, scope.owner),
    target: version(props.entry),
  }));
  const source = useEnvironmentCloud();
  const path = environmentPath(change.target.environmentId) + "/roster";
  const write = usePeopleWrite(scope.identity);
  const queryFn = async () => {
    const preview = await scopedAuthn(openCloud(source), scope.identity, {
      method: "scoped.environment.previewMembers",
      payload: change,
      path: path + "/preview",
      schema: rosterPreviewSchema,
    });
    validateRosterPreview(change, preview);
    return preview;
  };
  const query = useQuery(
    queryOptions({
      queryKey: ["roster-preview", change],
      queryFn,
      gcTime: 0,
      retry: false,
      refetchOnWindowFocus: false,
      refetchOnReconnect: false,
    }),
  );
  const preview = query.data;
  const reload = () => void refresh().catch(() => undefined);
  const stale =
    query.error instanceof EnvironmentCloudError &&
    query.error.kind === "invalid";
  const retry = write.retry;
  const recover = write.stale ? reload : null;
  const confirm = () => {
    if (!preview) return;
    void write
      .run({
        method: "scoped.environment.members",
        path,
        payload: rosterConfirmation(change, preview, true),
      })
      .then(onClose, () => undefined);
  };
  const copy = preview
    ? labels(props, preview)
    : { title: "Members", confirm: undefined };
  return (
    <PeopleDialog
      title={copy.title}
      description={scope.team + " / " + name}
      onClose={onClose}
      confirm={copy.confirm}
      onConfirm={query.isSuccess && !write.error ? confirm : null}
      busy={write.busy}
    >
      {query.isError ? (
        <PeopleFailure retry={stale ? reload : () => void query.refetch()} />
      ) : null}
      {preview ? (
        <div className="grid gap-3 text-ui-sm">
          <Consequences review={props} preview={preview} />
          <AudienceEffects review={props} preview={preview} />
          {preview.lastEditorConfirmationRequired ? (
            <div>
              <p className="text-muted-foreground">Requests</p>Join requests
              will wait until {name} has an Editor.
            </div>
          ) : null}
        </div>
      ) : null}
      {write.error ? (
        <PeopleFailure
          retry={
            retry ? () => void retry().then(onClose, () => undefined) : recover
          }
        />
      ) : null}
    </PeopleDialog>
  );
}
