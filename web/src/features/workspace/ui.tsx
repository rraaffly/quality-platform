import {
  cloneElement,
  createContext,
  useContext,
  useId,
  type ChangeEvent,
  type ReactElement,
  type ReactNode,
} from "react";
import { useForm } from "@tanstack/react-form";
import { Alert } from "#/components/arc/alert/alert";
import { Badge } from "#/components/arc/badge/badge";
import { Button } from "#/components/arc/button/button";
import { Select } from "#/components/arc/select/select";
import { useAction } from "#/lib/api";
import styles from "./ui.module.css";

export function Heading({
  eyebrow,
  title,
  description,
  action,
}: {
  eyebrow: string;
  title: string;
  description?: string;
  action?: ReactNode;
}) {
  return (
    <div className={styles.heading}>
      <div className="min-w-0">
        <p className={styles.eyebrow}>{eyebrow}</p>
        <h1 className={styles.title}>{title}</h1>
        {description && <p className={styles.description}>{description}</p>}
      </div>
      {action && <div className={styles.headingAction}>{action}</div>}
    </div>
  );
}

export function Panel({
  title,
  description,
  children,
  action,
}: {
  title?: string;
  description?: string;
  children: ReactNode;
  action?: ReactNode;
}) {
  return (
    <section className={styles.panel}>
      {title && (
        <div className={styles.panelHeader}>
          <div className="min-w-0">
            <h2>{title}</h2>
            {description && <p>{description}</p>}
          </div>
          {action}
        </div>
      )}
      <div className={styles.panelBody}>{children}</div>
    </section>
  );
}

export function Summary({
  items,
}: {
  items: { label: string; value: ReactNode; detail?: string }[];
}) {
  return (
    <dl className={styles.summary}>
      {items.map(({ label, value, detail }) => (
        <div key={label}>
          <dt>{label}</dt>
          <dd>{value}</dd>
          {detail && <p>{detail}</p>}
        </div>
      ))}
    </dl>
  );
}

export function State({ loading, error }: { loading: boolean; error: string }) {
  if (loading)
    return (
      <p role="status" className="text-sm text-muted-foreground">
        Loading…
      </p>
    );
  if (error)
    return (
      <Alert tone="danger" title="Unable to load data">
        {error}
      </Alert>
    );
  return null;
}

export function Status({ value }: { value: string }) {
  return (
    <Badge
      size="sm"
      className="font-mono text-[10px]"
      tone={
        /FAILED|BLOCKED|REJECTED|STALE|INTERRUPTED/.test(value)
          ? "warning"
          : /APPROVED|SUCCEEDED|CURRENT|RESOLVED/.test(value)
            ? "success"
            : "neutral"
      }
    >
      {value}
    </Badge>
  );
}

function useCommandForm(submit: (fields: Record<string, string>) => Promise<void>) {
  return useForm({
    defaultValues: { fields: {} as Record<string, string>, reviewed: false, confirmed: false },
    onSubmit: async ({ value }) => submit(value.fields),
  });
}

const CommandFormContext = createContext<ReturnType<typeof useCommandForm> | null>(null);

export function ActionForm({
  path = "/api/commands",
  values,
  label,
  children,
  cost = false,
  review = false,
  variant = "primary",
}: {
  path?: string;
  values: Record<string, unknown>;
  label: string;
  children?: ReactNode;
  cost?: boolean;
  review?: boolean;
  variant?: "primary" | "secondary" | "danger";
}) {
  const action = useAction();
  const form = useCommandForm(async (input) => {
    const fields: Record<string, unknown> = { ...input };
    for (const name of ["replacements", "merge_with_ids"]) {
      if (name in fields) {
        try {
          fields[name] = JSON.parse(String(fields[name]));
        } catch {
          return;
        }
      }
    }
    try {
      await action.send(path, { ...values, ...fields, ...(cost ? { confirm_cost: true } : {}) });
    } catch {
      /* The form keeps the same key and shows the error for a deliberate retry. */
    }
  });
  return (
    <CommandFormContext.Provider value={form}>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void form.handleSubmit();
        }}
        className="space-y-3"
      >
        {children}
        {review && (
          <form.Field
            name="reviewed"
            validators={{
              onSubmit: ({ value }) =>
                value ? undefined : "Review this version before submitting.",
            }}
          >
            {(control) => (
              <>
                <label className="flex items-start gap-2 text-xs text-muted-foreground">
                  <input
                    required
                    type="checkbox"
                    className="mt-0.5"
                    checked={control.state.value}
                    onChange={(event) => control.handleChange(event.target.checked)}
                  />
                  I reviewed this exact version and its evidence.
                </label>
                {control.state.meta.errors.map((error) => (
                  <p key={error} role="alert" className="text-xs text-destructive">
                    {error}
                  </p>
                ))}
              </>
            )}
          </form.Field>
        )}
        {cost && (
          <form.Field
            name="confirmed"
            validators={{
              onSubmit: ({ value }) =>
                value ? undefined : "Confirm this paid call before submitting.",
            }}
          >
            {(control) => (
              <>
                <label className="flex items-start gap-2 text-xs text-muted-foreground">
                  <input
                    required
                    type="checkbox"
                    className="mt-0.5"
                    checked={control.state.value}
                    onChange={(event) => control.handleChange(event.target.checked)}
                  />
                  I authorize this paid provider call. It may incur charges; no monetary cap is
                  enforced.
                </label>
                {control.state.meta.errors.map((error) => (
                  <p key={error} role="alert" className="text-xs text-destructive">
                    {error}
                  </p>
                ))}
              </>
            )}
          </form.Field>
        )}
        {action.error && (
          <Alert tone="danger" title="Action not submitted">
            {action.error}
          </Alert>
        )}
        <Button type="submit" size="sm" variant={variant} loading={action.busy}>
          {label}
        </Button>
      </form>
    </CommandFormContext.Provider>
  );
}

export const field = styles.control;
export function Field({
  label,
  children,
}: {
  label: string;
  children: ReactElement<{
    id?: string;
    name?: string;
    defaultValue?: string | number;
    required?: boolean;
    value?: string;
    onChange?: (event: ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => void;
    onValueChange?: (value: string) => void;
    onBlur?: () => void;
  }>;
}) {
  const form = useContext(CommandFormContext);
  const generatedId = useId();
  const id = children.props.id ?? generatedId;
  const name = children.props.name;
  if (form && name) {
    const validate = (value: string) => {
      if (children.props.required && !value.trim()) return `${label} is required.`;
      if (["merge_with_ids", "replacements"].includes(name)) {
        try {
          if (!Array.isArray(JSON.parse(value))) return "Enter a JSON array.";
        } catch {
          return "Enter a valid JSON array.";
        }
      }
      return undefined;
    };
    return (
      <form.Field
        name={`fields.${name}`}
        defaultValue={String(children.props.defaultValue ?? "")}
        validators={{
          onChange: ({ value }) => validate(value),
          onSubmit: ({ value }) => validate(value),
        }}
      >
        {(control) => (
          <div className={styles.field}>
            {children.type !== Select && <label htmlFor={id}>{label}</label>}
            {cloneElement(children, {
              id,
              defaultValue: undefined,
              value: control.state.value,
              onBlur: control.handleBlur,
              ...(children.type === Select
                ? { onValueChange: control.handleChange }
                : {
                    onChange: (event: ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) =>
                      control.handleChange(event.target.value),
                  }),
            })}
            {control.state.meta.errors.map((error) => (
              <p key={error} role="alert" className="text-xs text-destructive">
                {error}
              </p>
            ))}
          </div>
        )}
      </form.Field>
    );
  }
  return (
    <div className={styles.field}>
      <label htmlFor={id}>{label}</label>
      {cloneElement(children, { id })}
    </div>
  );
}
