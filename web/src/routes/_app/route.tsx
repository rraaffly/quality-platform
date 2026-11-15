import { useEffect } from "react";
import { createFileRoute, Outlet } from "@tanstack/react-router";
import { ProtectedHeader, ProtectedSidebar } from "#/components/layout";
import { Alert } from "#/components/arc/alert/alert";
import styles from "#/components/layout/protected/protected-shell.module.css";
import { getSession, useSessionStore } from "#/lib/api";
import { useShellStore } from "#/lib/ui-store";
import { State } from "#/features/workspace/ui";

export const Route = createFileRoute("/_app")({
  component: AppLayout,
});

function AppLayout() {
  const { collapsed, mobileOpen, error } = useShellStore();
  const session = useSessionStore((state) => state.session);
  const toggleSidebar = () => useShellStore.setState((state) => ({ collapsed: !state.collapsed }));
  const setMobileOpen = (open: boolean) => useShellStore.setState({ mobileOpen: open });
  useEffect(() => {
    void getSession()
      .then((value) => {
        if (!value.actor) window.location.replace("/login");
      })
      .catch((cause: Error) => useShellStore.setState({ error: cause.message }));
  }, []);

  if (!session?.actor)
    return (
      <div className="p-8">
        <State loading={!error} error={error} />
      </div>
    );

  return (
    <div className={styles.shell}>
      <a href="#main" className={styles.skip}>
        Skip to content
      </a>
      <ProtectedSidebar
        actor={session.display_name}
        collapsed={collapsed}
        onToggle={toggleSidebar}
        mobileOpen={mobileOpen}
        onMobileOpenChange={setMobileOpen}
      />
      <main className={styles.main}>
        <ProtectedHeader
          workerHealthy={session.worker_healthy}
          onToggle={toggleSidebar}
          onOpenMobile={() => setMobileOpen(true)}
        />
        <div id="main" className={styles.content} tabIndex={-1}>
          {session.default_password && (
            <div className="mb-5">
              <Alert tone="warning" title="Replace the initial password">
                Your dashboard still uses the initial password. Set a password of at least 12
                characters in{" "}
                <a href="/settings" className="underline">
                  Settings
                </a>
                .
              </Alert>
            </div>
          )}
          <Outlet />
        </div>
      </main>
    </div>
  );
}
