import { useState, type ReactNode } from "react";
import type { JoinedEnvironment } from "@/components/environments/environment-view";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { SecretRowReplaceForm } from "./secret-row-replace-form";

const list = new Intl.ListFormat("en-GB");

export interface SecretValueHome {
  readonly home: JoinedEnvironment;
  readonly localVersion: string | null;
}
type Replacement =
  | { readonly kind: "shared" }
  | { readonly kind: "here"; readonly id: string };

export function EnvironmentSecretValues(props: {
  readonly name: string;
  readonly currentId: string;
  readonly homes: readonly SecretValueHome[];
  readonly sharedVersion: string;
  readonly pending: boolean;
  readonly allowShared?: boolean;
  readonly localOnly?: boolean;
  readonly removeAction?: ReactNode;
  readonly onUseShared: (id: string, version: string) => void;
  readonly onReplace: (
    target: Replacement,
    value: string,
    version: string,
  ) => void;
}) {
  const [editing, edit] = useState(false);
  const [shared, chooseShared] = useState(false);
  const current = props.homes.find(
    (entry) => entry.home.id === props.currentId,
  );
  if (!current || !current.home.capabilities.includes("readSettings"))
    return null;
  const mayChange = current.home.capabilities.includes("changeSettings");
  const local = current.localVersion;
  if (editing && mayChange) {
    const canReplaceShared =
      props.allowShared !== false &&
      props.homes.every(
        ({ home, localVersion }) =>
          localVersion !== null || home.capabilities.includes("changeSettings"),
      );
    const affected = props.homes
      .filter((entry) => entry.localVersion === null)
      .map((entry) => entry.home.name);
    const choices = (
      <div className="grid w-full gap-2 text-ui-sm">
        <strong>Where should the new value apply?</strong>
        <RadioGroup
          aria-label="Where should the new value apply?"
          disabled={props.pending}
          value={shared ? "shared" : "here"}
          onValueChange={(value) => chooseShared(value === "shared")}
        >
          <Label variant="option">
            <RadioGroupItem value="shared" disabled={!canReplaceShared} />
            Change everywhere it is shared{" "}
            <span className="text-muted-foreground">
              {list.format(affected)}
            </span>
          </Label>
          <Label variant="option">
            <RadioGroupItem value="here" />
            Only in {current.home.name}
          </Label>
        </RadioGroup>
      </div>
    );
    return (
      <SecretRowReplaceForm
        secretName={props.name}
        expectedVersionId={
          shared ? props.sharedVersion : (local ?? props.sharedVersion)
        }
        anyway={false}
        locked={props.pending || (shared && !canReplaceShared)}
        isPending={props.pending}
        problem={null}
        audience={{ environmentChoices: choices }}
        onClearProblem={() => undefined}
        onReplace={(value, version) => {
          if (shared && !canReplaceShared) return;
          props.onReplace(
            shared ? { kind: "shared" } : { kind: "here", id: props.currentId },
            value,
            version,
          );
        }}
        onCancel={() => edit(false)}
      />
    );
  }
  return (
    <div className="grid min-w-0 grid-cols-1 gap-3 wrap-anywhere text-ui-sm">
      {mayChange ? (
        <div className="flex flex-wrap justify-end gap-2">
          <Button
            variant="outline"
            size="sm"
            disabled={props.pending}
            onClick={() => {
              chooseShared(false);
              edit(true);
            }}
          >
            Replace value
          </Button>
          {props.removeAction}
        </div>
      ) : null}
      {props.localOnly ? null : (
        <ul className="divide-y divide-border/60 rounded-lg border border-border/60">
          {props.homes.map(({ home, localVersion }) => (
            <li
              key={home.id}
              className="flex flex-wrap items-center gap-3 px-3 py-2"
            >
              <span className="font-medium">{home.name}</span>
              {localVersion === null ? (
                <span className="text-ui-xs text-muted-foreground">
                  Shared value
                </span>
              ) : (
                <Badge variant="info">
                  {home.id === props.currentId
                    ? "Uses a different value here"
                    : "Uses a different value"}
                </Badge>
              )}
              {mayChange &&
              home.id === props.currentId &&
              localVersion !== null ? (
                <div className="ms-auto">
                  <Button
                    size="xs"
                    variant="outline"
                    disabled={props.pending}
                    onClick={() => props.onUseShared(home.id, localVersion)}
                  >
                    Use shared value
                  </Button>
                </div>
              ) : null}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
