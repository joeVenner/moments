import { useI18n } from "../../lib/i18n";
import { ArrowIcon } from "./icons";
import { CONTAINER, FOCUS_RING, Reveal, SECTION_TITLE } from "./shared";

const REPLIES = [1, 2, 3] as const;
type Reply = (typeof REPLIES)[number];

/** Who answers in the group chat: first names, the same in every language. */
const REPLY_FROM: Readonly<Record<Reply, string>> = { 1: "Karim", 2: "Nadia", 3: "Ines" };

/**
 * Why Moments exists, told the way hosts live it: the morning after, asking
 * a group chat for photos that never quite arrive.
 */
export function Problem() {
  const { t } = useI18n();
  return (
    <section aria-labelledby="problem-title">
      <div className={`${CONTAINER} grid gap-x-16 gap-y-14 py-24 lg:grid-cols-12 lg:py-32`}>
        <Reveal className="flex flex-col gap-6 lg:col-span-6">
          <p className="m-0 text-[15px] font-medium text-[var(--color-accent)]">{t("landingProblemEyebrow")}</p>
          <h2 id="problem-title" className={SECTION_TITLE}>
            {t("landingProblemTitle")}
          </h2>
          <p className="m-0 max-w-[44ch] text-pretty text-lg leading-[1.55] text-[var(--color-text-muted)]">{t("landingProblemBody")}</p>
        </Reveal>

        <ul role="list" className="m-0 flex list-none flex-col gap-5 p-0 lg:col-span-5 lg:col-start-8 lg:pt-3">
          <li className="flex justify-end">
            <Reveal className="max-w-[86%] rounded-[22px] rounded-br-md bg-[var(--color-text)] px-[18px] py-3 text-[15px] leading-[1.45] font-medium text-[var(--color-bg)]">
              {t("landingProblemAsk")}
            </Reveal>
          </li>
          {REPLIES.map((reply) => (
            <li key={reply} className="flex">
              <Reveal delay={reply * 140} className="flex max-w-[86%] flex-col gap-1.5">
                <span className="pl-1 text-[13px] font-medium text-[var(--color-text-muted)]">{REPLY_FROM[reply]}</span>
                <span className="rounded-[22px] rounded-bl-md border border-[var(--color-border)] bg-[var(--color-bg-alt)] px-[18px] py-3 text-[15px] leading-[1.45]">
                  {t(`landingProblemReply${reply}`)}
                </span>
                <span className="pl-1 text-[13px] text-[var(--color-text-muted)]">{t(`landingProblemReply${reply}Meta`)}</span>
              </Reveal>
            </li>
          ))}
        </ul>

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
