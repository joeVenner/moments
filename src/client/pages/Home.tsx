import { useState } from "react";
import { BrandMark } from "../components/BrandMark";
import { ClosingCta } from "../components/landing/ClosingCta";
import { Faq } from "../components/landing/Faq";
import { Features } from "../components/landing/Features";
import { FilmDialog } from "../components/landing/FilmDialog";
import { Hero } from "../components/landing/Hero";
import { HowItWorks } from "../components/landing/HowItWorks";
import { Pricing } from "../components/landing/Pricing";
import { Problem } from "../components/landing/Problem";
import { APP_STORE_URL, CONTAINER, ExternalLink, FOCUS_RING, HOST_HREF, useRevealOnScroll, WHATSAPP_URL } from "../components/landing/shared";
import { useI18n, type Lang } from "../lib/i18n";

/**
 * The public landing at `/`: a film-led page in the dark theme. Sections
 * live in `components/landing/`; this file is the frame around them (bar,
 * footer, film player). Until subscriptions are sold in the app, hosts are
 * pointed to WhatsApp unless an App Store id is configured, and guests keep
 * the event-code box in the hero.
 */
const LANGS: readonly Lang[] = ["en", "fr"];

const NAV_LINK = `rounded-md text-[15px] text-[var(--color-text-muted)] transition-colors hover:text-[var(--color-text)] ${FOCUS_RING}`;
const FOOTER_LINK = `rounded-md text-[var(--color-text-muted)] hover:text-[var(--color-text)] ${FOCUS_RING}`;

function LanguageToggle() {
  const { lang, setLang, t } = useI18n();
  return (
    <div role="group" aria-label={t("landingLanguage")} className="flex rounded-xl border border-[var(--color-border)] bg-[var(--color-bg-alt)] p-[3px]">
      {LANGS.map((option) => (
        <button
          key={option}
          type="button"
          onClick={() => setLang(option)}
          aria-pressed={lang === option}
          className={`h-[34px] min-w-10 rounded-[9px] text-[13px] font-semibold text-[var(--color-text)] ${FOCUS_RING} ${
            lang === option ? "bg-[var(--color-border)]" : "bg-transparent"
          }`}
        >
          {option.toUpperCase()}
        </button>
      ))}
    </div>
  );
}

export default function Home() {
  const { t, lang } = useI18n();
  const [isFilmOpen, setIsFilmOpen] = useState(false);
  useRevealOnScroll();
  const legalBase = lang === "fr" ? "/fr" : "";

  return (
    <div className="landing-root min-h-[100dvh] bg-[var(--color-bg)] text-[var(--color-text)]">
      <a
        href="#main"
        className={`sr-only rounded-xl bg-[var(--color-text)] px-4 py-3 text-sm font-semibold text-[var(--color-bg)] focus:not-sr-only focus:fixed focus:top-3 focus:left-3 focus:z-50 ${FOCUS_RING}`}
      >
        {t("landingSkip")}
      </a>

      {/* 68px tall: the hero slides under it by the same amount. */}
      <header
        className="sticky top-0 z-40 h-[68px] border-b border-[color-mix(in_oklab,var(--color-text)_9%,transparent)] bg-[color-mix(in_oklab,var(--color-bg)_72%,transparent)] backdrop-blur-xl"
      >
        <nav aria-label={t("landingNavLabel")} className={`${CONTAINER} flex h-full items-center gap-3 sm:gap-6`}>
          <a href="#top" className={`mr-auto flex items-center gap-2 rounded-md font-display text-[22px] font-bold text-[var(--color-text)] sm:text-2xl ${FOCUS_RING}`}>
            <BrandMark className="h-6 w-6" />
            Moments
          </a>
          <div className="hidden gap-x-7 lg:flex">
            <a href="#how" className={NAV_LINK}>{t("landingNavHow")}</a>
            <a href="#features" className={NAV_LINK}>{t("landingNavFeatures")}</a>
            <a href="#pricing" className={NAV_LINK}>{t("landingNavPricing")}</a>
            <a href="#faq" className={NAV_LINK}>{t("landingNavFaq")}</a>
          </div>
          <LanguageToggle />
          <ExternalLink
            href={HOST_HREF}
            className="flex h-10 items-center rounded-xl bg-[var(--color-accent)] px-3.5 text-sm font-semibold whitespace-nowrap text-[var(--color-bg)] transition-colors hover:bg-[var(--color-accent-dark)] sm:h-11 sm:px-[18px] sm:text-[15px]"
          >
            {APP_STORE_URL ? t("landingGetApp") : t("landingNavStart")}
          </ExternalLink>
        </nav>
      </header>

      <main id="main">
        <Hero onWatchFilm={() => setIsFilmOpen(true)} />
        <Problem />
        <HowItWorks />
        <Features />
        <Pricing />
        <Faq />
        <ClosingCta />
      </main>

      <footer className="border-t border-[var(--color-border)]">
        <div className={`${CONTAINER} flex flex-wrap items-center gap-x-7 gap-y-3 pt-8 pb-10 text-sm text-[var(--color-text-muted)]`}>
          <span className="mr-auto flex items-center gap-2 font-display text-lg font-semibold text-[var(--color-text)]">
            <BrandMark className="h-5 w-5" />
            Moments
          </span>
          <a href={`${legalBase}/privacy`} className={FOOTER_LINK}>{t("footerPrivacy")}</a>
          <a href={`${legalBase}/terms`} className={FOOTER_LINK}>{t("footerTerms")}</a>
          <ExternalLink href={WHATSAPP_URL} className="rounded-md text-[var(--color-text-muted)] hover:text-[var(--color-text)]">
            {t("landingContact")}
          </ExternalLink>
          <span>© {new Date().getFullYear()} Moments</span>
        </div>
      </footer>

      <FilmDialog isOpen={isFilmOpen} onClose={() => setIsFilmOpen(false)} />
    </div>
  );
}
