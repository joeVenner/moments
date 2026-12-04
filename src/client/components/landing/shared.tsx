import { useEffect, type CSSProperties, type ReactNode } from "react";
import { useI18n } from "../../lib/i18n";
import { appStoreUrl } from "../../lib/pricing";

/**
 * Pieces every landing section shares. Hosts are pointed to WhatsApp, how
 * events are set up today, unless an App Store id is configured
 * (`VITE_APP_STORE_ID`).
 */
export const WHATSAPP_URL =
  "https://wa.me/212708080301?text=Bonjour%20Moments%2C%20j%27ai%20un%20%C3%A9v%C3%A9nement%20%C3%A0%20venir%20et%20je%20souhaite%20cr%C3%A9er%20mon%20espace.";

export const APP_STORE_URL = appStoreUrl(import.meta.env.VITE_APP_STORE_ID);
/** Where hosts go: the App Store once listed, WhatsApp until then. */
export const HOST_HREF = APP_STORE_URL ?? WHATSAPP_URL;

export const FOCUS_RING =
  "outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--color-bg)]";

/** The page's content width and side gutters. */
export const CONTAINER = "mx-auto w-full max-w-[1240px] px-4 sm:px-6 lg:px-8";

export const SECTION_TITLE =
  "m-0 text-balance font-display text-[clamp(32px,4.4vw,56px)] font-semibold leading-[1.05] tracking-[-0.02em]";

/** A raised panel of the bento grids. */
export const PANEL = "relative overflow-hidden rounded-[28px] border border-[var(--color-border)] bg-[var(--color-bg-alt)]";

export const PRIMARY_BUTTON =
  "inline-flex h-14 items-center justify-center gap-2.5 whitespace-nowrap rounded-2xl bg-[var(--color-text)] px-6 text-base font-semibold text-[var(--color-bg)] transition-transform duration-200 hover:-translate-y-0.5 active:translate-y-0 active:scale-[0.98] motion-reduce:transition-none motion-reduce:hover:translate-y-0";

interface ExternalLinkProps {
  href: string;
  className: string;
  /** Replaces the visible text for screen readers (e.g. "Choose 150 guests"). */
  label?: string;
  children: ReactNode;
}

export function ExternalLink({ href, className, label, children }: ExternalLinkProps) {
  const { t } = useI18n();
  return (
    <a href={href} target="_blank" rel="noopener noreferrer" className={`${className} ${FOCUS_RING}`}>
      {label ? <span className="sr-only">{label}</span> : null}
      <span aria-hidden={label ? true : undefined}>{children}</span>
      <span className="sr-only"> {t("landingNewTab")}</span>
    </a>
  );
}

interface RevealProps {
  children: ReactNode;
  className?: string;
  /** Stagger within a group, in milliseconds. */
  delay?: number;
  style?: CSSProperties;
}

/**
 * Fades its content up when it scrolls into view. Visible by default: the
 * hidden start state only applies once `useRevealOnScroll` has switched it on
 * and the visitor has not asked for reduced motion (see index.css).
 */
export function Reveal({ children, className = "", delay = 0, style }: RevealProps) {
  return (
    <div className={`reveal ${className}`} style={delay ? { ...style, transitionDelay: `${delay}ms` } : style}>
      {children}
    </div>
  );
}

/** Switches the scroll reveals on for the page. Call once, in the page component. */
export function useRevealOnScroll(): void {
  useEffect(() => {
    if (typeof IntersectionObserver === "undefined") return;
    const root = document.documentElement;
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          (entry.target as HTMLElement).dataset.revealed = "true";
          observer.unobserve(entry.target);
        }
      },
      { rootMargin: "0px 0px -8% 0px", threshold: 0.08 }
    );
    for (const element of document.querySelectorAll(".reveal")) observer.observe(element);
    root.classList.add("js-reveal");
    return () => {
      observer.disconnect();
      root.classList.remove("js-reveal");
    };
  }, []);
}
