import { useI18n } from "../../lib/i18n";
import cake from "../../assets/landing/cake.jpg";
import caps from "../../assets/landing/caps.jpg";
import dance from "../../assets/landing/dance.jpg";
import friends from "../../assets/landing/friends.jpg";
import hug from "../../assets/landing/hug.jpg";
import quality from "../../assets/landing/quality.jpg";
import qualityLow from "../../assets/landing/quality-low.jpg";
import screen from "../../assets/landing/screen.jpg";
import toast from "../../assets/landing/toast.jpg";
import { DownloadIcon, LockIcon } from "./icons";
import { CONTAINER, PANEL, Reveal, SECTION_TITLE } from "./shared";

const FEATURES = [1, 2, 3, 4, 5, 6] as const;
type Feature = (typeof FEATURES)[number];

/** A sample podium: a video is worth 3 points, a photo 1 (lib/points.ts). */
const LEADERS = [
  { name: "Youssef", points: 42 },
  { name: "Lina", points: 37 },
  { name: "Karim", points: 29 },
] as const;
const TOP_POINTS = LEADERS[0].points;

const ALBUM_TILES = [dance, toast, friends, caps, hug, cake] as const;

const CHIP = "flex items-center gap-2 rounded-full border border-[var(--color-border)] bg-[var(--color-bg)] px-3.5 py-2 text-[13px] font-semibold";

function FeatureText({ feature }: { feature: Feature }) {
  const { t } = useI18n();
  return (
    <div className="flex flex-col gap-2.5">
      <h3 className="m-0 text-[21px] leading-tight font-semibold">{t(`landingFeature${feature}Title`)}</h3>
      <p className="m-0 max-w-[44ch] text-pretty text-base leading-6 text-[var(--color-text-muted)]">{t(`landingFeature${feature}Body`)}</p>
    </div>
  );
}

function LeaderboardMock() {
  const { t } = useI18n();
  return (
    <ol aria-hidden className="m-0 flex list-none flex-col gap-2 p-0">
      {LEADERS.map((leader, index) => (
        <li key={leader.name} className="flex items-center gap-3 rounded-2xl border border-[var(--color-border)] bg-[var(--color-bg)] px-3.5 py-3">
          <span className="w-4 text-center font-display text-[15px] font-semibold text-[var(--color-text-muted)]">{index + 1}</span>
          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[var(--color-border)] text-sm font-semibold">{leader.name[0]}</span>
          <span className="flex min-w-0 flex-1 flex-col gap-1.5">
            <span className="text-[15px] font-semibold">{leader.name}</span>
            <span className="h-1 overflow-hidden rounded-full bg-[var(--color-border)]">
              {/* Runtime width: Tailwind cannot see a class built from a number. */}
              <span
                className={`block h-full rounded-full ${index === 0 ? "bg-[var(--color-accent)]" : "bg-[var(--color-text-muted)]"}`}
                style={{ width: `${Math.round((leader.points / TOP_POINTS) * 100)}%` }}
              />
            </span>
          </span>
          <span className={`text-[15px] font-semibold tabular-nums ${index === 0 ? "text-[var(--color-accent)]" : ""}`}>
            {t("landingPoints", { count: leader.points })}
          </span>
        </li>
      ))}
    </ol>
  );
}

function PinMock() {
  return (
    <div aria-hidden className="flex items-center gap-2.5">
      <span className="flex h-14 w-11 items-center justify-center rounded-xl bg-[var(--color-bg)] text-[var(--color-text-muted)]">
        <LockIcon className="h-5 w-5" />
      </span>
      {[true, true, true, false].map((isFilled, index) => (
        <span
          key={index}
          className={`flex h-14 w-12 items-center justify-center rounded-xl border bg-[var(--color-bg)] ${
            isFilled ? "border-[var(--color-border)]" : "border-[var(--color-accent)]"
          }`}
        >
          {isFilled ? <span className="h-2.5 w-2.5 rounded-full bg-[var(--color-text)]" /> : <span className="h-5 w-0.5 rounded-full bg-[var(--color-accent)]" />}
        </span>
      ))}
    </div>
  );
}

function ModerationMock() {
  const { t } = useI18n();
  return (
    <div aria-hidden className="relative overflow-hidden rounded-2xl">
      <img src={cake} alt="" width={384} height={480} loading="lazy" decoding="async" className="aspect-[16/10] w-full object-cover" />
      <div className="landing-photo-scrim absolute inset-0" />
      <div className="absolute inset-x-3 bottom-3 flex gap-2">
        <span className={`${CHIP} flex-1 justify-center`}>{t("landingMockHide")}</span>
        <span className={`${CHIP} flex-1 justify-center text-[var(--color-accent)]`}>{t("landingMockDelete")}</span>
      </div>
    </div>
  );
}

/** The same picture twice: what a chat app sends on the left, the original on the right. */
function QualityMock() {
  const { t } = useI18n();
  return (
    <div aria-hidden className="relative aspect-[16/10] overflow-hidden rounded-2xl">
      <img src={quality} alt="" width={720} height={496} loading="lazy" decoding="async" className="absolute inset-0 h-full w-full object-cover" />
      <div className="absolute inset-y-0 left-0 w-1/2 overflow-hidden">
        <img src={qualityLow} alt="" className="h-full w-[200%] max-w-none object-cover [image-rendering:pixelated]" />
      </div>
      <span className="absolute inset-y-0 left-1/2 w-0.5 -translate-x-1/2 bg-[var(--color-text)]" />
      <span className={`${CHIP} absolute bottom-3 left-3 text-[var(--color-text-muted)]`}>{t("landingMockChatCopy")}</span>
      <span className={`${CHIP} absolute right-3 bottom-3`}>{t("landingMockOriginal")}</span>
    </div>
  );
}

function AlbumMock() {
  const { t } = useI18n();
  return (
    <div aria-hidden className="flex flex-col gap-4">
      <div className="grid grid-cols-6 gap-1.5">
        {ALBUM_TILES.map((tile) => (
          <img key={tile} src={tile} alt="" width={384} height={480} loading="lazy" decoding="async" className="aspect-[4/5] w-full rounded-xl object-cover" />
        ))}
      </div>
      <div className="flex flex-wrap gap-2.5">
        <span className={`${CHIP} border-[var(--color-text)] bg-[var(--color-text)] text-[var(--color-bg)]`}>
          <DownloadIcon className="h-4 w-4" />
          {t("landingMockSaveAll")}
        </span>
        <span className={CHIP}>{t("landingMockZip")}</span>
      </div>
    </div>
  );
}

export function Features() {
  const { t } = useI18n();
  const cell = `${PANEL} flex h-full flex-col justify-between gap-8 p-7 lg:p-8`;
  return (
    <section id="features" aria-labelledby="features-title" className="scroll-mt-[68px] border-y border-[var(--color-border)] bg-[var(--color-bg-deep)]">
      <div className={`${CONTAINER} flex flex-col gap-12 py-24 lg:py-28`}>
        <Reveal>
          <h2 id="features-title" className={SECTION_TITLE}>
            {t("landingFeaturesTitle")}
          </h2>
        </Reveal>

        <div className="grid gap-5 lg:grid-cols-12">
          <Reveal className={`${PANEL} flex min-h-[440px] flex-col justify-end p-7 lg:col-span-7 lg:p-8`}>
            <img src={screen} alt="" width={1440} height={810} loading="lazy" decoding="async" className="absolute inset-0 h-full w-full object-cover" />
            <div aria-hidden className="landing-photo-scrim absolute inset-0" />
            <div className="relative">
              <FeatureText feature={1} />
            </div>
          </Reveal>
          <Reveal delay={100} className={`${cell} lg:col-span-5`}>
            <FeatureText feature={2} />
            <LeaderboardMock />
          </Reveal>

          <Reveal className={`${cell} lg:col-span-4`}>
            <FeatureText feature={5} />
            <QualityMock />
          </Reveal>
          <Reveal delay={100} className={`${cell} lg:col-span-4`}>
            <FeatureText feature={3} />
            <PinMock />
          </Reveal>
          <Reveal delay={200} className={`${cell} lg:col-span-4`}>
            <FeatureText feature={4} />
            <ModerationMock />
          </Reveal>

          <Reveal className={`${PANEL} grid items-center gap-8 p-7 lg:col-span-12 lg:grid-cols-12 lg:p-8`}>
            <div className="lg:col-span-5">
              <FeatureText feature={6} />
            </div>
            <div className="lg:col-span-7">
              <AlbumMock />
            </div>
          </Reveal>
        </div>
      </div>
    </section>
  );
}
