import { useCallback, useEffect, useRef, useState, type FormEvent, type RefObject } from "react";
import { useNavigate } from "react-router-dom";
import { canPlayBackgroundVideo, readPlaybackPreferences } from "../../lib/backgroundVideo";
import { useI18n } from "../../lib/i18n";
import heroPoster from "../../assets/landing/hero-poster.jpg";
import dance from "../../assets/landing/dance.jpg";
import toast from "../../assets/landing/toast.jpg";
import friends from "../../assets/landing/friends.jpg";
import { HeartIcon, PauseIcon, PlayIcon } from "./icons";
import { APP_STORE_URL, CONTAINER, ButtonArrow, ExternalLink, FOCUS_RING, HOST_HREF, IS_LAUNCH_OFFER_ON, PRIMARY_BUTTON } from "./shared";

const LIVE_TILES = [dance, toast, friends] as const;

/** A hairline and a fill that read on top of the moving picture. */
/** Served by the worker (`/film/*`) so that it answers byte ranges, which Safari needs. */
const HERO_LOOP = "/film/hero-loop.mp4";

const GLASS =
  "border border-[color-mix(in_oklab,var(--color-text)_22%,transparent)] bg-[color-mix(in_oklab,var(--color-bg)_62%,transparent)] backdrop-blur-md";

interface BackgroundVideo {
  /** False when the still frame is shown instead of the film. */
  isEnabled: boolean;
  isPlaying: boolean;
  videoRef: RefObject<HTMLVideoElement | null>;
  setIsPlaying: (isPlaying: boolean) => void;
  toggle: () => void;
}

/**
 * The hero's looping film. It plays only while the hero is on screen, and a
 * visitor who paused it keeps it paused when they scroll back.
 */
function useBackgroundVideo(): BackgroundVideo {
  const [isEnabled] = useState(() => canPlayBackgroundVideo(readPlaybackPreferences()));
  const [isPlaying, setIsPlaying] = useState(false);
  const videoRef = useRef<HTMLVideoElement>(null);
  const wasPausedByVisitor = useRef(false);

  const play = useCallback((video: HTMLVideoElement) => {
    // Refused when the browser blocks autoplay (Low Power Mode on iOS): the
    // poster stays up and the button offers to start it.
    video.play().catch(() => setIsPlaying(false));
  }, []);

  useEffect(() => {
    const video = videoRef.current;
    if (!video || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (!entry.isIntersecting) video.pause();
        else if (!wasPausedByVisitor.current) play(video);
      },
      { threshold: 0.05 }
    );
    observer.observe(video);
    return () => observer.disconnect();
  }, [play]);

  const toggle = useCallback(() => {
    const video = videoRef.current;
    if (!video) return;
    wasPausedByVisitor.current = !video.paused;
    if (video.paused) play(video);
    else video.pause();
  }, [play]);

  return { isEnabled, isPlaying, videoRef, setIsPlaying, toggle };
}

function JoinForm() {
  const { t } = useI18n();
  const navigate = useNavigate();
  const [code, setCode] = useState("");

  function handleSubmit(event: FormEvent) {
    event.preventDefault();
    const trimmed = code.trim();
    if (!trimmed) return;
    navigate(`/e/${encodeURIComponent(trimmed)}`);
  }

  return (
    <form id="join" onSubmit={handleSubmit} className="chat-pop flex w-full max-w-[460px] flex-col gap-2">
      <label htmlFor="event-code" className="text-sm font-medium text-[var(--color-text)]">
        {t("landingJoinLabel")}
      </label>
      <div className="flex gap-2">
        <input
          id="event-code"
          autoFocus
          value={code}
          onChange={(event) => setCode(event.target.value)}
          placeholder={t("landingJoinPlaceholder")}
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          className={`h-12 min-w-0 flex-1 rounded-full px-5 text-base text-[var(--color-text)] placeholder:text-[var(--color-text-muted)] focus:border-[var(--color-accent)] ${GLASS} ${FOCUS_RING}`}
        />
        <button
          type="submit"
          disabled={!code.trim()}
          className={`h-12 rounded-full px-6 text-[15px] font-semibold text-[var(--color-text)] transition-colors hover:border-[var(--color-accent)] disabled:opacity-60 ${GLASS} ${FOCUS_RING}`}
        >
          {t("landingJoinButton")}
        </button>
      </div>
    </form>
  );
}

/** What a host sees during the party: decorative, so hidden from screen readers. */
function LiveCard() {
  const { t } = useI18n();
  return (
    <div
      aria-hidden
      className="hidden w-[300px] shrink-0 flex-col gap-3 rounded-[26px] border border-[color-mix(in_oklab,var(--color-text)_18%,transparent)] bg-[color-mix(in_oklab,var(--color-bg)_80%,transparent)] p-3.5 shadow-phone backdrop-blur-xl lg:flex"
    >
      <div className="flex items-center justify-between gap-3 px-1 text-[13px]">
        <span className="flex items-center gap-2 font-semibold">
          <span className="h-2 w-2 rounded-full bg-[var(--color-accent)]" />
          {t("landingLiveLabel")}
        </span>
        <span className="text-[var(--color-text-muted)]">{t("landingPhoneStats")}</span>
      </div>
      <div className="grid grid-cols-3 gap-1.5">
        {LIVE_TILES.map((tile) => (
          <img key={tile} src={tile} alt="" width={384} height={480} className="aspect-[4/5] w-full rounded-[14px] object-cover" />
        ))}
      </div>
      <div className="flex items-center gap-2.5 rounded-2xl bg-[var(--color-text)] px-3.5 py-2.5 text-[13px] font-semibold text-[var(--color-bg)]">
        <HeartIcon className="h-3.5 w-3.5 shrink-0 text-[var(--color-accent-dark)]" />
        {t("landingPhoneToast")}
      </div>
    </div>
  );
}

export function Hero() {
  const { t } = useI18n();
  const background = useBackgroundVideo();
  const [isJoinOpen, setIsJoinOpen] = useState(false);
  const hostLabel = APP_STORE_URL ? t("landingAppStore") : t("landingHostWhatsapp");

  return (
    <section id="top" aria-labelledby="hero-title" className="relative isolate -mt-[68px] flex min-h-[100dvh] flex-col justify-end overflow-hidden pt-[68px]">
      <div aria-hidden className="absolute inset-0 -z-10 bg-[var(--color-bg-deep)]">
        {background.isEnabled ? (
          <video
            ref={background.videoRef}
            src={HERO_LOOP}
            poster={heroPoster}
            autoPlay
            muted
            loop
            playsInline
            preload="auto"
            onPlay={() => background.setIsPlaying(true)}
            onPause={() => background.setIsPlaying(false)}
            className="h-full w-full object-cover"
          />
        ) : (
          <img src={heroPoster} alt="" className="h-full w-full object-cover" />
        )}
        <div className="landing-hero-scrim absolute inset-0" />
        <div className="landing-grain absolute inset-0" />
      </div>

      <div className={`${CONTAINER} flex flex-col gap-9 pt-20 pb-7 lg:gap-11 lg:pb-9`}>
        <div className="animate-hero-rise flex flex-col gap-6">
          <h1 id="hero-title" className="m-0 max-w-[1020px] text-balance font-display text-[clamp(40px,6.4vw,88px)] leading-[1.02] font-semibold tracking-[-0.03em]">
            <span className="block">{t("landingHeroTitle1")}</span>{" "}
            <span className="block text-[var(--color-accent)]">{t("landingHeroTitle2")}</span>
          </h1>
        </div>

        <div className="flex flex-wrap items-end justify-between gap-x-10 gap-y-8">
          <div className="animate-hero-rise flex max-w-[580px] flex-col gap-7">
            <p className="m-0 text-pretty text-[clamp(17px,1.5vw,20px)] leading-[1.5] text-[var(--color-text)]">{t("landingHeroSub")}</p>
            {IS_LAUNCH_OFFER_ON ? (
              <p className={`m-0 flex w-fit items-start gap-2.5 rounded-2xl py-2.5 pr-4 pl-3.5 text-sm leading-[1.4] font-semibold text-pretty text-[var(--color-text)] ${GLASS}`}>
                <span aria-hidden className="mt-[6px] h-2 w-2 shrink-0 rounded-full bg-[var(--color-accent)]" />
                {t("landingOffer")}
              </p>
            ) : null}
            <div className="flex flex-wrap items-center gap-3">
              <ExternalLink href={HOST_HREF} className={PRIMARY_BUTTON}>
                {hostLabel}
                <ButtonArrow />
              </ExternalLink>
              <button
                type="button"
                aria-expanded={isJoinOpen}
                aria-controls="join"
                onClick={() => setIsJoinOpen((isOpen) => !isOpen)}
                className={`h-14 rounded-full px-8 text-base font-semibold text-[var(--color-text)] transition-colors hover:border-[var(--color-text)] ${GLASS} ${FOCUS_RING}`}
              >
                {t("landingJoinButton")}
              </button>
            </div>
            {isJoinOpen ? <JoinForm /> : null}
            <p className="m-0 text-sm leading-[1.5] text-[var(--color-text)]">{APP_STORE_URL ? t("landingHeroNote") : t("landingHeroNoteWhatsapp")}</p>
          </div>
          <LiveCard />
        </div>

        <div className="flex justify-end">
          {background.isEnabled ? (
            <button
              type="button"
              onClick={background.toggle}
              aria-label={background.isPlaying ? t("landingPauseVideo") : t("landingPlayVideo")}
              className={`flex h-12 w-12 shrink-0 items-center justify-center rounded-full text-[var(--color-text)] transition-colors hover:border-[var(--color-text)] ${GLASS} ${FOCUS_RING}`}
            >
              {background.isPlaying ? <PauseIcon /> : <PlayIcon className="ml-0.5 h-4 w-4" />}
            </button>
          ) : null}
        </div>
      </div>
    </section>
  );
}
