import { useEffect } from 'react';
import { AlertCircle, CheckCircle2, CloudUpload, Loader2 } from 'lucide-react';
import type { AdminLang } from '../../data/adminMockData';

export type ImageUploadPhase =
  | 'idle'
  | 'compressing'
  | 'uploading'
  | 'success'
  | 'error';

export interface ImageUploadStatusState {
  phase: ImageUploadPhase;
  current?: number;
  total?: number;
  title?: string;
  message?: string;
  originalBytes?: number;
  compressedBytes?: number;
}

interface ImageUploadStatusModalProps {
  status: ImageUploadStatusState;
  lang: AdminLang;
  onClose: () => void;
}

export function ImageUploadStatusModal({
  status,
  lang,
  onClose,
}: ImageUploadStatusModalProps) {
  const isAr = lang === 'ar';
  const isOpen = status.phase !== 'idle';
  const isBusy = status.phase === 'compressing' || status.phase === 'uploading';
  const isSuccess = status.phase === 'success';
  const isError = status.phase === 'error';

  useEffect(() => {
    if (!isOpen || isBusy) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, isBusy, onClose]);

  if (!isOpen) return null;

  const total = status.total && status.total > 0 ? status.total : 1;
  const current = status.current && status.current > 0 ? Math.min(status.current, total) : 1;
  const showBatchCount = total > 1;

  // Smooth stage-based progress indicator matching Bram's metallic bar
  const stageFraction =
    status.phase === 'compressing' ? 0.35 : status.phase === 'uploading' ? 0.78 : 1;
  const progressPct = isBusy
    ? Math.min(96, Math.max(12, Math.round((((current - 1) + stageFraction) / total) * 100)))
    : 100;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-live="polite"
      dir={isAr ? 'rtl' : 'ltr'}
      onClick={(e) => {
        if (e.target === e.currentTarget && !isBusy) onClose();
      }}
      className="fixed inset-0 z-[300] flex items-center justify-center bg-[#141518]/65 p-4 backdrop-blur-xl"
    >
      <div
        className="bram-admin-modal-enter relative w-full max-w-[420px] overflow-hidden rounded-3xl border-2 border-[#C89119]/65 bg-white shadow-[0_32px_80px_-20px_rgba(0,0,0,0.55)]"
        style={{
          fontFamily: isAr
            ? '"Cairo", system-ui, -apple-system, sans-serif'
            : '"Inter", system-ui, -apple-system, sans-serif',
        }}
      >
        {/* Top metallic bar matching AdminAuthModal */}
        <div
          aria-hidden="true"
          className={`h-1.5 w-full ${
            isSuccess
              ? 'bg-[linear-gradient(90deg,#2D7A47_0%,#79BE8C_55%,#3A3B3F_100%)]'
              : isError
                ? 'bg-[linear-gradient(90deg,#8F212B_0%,#DA8A91_55%,#3A3B3F_100%)]'
                : 'bg-[linear-gradient(90deg,#A27008_0%,#E6BF5A_50%,#3A3B3F_100%)]'
          }`}
        />

        <div className="px-6 py-7 text-center sm:px-8 sm:py-8">
          {/* Status Icon Badge */}
          {isBusy && (
            <div className="mx-auto inline-flex h-16 w-16 items-center justify-center rounded-2xl border-2 border-[#C89119] bg-[linear-gradient(180deg,#FBF3DC_0%,#F2DFAA_100%)] text-[#8F6309] shadow-[0_10px_24px_-12px_rgba(166,114,10,0.45)]">
              {status.phase === 'compressing' ? (
                <Loader2 className="h-7 w-7 animate-spin" strokeWidth={2.2} />
              ) : (
                <CloudUpload className="h-7 w-7 animate-pulse" strokeWidth={2.2} />
              )}
            </div>
          )}

          {isSuccess && (
            <div className="mx-auto inline-flex h-16 w-16 items-center justify-center rounded-2xl border-2 border-[#79BE8C] bg-[#EBF7EE] text-[#165528] shadow-[0_10px_24px_-12px_rgba(22,85,40,0.3)]">
              <CheckCircle2 className="h-8 w-8" strokeWidth={2.2} />
            </div>
          )}

          {isError && (
            <div className="mx-auto inline-flex h-16 w-16 items-center justify-center rounded-2xl border-2 border-[#DA8A91] bg-[#FDEAEB] text-[#8F212B] shadow-[0_10px_24px_-12px_rgba(143,33,43,0.28)]">
              <AlertCircle className="h-8 w-8" strokeWidth={2.2} />
            </div>
          )}

          {/* Heading */}
          <h3 className="mt-4 text-[19px] font-extrabold text-[#232427] sm:text-[21px]">
            {isBusy ? (
              <>
                {status.title || (isAr ? 'يرجى الانتظار' : 'Please wait')}
                <span className="alsadara-loader-dots inline-flex w-6 justify-start ps-1 text-[#BD7F01]">
                  <span>.</span>
                  <span>.</span>
                  <span>.</span>
                </span>
              </>
            ) : isSuccess ? (
              status.title || (isAr ? 'تم رفع الصورة بنجاح' : 'Upload complete')
            ) : (
              status.title || (isAr ? 'تعذّر رفع الصورة' : 'Upload failed')
            )}
          </h3>

          {/* Message */}
          <p className="mt-1.5 text-[13px] font-semibold leading-relaxed text-[#55565C] sm:text-[13.5px]">
            {status.message ||
              (status.phase === 'compressing'
                ? isAr
                  ? 'جاري ضغط الصورة وتقليص حجمها بأعلى جودة...'
                  : 'Compressing and optimizing your image...'
                : status.phase === 'uploading'
                  ? isAr
                    ? 'جاري رفع الصورة إلى السحابة...'
                    : 'Uploading image to cloud storage...'
                  : isSuccess
                    ? isAr
                      ? 'تم ضغط الصورة وحفظها سحابياً بنجاح.'
                      : 'Your image was optimized and uploaded.'
                    : isAr
                      ? 'حدث خطأ أثناء رفع الصورة. يرجى المحاولة مرة أخرى.'
                      : 'An error occurred while uploading the image.')}
          </p>

          {/* Batch Counter */}
          {isBusy && showBatchCount && (
            <p className="mt-2 inline-flex items-center rounded-full border border-[#C89119]/45 bg-[#FBF3DC] px-3 py-0.5 text-[11.5px] font-extrabold text-[#6B4A06] tabular-nums">
              {isAr ? `الصورة ${current} من ${total}` : `Image ${current} of ${total}`}
            </p>
          )}

          {/* Progress Bar (Loading State) */}
          {isBusy && (
            <div className="mt-5">
              <div className="w-full rounded-full border-2 border-[#C89119]/55 bg-white p-[3px] shadow-[inset_0_2px_4px_rgba(35,36,39,0.08)]">
                <div className="relative h-[9px] w-full overflow-hidden rounded-full bg-[#ECE7DC]">
                  <div
                    className="alsadara-loader-bar relative ms-auto h-full overflow-hidden rounded-full transition-[width] duration-300 ease-out"
                    style={{ width: `${progressPct}%` }}
                  >
                    <span className="alsadara-loader-shimmer absolute inset-0" />
                  </div>
                </div>
              </div>
              <span
                dir="ltr"
                className="mt-2.5 block text-[12px] font-extrabold tracking-[0.14em] text-[#8F6309] tabular-nums"
              >
                {progressPct}%
              </span>
            </div>
          )}

          {/* Error Alert Box */}
          {isError && (
            <div
              role="alert"
              className="mt-4 rounded-2xl border border-[#DF9AA0] bg-[#FDF0F1] px-3.5 py-2.5 text-start text-[12px] font-bold leading-relaxed text-[#8F212B]"
            >
              {status.message}
            </div>
          )}

          {/* Dismiss Action */}
          {!isBusy && (
            <button
              type="button"
              onClick={onClose}
              className="mt-5 inline-flex min-h-[46px] w-full cursor-pointer items-center justify-center rounded-full border-2 border-[#8F6309] bg-[linear-gradient(180deg,#E6BF5A_0%,#C89119_55%,#A27008_100%)] px-6 text-[14.5px] font-extrabold text-[#1B1B1D] shadow-[0_8px_20px_-10px_rgba(166,114,10,0.48)] transition-transform duration-150 hover:-translate-y-0.5 active:scale-[0.985]"
            >
              {isSuccess ? (isAr ? 'حسناً' : 'Done') : isAr ? 'إغلاق' : 'Close'}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

export default ImageUploadStatusModal;
