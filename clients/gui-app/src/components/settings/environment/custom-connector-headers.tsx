import type { ReactNode } from "react";
import { X } from "lucide-react";
import {
  addHeader,
  keyReplacedByHeader,
  removeHeader,
  replaceHeaderValue,
  sameHeaderName,
  shownKeyHeader,
  typeHeaderName,
  typeHeaderValue,
  typeKeyHeader,
  type CustomConnectorHeader,
} from "@traycer/protocol/environment/custom-connector-form";
import {
  CUSTOM_CONNECTOR_WORDS as WORDS,
  headerLine,
} from "@traycer/protocol/environment/custom-connector-form-words";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { ConnectorSecretInput } from "./custom-connector-secret-input";
import type {
  CustomConnectorFormWork,
  FormControl,
} from "./use-custom-connector-form";

/** The two columns and the remove button, one under the other where they don't fit. */
const ROW =
  "grid grid-cols-[minmax(0,1fr)_minmax(0,1.25fr)_2.25rem] @max-[16.25rem]:grid-cols-[minmax(0,1fr)_2.25rem]";
const VALUE_CELL =
  "flex min-w-0 items-center border-l @max-[16.25rem]:col-start-1 @max-[16.25rem]:row-start-2 @max-[16.25rem]:border-t @max-[16.25rem]:border-l-0 @max-[16.25rem]:border-dashed";
const REMOVE_CELL =
  "flex min-w-0 items-center justify-center @max-[16.25rem]:col-start-2 @max-[16.25rem]:row-span-2 @max-[16.25rem]:row-start-1";

/** What goes with every request: the key's own header first, then the extra ones. */
export function ConnectorHeaders(props: {
  readonly work: CustomConnectorFormWork;
  readonly id: string;
}): ReactNode {
  const { work, id } = props;
  const { form } = work;
  const withKey = form.signIn === "key";
  return (
    <div className="@container flex min-w-0 flex-col gap-1.75">
      <span id={`${id}headers`} className="text-ui-sm font-medium">
        {WORDS.headers}
      </span>
      <div
        role="table"
        aria-labelledby={`${id}headers`}
        className="overflow-hidden rounded-md border border-input text-ui-sm"
      >
        {withKey || form.headers.length > 0 ? (
          <div
            role="row"
            className={cn(
              ROW,
              "border-b bg-foreground/6 text-[0.78125rem]/4.5 font-medium text-muted-foreground @max-[16.25rem]:sr-only",
            )}
          >
            <span role="columnheader" className="px-2.5 py-1.5">
              {WORDS.headerName}
            </span>
            <span role="columnheader" className="border-l px-2.5 py-1.5">
              {WORDS.headerValue}
            </span>
            <span />
          </div>
        ) : null}
        {withKey ? <KeyHeaderRow work={work} id={id} /> : null}
        {form.headers.map((row) => (
          <HeaderRow key={row.id} work={work} id={id} row={row} />
        ))}
        <Button
          type="button"
          variant="ghost"
          size="table-foot"
          data-control="addHeader"
          onClick={() =>
            work.change(addHeader, `headerName${form.nextHeaderId}`)
          }
        >
          {WORDS.addHeader}
        </Button>
      </div>
    </div>
  );
}

/** A line under a row: what is wrong with it, or what it does. */
function RowLine(props: {
  readonly id: string | undefined;
  readonly tone: "text-destructive" | "text-muted-foreground";
  readonly text: string | null;
}): ReactNode {
  return props.text === null ? null : (
    <p
      id={props.id}
      className={cn("px-2.5 py-1.5 text-[0.8125rem]/4.75", props.tone)}
    >
      {props.text}
    </p>
  );
}

function KeyHeaderRow(props: {
  readonly work: CustomConnectorFormWork;
  readonly id: string;
}): ReactNode {
  const { work, id } = props;
  const { form } = work;
  const problem = form.errors.keyHeader;
  const name = shownKeyHeader(form);
  const replaced = keyReplacedByHeader(form);
  return (
    <div className="border-b">
      <div role="row" className={ROW}>
        <div role="cell" className="min-w-0">
          <HeaderNameInput
            control="keyHeader"
            label={WORDS.keyHeaderName}
            value={name}
            replaced={replaced}
            problemId={problem === undefined ? null : `${id}keyHeaderError`}
            onChange={(value) =>
              work.change((current) => typeKeyHeader(current, value), null)
            }
          />
        </div>
        <div role="cell" className={cn(VALUE_CELL, "min-h-8 gap-1.75 px-2.5")}>
          <span
            className={cn(
              "flex min-w-0 items-center gap-1.75",
              replaced && "line-through opacity-50",
            )}
          >
            {sameHeaderName(name, "Authorization") ? (
              <span>{WORDS.bearer}</span>
            ) : null}
            <span className="rounded-md border bg-foreground/6 px-1.75 py-0.5 text-[0.78125rem]/4.5 whitespace-nowrap">
              {WORDS.key}
            </span>
          </span>
        </div>
        <div role="cell" className={REMOVE_CELL} />
      </div>
      <RowLine
        id={`${id}keyHeaderError`}
        tone="text-destructive"
        text={problem ?? null}
      />
    </div>
  );
}

function HeaderNameInput(props: {
  readonly control: FormControl;
  readonly label: string;
  readonly value: string;
  /** Another row is sent in place of this one. */
  readonly replaced: boolean;
  readonly problemId: string | null;
  readonly onChange: (value: string) => void;
}): ReactNode {
  return (
    <div
      data-struck={props.replaced ? "" : undefined}
      className={cn(props.replaced && "opacity-50")}
    >
      <Input
        variant="cell"
        aria-label={props.label}
        data-control={props.control}
        autoComplete="off"
        autoCapitalize="off"
        autoCorrect="off"
        spellCheck={false}
        value={props.value}
        aria-invalid={props.problemId === null ? undefined : true}
        aria-describedby={props.problemId ?? undefined}
        onChange={(event) => props.onChange(event.currentTarget.value)}
      />
    </div>
  );
}

function HeaderRow(props: {
  readonly work: CustomConnectorFormWork;
  readonly id: string;
  readonly row: CustomConnectorHeader;
}): ReactNode {
  const { work, id, row } = props;
  const { errors } = work.form;
  const nameProblem = errors[`headerName${row.id}`];
  const valueProblem = errors[`headerValue${row.id}`];
  const nameError = `${id}headerName${row.id}Error`;
  const valueError = `${id}headerValue${row.id}Error`;
  return (
    <div className="border-b">
      <div role="row" className={ROW}>
        <div role="cell" className="min-w-0">
          <HeaderNameInput
            control={`headerName${row.id}`}
            label={WORDS.headerName}
            value={row.name}
            replaced={false}
            problemId={nameProblem === undefined ? null : nameError}
            onChange={(value) =>
              work.change(
                (current) => typeHeaderName(current, row.id, value),
                null,
              )
            }
          />
        </div>
        <div role="cell" className={VALUE_CELL}>
          {row.kept ? (
            <span className="flex min-h-8 min-w-0 flex-1 items-center justify-between gap-2 px-2.5">
              <span className="text-muted-foreground">{WORDS.saved}</span>
              <Button
                type="button"
                variant="quiet-link"
                size="field-link"
                onClick={() =>
                  work.change(
                    (current) => replaceHeaderValue(current, row.id),
                    `headerValue${row.id}`,
                  )
                }
              >
                {WORDS.replace}
              </Button>
            </span>
          ) : (
            <ConnectorSecretInput
              id={undefined}
              label={WORDS.headerValue}
              eye={WORDS.showHeaderValue}
              control={`headerValue${row.id}`}
              variant="cell"
              value={row.value}
              problemId={valueProblem === undefined ? null : valueError}
              onChange={(value) =>
                work.change(
                  (current) => typeHeaderValue(current, row.id, value),
                  null,
                )
              }
            />
          )}
        </div>
        <div role="cell" className={REMOVE_CELL}>
          <Button
            type="button"
            variant="muted"
            size="icon-sm"
            aria-label={WORDS.removeHeader}
            onClick={() =>
              work.change(
                (current) => removeHeader(current, row.id),
                "addHeader",
              )
            }
          >
            <X aria-hidden />
          </Button>
        </div>
      </div>
      <RowLine
        id={nameError}
        tone="text-destructive"
        text={nameProblem ?? null}
      />
      <RowLine
        id={valueError}
        tone="text-destructive"
        text={valueProblem ?? null}
      />
      <RowLine
        id={undefined}
        tone="text-muted-foreground"
        text={headerLine(work.form, row)}
      />
    </div>
  );
}
