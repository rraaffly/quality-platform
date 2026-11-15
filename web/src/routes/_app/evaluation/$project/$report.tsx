import { createFileRoute } from "@tanstack/react-router";
import { useForm } from "@tanstack/react-form";
import { useState } from "react";
import { createStore, useStore } from "zustand";
import { Alert } from "#/components/arc/alert/alert";
import { Button } from "#/components/arc/button/button";
import { Select } from "#/components/arc/select/select";
import { Field, Heading, Panel, State, field } from "#/features/workspace/ui";
import { useAction, useResource } from "#/lib/api";

type ObservedItem = { id: string; kind: string; content: string };
type Packet = {
  candidate_run_id: string;
  repeat_run_ids: string[];
  outputs: Array<Record<string, { observed_items: ObservedItem[] }>>;
};
type ReviewContext = {
  dataset_version: string;
  cases: Record<
    string,
    {
      sources: Record<string, string[]>;
      expected_items: Array<{
        id: string;
        kind: string;
        semantic_definition?: string;
        accepted_contents?: string[];
      }>;
    }
  >;
};

export const Route = createFileRoute("/_app/evaluation/$project/$report")({
  component: ReviewPage,
});

type ReleaseStage = "prepare_release" | "review_release" | "promote_baseline";
const releaseDefaults = {
  human_id: "",
  calibration_id: "",
  reviewed_evidence: "",
  reviewer: "",
  status: "REJECTED",
  bootstrap: false,
  release_id: "",
  confirm_promotion: false,
  thresholds: JSON.stringify(
    {
      version: "v1",
      status: "ILLUSTRATIVE",
      minimum_precision: 0.95,
      minimum_recall: 0.95,
      minimum_evidence_accuracy: 0.98,
      maximum_precision_regression: 0.02,
      maximum_recall_regression: 0.02,
      maximum_evidence_regression: 0.02,
    },
    null,
    2,
  ),
};
function parseObject(source: string): Record<string, unknown> {
  const value: unknown = JSON.parse(source);
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("JSON must be an object.");
  return value as Record<string, unknown>;
}
function jsonError(source: string) {
  try {
    parseObject(source);
  } catch (cause) {
    return (cause as Error).message;
  }
  return undefined;
}

function ReviewPage() {
  const { project, report } = Route.useParams();
  const packet = useResource<Packet>(
    `/api/projects/${encodeURIComponent(project)}/evaluation/${encodeURIComponent(report)}/review-packet`,
  );
  const context = useResource<ReviewContext>(
    `/api/projects/${encodeURIComponent(project)}/evaluation/${encodeURIComponent(report)}/review-context`,
  );
  const action = useAction();
  const caseIds = Object.keys(packet.data?.outputs[0] ?? {}).sort();
  const base = { kind: "evaluation_action", project_id: project, report_id: report };
  const [store] = useState(() => createStore<{ error: string }>(() => ({ error: "" })));
  const localError = useStore(store, (state) => state.error);
  async function send(payload: Record<string, unknown>) {
    store.setState({ error: "" });
    try {
      await action.send("/api/evaluation/jobs", payload);
    } catch (cause) {
      store.setState({ error: (cause as Error).message });
    }
  }
  const reviewForm = useForm({
    defaultValues: {
      reviewer: "",
      ratings: [] as { rating: string; uncertainty: string; critical: boolean }[],
      confirm_independent: false,
      confirm_all_repeats_reviewed: false,
    },
    validators: {
      onSubmit: ({ value }) => {
        if (!value.reviewer.trim() || !value.confirm_independent)
          return "Enter a reviewer and confirm independent review.";
        if ((packet.data?.outputs.length ?? 0) > 1 && !value.confirm_all_repeats_reviewed)
          return "Confirm that every repeat was reviewed.";
        for (const [index, caseId] of caseIds.entries()) {
          const rating = value.ratings[index];
          if (
            !rating?.rating ||
            !Number.isInteger(Number(rating.rating)) ||
            Number(rating.rating) < 1 ||
            Number(rating.rating) > 5
          )
            return `Enter a rating from 1 to 5 for ${caseId}.`;
          const uncertainty = Number(rating.uncertainty ?? "0");
          if (
            rating.uncertainty === "" ||
            !Number.isFinite(uncertainty) ||
            uncertainty < 0 ||
            uncertainty > 1
          )
            return `Enter uncertainty from 0 to 1 for ${caseId}.`;
        }
        return undefined;
      },
    },
    onSubmit: async ({ value }) => {
      const reviewedAt = new Date().toISOString();
      await send({
        ...base,
        action: "capture_review",
        reviews: caseIds.map((caseId, index) => ({
          case_id: caseId,
          rating: Number(value.ratings[index].rating),
          critical: value.ratings[index].critical ?? false,
          reviewer: value.reviewer.trim(),
          reviewed_at: reviewedAt,
          blind: true,
          model_snapshot_id: null,
          uncertainty: Number(value.ratings[index].uncertainty ?? "0"),
        })),
        confirm_independent: value.confirm_independent,
        confirm_all_repeats_reviewed: value.confirm_all_repeats_reviewed,
      });
    },
  });
  const productivityForm = useForm({
    defaultValues: { productivity: "" },
    validators: { onSubmit: ({ value }) => jsonError(value.productivity) },
    onSubmit: async ({ value }) =>
      send({
        ...base,
        action: "record_productivity",
        productivity: parseObject(value.productivity),
      }),
  });
  const calibrationForm = useForm({
    defaultValues: { human_id: "" },
    validators: {
      onSubmit: ({ value }) =>
        !value.human_id.trim() ? "Enter the completed human review ID." : undefined,
    },
    onSubmit: async ({ value }) => send({ ...base, action: "calibrate", human_id: value.human_id }),
  });
  const releaseForm = useForm({
    defaultValues: releaseDefaults,
    onSubmitMeta: { stage: "prepare_release" as ReleaseStage },
    validators: {
      onSubmit: ({ value }) =>
        !value.human_id.trim() || !value.calibration_id.trim()
          ? "Enter the human review and calibration IDs."
          : jsonError(value.thresholds),
    },
    onSubmit: async ({ value, meta }) => {
      const stage = meta.stage;
      const evidence = value.reviewed_evidence
        .split("\n")
        .map((line) => line.trim())
        .filter(Boolean);
      if (stage === "review_release" && (!value.reviewer.trim() || !evidence.length)) {
        store.setState({
          error: "Enter a release reviewer and the exact prepared evidence hashes.",
        });
        return;
      }
      if (stage === "promote_baseline" && (!value.release_id.trim() || !value.confirm_promotion)) {
        store.setState({
          error: "Enter the approved release review ID and explicitly confirm promotion.",
        });
        return;
      }
      const payload: Record<string, unknown> = {
        ...base,
        action: stage,
        human_id: value.human_id,
        calibration_id: value.calibration_id,
        thresholds: parseObject(value.thresholds),
      };
      if (stage === "prepare_release") payload.reviewed_evidence = evidence;
      if (stage === "review_release") {
        payload.bootstrap = value.bootstrap;
        payload.approval = {
          candidate_run_id: packet.data?.candidate_run_id,
          status: value.status,
          reviewer: value.reviewer,
          reviewed_at: new Date().toISOString(),
          reviewed_evidence: evidence,
        };
      }
      if (stage === "promote_baseline") {
        payload.release_id = value.release_id;
        payload.confirm_promotion = value.confirm_promotion;
      }
      await send(payload);
    },
  });
  function releaseInput(
    name: "human_id" | "calibration_id" | "reviewer" | "release_id",
    label: string,
    required = false,
  ) {
    return (
      <releaseForm.Field name={name}>
        {(control) => (
          <Field label={label}>
            <input
              className={field}
              name={control.name}
              value={control.state.value}
              onBlur={control.handleBlur}
              onChange={(event) => control.handleChange(event.target.value)}
              required={required}
            />
          </Field>
        )}
      </releaseForm.Field>
    );
  }
  function releaseText(
    name: "thresholds" | "reviewed_evidence",
    label: string,
    rows: number,
    required = false,
  ) {
    return (
      <releaseForm.Field name={name}>
        {(control) => (
          <Field label={label}>
            <textarea
              className={field}
              name={control.name}
              rows={rows}
              value={control.state.value}
              onBlur={control.handleBlur}
              onChange={(event) => control.handleChange(event.target.value)}
              required={required}
            />
          </Field>
        )}
      </releaseForm.Field>
    );
  }
  function releaseCheck(name: "bootstrap" | "confirm_promotion", label: string) {
    return (
      <releaseForm.Field name={name}>
        {(control) => (
          <label className="flex gap-2 text-sm">
            <input
              type="checkbox"
              name={control.name}
              checked={control.state.value}
              onBlur={control.handleBlur}
              onChange={(event) => control.handleChange(event.target.checked)}
            />
            {label}
          </label>
        )}
      </releaseForm.Field>
    );
  }

  return (
    <div className="space-y-5">
      <Heading
        eyebrow="Independent review"
        title={`Review ${packet.data?.candidate_run_id ?? report.slice(0, 8)}`}
        description="Rate candidate outputs before opening evaluator findings. Review every repeat and record the worst correctness for each case."
      />
      <State loading={packet.loading} error={packet.error} />
      {packet.data && (
        <>
          <Panel title="Candidate outputs">
            <p className="mb-3 text-sm text-muted-foreground">
              {packet.data.outputs.length} repeat(s). The private packet contains candidate content
              and no AI ratings.
            </p>
            {caseIds.map((caseId) => (
              <div key={caseId} className="border-t border-border py-3">
                <strong>{caseId}</strong>
                {packet.data!.outputs.map((repeat, index) => (
                  <div key={index} className="mt-2 border-l-2 border-primary pl-3 text-sm">
                    <small className="text-muted-foreground">Repeat {index + 1}</small>
                    {repeat[caseId]?.observed_items.map((item) => (
                      <p key={item.id}>
                        {item.id} · {item.kind} · {item.content}
                      </p>
                    ))}
                  </div>
                ))}
              </div>
            ))}
          </Panel>
          <Panel title="Pinned sources and approved gold">
            <State loading={context.loading} error={context.error} />
            {context.data &&
              caseIds.map((caseId) => (
                <div key={caseId} className="border-t border-border py-3 text-sm">
                  <strong>{caseId}</strong>
                  {Object.entries(context.data!.cases[caseId]?.sources ?? {}).map(
                    ([sourceId, lines]) => (
                      <div key={sourceId} className="mt-2">
                        <small className="text-muted-foreground">Source {sourceId}</small>
                        <pre className="overflow-x-auto whitespace-pre-wrap">
                          {lines.join("\n")}
                        </pre>
                      </div>
                    ),
                  )}
                  {(context.data!.cases[caseId]?.expected_items ?? []).map((item) => (
                    <p key={item.id} className="mt-2">
                      {item.id} · {item.kind}:{" "}
                      {item.semantic_definition ||
                        item.accepted_contents?.join("; ") ||
                        "No approved semantic definition"}
                    </p>
                  ))}
                </div>
              ))}
          </Panel>
          <Panel title="Capture blind human ratings">
            <form
              onSubmit={(event) => {
                event.preventDefault();
                void reviewForm.handleSubmit();
              }}
              className="space-y-4"
            >
              <reviewForm.Field name="reviewer">
                {(control) => (
                  <Field label="Reviewer">
                    <input
                      className={field}
                      name={control.name}
                      value={control.state.value}
                      onBlur={control.handleBlur}
                      onChange={(event) => control.handleChange(event.target.value)}
                      required
                    />
                  </Field>
                )}
              </reviewForm.Field>
              {caseIds.map((caseId, index) => (
                <div key={caseId} className="grid gap-3 border-t border-border pt-3 md:grid-cols-4">
                  <strong>{caseId}</strong>
                  <reviewForm.Field name={`ratings[${index}].rating`}>
                    {(control) => (
                      <Field label="Rating (1–5)">
                        <input
                          className={field}
                          name={control.name}
                          value={control.state.value ?? ""}
                          onBlur={control.handleBlur}
                          onChange={(event) => control.handleChange(event.target.value)}
                          type="number"
                          min="1"
                          max="5"
                          required
                        />
                      </Field>
                    )}
                  </reviewForm.Field>
                  <reviewForm.Field name={`ratings[${index}].uncertainty`}>
                    {(control) => (
                      <Field label="Uncertainty (0–1)">
                        <input
                          className={field}
                          name={control.name}
                          value={control.state.value ?? "0"}
                          onBlur={control.handleBlur}
                          onChange={(event) => control.handleChange(event.target.value)}
                          type="number"
                          min="0"
                          max="1"
                          step="0.01"
                          required
                        />
                      </Field>
                    )}
                  </reviewForm.Field>
                  <reviewForm.Field name={`ratings[${index}].critical`}>
                    {(control) => (
                      <label className="flex items-center gap-2 text-sm">
                        <input
                          type="checkbox"
                          name={control.name}
                          checked={control.state.value ?? false}
                          onBlur={control.handleBlur}
                          onChange={(event) => control.handleChange(event.target.checked)}
                        />
                        Critical violation
                      </label>
                    )}
                  </reviewForm.Field>
                </div>
              ))}
              <label className="flex gap-2 text-sm">
                <reviewForm.Field name="confirm_independent">
                  {(control) => (
                    <input
                      type="checkbox"
                      name={control.name}
                      checked={control.state.value}
                      onBlur={control.handleBlur}
                      onChange={(event) => control.handleChange(event.target.checked)}
                      required
                    />
                  )}
                </reviewForm.Field>
                I rated these outputs before seeing the evaluator ratings.
              </label>
              {packet.data.outputs.length > 1 && (
                <label className="flex gap-2 text-sm">
                  <reviewForm.Field name="confirm_all_repeats_reviewed">
                    {(control) => (
                      <input
                        type="checkbox"
                        name={control.name}
                        checked={control.state.value}
                        onBlur={control.handleBlur}
                        onChange={(event) => control.handleChange(event.target.checked)}
                        required
                      />
                    )}
                  </reviewForm.Field>
                  I reviewed every repeat.
                </label>
              )}
              <reviewForm.Subscribe selector={(state) => state.errors}>
                {(errors) =>
                  errors.length ? (
                    <Alert tone="danger" title="Check human ratings">
                      {errors.join(" ")}
                    </Alert>
                  ) : null
                }
              </reviewForm.Subscribe>
              <Button type="submit" loading={action.busy}>
                Save independent ratings
              </Button>
            </form>
          </Panel>
          <Panel title="Additional evidence">
            <div className="space-y-4">
              <Button
                variant="secondary"
                loading={action.busy}
                onClick={() => void send({ ...base, action: "capture_workflow" })}
              >
                Run offline workflow suite
              </Button>
              <form
                onSubmit={(event) => {
                  event.preventDefault();
                  void productivityForm.handleSubmit();
                }}
                className="space-y-2"
              >
                <productivityForm.Field name="productivity">
                  {(control) => (
                    <Field label="Equivalent-task productivity evidence (JSON)">
                      <textarea
                        className={field}
                        name={control.name}
                        value={control.state.value}
                        onBlur={control.handleBlur}
                        onChange={(event) => control.handleChange(event.target.value)}
                        rows={6}
                        required
                      />
                    </Field>
                  )}
                </productivityForm.Field>
                <productivityForm.Subscribe selector={(state) => state.errors}>
                  {(errors) =>
                    errors.length ? (
                      <Alert tone="danger" title="Invalid productivity JSON">
                        {errors.join(" ")}
                      </Alert>
                    ) : null
                  }
                </productivityForm.Subscribe>
                <Button type="submit" variant="secondary" loading={action.busy}>
                  Attach productivity evidence
                </Button>
              </form>
              <form
                onSubmit={(event) => {
                  event.preventDefault();
                  void calibrationForm.handleSubmit();
                }}
                className="space-y-2"
              >
                <calibrationForm.Field name="human_id">
                  {(control) => (
                    <Field label="Human review ID from the completed job">
                      <input
                        className={field}
                        name={control.name}
                        value={control.state.value}
                        onBlur={control.handleBlur}
                        onChange={(event) => control.handleChange(event.target.value)}
                        required
                      />
                    </Field>
                  )}
                </calibrationForm.Field>
                <calibrationForm.Subscribe selector={(state) => state.errors}>
                  {(errors) =>
                    errors.length ? (
                      <Alert tone="danger" title="Check calibration input">
                        {errors.join(" ")}
                      </Alert>
                    ) : null
                  }
                </calibrationForm.Subscribe>
                <Button type="submit" variant="secondary" loading={action.busy}>
                  Reveal evaluator calibration
                </Button>
              </form>
            </div>
          </Panel>
          <Panel title="Release decision">
            <p className="mb-4 text-sm text-muted-foreground">
              Use the latest report ID after attaching workflow and productivity evidence. Copy IDs
              and evidence hashes from each completed job. Thresholds must be calibrated before
              approval.
            </p>
            <form
              onSubmit={(event) => {
                event.preventDefault();
                const chosen = (event.nativeEvent as SubmitEvent).submitter?.getAttribute("value");
                // Missing or unknown submitters can only prepare, never promote.
                const stage: ReleaseStage =
                  chosen === "review_release" || chosen === "promote_baseline"
                    ? chosen
                    : "prepare_release";
                void releaseForm.handleSubmit({ stage });
              }}
              className="space-y-3"
            >
              {releaseInput("human_id", "Human review ID", true)}
              {releaseInput("calibration_id", "Calibration ID", true)}
              {releaseText("thresholds", "Calibrated quality thresholds (JSON)", 9, true)}
              <releaseForm.Subscribe selector={(state) => state.errors}>
                {(errors) =>
                  errors.length ? (
                    <Alert tone="danger" title="Check release inputs">
                      {errors.join(" ")}
                    </Alert>
                  ) : null
                }
              </releaseForm.Subscribe>
              <Button
                type="submit"
                value="prepare_release"
                variant="secondary"
                loading={action.busy}
              >
                Prepare exact evidence hashes
              </Button>
              {releaseText(
                "reviewed_evidence",
                "Evidence hashes from prepare job, one per line",
                7,
              )}
              {releaseInput("reviewer", "Release reviewer")}
              <releaseForm.Field name="status">
                {(control) => (
                  <Select
                    label="Decision"
                    name={control.name}
                    value={control.state.value}
                    onValueChange={control.handleChange}
                    options={[
                      { value: "REJECTED", label: "Rejected" },
                      { value: "APPROVED", label: "Approved" },
                    ]}
                    required
                  />
                )}
              </releaseForm.Field>
              {releaseCheck("bootstrap", "First approved baseline")}
              <Button
                type="submit"
                value="review_release"
                variant="secondary"
                loading={action.busy}
              >
                Record release review
              </Button>
              {releaseInput("release_id", "Release review ID from completed job")}
              {releaseCheck("confirm_promotion", "Promote this approved release as the baseline")}
              <Button type="submit" value="promote_baseline" loading={action.busy}>
                Promote approved baseline
              </Button>
            </form>
          </Panel>
          {(localError || action.error) && (
            <Alert tone="danger" title="Action failed">
              {localError || action.error}
            </Alert>
          )}
        </>
      )}
    </div>
  );
}
