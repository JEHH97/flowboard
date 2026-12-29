import { AuthEmailAction } from "../../../features/auth";
import { I18nProvider } from "../../../shared/lib/i18n";

export default function ResetPasswordPage() {
  return (
    <I18nProvider>
      <AuthEmailAction kind="reset" />
    </I18nProvider>
  );
}
