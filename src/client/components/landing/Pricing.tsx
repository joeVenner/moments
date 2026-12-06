import { useI18n } from "../../lib/i18n";
import { EXTRA_EVENT_USD, formatUsd, HOSTING_TIERS, POPULAR_TIER_ID } from "../../lib/pricing";
import { CheckIcon } from "./icons";
import { APP_STORE_URL, CONTAINER, ExternalLink, HOST_HREF, Reveal, SECTION_TITLE } from "./shared";

const INCLUDES = [1, 2, 3, 4] as const;

const CHOOSE = "flex h-12 items-center justify-center rounded-full border text-[15px] font-semibold transition-colors";

export function Pricing() {
  const { t, lang } = useI18n();
  return (
    <section id="pricing" aria-labelledby="pricing-title" className="scroll-mt-[68px]">
      <div className={`${CONTAINER} flex flex-col gap-12 py-24 lg:py-28`}>
        <Reveal className="grid gap-x-16 gap-y-5 lg:grid-cols-12 lg:items-end">
          <h2 id="pricing-title" className={`${SECTION_TITLE} lg:col-span-7`}>
            {t("landingPricingTitle")}
          </h2>
          <p className="m-0 text-pretty text-lg leading-[1.55] text-[var(--color-text-muted)] lg:col-span-5">{t("landingPricingSub")}</p>
        </Reveal>

        {/* One panel, four columns: the 1px gaps let the border colour show through as hairlines. */}
        <Reveal className="grid gap-px overflow-hidden rounded-[28px] border border-[var(--color-border)] bg-[var(--color-border)] sm:grid-cols-2 lg:grid-cols-4">
          {HOSTING_TIERS.map((tier, index) => {
            const isPopular = tier.productId === POPULAR_TIER_ID;
            return (
              <div
                key={tier.productId}
                className={`relative flex flex-col gap-7 p-7 lg:p-6 xl:p-8 ${
                  isPopular ? "bg-[color-mix(in_oklab,var(--color-accent)_9%,var(--color-bg-alt))]" : "bg-[var(--color-bg-alt)]"
                }`}
              >
                {isPopular ? <span aria-hidden className="absolute inset-x-0 top-0 h-[3px] bg-[var(--color-accent)]" /> : null}
                <div className="flex flex-col gap-2">
                  <span className={`items-center gap-2 text-[13px] font-semibold sm:min-h-5 ${isPopular ? "flex" : "hidden sm:flex"}`}>
                    {isPopular ? (
                      <>
                        <span aria-hidden className="h-2 w-2 rounded-full bg-[var(--color-accent)]" />
                        {t("landingPopular")}
                      </>
                    ) : null}
                  </span>
                  <span className="font-display text-[clamp(32px,3vw,40px)] leading-none font-semibold">{t("landingGuests", { count: tier.guestCap })}</span>
                  <span className="text-[15px] text-[var(--color-text-muted)]">{t(`landingFit${index + 1}`)}</span>
                </div>
                <span className="flex flex-wrap items-baseline gap-x-1 text-[26px] leading-none font-semibold tabular-nums">
                  {formatUsd(tier.monthlyUsd, lang)}
                  <span className="text-[15px] font-normal text-[var(--color-text-muted)]">{t("landingPerMonth")}</span>
                </span>
                <ExternalLink
                  href={HOST_HREF}
                  label={t("landingChoosePlan", { count: tier.guestCap })}
                  className={`${CHOOSE} mt-auto ${
                    isPopular
                      ? "border-[var(--color-accent)] bg-[var(--color-accent)] text-[var(--color-bg)] hover:border-[var(--color-accent-dark)] hover:bg-[var(--color-accent-dark)]"
                      : "border-[var(--color-border)] text-[var(--color-text)] hover:border-[var(--color-text)]"
                  }`}
                >
                  {t("landingChoose")}
                </ExternalLink>
              </div>
            );
          })}
        </Reveal>

        <Reveal className="grid gap-x-16 gap-y-6 lg:grid-cols-12">
          <div className="flex flex-col gap-3 lg:col-span-4">
            <h3 className="m-0 text-[19px] font-semibold">{t("landingIncludesTitle")}</h3>
            <p className="m-0 text-sm leading-[1.55] text-[var(--color-text-muted)]">{APP_STORE_URL ? t("landingPricingNote") : t("landingPricingNoteWhatsapp")}</p>
          </div>
          <ul role="list" className="m-0 grid list-none gap-x-10 gap-y-4 p-0 sm:grid-cols-2 lg:col-span-8">
            {INCLUDES.map((item) => (
              <li key={item} className="flex gap-3 border-t border-[var(--color-border)] pt-4 text-base leading-6">
                <CheckIcon className="mt-0.5 h-[18px] w-[18px] shrink-0 text-[var(--color-accent)]" />
                {t(`landingInclude${item}`, { price: formatUsd(EXTRA_EVENT_USD, lang) })}
              </li>
            ))}
          </ul>
        </Reveal>
      </div>
    </section>
  );
}
