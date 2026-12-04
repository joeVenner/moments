import { useI18n } from "../../lib/i18n";
import cake from "../../assets/landing/cake.jpg";
import candles from "../../assets/landing/candles.jpg";
import caps from "../../assets/landing/caps.jpg";
import dance from "../../assets/landing/dance.jpg";
import family from "../../assets/landing/family.jpg";
import friends from "../../assets/landing/friends.jpg";
import guest from "../../assets/landing/guest.jpg";
import hug from "../../assets/landing/hug.jpg";
import phone from "../../assets/landing/phone.jpg";
import toast from "../../assets/landing/toast.jpg";

/** The feed as guests see it: the stills are frames of the landing's own film. */
const TILES = [dance, toast, cake, friends, caps, guest, candles, hug, phone, family, dance, toast] as const;

interface PhoneMockProps {
  className?: string;
}

export function PhoneMock({ className = "" }: PhoneMockProps) {
  const { t } = useI18n();
  return (
    <div
      role="img"
      aria-label={t("landingPhoneLabel")}
      className={`h-[620px] w-[300px] max-w-full shrink-0 overflow-hidden rounded-[48px] border-[9px] border-[var(--color-border)] bg-[var(--color-bg)] shadow-phone ${className}`}
    >
      <div className="flex flex-col gap-1.5 px-4 pt-10">
        <span className="font-display text-[22px] font-semibold">Sara &amp; Omar</span>
        <span className="text-[12px] text-[var(--color-text-muted)]">{t("landingPhoneStats")}</span>
        <div className="-mx-4 mt-3 grid grid-cols-3 gap-0.5">
          {TILES.map((tile, index) => (
            <img key={index} src={tile} alt="" width={384} height={480} loading="lazy" decoding="async" className="aspect-square w-full object-cover" />
          ))}
        </div>
      </div>
    </div>
  );
}
