import { useEffect, type CSSProperties, type ReactNode } from "react";
import { useI18n } from "../../lib/i18n";
import { detectLandingSource, visitBeaconUrl, whatsappHref, type LandingSource } from "../../lib/landingSource";
import { appStoreUrl } from "../../lib/pricing";
import { ArrowIcon } from "./icons";

/**
 * Pieces every landing section shares. Hosts are pointed to WhatsApp, how
 * events are set up today, unless an App Store id is configured
 * (`VITE_APP_STORE_ID`).
 */

/** The launch offer shown in the hero and carried into the WhatsApp message. Turn off to remove both. */
export const IS_LAUNCH_OFFER_ON = true;

const LANDING_SOURCE: LandingSource =
  typeof window === "undefined" ? "direct" : detectLandingSource(window.location.search, document.referrer, window.location.hostname);

/** Counted by the worker, which then opens the chat with a message naming the source. */
export const WHATSAPP_URL = whatsappHref(LANDING_SOURCE, IS_LAUNCH_OFFER_ON);

export const APP_STORE_URL = appStoreUrl(import.meta.env.VITE_APP_STORE_ID);
/** Where hosts go: the App Store once listed, WhatsApp until then. */
export const HOST_HREF = APP_STORE_URL ?? WHATSAPP_URL;

let hasReportedVisit = false;

/** Reports one visit per page load. Call once, in the page component. */
export function useLandingVisit(): void {
  useEffect(() => {
    // Coming back to the landing from another page of the site is the same visit.
    if (hasReportedVisit) return;
    hasReportedVisit = true;
    // Best effort: a blocked or failed beacon only means one visit is not counted.
    navigator.sendBeacon?.(visitBeaconUrl(LANDING_SOURCE));
  }, []);
}

export const FOCUS_RING =
  "outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--color-bg)]";

/** The page's content width and side gutters. */
export const CONTAINER = "mx-auto w-full max-w-[1240px] px-4 sm:px-6 lg:px-8";

export const SECTION_TITLE =
  "m-0 text-balance font-display text-[clamp(32px,4.4vw,56px)] font-semibold leading-[1.05] tracking-[-0.02em]";

/** A raised panel of the bento grids. */
export const PANEL = "relative overflow-hidden rounded-[28px] border border-[var(--color-border)] bg-[var(--color-bg-alt)]";

/** The main call to action: a light pill carrying an accent arrow (`ButtonArrow`). */
export const PRIMARY_BUTTON =
  "group inline-flex h-14 items-center justify-center gap-4 whitespace-nowrap rounded-full bg-[var(--color-text)] pr-2 pl-7 text-base font-semibold text-[var(--color-bg)] shadow-[0_10px_30px_-12px_color-mix(in_oklab,var(--color-text)_45%,transparent)] transition-transform duration-200 hover:-translate-y-0.5 active:translate-y-0 active:scale-[0.98] motion-reduce:transition-none motion-reduce:hover:translate-y-0";

/** The arrow at the end of a primary button; it nudges forward on hover. */
export function ButtonArrow() {
  return (
    <span
      aria-hidden
      className="flex h-10 w-10 items-center justify-center rounded-full bg-[var(--color-accent)] text-[var(--color-bg)] transition-transform duration-200 group-hover:translate-x-0.5 motion-reduce:transition-none motion-reduce:group-hover:translate-x-0"
    >
      <ArrowIcon className="h-4 w-4" />
    </span>
  );
}

interface ExternalLinkProps {
  href: string;
  className: string;
  /** Replaces the visible text for screen readers (e.g. "Choose 150 guests"). */
  label?: string;
  children: ReactNode;
}

/**
 * A link that leaves the page. Our own redirects (`/go/…`, to WhatsApp) open
 * in the same tab: in-app browsers, where ad visitors arrive, often refuse a
 * new one. Everything else opens a new tab and says so.
 */
export function ExternalLink({ href, className, label, children }: ExternalLinkProps) {
  const { t } = useI18n();
  const isOwnRedirect = href.startsWith("/");
  return (
    <a
      href={href}
      target={isOwnRedirect ? undefined : "_blank"}
      rel={isOwnRedirect ? undefined : "noopener noreferrer"}
      className={`${className} ${FOCUS_RING}`}
    >
      {label ? <span className="sr-only">{label}</span> : null}
      {label ? <span aria-hidden>{children}</span> : children}
      {isOwnRedirect ? null : <span className="sr-only"> {t("landingNewTab")}</span>}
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
