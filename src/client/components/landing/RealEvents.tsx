import { useI18n } from "../../lib/i18n";
import tableDark from "../../assets/landing/real-table-dark.jpg";
import tableLight from "../../assets/landing/real-table-light.jpg";
import { CONTAINER, PANEL, Reveal, SECTION_TITLE } from "./shared";

/**
 * Photos from a real wedding that used Moments (Yassir's own pictures). The
 * QR codes are blurred in the files themselves: that album is still open.
 */
interface TablePhotoProps {
  src: string;
  alt: string;
  caption: string;
  /** The second photo sits lower, so the pair does not read as a grid. */
  isOffset?: boolean;
}

function TablePhoto({ src, alt, caption, isOffset = false }: TablePhotoProps) {
  return (
    <Reveal delay={isOffset ? 100 : 0} className={isOffset ? "mt-10 sm:mt-16" : ""}>
      <figure className="m-0 flex flex-col gap-3">
        <div className={`${PANEL} rounded-[20px] sm:rounded-[28px]`}>
          <img src={src} alt={alt} width={800} height={1000} loading="lazy" decoding="async" className="block aspect-[4/5] w-full object-cover" />
        </div>
        <figcaption className="text-sm leading-[1.4] text-[var(--color-text-muted)]">{caption}</figcaption>
      </figure>
    </Reveal>
  );
}

export function RealEvents() {
  const { t } = useI18n();
  return (
    <section aria-labelledby="real-title" className="border-t border-[var(--color-border)]">
      <div className={`${CONTAINER} grid gap-x-16 gap-y-10 py-24 lg:grid-cols-12 lg:py-28`}>
        <Reveal className="flex flex-col gap-5 lg:col-span-5 lg:pt-6">
          <p className="m-0 flex items-center gap-2 text-[13px] font-semibold">
            <span aria-hidden className="h-2 w-2 rounded-full bg-[var(--color-accent)]" />
            {t("landingRealEyebrow")}
          </p>
          <h2 id="real-title" className={SECTION_TITLE}>
            {t("landingRealTitle")}
          </h2>
          <p className="m-0 max-w-[46ch] text-pretty text-lg leading-[1.55] text-[var(--color-text-muted)]">{t("landingRealBody")}</p>
          <p className="m-0 text-sm leading-[1.5] text-[var(--color-text-muted)]">{t("landingRealNote")}</p>
        </Reveal>

        <div className="grid grid-cols-2 items-start gap-3 sm:gap-5 lg:col-span-7">
          <TablePhoto src={tableDark} alt={t("landingRealPhotoDarkAlt")} caption={t("landingRealPhotoDark")} />
          <TablePhoto src={tableLight} alt={t("landingRealPhotoLightAlt")} caption={t("landingRealPhotoLight")} isOffset />
        </div>
      </div>
    </section>
  );
}
