import { BrandMark } from "../BrandMark";
import { useI18n } from "../../lib/i18n";
import table from "../../assets/landing/table.jpg";
import { HeartIcon, LockIcon } from "./icons";
import { PhoneMock } from "./PhoneMock";
import { SITE_QR_MODULES, SITE_QR_PATH } from "./siteQr";
import { CONTAINER, PANEL, Reveal, SECTION_TITLE } from "./shared";

const STEPS = [1, 2, 3] as const;
type Step = (typeof STEPS)[number];

/** The date on the sample event: a Saturday in June. */
const SAMPLE_DATE = new Date(2027, 5, 12);


function StepText({ step }: { step: Step }) {
  const { t } = useI18n();
  return (
    <div className="flex flex-col gap-3">
      <span className="font-display text-[15px] font-semibold text-[var(--color-accent)]">0{step}</span>
      <h3 className="m-0 text-[22px] leading-tight font-semibold">{t(`landingStep${step}Title`)}</h3>
      <p className="m-0 max-w-[42ch] text-pretty text-base leading-6 text-[var(--color-text-muted)]">{t(`landingStep${step}Body`)}</p>
    </div>
  );
}

/** Step 1: the three things a host fills in. Decorative. */
function EventFormMock() {
  const { t, lang } = useI18n();
  const date = new Intl.DateTimeFormat(lang === "fr" ? "fr-FR" : "en-US", { day: "numeric", month: "long", year: "numeric" }).format(SAMPLE_DATE);
  const row = "flex items-center justify-between gap-4 px-4 py-3.5";
  const label = "text-[13px] text-[var(--color-text-muted)]";
  return (
    <div aria-hidden className="flex flex-col divide-y divide-[var(--color-border)] rounded-[20px] border border-[var(--color-border)] bg-[var(--color-bg)]">
      <div className={row}>
        <span className={label}>{t("landingMockName")}</span>
        <span className="font-display text-[17px] font-semibold">Sara &amp; Omar</span>
      </div>
      <div className={row}>
        <span className={label}>{t("landingMockDate")}</span>
        <span className="text-[15px] font-medium">{date}</span>
      </div>
      <div className={row}>
        <span className={`flex items-center gap-2 ${label}`}>
          <LockIcon className="h-4 w-4" />
          {t("landingMockPin")}
        </span>
        <span className="flex h-6 w-10 items-center justify-end rounded-full bg-[var(--color-accent)] p-0.5">
          <span className="h-5 w-5 rounded-full bg-[var(--color-text)]" />
        </span>
      </div>
    </div>
  );
}

/** Step 2: the table card guests scan. The code is real and opens this site. */
function FlyerMock() {
  const { t } = useI18n();
  return (
    <div
      aria-hidden
      className="absolute right-[7%] bottom-[8%] flex w-[164px] rotate-[-3deg] flex-col items-center gap-2.5 rounded-[14px] bg-[var(--color-text)] px-4 pt-4 pb-5 text-center text-[var(--color-bg)] shadow-phone sm:w-[178px]"
    >
      <span className="flex items-center gap-1">
        <BrandMark className="h-4 w-4" />
        <span className="font-display text-[13px] font-semibold">Moments</span>
      </span>
      <span className="font-display text-[17px] leading-[1.15] font-semibold">{t("flyerCta")}</span>
      <svg viewBox={`-1 -1 ${SITE_QR_MODULES + 2} ${SITE_QR_MODULES + 2}`} className="h-[108px] w-[108px]" shapeRendering="crispEdges">
        <path d={SITE_QR_PATH} fill="currentColor" />
      </svg>
    </div>
  );
}

export function HowItWorks() {
  const { t } = useI18n();
  return (
    <section id="how" aria-labelledby="how-title" className="scroll-mt-[68px] border-t border-[var(--color-border)]">
      <div className={`${CONTAINER} flex flex-col gap-12 py-24 lg:py-28`}>
        <Reveal>
          <h2 id="how-title" className={`${SECTION_TITLE} max-w-[16ch]`}>
            {t("landingHowTitle")}
          </h2>
        </Reveal>

        <ol role="list" className="m-0 grid list-none gap-5 p-0 lg:grid-cols-12">
          <li className="lg:col-span-5">
            <Reveal className={`${PANEL} flex h-full flex-col justify-between gap-10 p-7 lg:p-8`}>
              <StepText step={1} />
              <EventFormMock />
            </Reveal>
          </li>

          <li className="lg:col-span-7">
            <Reveal delay={100} className={`${PANEL} flex h-full min-h-[500px] flex-col p-7 sm:min-h-[440px] lg:p-8`}>
              <img src={table} alt="" width={1400} height={933} loading="lazy" decoding="async" className="absolute inset-0 h-full w-full object-cover" />
              <div aria-hidden className="landing-photo-scrim-top absolute inset-0" />
              <div className="relative">
                <StepText step={2} />
              </div>
              <FlyerMock />
            </Reveal>
          </li>

          <li className="lg:col-span-12">
            <Reveal className={`${PANEL} grid lg:grid-cols-12`}>
              <div className="flex flex-col justify-between gap-8 p-7 lg:col-span-5 lg:p-10">
                <StepText step={3} />
                <div aria-hidden className="flex flex-wrap gap-2.5">
                  <span className="flex items-center gap-2 rounded-full bg-[var(--color-text)] px-3.5 py-2 text-[13px] font-semibold text-[var(--color-bg)]">
                    <HeartIcon className="h-3.5 w-3.5 text-[var(--color-accent-dark)]" />
                    {t("landingPhoneToast")}
                  </span>
                  <span className="rounded-full border border-[var(--color-border)] px-3.5 py-2 text-[13px] font-semibold text-[var(--color-accent)]">
                    {t("landingPhonePoints")}
                  </span>
                </div>
              </div>
              <div className="relative h-[400px] overflow-hidden lg:col-span-7 lg:h-[460px]">
                <PhoneMock className="absolute top-10 left-1/2 -translate-x-1/2" />
                <div aria-hidden className="landing-panel-fade absolute inset-x-0 bottom-0 h-28" />
                <span
                  aria-hidden
                  className="absolute bottom-7 left-1/2 flex h-11 -translate-x-1/2 items-center rounded-full bg-[var(--color-accent)] px-5 text-sm font-semibold whitespace-nowrap text-[var(--color-bg)] shadow-phone"
                >
                  {t("landingPhoneShare")}
                </span>
              </div>
            </Reveal>
          </li>
        </ol>
      </div>
    </section>
  );
}
