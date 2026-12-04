import { useEffect, useRef, useState, type RefObject } from "react";
import { useI18n } from "../../lib/i18n";
import { prefersReducedMotion } from "../../lib/motion";
import dance from "../../assets/landing/dance.jpg";
import toast from "../../assets/landing/toast.jpg";
import cake from "../../assets/landing/cake.jpg";
import { ArrowIcon } from "./icons";
import { CONTAINER, FOCUS_RING, Reveal, SECTION_TITLE } from "./shared";

const REPLIES = [1, 2, 3] as const;
type Reply = (typeof REPLIES)[number];

/** Who answers in the group chat: first names, the same in every language. */
const REPLY_FROM: Readonly<Record<Reply, string>> = { 1: "Karim", 2: "Nadia", 3: "Ines" };
/** The "few" photos Nadia sends. */
const FEW_PHOTOS: readonly string[] = [dance, toast, cake];

/**
 * The conversation plays once, a beat at a time: the ask, then each guest
 * typing and answering. Beat 0 is the empty chat; an odd beat shows the next
 * message, the even beat before a reply shows its author typing.
 */
const LAST_BEAT = 1 + REPLIES.length * 2;
/** Milliseconds before each beat; under five seconds in all, so it needs no pause control. */
const BEAT_DELAYS_MS: readonly number[] = [250, 650, 900, 600, 900, 600, 900];

/** The beat the chat is on: it starts when the chat scrolls into view, or is complete at once without motion. */
function useChatBeat(): { beat: number; chatRef: RefObject<HTMLDivElement | null> } {
  const chatRef = useRef<HTMLDivElement>(null);
  const [beat, setBeat] = useState(() => (prefersReducedMotion() ? LAST_BEAT : 0));
  const [hasStarted, setHasStarted] = useState(false);

  useEffect(() => {
    const chat = chatRef.current;
    if (!chat || beat === LAST_BEAT || typeof IntersectionObserver === "undefined") {
      setBeat(LAST_BEAT);
      return;
    }
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (!entry.isIntersecting) return;
        setHasStarted(true);
        observer.disconnect();
      },
      { threshold: 0.45 }
    );
    observer.observe(chat);
    return () => observer.disconnect();
    // Runs once: the beat only matters here as the reduced-motion start value.
  }, []);

  useEffect(() => {
    if (!hasStarted || beat >= LAST_BEAT) return;
    const timer = window.setTimeout(() => setBeat((current) => current + 1), BEAT_DELAYS_MS[beat]);
    return () => window.clearTimeout(timer);
  }, [hasStarted, beat]);

  return { beat, chatRef };
}

function Avatar({ name }: { name: string }) {
  return (
    <span
      aria-hidden
      className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[var(--color-border)] text-[13px] font-semibold text-[var(--color-text)]"
    >
      {name[0]}
    </span>
  );
}

function TypingDots() {
  return (
    <span aria-hidden className="chat-pop absolute top-5 left-10 flex items-center gap-1 rounded-[18px] rounded-bl-md bg-[var(--color-bg-alt)] px-4 py-3.5">
      {[0, 1, 2].map((dot) => (
        <span key={dot} className="chat-dot h-1.5 w-1.5 rounded-full bg-[var(--color-text-muted)]" style={{ animationDelay: `${dot * 140}ms` }} />
      ))}
    </span>
  );
}

/**
 * Why Moments exists, told the way hosts live it: the morning after, asking
 * a group chat for photos that never quite arrive. Every message is in the
 * page from the start (hidden ones are only transparent), so it reads the
 * same to a screen reader and takes its full height before it plays.
 */
export function Problem() {
  const { t } = useI18n();
  const { beat, chatRef } = useChatBeat();
  const shown = (isVisible: boolean) => (isVisible ? "chat-pop" : "opacity-0");

  return (
    <section aria-labelledby="problem-title">
      <div className={`${CONTAINER} grid items-center gap-x-16 gap-y-14 py-24 lg:grid-cols-12 lg:py-32`}>
        <Reveal className="flex flex-col gap-6 lg:col-span-6">
          <p className="m-0 text-[15px] font-medium text-[var(--color-accent)]">{t("landingProblemEyebrow")}</p>
          <h2 id="problem-title" className={SECTION_TITLE}>
            {t("landingProblemTitle")}
          </h2>
          <p className="m-0 max-w-[44ch] text-pretty text-lg leading-[1.55] text-[var(--color-text-muted)]">{t("landingProblemBody")}</p>
        </Reveal>

        <div
          ref={chatRef}
          className="overflow-hidden rounded-[28px] border border-[var(--color-border)] bg-[var(--color-bg-deep)] shadow-phone lg:col-span-5 lg:col-start-8"
        >
          <div className="flex items-center gap-3 border-b border-[var(--color-border)] bg-[var(--color-bg-alt)] px-4 py-3">
            <span aria-hidden className="flex -space-x-2">
              {REPLIES.map((reply) => (
                <span
                  key={reply}
                  className="flex h-8 w-8 items-center justify-center rounded-full border-2 border-[var(--color-bg-alt)] bg-[var(--color-border)] text-[12px] font-semibold"
                >
                  {REPLY_FROM[reply][0]}
                </span>
              ))}
            </span>
            <span className="flex min-w-0 flex-col">
              <span className="truncate text-[15px] font-semibold">{t("landingChatTitle")}</span>
              <span className="text-[12px] text-[var(--color-text-muted)]">{t("landingChatMembers")}</span>
            </span>
          </div>

          <ul role="list" className="m-0 flex list-none flex-col gap-4 p-4 sm:p-5">
            <li className={`flex justify-end ${shown(beat >= 1)}`}>
              <span className="max-w-[82%] rounded-[20px] rounded-br-md bg-[var(--color-text)] px-4 py-2.5 text-[15px] leading-[1.4] font-medium text-[var(--color-bg)]">
                {t("landingProblemAsk")}
              </span>
            </li>
            {REPLIES.map((reply) => {
              const isTyping = beat === reply * 2;
              const isSent = beat > reply * 2;
              return (
                <li key={reply} className="relative">
                  {isTyping ? <TypingDots /> : null}
                  <div className={`flex items-end gap-2 ${shown(isSent)}`}>
                    <Avatar name={REPLY_FROM[reply]} />
                    <div className="flex max-w-[82%] flex-col gap-1">
                      <span className="pl-1 text-[12px] font-medium text-[var(--color-text-muted)]">{REPLY_FROM[reply]}</span>
                      <span className="flex flex-col gap-2 rounded-[20px] rounded-bl-md bg-[var(--color-bg-alt)] px-4 py-2.5 text-[15px] leading-[1.4]">
                        {t(`landingProblemReply${reply}`)}
                        {reply === 2 ? (
                          <span aria-hidden className="flex gap-1.5 pb-1">
                            {FEW_PHOTOS.map((photo) => (
                              <img key={photo} src={photo} alt="" width={384} height={480} loading="lazy" decoding="async" className="h-16 w-14 rounded-lg object-cover" />
                            ))}
                          </span>
                        ) : null}
                      </span>
                      <span className="pl-1 text-[12px] text-[var(--color-accent)]">{t(`landingProblemReply${reply}Meta`)}</span>
                    </div>
                  </div>
                </li>
              );
            })}
          </ul>

          <div aria-hidden className="flex items-center gap-2 border-t border-[var(--color-border)] px-4 py-3">
            <span className="flex h-10 flex-1 items-center rounded-full border border-[var(--color-border)] px-4 text-[14px] text-[var(--color-text-muted)]">
              {t("landingChatInput")}
            </span>
            <span className="flex h-10 w-10 items-center justify-center rounded-full bg-[var(--color-border)] text-[var(--color-text-muted)]">
              <ArrowIcon className="h-4 w-4 -rotate-90" />
            </span>
          </div>
        </div>

        <Reveal className="flex flex-wrap items-center justify-between gap-x-8 gap-y-4 border-t border-[var(--color-border)] pt-8 lg:col-span-12">
          <p className="m-0 max-w-[30ch] text-balance font-display text-[clamp(22px,2.4vw,30px)] leading-[1.2] font-semibold">
            {t("landingProblemOutro")}
          </p>
          <a
            href="#how"
            className={`inline-flex items-center gap-2 rounded-lg text-base font-semibold text-[var(--color-text)] hover:text-[var(--color-accent)] ${FOCUS_RING}`}
          >
            {t("landingNavHow")}
            <ArrowIcon className="h-4 w-4 text-[var(--color-accent)]" />
          </a>
        </Reveal>
      </div>
    </section>
  );
}
