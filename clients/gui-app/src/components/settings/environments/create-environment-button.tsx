import { useState } from "react";
import { useMutation, useQuery, queryOptions } from "@tanstack/react-query";
import { Plus } from "lucide-react";
import { toast } from "sonner";
import {
  CLOUD_UNAVAILABLE_MESSAGE,
  SECRETS_NO_ANSWER_MESSAGE,
  SETTINGS_REFUSED_MESSAGE,
} from "@traycer-clients/shared/environment/environment-cloud";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useLiveFlag } from "@/components/settings/environment/configuration-source";
import { currentViewerGeneration } from "@/stores/auth/viewer-generation";
import { followCreatedEnvironment } from "@/stores/settings/created-environments";
import { useWriteSlot } from "@/hooks/use-write-slot";
import { type DirectoryIdentity } from "@/hooks/environment/scoped-authn";
import {
  openCloud,
  useEnvironmentCloud,
} from "@/hooks/environment/use-environment-cloud";
import {
  creationChoices,
  createEnvironment,
  mayCreate,
  type OwnerRow,
  type PreparedEnvironment,
} from "./environment-creation";
import type { SettingsPickerProps } from "./environment-picker";
import { NewEnvironmentDialog } from "./new-environment-dialog";

type Group = SettingsPickerProps["groups"][number];

export function CreateEnvironmentButton({
  identity,
  group,
}: {
  identity: DirectoryIdentity;
  group: Group;
}) {
  const [opening, setOpening] = useState<DirectoryIdentity | null>(null);
  const source = useEnvironmentCloud();
  const row = identity.directory.owners.find(({ owner }) =>
    owner.kind === "personal"
      ? group.personal && owner.userId === group.id
      : !group.personal && owner.teamId === group.id,
  );
  if (!source || !row || !mayCreate(identity, row)) return null;
  return (
    <>
      <Button size="sm" variant="outline" onClick={() => setOpening(identity)}>
        <Plus />
        New environment
      </Button>
      {opening?.directory === identity.directory &&
        opening.scopedMethods === identity.scopedMethods &&
        opening.actingEnvironmentId === identity.actingEnvironmentId && (
          <CreateSession
            identity={opening}
            owner={row}
            name={group.name}
            onClose={() => setOpening(null)}
          />
        )}
    </>
  );
}

function CreateSession({
  identity,
  owner,
  name,
  onClose,
}: {
  identity: DirectoryIdentity;
  owner: OwnerRow;
  name: string;
  onClose: () => void;
}) {
  const source = useEnvironmentCloud();
  const [sessionId] = useState(() => crypto.randomUUID());
  const [viewer] = useState(currentViewerGeneration);
  const current = useLiveFlag(mayCreate(identity, owner));
  const slot = useWriteSlot<"create">();
  const queryFn = () => creationChoices(openCloud(source), identity, owner);
  const choices = useQuery(
    queryOptions({
      queryKey: ["environment-candidates", sessionId],
      queryFn,
      gcTime: 0,
      staleTime: Infinity,
      retry: false,
    }),
  );
  const save = useMutation({
    retry: false,
    networkMode: "always",
    mutationFn: ({ input }: PreparedEnvironment) => {
      if (!current()) throw new Error(SETTINGS_REFUSED_MESSAGE);
      return createEnvironment(openCloud(source), identity, input);
    },
    onSuccess: (id, { input }) => {
      if (current()) onClose();
      followCreatedEnvironment({
        userId: identity.userId,
        viewer,
        id,
        name: input.name,
        owner: name,
        pick:
          input.owner.kind === "personal"
            ? { kind: "personal", environmentId: id }
            : { kind: "team", environmentId: id },
      });
    },
    onError: (error) => {
      if (current())
        toast.error(
          error.message === SETTINGS_REFUSED_MESSAGE
            ? SETTINGS_REFUSED_MESSAGE
            : SECRETS_NO_ANSWER_MESSAGE.change,
        );
    },
  });
  function submit(prepared: PreparedEnvironment) {
    if (!current()) return;
    const release = slot.take("create");
    if (release)
      void save
        .mutateAsync(prepared)
        .catch(() => undefined)
        .finally(release);
  }
  if (!choices.data)
    return (
      <Dialog
        open
        onOpenChange={(open) => {
          if (!open) onClose();
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>New environment in {name}</DialogTitle>
          </DialogHeader>
          {choices.isError ? (
            <p role="alert">{CLOUD_UNAVAILABLE_MESSAGE}</p>
          ) : null}
        </DialogContent>
      </Dialog>
    );
  return (
    <NewEnvironmentDialog
      owner={name}
      session={{
        sessionId,
        choices: choices.data,
        saving: slot.holder !== null,
        submit,
      }}
      onClose={() => {
        if (!slot.isHeld()) onClose();
      }}
    />
  );
}
