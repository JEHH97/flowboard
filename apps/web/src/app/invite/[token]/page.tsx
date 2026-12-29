import { InviteAcceptance } from "../../../features/members";
import { I18nProvider } from "../../../shared/lib/i18n";

export default function InvitePage() {
  return (
    <I18nProvider>
      <InviteAcceptance />
    </I18nProvider>
  );
}
