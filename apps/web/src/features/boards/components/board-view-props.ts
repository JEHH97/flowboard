import type { Locale } from "../../../shared/lib/i18n";
import type { User } from "../../../shared/lib/board-types";
import type { BoardSession } from "../state/use-board-session";
import type { BoardRealtime } from "../realtime/use-board-realtime";
import type { BoardActions } from "../actions/use-board-actions";

export interface BoardViewProps {
  session: BoardSession;
  realtime: BoardRealtime;
  actions: BoardActions;
  /** Signed-in user, narrowed by BoardView before rendering. */
  user: User;
  locale: Locale;
  setLocale: (locale: Locale) => void;
}
