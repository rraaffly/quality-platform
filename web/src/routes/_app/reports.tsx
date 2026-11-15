import { Link, createFileRoute } from "@tanstack/react-router";
import { useForm } from "@tanstack/react-form";
import { type InputHTMLAttributes, useState } from "react";
import { createStore, useStore } from "zustand";
import { Button } from "#/components/arc/button/button";
import { Alert } from "#/components/arc/alert/alert";
import { Select } from "#/components/arc/select/select";
import { Field, Heading, Panel, State, Status, field } from "#/features/workspace/ui";
import { EmptyState } from "#/components/arc/empty-state/empty-state";
import { api, type Project, useAction, useResource } from "#/lib/api";

type Report = {
  id: string;
  project_id: string;
  report: {
    run_id: string;
    decision: string;
    dataset_version: string;
    source?: string;
    record_id?: string;
    [key: string]: unknown;
  };
};
export const Route = createFileRoute("/_app/reports")({ component: ReportsPage });

const benchmarkDefaults = {
  project_id: "",
  tier: "2",
  dataset_version: "v0.1",
  agent_role: "analyst",
  repeats: "1",
  max_cost_usd: "5",
  analyst_input: "",
  analyst_output: "",
  planner_input: "",
  planner_output: "",
  evaluator_input: "",
  evaluator_output: "",
  confirm_cost: false,
};
type BenchmarkValues = typeof benchmarkDefaults;
type Quote = {
  fingerprint: string;
  case_count: number;
  provider_calls: number;
  reservation_usd: number;
  maximum_usd: number;
};
function validateBenchmark(value: BenchmarkValues) {
  if (!value.project_id || !value.dataset_version.trim())
    return "Choose a project and dataset version.";
  if (
    !Number.isInteger(Number(value.repeats)) ||
    Number(value.repeats) < 1 ||
    Number(value.repeats) > 5
  )
    return "Repeats must be an integer between 1 and 5.";
  for (const role of ["analyst", "planner", "evaluator"] as const) {
    for (const direction of ["input", "output"] as const) {
      const rate = value[`${role}_${direction}`];
      if (!rate.trim() || !Number.isFinite(Number(rate)) || Number(rate) < 0)
        return "Enter a non-negative token price for every role and direction.";
    }
  }
  const cap = Number(value.max_cost_usd);
  if (
    !value.max_cost_usd.trim() ||
    !Number.isFinite(cap) ||
    cap < 0.01 ||
    cap > (value.tier === "2" ? 5 : 20)
  )
    return "The maximum cost must be positive and within the selected tier limit.";
  return undefined;
}

function ReportsPage() {
  const { data, loading, error } = useResource<{ reports: Report[] }>("/api/reports");
  const projects = useResource<{ projects: Project[] }>("/api/projects");
  const settings = useResource<{ settings_id: string }>("/api/settings");
  const run = useAction();
  const upload = useAction();
  const [store] = useState(() =>
    createStore<{ quote: Quote | null; quoteError: string; importError: string }>(() => ({
      quote: null,
      quoteError: "",
      importError: "",
    })),
  );
  const { quote, quoteError, importError } = useStore(store);
  const setQuoteError = (quoteError: string) => store.setState({ quoteError });
  const benchmarkForm = useForm({
    defaultValues: benchmarkDefaults,
    validators: {
      onSubmit: ({ value }) =>
        validateBenchmark(value) ||
        (!value.confirm_cost ? "Confirm the live provider run and maximum cost." : undefined),
    },
    listeners: {
      onChange: ({ fieldApi }) => {
        if (fieldApi.name !== "confirm_cost") store.setState({ quote: null, quoteError: "" });
      },
    },
    onSubmit: async ({ value }) => runBenchmark(value),
  });
  const importForm = useForm({
    defaultValues: { project_id: "", file: null as File | null },
    validators: {
      onSubmit: ({ value }) =>
        !value.project_id || !value.file ? "Choose a project and a report JSON file." : undefined,
    },
    onSubmit: async ({ value }) => {
      store.setState({ importError: "" });
      try {
        JSON.parse(await value.file!.text());
        const form = new FormData();
        form.set("kind", "register_report");
        form.set("project_id", value.project_id);
        form.set("file", value.file!);
        await upload.send("/api/evaluation/jobs", form);
      } catch (cause) {
        store.setState({ importError: (cause as Error).message });
      }
    },
  });

  function input(
    name: Exclude<keyof BenchmarkValues, "confirm_cost">,
    label: string,
    props: InputHTMLAttributes<HTMLInputElement> = {},
  ) {
    return (
      <benchmarkForm.Field name={name}>
        {(control) => (
          <Field label={label}>
            <input
              {...props}
              className={field}
              name={control.name}
              value={control.state.value}
              onBlur={control.handleBlur}
              onChange={(event) => control.handleChange(event.target.value)}
              required
            />
          </Field>
        )}
      </benchmarkForm.Field>
    );
  }
  function select(
    name: "project_id" | "tier" | "agent_role",
    label: string,
    options: { value: string; label: string }[],
  ) {
    return (
      <benchmarkForm.Field name={name}>
        {(control) => (
          <Select
            label={label}
            name={control.name}
            value={control.state.value}
            onValueChange={control.handleChange}
            options={options}
            placeholder="Choose project"
            required
          />
        )}
      </benchmarkForm.Field>
    );
  }

  function benchmarkPayload(value: BenchmarkValues) {
    const rates = Object.fromEntries(
      ["analyst", "planner", "evaluator"].map((role) => [
        role,
        {
          input_usd_per_million: Number(value[`${role}_input` as keyof BenchmarkValues]),
          output_usd_per_million: Number(value[`${role}_output` as keyof BenchmarkValues]),
        },
      ]),
    );
    return {
      kind: "run_benchmark",
      project_id: value.project_id,
      settings_id: settings.data?.settings_id,
      tier: Number(value.tier),
      dataset_version: value.dataset_version,
      agent_role: value.agent_role,
      repeats: Number(value.repeats),
      max_cost_usd: Number(value.max_cost_usd),
      rates,
      confirm_cost: value.confirm_cost,
    };
  }

  function quoteFingerprint(payload: ReturnType<typeof benchmarkPayload>) {
    return JSON.stringify({ ...payload, confirm_cost: false });
  }

  async function calculateEstimate() {
    const value = benchmarkForm.state.values;
    const validation = validateBenchmark(value);
    if (validation) {
      setQuoteError(validation);
      return;
    }
    const payload = benchmarkPayload(value);
    const params = new URLSearchParams({
      tier: String(payload.tier),
      dataset_version: String(payload.dataset_version),
      agent_role: String(payload.agent_role),
      repeats: String(payload.repeats),
    });
    store.setState({ quote: null });
    setQuoteError("");
    try {
      const estimate = await api<Omit<Quote, "fingerprint">>(`/api/evaluation/estimate?${params}`);
      if (
        quoteFingerprint(benchmarkPayload(benchmarkForm.state.values)) === quoteFingerprint(payload)
      )
        store.setState({ quote: { ...estimate, fingerprint: quoteFingerprint(payload) } });
    } catch (cause) {
      setQuoteError((cause as Error).message);
    }
  }

  async function runBenchmark(value: BenchmarkValues) {
    const payload = benchmarkPayload(value);
    if (!quote || quote.fingerprint !== quoteFingerprint(payload)) {
      setQuoteError("Calculate the reservation again after changing benchmark inputs.");
      return;
    }
    if (payload.max_cost_usd < quote.reservation_usd || payload.max_cost_usd > quote.maximum_usd) {
      setQuoteError(
        "The confirmed cap must cover the quoted reservation and stay within the tier limit.",
      );
      return;
    }
    setQuoteError("");
    try {
      await run.send("/api/evaluation/jobs", payload);
    } catch {
      // The action displays the error in the form.
    }
  }

  return (
    <div className="space-y-10">
      <Heading
        eyebrow="Evaluation"
        title="Benchmark reports"
        description="Run a confirmed benchmark or inspect existing reports. Reading a report never starts a model call."
      />
      <section aria-labelledby="benchmark-heading" className="space-y-5">
        <div className="flex flex-wrap items-baseline justify-between gap-3 border-b border-border pb-4">
          <h2 id="benchmark-heading" className="text-xl font-semibold tracking-tight">
            Run a benchmark
          </h2>
          <span className="font-mono text-[11px] tracking-widest text-muted-foreground uppercase">
            Live provider execution
          </span>
        </div>
        <State
          loading={projects.loading || settings.loading}
          error={projects.error || settings.error}
        />
        {projects.data && settings.data && (
          <form
            onSubmit={(event) => {
              event.preventDefault();
              void benchmarkForm.handleSubmit();
            }}
            className="grid items-start gap-6 xl:grid-cols-[minmax(0,1fr)_minmax(18rem,0.65fr)]"
          >
            <div className="min-w-0 space-y-6">
              <Panel title="01 / Configure the run">
                <p className="text-sm leading-relaxed text-muted-foreground">
                  Choose the project and dataset to evaluate with your saved provider settings.
                </p>
                <div className="grid gap-x-5 gap-y-5 sm:grid-cols-2">
                  {select(
                    "project_id",
                    "Project",
                    projects.data.projects.map((project) => ({
                      value: project.id,
                      label: project.name,
                    })),
                  )}
                  {select("tier", "Tier", [
                    { value: "2", label: "Tier 2" },
                    { value: "3", label: "Tier 3" },
                  ])}
                  {input("dataset_version", "Dataset version")}
                  {select("agent_role", "Agent role for Tier 2", [
                    { value: "analyst", label: "Analyst" },
                    { value: "planner", label: "Planner" },
                  ])}
                  {input("repeats", "Repeats (Tier 3)", { type: "number", min: 1, max: 5 })}
                </div>
              </Panel>
              <Panel title="02 / Declare token pricing">
                <p className="text-sm leading-relaxed text-muted-foreground">
                  Enter your provider's rates for every role. Recorded cost uses these declared
                  prices, in USD per million tokens.
                </p>
                {(["analyst", "planner", "evaluator"] as const).map((role) => (
                  <div key={role} className="grid gap-4 border-t border-border pt-5 sm:grid-cols-2">
                    <h3 className="font-mono text-[11px] tracking-widest text-muted-foreground uppercase sm:col-span-2">
                      {role}
                    </h3>
                    {input(`${role}_input`, "Input USD / million tokens", {
                      type: "number",
                      min: 0,
                      step: "any",
                    })}
                    {input(`${role}_output`, "Output USD / million tokens", {
                      type: "number",
                      min: 0,
                      step: "any",
                    })}
                  </div>
                ))}
              </Panel>
            </div>
            <Panel title="03 / Review & confirm">
              <p className="text-sm leading-relaxed text-muted-foreground">
                This run calls configured providers and may incur charges. Calculate a reservation
                before authorizing execution.
              </p>
              <dl className="divide-y divide-border border-y border-border text-sm">
                <div className="flex justify-between gap-4 py-3">
                  <dt className="text-muted-foreground">Tier 2 limit</dt>
                  <dd className="font-mono">USD 5.00</dd>
                </div>
                <div className="flex justify-between gap-4 py-3">
                  <dt className="text-muted-foreground">Tier 3 limit</dt>
                  <dd className="font-mono">USD 20.00</dd>
                </div>
              </dl>
              <p className="text-xs leading-relaxed text-muted-foreground">
                Benchmark limits do not cap workflow costs.
              </p>
              {input("max_cost_usd", "Maximum cost (USD)", {
                type: "number",
                min: 0.01,
                max: 20,
                step: "0.01",
              })}
              <Button type="button" variant="secondary" onClick={() => void calculateEstimate()}>
                Calculate cost reservation
              </Button>
              {quote && (
                <div aria-live="polite" className="space-y-4 border-y border-border py-5">
                  <p className="font-mono text-[11px] tracking-widest text-muted-foreground uppercase">
                    Calculated reservation
                  </p>
                  <p className="font-mono text-2xl tracking-tight">
                    USD {quote.reservation_usd.toFixed(2)}
                  </p>
                  <p className="text-sm leading-relaxed text-muted-foreground">
                    {quote.case_count} approved cases ×{" "}
                    {quote.provider_calls / (quote.case_count || 1)} calls per case across all
                    repeats.
                  </p>
                  <p className="text-xs text-muted-foreground">
                    Tier maximum: USD {quote.maximum_usd.toFixed(2)}. Recalculate after changing any
                    inputs.
                  </p>
                </div>
              )}
              {quoteError && (
                <Alert tone="danger" title="Cost estimate unavailable">
                  {quoteError}
                </Alert>
              )}
              <label className="flex items-start gap-3 border-t border-border pt-5 text-sm leading-relaxed">
                <benchmarkForm.Field name="confirm_cost">
                  {(control) => (
                    <input
                      className="mt-1 shrink-0 accent-foreground"
                      type="checkbox"
                      name={control.name}
                      checked={control.state.value}
                      onBlur={control.handleBlur}
                      onChange={(event) => control.handleChange(event.target.checked)}
                      required
                    />
                  )}
                </benchmarkForm.Field>
                <span>I confirm this live provider run and its declared maximum cost.</span>
              </label>
              {run.error && (
                <Alert tone="danger" title="Benchmark not queued">
                  {run.error}
                </Alert>
              )}
              <benchmarkForm.Subscribe selector={(state) => state.errors}>
                {(errors) =>
                  errors.length ? (
                    <Alert tone="danger" title="Check benchmark inputs">
                      {errors.join(" ")}
                    </Alert>
                  ) : null
                }
              </benchmarkForm.Subscribe>
              <Button type="submit" loading={run.busy}>
                Queue benchmark
              </Button>
            </Panel>
          </form>
        )}
      </section>
      <Panel title="Register an existing report summary">
        <p className="max-w-2xl text-sm leading-relaxed text-muted-foreground">
          Imported reports are for viewing only; release evidence requires a Web benchmark run.
        </p>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void importForm.handleSubmit();
          }}
          className="grid items-end gap-5 md:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto]"
        >
          <importForm.Field name="project_id">
            {(control) => (
              <Select
                label="Project"
                name={control.name}
                value={control.state.value}
                onValueChange={control.handleChange}
                options={(projects.data?.projects ?? []).map((project) => ({
                  value: project.id,
                  label: project.name,
                }))}
                placeholder="Choose project"
                required
              />
            )}
          </importForm.Field>
          <importForm.Field name="file">
            {(control) => (
              <Field label="report.json">
                <input
                  className={field}
                  name={control.name}
                  type="file"
                  accept=".json"
                  onBlur={control.handleBlur}
                  onChange={(event) => control.handleChange(event.target.files?.[0] ?? null)}
                  required
                />
              </Field>
            )}
          </importForm.Field>
          <Button type="submit" variant="secondary" loading={upload.busy}>
            Register report
          </Button>
        </form>
        <importForm.Subscribe selector={(state) => state.errors}>
          {(errors) =>
            errors.length ? (
              <Alert tone="danger" title="Check report inputs">
                {errors.join(" ")}
              </Alert>
            ) : null
          }
        </importForm.Subscribe>
        {(importError || upload.error) && (
          <Alert tone="danger" title="Report not registered">
            {importError || upload.error}
          </Alert>
        )}
      </Panel>
      <section aria-labelledby="history-heading" className="space-y-5">
        <div className="flex flex-wrap items-baseline justify-between gap-3 border-b border-border pb-4">
          <div>
            <p className="mb-2 font-mono text-[11px] tracking-widest text-muted-foreground uppercase">
              Report archive
            </p>
            <h2 id="history-heading" className="text-xl font-semibold tracking-tight">
              Report history
            </h2>
          </div>
          <p className="text-sm text-muted-foreground">
            Read-only summaries and benchmark evidence
          </p>
        </div>
        <State loading={loading} error={error} />
        {data &&
          (data.reports.length ? (
            data.reports.map((entry) => (
              <Panel
                key={entry.id}
                title={entry.report.run_id}
                action={<Status value={entry.report.decision} />}
              >
                <dl className="grid gap-4 text-sm sm:grid-cols-3">
                  <div className="min-w-0">
                    <dt className="mb-1 font-mono text-[10px] tracking-widest text-muted-foreground uppercase">
                      Project
                    </dt>
                    <dd className="break-all font-mono text-xs">{entry.project_id}</dd>
                  </div>
                  <div className="min-w-0">
                    <dt className="mb-1 font-mono text-[10px] tracking-widest text-muted-foreground uppercase">
                      Dataset
                    </dt>
                    <dd className="break-all font-mono text-xs">{entry.report.dataset_version}</dd>
                  </div>
                  <div>
                    <dt className="mb-1 font-mono text-[10px] tracking-widest text-muted-foreground uppercase">
                      Source
                    </dt>
                    <dd>
                      {entry.report.source === "web" ? "Web benchmark" : "Imported · viewing only"}
                    </dd>
                  </div>
                </dl>
                {entry.report.source === "web" && entry.report.record_id && (
                  <Link
                    to="/evaluation/$project/$report"
                    params={{ project: entry.project_id, report: entry.report.record_id }}
                    className="inline-block text-sm font-medium underline underline-offset-4"
                  >
                    Review candidate and attach evidence
                  </Link>
                )}
                <details className="border-t border-border pt-4">
                  <summary className="cursor-pointer font-mono text-[11px] tracking-wider text-muted-foreground uppercase">
                    Inspect report JSON
                  </summary>
                  <pre className="mt-4 max-h-[36rem] overflow-auto whitespace-pre-wrap break-words border border-border bg-background p-4 font-mono text-xs leading-relaxed">
                    {JSON.stringify(entry.report, null, 2)}
                  </pre>
                </details>
              </Panel>
            ))
          ) : (
            <Panel>
              <EmptyState
                title="No registered reports"
                description="Run a benchmark or register an existing summary. An empty dashboard is not evidence of release readiness."
              />
            </Panel>
          ))}
      </section>
    </div>
  );
}
