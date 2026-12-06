import { useI18n } from "../../lib/i18n";
import closing from "../../assets/landing/closing.jpg";
import { APP_STORE_URL, CONTAINER, ButtonArrow, ExternalLink, HOST_HREF, PRIMARY_BUTTON, Reveal } from "./shared";

export function ClosingCta() {
  const { t } = useI18n();
  return (
    <section aria-labelledby="cta-title" className="relative isolate overflow-hidden border-t border-[var(--color-border)]">
      <img src={closing} alt="" width={1920} height={1080} loading="lazy" decoding="async" className="absolute inset-0 -z-10 h-full w-full object-cover" />
      <div aria-hidden className="landing-closing-scrim absolute inset-0 -z-10" />
      <div className={`${CONTAINER} flex min-h-[560px] flex-col justify-end py-16 lg:min-h-[640px] lg:py-20`}>
        <Reveal className="flex flex-wrap items-end justify-between gap-x-12 gap-y-8">
          <div className="flex max-w-[820px] flex-col gap-4">
            <h2 id="cta-title" className="m-0 text-balance font-display text-[clamp(34px,5vw,64px)] leading-[1.04] font-semibold tracking-[-0.02em]">
              {t("landingCtaTitle")}
            </h2>
            <p className="m-0 text-[clamp(18px,1.8vw,22px)] text-[var(--color-text)]">{t("landingCtaSub")}</p>
          </div>
          <ExternalLink href={HOST_HREF} className={PRIMARY_BUTTON}>
            {APP_STORE_URL ? t("landingAppStore") : t("landingHostWhatsapp")}
            <ButtonArrow />
          </ExternalLink>
        </Reveal>
      </div>
    </section>
  );
}
