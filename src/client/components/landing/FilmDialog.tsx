import { useEffect, useRef, type MouseEvent } from "react";
import { useI18n } from "../../lib/i18n";
import film from "../../assets/video/promo-film.mp4";
import filmPoster from "../../assets/landing/film-poster.jpg";
import { CloseIcon } from "./icons";
import { FOCUS_RING } from "./shared";

interface FilmDialogProps {
  isOpen: boolean;
  onClose: () => void;
}

/**
 * The promotional film, with sound, in a native modal. The video element
 * only exists while the dialog is open, so nothing is downloaded before the
 * visitor asks for it and closing always stops the sound.
 */
export function FilmDialog({ isOpen, onClose }: FilmDialogProps) {
  const { t } = useI18n();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const pressTargetRef = useRef<EventTarget | null>(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (isOpen && !dialog.open) dialog.showModal();
    if (!isOpen && dialog.open) dialog.close();
  }, [isOpen]);

  /** A click on the dimmed area around the film lands on the dialog itself. */
  function handleBackdropClick(event: MouseEvent<HTMLDialogElement>) {
    // A drag that starts on the player's controls and ends outside also "clicks" the dialog.
    const didPressStartOnBackdrop = pressTargetRef.current === event.currentTarget;
    pressTargetRef.current = null;
    if (didPressStartOnBackdrop && event.target === event.currentTarget) onClose();
  }

  return (
    <dialog
      ref={dialogRef}
      aria-label={t("landingFilmTitle")}
      onClose={onClose}
      onPointerDown={(event) => {
        pressTargetRef.current = event.target;
      }}
      onClick={handleBackdropClick}
      className="landing-film m-auto w-[min(1120px,calc(100vw-32px))] max-w-none bg-transparent p-1 text-[var(--color-text)]"
    >
      <div className="flex flex-col gap-3">
        <div className="flex items-center justify-between gap-4">
          <span className="font-display text-xl font-semibold">{t("landingFilmTitle")}</span>
          <button
            type="button"
            onClick={onClose}
            aria-label={t("landingFilmClose")}
            className={`flex h-11 w-11 items-center justify-center rounded-full border border-[var(--color-border)] bg-[var(--color-bg-alt)] text-[var(--color-text)] hover:border-[var(--color-text)] ${FOCUS_RING}`}
          >
            <CloseIcon />
          </button>
        </div>
        {isOpen ? (
          <video
            src={film}
            poster={filmPoster}
            controls
            autoPlay
            playsInline
            className="aspect-video max-h-[calc(100dvh-110px)] w-full rounded-[20px] border border-[var(--color-border)] bg-[var(--color-bg-deep)]"
          />
        ) : null}
      </div>
    </dialog>
  );
}
