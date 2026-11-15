import { Button } from "#/components/arc/button/button";
import { Input } from "#/components/arc/input/input";
import { Alert } from "#/components/arc/alert/alert";
import { api, getSession, setSession, type Session } from "#/lib/api";
import { useForm } from "@tanstack/react-form";
import { useEffect, useState } from "react";
import { createStore, useStore } from "zustand";

export function LoginForm() {
  const [store] = useState(() =>
    createStore(() => ({
      busy: false,
      error: "",
      defaultPassword: false,
      passwordChanged: sessionStorage.getItem("account-password-changed") === "true",
    })),
  );
  const { busy, error, defaultPassword, passwordChanged } = useStore(store);
  useEffect(() => {
    sessionStorage.removeItem("account-password-changed");
    void getSession()
      .then((value) => store.setState({ defaultPassword: value.default_password }))
      .catch((cause: Error) => store.setState({ error: cause.message }));
  }, [store]);
  const form = useForm({
    defaultValues: { password: "" },
    onSubmit: async ({ value }) => {
      store.setState({ busy: true, error: "" });
      try {
        const current = await getSession();
        store.setState({ defaultPassword: current.default_password });
        const next = await api<Session>("/login", {
          method: "POST",
          body: JSON.stringify({ password: value.password }),
        });
        setSession(next);
        form.reset();
        window.location.assign("/workspace");
      } catch (cause) {
        store.setState({ error: (cause as Error).message });
      } finally {
        store.setState({ busy: false });
      }
    },
  });
  return (
    <form
      className="space-y-5"
      onSubmit={(event) => {
        event.preventDefault();
        void form.handleSubmit();
      }}
    >
      {passwordChanged && (
        <Alert tone="success" title="Password updated">
          All sessions have been signed out. Sign in with your new password.
        </Alert>
      )}
      {defaultPassword && (
        <Alert tone="warning" title="Initial password">
          Sign in with 1234567890, then replace this password in Settings.
        </Alert>
      )}
      <form.Field name="password">
        {(field) => (
          <Input
            label="Password"
            id="password"
            name={field.name}
            value={field.state.value}
            onChange={(event) => field.handleChange(event.target.value)}
            onBlur={field.handleBlur}
            type="password"
            autoComplete="current-password"
            placeholder="Your password"
            required
          />
        )}
      </form.Field>
      {error && (
        <Alert tone="danger" title="Sign-in failed">
          {error}
        </Alert>
      )}
      <Button type="submit" loading={busy} className="w-full">
        Sign in
      </Button>
    </form>
  );
}
