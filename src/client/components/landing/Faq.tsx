import { useI18n } from "../../lib/i18n";
import { ArrowIcon } from "./icons";
import { CONTAINER, ExternalLink, Reveal, SECTION_TITLE, WHATSAPP_URL } from "./shared";

const FAQS = [1, 2, 3, 4] as const;

/** Every answer is on the page: four questions do not need an accordion. */
export function Faq() {
  const { t } = useI18n();
  return (
    <section id="faq" aria-labelledby="faq-title" className="scroll-mt-16 border-t border-[var(--color-border)]">
      <div className={`${CONTAINER} grid gap-x-16 gap-y-10 py-24 lg:grid-cols-12 lg:py-28`}>
        <Reveal className="flex flex-col items-start gap-5 self-start lg:sticky lg:top-28 lg:col-span-4">
          <h2 id="faq-title" className={SECTION_TITLE}>
            {t("landingFaqTitle")}
          </h2>
          <ExternalLink
            href={WHATSAPP_URL}
            className="inline-flex items-center gap-2 rounded-lg text-base font-semibold text-[var(--color-text)] hover:text-[var(--color-accent)]"
          >
            {t("landingFaqContact")}
            <ArrowIcon className="ml-2 inline h-4 w-4 text-[var(--color-accent)]" />
          </ExternalLink>
        </Reveal>

        <dl className="m-0 flex flex-col lg:col-span-8">
          {FAQS.map((faq) => (
            <Reveal key={faq} className="grid gap-x-10 gap-y-3 border-t border-[var(--color-border)] py-7 first:border-t-0 first:pt-0 md:grid-cols-[minmax(0,5fr)_minmax(0,7fr)]">
              <dt className="text-[19px] leading-[1.35] font-semibold">{t(`landingFaq${faq}Question`)}</dt>
              <dd className="m-0 text-pretty text-base leading-[1.6] text-[var(--color-text-muted)]">{t(`landingFaq${faq}Answer`)}</dd>
            </Reveal>
          ))}
        </dl>
      </div>
    </section>
  );
}
