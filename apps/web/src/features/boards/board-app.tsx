"use client";

import { useEffect, useState } from "react";
import { request } from "../../shared/lib/board-api";
import { I18nProvider, useI18n, type Locale } from "../../shared/lib/i18n";
import { useBoardSession } from "./state/use-board-session";
import { useBoardRealtime } from "./realtime/use-board-realtime";
import { useBoardActions } from "./actions/use-board-actions";
import BoardView from "./components/board-view";

/**
 * Thin orchestrator: locale provider plus wiring of the session
 * state, realtime pipeline and actions hooks into the board view.
 * Domain logic lives in state/, realtime/, actions/ and
 * components/ under this feature.
 */
export default function BoardApp() {
  const [locale, setLocale] = useState<Locale>(() =>
    typeof window !== "undefined" &&
    (window.localStorage.getItem("flowboard-locale") === "es" ||
      (!window.localStorage.getItem("flowboard-locale") &&
        window.navigator.language.toLowerCase().startsWith("es")))
      ? "es"
      : "en",
  );
  const [isDemo, setIsDemo] = useState(false);
  return (
    <I18nProvider
      initialLocale={locale}
      onLocaleChange={(next) => {
        setLocale(next);
        // Demo language is local only (localStorage via the i18n
        // provider): PATCHing the shared account would change the
        // language for every other visitor.
        if (isDemo) return;
        void request("/preferences", {
          method: "PATCH",
          body: JSON.stringify({ locale: next }),
        }).catch(() => undefined);
      }}
    >
      <BoardAppInner
        locale={locale}
        setLocale={setLocale}
        onDemoChange={setIsDemo}
      />
    </I18nProvider>
  );
}

function BoardAppInner({
  locale,
  setLocale,
  onDemoChange,
}: {
  locale: Locale;
  setLocale: (locale: Locale) => void;
  onDemoChange: (isDemo: boolean) => void;
}) {
  const { t } = useI18n();
  const session = useBoardSession();
  const sessionIsDemo = Boolean(session.user?.isDemo);
  useEffect(() => {
    onDemoChange(sessionIsDemo);
  }, [onDemoChange, sessionIsDemo]);
  const realtime = useBoardRealtime(session, t);
  const actions = useBoardActions(session, realtime, t, locale, setLocale);
  return (
    <BoardView
      session={session}
      realtime={realtime}
      actions={actions}
      locale={locale}
      setLocale={setLocale}
    />
  );
}
