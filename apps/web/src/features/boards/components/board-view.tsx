"use client";

import { request } from "../../../shared/lib/board-api";
import AuthScreen from "../../auth/components/auth-screen";
import Toasts, { BoardSkeleton } from "../../../shared/ui/toasts";
import type { User } from "../../../shared/lib/board-types";
import BoardCanvas from "./board-canvas";
import BoardOverlays from "./board-overlays";
import type { BoardViewProps } from "./board-view-props";

/**
 * Board screen composition: boot skeleton and auth screen first,
 * then the canvas with its overlays. All state and behaviour live
 * in the session/realtime/actions hooks wired by board-app.
 */
export default function BoardView(props: Omit<BoardViewProps, "user">) {
  const { session, actions } = props;
  const { booting, user, dark, toasts } = session;
  const { toggleTheme, afterAuth, dismissToast } = actions;

  if (booting)
    return (
      <div className={dark ? "dark" : ""}>
        <BoardSkeleton />
      </div>
    );

  if (!user)
    return (
      <div className={dark ? "dark" : ""}>
        <AuthScreen
          dark={dark}
          onToggleTheme={toggleTheme}
          onLogin={async (email, password) =>
            afterAuth(
              await request<User>("/auth/login", {
                method: "POST",
                body: JSON.stringify({ email, password }),
              }),
            )
          }
          onRegister={async (displayName, email, password) =>
            afterAuth(
              await request<User>("/auth/register", {
                method: "POST",
                body: JSON.stringify({ displayName, email, password }),
              }),
            )
          }
          onDemo={async () =>
            afterAuth(
              await request<User>("/auth/login", {
                method: "POST",
                body: JSON.stringify({
                  email: "demo@flowboard.dev",
                  password: "flowboard-demo-password",
                }),
              }),
            )
          }
        />
        <Toasts toasts={toasts} onDismiss={dismissToast} />
      </div>
    );

  return (
    <div className={dark ? "dark" : ""}>
      <BoardCanvas {...props} user={user} />
      <BoardOverlays {...props} user={user} />
    </div>
  );
}
