import { useI18n } from "../../lib/i18n";
import appEvent from "../../assets/landing/app-event.jpg";

interface PhoneMockProps {
  className?: string;
}

/**
 * A phone showing the app itself: a screenshot of the sample event that
 * ships in the iOS app, taken in the simulator, not a drawing of it.
 */
export function PhoneMock({ className = "" }: PhoneMockProps) {
  const { t } = useI18n();
  return (
    <div
      className={`w-[300px] max-w-full shrink-0 overflow-hidden rounded-[48px] border-[9px] border-[var(--color-border)] bg-[var(--color-bg)] shadow-phone ${className}`}
    >
      <img src={appEvent} alt={t("landingPhoneLabel")} width={720} height={1564} loading="lazy" decoding="async" className="block h-auto w-full" />
    </div>
  );
}
