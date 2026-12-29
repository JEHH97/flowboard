import { AuthEmailAction } from "../../../features/auth";
import { I18nProvider } from "../../../shared/lib/i18n";

export default function VerifyEmailPage() {
  return (
    <I18nProvider>
      <AuthEmailAction kind="verify" />
    </I18nProvider>
  );
}
