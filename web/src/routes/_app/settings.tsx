import { createFileRoute } from "@tanstack/react-router";
import { Alert } from "#/components/arc/alert/alert";
import { Button } from "#/components/arc/button/button";
import { Dialog, DialogContent, DialogTrigger } from "#/components/arc/dialog/dialog";
import { Input } from "#/components/arc/input/input";
import { Select } from "#/components/arc/select/select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "#/components/arc/tabs/tabs";
import { Folder, KeyRound, ShieldCheck } from "lucide-react";
import { Heading, Panel, State, Status } from "#/features/workspace/ui";
import { api, setSession, useAction, useResource } from "#/lib/api";
import { useForm } from "@tanstack/react-form";
import { useEffect, useRef, useState } from "react";
import { createStore, useStore } from "zustand";

type Settings = {
  agent_models: Record<string, { provider: string; model_id: string }> | null;
  max_concurrency: number;
  test_case_style: string;
};
type CredentialStatus = {
  configured: boolean;
  source: "stored" | "environment" | "missing" | "unavailable";
  error: string | null;
};
type CredentialAction = "save" | "delete";
const roles = ["orchestrator", "analyst", "planner", "evaluator"] as const;
export const Route = createFileRoute("/_app/settings")({ component: SettingsPage });

function SettingsPage() {
  const { data, loading, error, reload } = useResource<{
    settings: Settings;
    settings_id: string;
    credentials: Record<string, CredentialStatus>;
    workspace_root: string;
    account: { display_name: string; default_password: boolean };
  }>("/api/settings");
  const [store] = useState(() => createStore(() => ({ modelsSaved: false })));
  const modelsSaved = useStore(store, (state) => state.modelsSaved);
  return (
    <div className="space-y-6">
      <Heading
        eyebrow="Configuration"
        title="Settings"
        description="Your account, local workspace, and the models behind each workflow."
      />
      <State loading={loading} error={error} />
      {data && (
        <Tabs defaultValue="general">
          <TabsList aria-label="Settings sections">
            <TabsTrigger value="general">Account & workspace</TabsTrigger>
            <TabsTrigger value="models">Models & defaults</TabsTrigger>
            <TabsTrigger value="connections">Provider connections</TabsTrigger>
          </TabsList>
          <TabsContent value="general" className="space-y-5 pt-2">
            <div className="grid items-start gap-5 xl:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)]">
              <AccountSettings account={data.account} />
              <div className="space-y-5">
                <WorkspaceSettings path={data.workspace_root} onSaved={reload} />
                <div className="flex items-start gap-3 px-1 text-xs leading-relaxed text-muted-foreground">
                  <ShieldCheck size={17} className="mt-0.5 shrink-0" aria-hidden="true" />
                  <p>
                    Account changes require your current password. Replacing it signs out every
                    session; changing your display name keeps the audit identity intact.
                  </p>
                </div>
              </div>
            </div>
          </TabsContent>
          <TabsContent value="models" className="space-y-5 pt-2">
            <Alert
              title={data.settings.agent_models ? "New workflows only" : "Models not configured"}
              tone={data.settings.agent_models ? "info" : "warning"}
            >
              {data.settings.agent_models
                ? "Existing workflows keep their original pinned model snapshot. Saving does not contact a provider."
                : "Choose a provider and model for all four agents before creating workflows or running benchmarks. Saving does not contact a provider."}
            </Alert>
            <Panel
              title="Agent models"
              description="One explicit model per agent. No automatic routing or fallback."
            >
              <ModelSettings
                key={data.settings_id}
                settings={data.settings}
                saved={modelsSaved}
                onSaving={() => store.setState({ modelsSaved: false })}
                onSaved={async () => {
                  store.setState({ modelsSaved: true });
                  await reload();
                }}
              />
              <p className="break-all font-mono text-[10px] text-muted-foreground">
                Active version: {data.settings_id}
              </p>
            </Panel>
          </TabsContent>
          <TabsContent value="connections" className="space-y-5 pt-2">
            {data.account.default_password && (
              <Alert tone="warning" title="Change the initial password first">
                Open Account & workspace and replace the initial password before saving or deleting
                provider credentials.
              </Alert>
            )}
            <Panel
              title="Provider connections"
              description="Manage locally stored keys without contacting providers. Existing keys are never sent back to your browser."
            >
              <div className="divide-y divide-border">
                {Object.entries(data.credentials).map(([provider, status]) => (
                  <CredentialSettings
                    key={provider}
                    provider={provider}
                    status={status}
                    disabled={data.account.default_password}
                    onSaved={reload}
                  />
                ))}
              </div>
              <p className="text-xs leading-relaxed text-muted-foreground">
                A locally stored key takes precedence over the server environment. Deleting a stored
                key falls back to the environment if one is set. Saved changes apply on the next
                execution, not to in-flight calls. Configured means a key is present, not verified.
                Restart services to apply environment changes.
              </p>
            </Panel>
            <Panel title="Cost & limits">
              <p className="text-sm leading-relaxed text-muted-foreground">
                Workflow cost is not measured and has no hard monetary cap. Benchmark runs require
                declared token prices, a cost reservation, and explicit confirmation on the
                Benchmark reports page.
              </p>
            </Panel>
          </TabsContent>
        </Tabs>
      )}
    </div>
  );
}

function CredentialSettings({
  provider,
  status,
  disabled,
  onSaved,
}: {
  provider: string;
  status: CredentialStatus;
  disabled: boolean;
  onSaved: () => Promise<void>;
}) {
  const [store] = useState(() =>
    createStore(() => ({
      busy: false,
      confirmDelete: false,
      error: "",
      deleteError: "",
      success: "",
    })),
  );
  const { busy, confirmDelete, error, deleteError, success } = useStore(store);
  const passwordInput = useRef<HTMLInputElement>(null);
  const form = useForm({
    defaultValues: { api_key: "" },
    onSubmit: async ({ value }) => {
      if (!value.api_key.trim()) {
        store.setState({ error: "Enter a nonblank API key to save." });
        return;
      }
      await updateCredential("save", { api_key: value.api_key });
    },
  });
  const deletion = useForm({
    defaultValues: { current_password: "" },
    onSubmit: async ({ value }) => {
      if (!store.getState().confirmDelete || status.source !== "stored") return;
      if (!value.current_password) {
        store.setState({ deleteError: "Enter your login password to confirm deletion." });
        return;
      }
      await updateCredential("delete", { current_password: value.current_password });
    },
  });
  function setDeleteOpen(open: boolean) {
    if (store.getState().busy) return;
    deletion.reset();
    store.setState({ confirmDelete: open, deleteError: "" });
  }
  async function updateCredential(action: CredentialAction, values: Record<string, string>) {
    if (disabled || store.getState().busy) return;
    store.setState({ busy: true, error: "", deleteError: "", success: "" });
    try {
      // Do not use useAction: its retry store retains serialized request bodies.
      await api<CredentialStatus>(`/api/credentials/${encodeURIComponent(provider)}`, {
        method: "POST",
        body: JSON.stringify({ action, ...values }),
      });
      form.reset();
      deletion.reset();
      store.setState({
        confirmDelete: false,
        success: action === "save" ? "Credential saved." : "Stored credential deleted.",
      });
      await onSaved();
    } catch {
      // Never display backend details that could include submitted secrets.
      store.setState(
        action === "delete"
          ? {
              deleteError:
                "Could not delete the key. Check your login password and secure store, then try again.",
            }
          : {
              error:
                "Could not save the key. Check that the secure store is available, then try again.",
            },
      );
    } finally {
      store.setState({ busy: false });
    }
  }
  return (
    <div className="space-y-4 py-5 first:pt-0 last:pb-0">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <span className="grid size-9 place-items-center border border-border text-muted-foreground">
            <KeyRound size={16} aria-hidden="true" />
          </span>
          <div>
            <p className="text-sm font-medium capitalize">{provider}</p>
            <p className="mt-1 font-mono text-[10px] text-muted-foreground">
              {provider.toUpperCase()}_API_KEY
            </p>
          </div>
        </div>
        <Status
          value={
            status.source === "unavailable" || status.error
              ? "STATUS UNAVAILABLE"
              : status.configured
                ? `CONFIGURED · ${status.source.toUpperCase()}`
                : "MISSING CREDENTIAL"
          }
        />
      </div>
      {(status.source === "unavailable" || status.error) && (
        <Alert tone="warning" title="Credential status unavailable">
          The secure store could not report this credential. No provider verification was attempted.
        </Alert>
      )}
      <Dialog open={confirmDelete} onOpenChange={setDeleteOpen}>
        <form
          aria-label={`${provider} credentials`}
          autoComplete="off"
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            void form.handleSubmit();
          }}
        >
          <fieldset disabled={disabled || busy} className="min-w-0 space-y-4">
            <form.Field name="api_key">
              {(field) => (
                <Input
                  label={`${provider} API key`}
                  name={`${provider}_${field.name}`}
                  type="password"
                  autoComplete="off"
                  spellCheck={false}
                  autoCapitalize="none"
                  value={field.state.value}
                  onChange={(event) => field.handleChange(event.target.value)}
                  onBlur={field.handleBlur}
                  description="Enter a new key to save or replace it. Stored keys are never displayed."
                />
              )}
            </form.Field>
            <div className="flex flex-wrap gap-3">
              <Button type="submit" loading={busy}>
                Save {provider} key
              </Button>
              <DialogTrigger asChild>
                <Button
                  type="button"
                  variant="secondary"
                  disabled={status.source !== "stored" || confirmDelete}
                >
                  Delete stored key
                </Button>
              </DialogTrigger>
            </div>
          </fieldset>
        </form>
        <DialogContent
          title={`Delete ${provider} API key?`}
          description="This removes the locally stored key, not the key at the provider. Future executions will use the environment key if set."
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            passwordInput.current?.focus();
          }}
        >
          <form
            aria-label={`Confirm ${provider} key deletion`}
            className="space-y-4"
            noValidate
            onSubmit={(event) => {
              event.preventDefault();
              void deletion.handleSubmit();
            }}
          >
            <deletion.Field name="current_password">
              {(field) => (
                <Input
                  ref={passwordInput}
                  label="Current password"
                  name={`${provider}_${field.name}`}
                  type="password"
                  autoComplete="current-password"
                  value={field.state.value}
                  onChange={(event) => field.handleChange(event.target.value)}
                  onBlur={field.handleBlur}
                  description="Enter your Quality Platform login password to confirm deletion."
                  disabled={busy}
                  required
                />
              )}
            </deletion.Field>
            {deleteError && (
              <Alert tone="danger" title="Key not deleted">
                {deleteError}
              </Alert>
            )}
            <div className="flex flex-wrap gap-3">
              <Button
                type="button"
                variant="ghost"
                disabled={busy}
                onClick={() => setDeleteOpen(false)}
              >
                Cancel
              </Button>
              <Button type="submit" variant="danger" loading={busy}>
                Delete key
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>
      {error && (
        <Alert tone="danger" title="Credential not updated">
          {error}
        </Alert>
      )}
      {success && (
        <Alert tone="success" title={success}>
          Secret inputs have been cleared. The provider has not been contacted.
        </Alert>
      )}
    </div>
  );
}

function ModelSettings({
  settings,
  saved,
  onSaving,
  onSaved,
}: {
  settings: Settings;
  saved: boolean;
  onSaving: () => void;
  onSaved: () => Promise<void>;
}) {
  const action = useAction();
  const form = useForm({
    defaultValues: {
      agent_models: Object.fromEntries(
        roles.map((role) => [
          role,
          {
            provider: settings.agent_models?.[role]?.provider ?? "",
            model_id: settings.agent_models?.[role]?.model_id ?? "",
          },
        ]),
      ) as Record<(typeof roles)[number], { provider: string; model_id: string }>,
      max_concurrency: String(settings.max_concurrency),
      test_case_style: settings.test_case_style,
    },
    onSubmit: async ({ value }) => {
      onSaving();
      try {
        await action.send("/api/settings", {
          ...value,
          max_concurrency: Number(value.max_concurrency),
        });
        await onSaved();
      } catch {
        /* Error is displayed next to this form. */
      }
    },
  });
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        void form.handleSubmit();
      }}
      className="space-y-6"
    >
      {roles.map((role, index) => (
        <div
          key={role}
          className="grid items-start gap-4 border-b border-border pb-6 md:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_minmax(0,1.4fr)]"
        >
          <div className="flex items-start gap-3 pt-1">
            <span className="pt-0.5 font-mono text-[10px] text-muted-foreground">0{index + 1}</span>
            <div>
              <strong className="text-[13px] font-semibold capitalize">{role}</strong>
              <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
                {
                  [
                    "Coordinates workflow decisions",
                    "Analyzes source requirements",
                    "Builds test plans and cases",
                    "Reviews output quality",
                  ][index]
                }
              </p>
            </div>
          </div>
          <form.Field name={`agent_models.${role}.provider`}>
            {(field) => (
              <Select
                label="Provider"
                name={`${role}_provider`}
                value={field.state.value}
                onValueChange={field.handleChange}
                placeholder="Select provider"
                options={["openai", "anthropic", "google", "openrouter"].map((provider) => ({
                  value: provider,
                  label: provider,
                }))}
                required
              />
            )}
          </form.Field>
          <form.Field name={`agent_models.${role}.model_id`}>
            {(field) => (
              <Input
                label="Model ID"
                name={`${role}_model_id`}
                value={field.state.value}
                onChange={(event) => field.handleChange(event.target.value)}
                onBlur={field.handleBlur}
                placeholder="Enter an exact model ID"
                required
              />
            )}
          </form.Field>
        </div>
      ))}
      <div className="grid gap-3 sm:grid-cols-2">
        <form.Field name="max_concurrency">
          {(field) => (
            <Input
              label="Max concurrency"
              type="number"
              min={1}
              max={16}
              required
              name={field.name}
              value={field.state.value}
              onChange={(event) => field.handleChange(event.target.value)}
              onBlur={field.handleBlur}
            />
          )}
        </form.Field>
        <form.Field name="test_case_style">
          {(field) => (
            <Select
              label="Test case format"
              name={field.name}
              value={field.state.value}
              onValueChange={field.handleChange}
              options={["both", "detailed", "gherkin"].map((style) => ({
                value: style,
                label: style,
              }))}
            />
          )}
        </form.Field>
      </div>
      {action.error && (
        <Alert tone="danger" title="Settings not saved">
          {action.error}
        </Alert>
      )}
      {saved && <Alert tone="success" title="Model settings saved" />}
      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border pt-5">
        <p className="text-xs text-muted-foreground">Changes apply to new workflows only.</p>
        <Button type="submit" loading={action.busy}>
          Save model settings
        </Button>
      </div>
    </form>
  );
}

function WorkspaceSettings({ path, onSaved }: { path: string; onSaved: () => Promise<void> }) {
  const action = useAction<{ workspace_root: string }>();
  const [store] = useState(() => createStore(() => ({ savedPath: "" })));
  const savedPath = useStore(store, (state) => state.savedPath);
  const form = useForm({
    defaultValues: { path },
    onSubmit: async ({ value }) => {
      store.setState({ savedPath: "" });
      try {
        const result = await action.send("/api/workspace", value);
        form.setFieldValue("path", result.workspace_root);
        store.setState({ savedPath: result.workspace_root });
        await onSaved();
      } catch {
        /* Error is displayed next to this form. */
      }
    },
  });
  return (
    <Panel
      title="Workspace location"
      description="Choose where new projects and their source snapshots are stored."
    >
      <div className="flex items-start gap-3 border border-border bg-muted/40 p-3">
        <Folder size={16} className="mt-0.5 shrink-0 text-muted-foreground" aria-hidden="true" />
        <div className="min-w-0">
          <p className="mb-1 font-mono text-[10px] text-muted-foreground uppercase">
            Current directory
          </p>
          <p className="break-all font-mono text-[11px] leading-relaxed">{path}</p>
        </div>
      </div>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void form.handleSubmit();
        }}
        className="space-y-4"
      >
        <form.Field name="path">
          {(field) => (
            <Input
              label="Workspace path"
              name={field.name}
              value={field.state.value}
              onChange={(event) => field.handleChange(event.target.value)}
              onBlur={field.handleBlur}
              placeholder="~/.quality-platform/workspace"
              required
            />
          )}
        </form.Field>
        {action.error && (
          <Alert tone="danger" title="Workspace location not saved">
            {action.error}
          </Alert>
        )}
        {savedPath && (
          <Alert tone="success" title="Workspace location saved">
            New projects will be created in {savedPath}. Existing projects have not moved.
          </Alert>
        )}
        <p className="text-xs leading-relaxed text-muted-foreground">
          Changes apply to new projects only. Existing projects stay in their current locations; no
          files are moved.
        </p>
        <div className="border-t border-border pt-4">
          <Button type="submit" variant="secondary" loading={action.busy}>
            Save workspace location
          </Button>
        </div>
      </form>
    </Panel>
  );
}

function AccountSettings({
  account,
}: {
  account: { display_name: string; default_password: boolean };
}) {
  const action = useAction<{ logged_out: boolean }>();
  const [store] = useState(() =>
    createStore(() => ({
      validationError: "",
      saved: sessionStorage.getItem("account-saved") === "true",
    })),
  );
  const { validationError, saved } = useStore(store);
  useEffect(() => {
    sessionStorage.removeItem("account-saved");
  }, []);
  const form = useForm({
    defaultValues: {
      display_name: account.display_name,
      current_password: "",
      new_password: "",
      confirm_password: "",
    },
    onSubmit: async ({ value }) => {
      store.setState({ validationError: "", saved: false });
      const newPassword = value.new_password;
      if (newPassword !== value.confirm_password) {
        store.setState({ validationError: "The new passwords do not match." });
        return;
      }
      if (newPassword && newPassword.length < 12) {
        store.setState({ validationError: "The new password must be at least 12 characters." });
        return;
      }
      try {
        const result = await action.send("/api/account", {
          display_name: value.display_name,
          current_password: value.current_password,
          ...(newPassword ? { new_password: newPassword } : {}),
        });
        form.reset();
        if (result.logged_out) {
          setSession(null);
          sessionStorage.setItem("account-password-changed", "true");
          window.location.assign("/login");
        } else {
          sessionStorage.setItem("account-saved", "true");
          window.location.assign("/settings");
        }
      } catch {
        /* Error is displayed next to this form. */
      }
    },
  });
  return (
    <Panel title="Account" description="Manage your display name and sign-in password.">
      {account.default_password && (
        <Alert tone="warning" title="Initial password still in use">
          Replace the initial password with one of at least 12 characters. This warning stays until
          you replace it.
        </Alert>
      )}
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void form.handleSubmit();
        }}
        className="grid items-start gap-5 md:grid-cols-2"
      >
        <form.Field name="display_name">
          {(field) => (
            <Input
              label="Display name"
              name={field.name}
              value={field.state.value}
              onChange={(event) => field.handleChange(event.target.value)}
              onBlur={field.handleBlur}
              autoComplete="nickname"
              required
            />
          )}
        </form.Field>
        <form.Field name="current_password">
          {(field) => (
            <Input
              label="Current password"
              name={field.name}
              value={field.state.value}
              onChange={(event) => field.handleChange(event.target.value)}
              onBlur={field.handleBlur}
              type="password"
              autoComplete="current-password"
              description="Required to change your display name or password."
              required
            />
          )}
        </form.Field>
        <form.Field name="new_password">
          {(field) => (
            <Input
              label="New password"
              name={field.name}
              value={field.state.value}
              onChange={(event) => field.handleChange(event.target.value)}
              onBlur={field.handleBlur}
              type="password"
              autoComplete="new-password"
              minLength={12}
              description="At least 12 characters. Leave blank to keep your current password."
            />
          )}
        </form.Field>
        <form.Field name="confirm_password">
          {(field) => (
            <Input
              label="Confirm new password"
              name={field.name}
              value={field.state.value}
              onChange={(event) => field.handleChange(event.target.value)}
              onBlur={field.handleBlur}
              type="password"
              autoComplete="new-password"
              minLength={12}
            />
          )}
        </form.Field>
        <div className="space-y-4 md:col-span-2">
          <p className="text-xs leading-relaxed text-muted-foreground">
            Changing your password signs out every session, including this one. Sign in again with
            your new password.
          </p>
          {(validationError || action.error) && (
            <Alert tone="danger" title="Account not saved">
              {validationError || action.error}
            </Alert>
          )}
          {saved && <Alert tone="success" title="Account name saved" />}
          <div className="flex justify-end border-t border-border pt-5">
            <Button type="submit" loading={action.busy}>
              Save account
            </Button>
          </div>
        </div>
      </form>
    </Panel>
  );
}
