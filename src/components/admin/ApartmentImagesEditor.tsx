import { useRef, useState, type ChangeEvent, type DragEvent } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  Image as ImageIcon,
  Loader2,
  RefreshCw,
  Star,
  Trash2,
  Upload,
  X,
  ZoomIn,
} from 'lucide-react';
import type { AdminLang } from '../../data/adminMockData';
import type { ApartmentPhoto } from '../../data/apartmentsContent';
import { isLocalDataImageUrl } from '../../context/ApartmentsContext';
import {
  getCloudinaryErrorMessage,
  isSupportedImageFile,
  uploadImageToCloudinary,
} from '../../utils/cloudinary';
import {
  ImageUploadStatusModal,
  type ImageUploadStatusState,
} from './ImageUploadStatusModal';

interface ApartmentImagesEditorProps {
  coverImage: string;
  gallery: ApartmentPhoto[];
  apartmentName: string;
  lang: AdminLang;
  onChange: (nextCover: string, nextGallery: ApartmentPhoto[]) => void;
}

const MAX_PHOTOS_PER_APT = 16;

export function ApartmentImagesEditor({
  coverImage,
  gallery,
  apartmentName,
  lang,
  onChange,
}: ApartmentImagesEditorProps) {
  const isAr = lang === 'ar';
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const replaceInputRef = useRef<HTMLInputElement | null>(null);
  const replaceIndexRef = useRef<number | null>(null);

  const [isDragging, setIsDragging] = useState(false);
  const [processing, setProcessing] = useState(false);
  const [zoomSrc, setZoomSrc] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [brokenIndices, setBrokenIndices] = useState<Record<number, boolean>>({});
  const [uploadStatus, setUploadStatus] = useState<ImageUploadStatusState>({ phase: 'idle' });

  // Ensure cover is always represented cleanly in the list
  const effectiveGallery: ApartmentPhoto[] =
    gallery.length > 0
      ? gallery
      : coverImage
        ? [{ src: coverImage, alt: apartmentName }]
        : [];

  const coverIndex = Math.max(
    0,
    effectiveGallery.findIndex((p) => p.src === coverImage)
  );

  const localDataCount = (() => {
    const seen = new Set<string>();
    if (isLocalDataImageUrl(coverImage)) seen.add(coverImage.trim());
    for (const p of effectiveGallery) {
      if (isLocalDataImageUrl(p.src)) seen.add(p.src.trim());
    }
    return seen.size;
  })();

  function showErr(msg: string) {
    setErrorMsg(msg);
    window.setTimeout(() => {
      setErrorMsg((prev) => (prev === msg ? null : prev));
    }, 4500);
  }

  async function handleFiles(files: FileList | File[]) {
    const imageFiles = Array.from(files).filter(isSupportedImageFile);
    if (imageFiles.length === 0) {
      const msg = isAr
        ? 'يرجى اختيار ملفات صور صالحة (JPG, PNG, WebP).'
        : 'Please select valid image files (JPG, PNG, WebP).';
      showErr(msg);
      setUploadStatus({
        phase: 'error',
        title: isAr ? 'صيغة غير صالحة' : 'Invalid file',
        message: msg,
      });
      return;
    }

    const remainingSlots = MAX_PHOTOS_PER_APT - effectiveGallery.length;
    if (remainingSlots <= 0) {
      const msg = isAr
        ? `وصلت للحد الأقصى (${MAX_PHOTOS_PER_APT} صورة). احذف صورة لإضافة أخرى.`
        : `Max ${MAX_PHOTOS_PER_APT} photos reached.`;
      showErr(msg);
      setUploadStatus({
        phase: 'error',
        title: isAr ? 'الحد الأقصى للصور' : 'Photo limit reached',
        message: msg,
      });
      return;
    }

    setProcessing(true);
    setErrorMsg(null);
    const batch = imageFiles.slice(0, remainingSlots);
    setUploadStatus({
      phase: 'compressing',
      current: 1,
      total: batch.length,
    });
    try {
      const uploaded: ApartmentPhoto[] = [];
      let totalOriginal = 0;
      let totalCompressed = 0;
      let lastError: unknown = null;
      for (let idx = 0; idx < batch.length; idx += 1) {
        const file = batch[idx];
        if (file.size > 20 * 1024 * 1024) {
          lastError = new Error('FILE_TOO_LARGE');
          continue;
        }
        try {
          const result = await uploadImageToCloudinary(file, {
            onStageChange: (stage) => {
              setUploadStatus({
                phase: stage,
                current: idx + 1,
                total: batch.length,
              });
            },
          });
          totalOriginal += result.originalBytes;
          totalCompressed += result.compressedBytes;
          uploaded.push({
            src: result.url,
            alt: apartmentName || (isAr ? 'صورة الشقة' : 'Apartment photo'),
          });
        } catch (err) {
          lastError = err;
        }
      }
      if (uploaded.length > 0) {
        const nextGallery = [...effectiveGallery, ...uploaded];
        const nextCover = coverImage || uploaded[0].src;
        onChange(nextCover, nextGallery);
      }
      if (uploaded.length > 0 && !lastError) {
        setUploadStatus({
          phase: 'success',
          title:
            uploaded.length === 1
              ? isAr
                ? 'تم رفع الصورة بنجاح'
                : 'Image uploaded successfully'
              : isAr
                ? `تم رفع ${uploaded.length} صور بنجاح`
                : `${uploaded.length} images uploaded`,
          message: isAr
            ? 'تم ضغط الصور ورفعها سحابياً بنجاح. لا تنسَ الضغط على حفظ التغييرات.'
            : 'Photos optimized and uploaded. Remember to save changes.',
          originalBytes: totalOriginal,
          compressedBytes: totalCompressed,
        });
      } else if (lastError) {
        const msg = getCloudinaryErrorMessage(lastError, isAr);
        showErr(msg);
        setUploadStatus({
          phase: 'error',
          title:
            uploaded.length > 0
              ? isAr
                ? `تم رفع ${uploaded.length} وفشلت صورة أخرى`
                : `Uploaded ${uploaded.length}, some failed`
              : isAr
                ? 'فشل رفع الصورة'
                : 'Image upload failed',
          message: msg,
        });
      } else {
        setUploadStatus({ phase: 'idle' });
      }
    } catch (err) {
      const msg = getCloudinaryErrorMessage(err, isAr);
      showErr(msg);
      setUploadStatus({
        phase: 'error',
        title: isAr ? 'فشل رفع الصورة' : 'Image upload failed',
        message: msg,
      });
    } finally {
      setProcessing(false);
    }
  }

  async function handleReplaceFile(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0] ?? null;
    const targetIdx = replaceIndexRef.current;
    e.target.value = '';
    replaceIndexRef.current = null;
    if (!file || targetIdx === null) return;
    if (!isSupportedImageFile(file)) {
      const msg = isAr ? 'الملف المختار ليس صورة صالحة.' : 'Selected file is not an image.';
      showErr(msg);
      setUploadStatus({
        phase: 'error',
        title: isAr ? 'صيغة غير صالحة' : 'Invalid file',
        message: msg,
      });
      return;
    }
    setProcessing(true);
    setUploadStatus({ phase: 'compressing', current: 1, total: 1 });
    try {
      const result = await uploadImageToCloudinary(file, {
        onStageChange: (stage) => {
          setUploadStatus({ phase: stage, current: 1, total: 1 });
        },
      });
      const oldSrc = effectiveGallery[targetIdx]?.src;
      const nextGallery = effectiveGallery.map((item, idx) =>
        idx === targetIdx ? { ...item, src: result.url } : item
      );
      const nextCover = oldSrc === coverImage ? result.url : coverImage;
      setBrokenIndices((prev) => {
        const copy = { ...prev };
        delete copy[targetIdx];
        return copy;
      });
      onChange(nextCover, nextGallery);
      setUploadStatus({
        phase: 'success',
        title: isAr ? 'تم استبدال الصورة بنجاح' : 'Image replaced successfully',
        message: isAr
          ? 'تم ضغط الصورة الجديدة ورفعها سحابياً. لا تنسَ الضغط على حفظ التغييرات.'
          : 'New photo uploaded to cloud. Remember to save changes.',
        originalBytes: result.originalBytes,
        compressedBytes: result.compressedBytes,
      });
    } catch (err) {
      const msg = getCloudinaryErrorMessage(err, isAr);
      showErr(msg);
      setUploadStatus({
        phase: 'error',
        title: isAr ? 'فشل استبدال الصورة' : 'Replace failed',
        message: msg,
      });
    } finally {
      setProcessing(false);
    }
  }

  function handleDrop(e: DragEvent<HTMLDivElement>) {
    e.preventDefault();
    setIsDragging(false);
    if (e.dataTransfer.files?.length) {
      void handleFiles(e.dataTransfer.files);
    }
  }

  function handleSetCover(idx: number) {
    const target = effectiveGallery[idx];
    if (!target) return;
    // Also move cover to slot 0 so site sliders open on the main cover photo!
    const nextGallery = [
      target,
      ...effectiveGallery.filter((_, i) => i !== idx),
    ];
    onChange(target.src, nextGallery);
  }

  function handleMove(idx: number, delta: -1 | 1) {
    const nextIdx = idx + delta;
    if (nextIdx < 0 || nextIdx >= effectiveGallery.length) return;
    const nextGallery = [...effectiveGallery];
    const [moved] = nextGallery.splice(idx, 1);
    nextGallery.splice(nextIdx, 0, moved);
    onChange(coverImage, nextGallery);
  }

  function handleAltChange(idx: number, alt: string) {
    const nextGallery = effectiveGallery.map((item, i) =>
      i === idx ? { ...item, alt } : item
    );
    onChange(coverImage, nextGallery);
  }

  function handleDelete(idx: number) {
    if (effectiveGallery.length <= 1) {
      showErr(
        isAr
          ? 'يجب الاحتفاظ بصورة واحدة على الأقل للشقة. يمكنك استبدالها أو إضافة أخرى أولاً.'
          : 'At least one photo must remain. Replace it or add another first.'
      );
      return;
    }
    const target = effectiveGallery[idx];
    const nextGallery = effectiveGallery.filter((_, i) => i !== idx);
    const nextCover = target?.src === coverImage ? nextGallery[0].src : coverImage;
    setBrokenIndices({});
    onChange(nextCover, nextGallery);
  }

  const PrevMoveIcon = isAr ? ArrowRight : ArrowLeft;
  const NextMoveIcon = isAr ? ArrowLeft : ArrowRight;

  return (
    <div className="space-y-4">
      {/* Hidden File Inputs */}
      <input
        ref={fileInputRef}
        type="file"
        accept="image/*"
        multiple
        tabIndex={-1}
        className="sr-only"
        onClick={(e) => e.stopPropagation()}
        onChange={(e) => {
          const picked = e.target.files ? Array.from(e.target.files) : [];
          e.target.value = '';
          if (picked.length > 0) void handleFiles(picked);
        }}
      />
      <input
        ref={replaceInputRef}
        type="file"
        accept="image/*"
        tabIndex={-1}
        className="sr-only"
        onClick={(e) => e.stopPropagation()}
        onChange={handleReplaceFile}
      />

      {/* Error Notice */}
      {errorMsg && (
        <div className="flex items-start gap-2 rounded-2xl border-2 border-[#DA8A91] bg-[#FDEAEB] px-3.5 py-2.5 text-[12px] font-bold text-[#8F212B]">
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
          <span>{errorMsg}</span>
        </div>
      )}

      {/* Un-uploaded Local Data Image Warning */}
      {localDataCount > 0 && (
        <div
          role="alert"
          className="flex items-start gap-2.5 rounded-2xl border-2 border-[#DA8A91] bg-[#FDEAEB] px-3.5 py-3 text-[12px] leading-relaxed text-[#8F212B]"
        >
          <AlertTriangle className="mt-0.5 h-4.5 w-4.5 shrink-0 text-[#B93A46]" strokeWidth={2.3} />
          <div className="space-y-0.5">
            <p className="font-extrabold">
              {isAr
                ? `تنبيه: توجد ${localDataCount} صورة محلية غير مرفوعة للسحابة`
                : `Warning: ${localDataCount} local image(s) not uploaded to cloud`}
            </p>
            <p className="font-semibold text-[#6F1922]">
              {isAr
                ? 'لا يمكن حفظ صور data:image/ المحلية في قاعدة البيانات السحابية. اضغط «استبدال» على كل صورة مميزة أدناه لرفعها سحابياً (أو احذفها) قبل الحفظ.'
                : 'Local data:image/ photos cannot be saved to the cloud. Click "Replace" on each marked photo below to upload it (or delete it) before saving.'}
            </p>
          </div>
        </div>
      )}

      {/* Drag & Drop Upload Zone + Quick Sources */}
      <div
        onDragOver={(e) => {
          e.preventDefault();
          setIsDragging(true);
        }}
        onDragLeave={() => setIsDragging(false)}
        onDrop={handleDrop}
        className={`rounded-2xl border-2 border-dashed p-4 text-center transition-colors ${
          isDragging
            ? 'border-[#8F6309] bg-[#FBF3DC]'
            : 'border-[#C6C0B4] bg-white hover:border-[#C89119]'
        }`}
      >
        {processing ? (
          <div className="flex flex-col items-center justify-center gap-2 py-3 text-[#6B4A06]">
            <Loader2 className="h-7 w-7 animate-spin" />
            <p className="text-[12.5px] font-bold">
              {isAr ? 'جاري ضغط الصورة ورفعها سحابياً...' : 'Optimizing & uploading to cloud...'}
            </p>
          </div>
        ) : (
          <>
            <span className="mx-auto inline-flex h-11 w-11 items-center justify-center rounded-2xl border-2 border-[#C89119] bg-[#FBF3DC] text-[#6B4A06]">
              <Upload className="h-5 w-5" strokeWidth={2.2} />
            </span>
            <p className="mt-2 text-[13px] font-extrabold text-[#232427]">
              {isAr
                ? 'اسحب وأفلت الصور هنا أو ارفعها من جهازك'
                : 'Drag & drop photos here or upload from your device'}
            </p>
            <p className="mt-0.5 text-[11px] font-medium text-[#6E6F76]">
              {isAr
                ? `يمكنك رفع عدة صور دفعة واحدة (يُضغط حجمها تلقائياً · ${effectiveGallery.length}/${MAX_PHOTOS_PER_APT})`
                : `Multi-upload supported with auto-compression (${effectiveGallery.length}/${MAX_PHOTOS_PER_APT})`}
            </p>

            <div className="mt-3 flex items-center justify-center">
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="inline-flex min-h-[38px] cursor-pointer items-center gap-1.5 rounded-full border-2 border-[#8F6309] bg-[linear-gradient(180deg,#E6BF5A_0%,#C89119_55%,#A27008_100%)] px-5 text-[12.5px] font-bold text-[#1B1B1D] transition-transform hover:-translate-y-0.5"
              >
                <Upload className="h-3.5 w-3.5" strokeWidth={2.4} />
                <span>{isAr ? 'رفع من الجهاز' : 'Upload Files'}</span>
              </button>
            </div>
          </>
        )}
      </div>

      {/* Gallery Grid — Full Controls on Every Photo */}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        {effectiveGallery.map((photo, idx) => {
          const isCover = idx === coverIndex || photo.src === coverImage;
          const isBroken = Boolean(brokenIndices[idx]);
          const isLocalData = isLocalDataImageUrl(photo.src);
          return (
            <div
              key={`${idx}-${photo.src.slice(0, 32)}`}
              className={`overflow-hidden rounded-2xl border-2 bg-white transition-all ${
                isLocalData
                  ? 'border-[#B93A46] ring-1 ring-[#DA8A91]'
                  : isCover
                    ? 'border-[#C89119] shadow-[0_10px_24px_-16px_rgba(143,99,9,0.5)]'
                    : 'border-[#DDD7CB]'
              }`}
            >
              {/* Photo Frame */}
              <div className="relative h-36 w-full overflow-hidden bg-[#ECE7DC]">
                {isBroken ? (
                  <div className="flex h-full w-full flex-col items-center justify-center gap-1 bg-[#FDEAEB] p-3 text-center text-[#8F212B]">
                    <ImageIcon className="h-6 w-6" />
                    <p className="text-[11px] font-bold">
                      {isAr ? 'تعذر تحميل رابط الصورة' : 'Image failed to load'}
                    </p>
                  </div>
                ) : (
                  <img
                    src={photo.src}
                    alt={photo.alt || apartmentName}
                    onError={() =>
                      setBrokenIndices((prev) => ({ ...prev, [idx]: true }))
                    }
                    className="h-full w-full object-cover"
                  />
                )}

                <div className="absolute inset-0 bg-gradient-to-t from-[#232427]/45 via-transparent to-transparent" />

                {/* Cover / Order / Local Warning Badges */}
                <div className="absolute inset-x-2 top-2 flex items-center justify-between gap-1">
                  <div className="flex flex-wrap items-center gap-1">
                    {isCover ? (
                      <span className="inline-flex items-center gap-1 rounded-full border border-[#8F6309] bg-[linear-gradient(180deg,#E6BF5A_0%,#C89119_100%)] px-2.5 py-0.5 text-[10.5px] font-extrabold text-[#1B1B1D] shadow-sm">
                        <Star className="h-3 w-3 fill-current" />
                        <span>{isAr ? 'الصورة الرئيسية' : 'Main Cover'}</span>
                      </span>
                    ) : (
                      <span className="rounded-full border border-white/70 bg-white/90 px-2 py-0.5 text-[10.5px] font-extrabold text-[#232427] tabular-nums">
                        #{idx + 1}
                      </span>
                    )}
                    {isLocalData && (
                      <span className="inline-flex items-center gap-1 rounded-full border border-[#B93A46] bg-[#FDEAEB] px-2 py-0.5 text-[10px] font-extrabold text-[#8F212B] shadow-sm">
                        <AlertTriangle className="h-2.5 w-2.5" />
                        <span>{isAr ? 'محلية · غير مرفوعة' : 'Local · not uploaded'}</span>
                      </span>
                    )}
                  </div>

                  {!isBroken && (
                    <button
                      type="button"
                      onClick={() => setZoomSrc(photo.src)}
                      aria-label={isAr ? 'معاينة بالحجم الكامل' : 'Full preview'}
                      className="inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-full border border-white/80 bg-white/90 text-[#232427] hover:border-[#8F6309] hover:text-[#8F6309]"
                    >
                      <ZoomIn className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
              </div>

              {/* Alt Text + Actions */}
              <div className="space-y-2 p-2.5">
                <input
                  type="text"
                  value={photo.alt}
                  onChange={(e) => handleAltChange(idx, e.target.value)}
                  placeholder={isAr ? 'وصف الصورة (اختياري)...' : 'Photo alt text (optional)...'}
                  className="h-[34px] w-full rounded-lg border border-[#DDD7CB] bg-[#FAF9F6] px-2.5 text-[11.5px] font-semibold text-[#232427] placeholder:text-[#8A8B92] focus:border-[#8F6309] focus:bg-white focus:outline-none"
                />

                <div className="flex flex-wrap items-center justify-between gap-1.5">
                  {/* Reorder + Set Cover */}
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      disabled={idx === 0}
                      onClick={() => handleMove(idx, -1)}
                      aria-label={isAr ? 'تحريك قبل' : 'Move earlier'}
                      className="inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-lg border border-[#C6C0B4] bg-white text-[#2B2C30] hover:border-[#8F6309] disabled:cursor-not-allowed disabled:opacity-35"
                    >
                      <PrevMoveIcon className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      disabled={idx === effectiveGallery.length - 1}
                      onClick={() => handleMove(idx, 1)}
                      aria-label={isAr ? 'تحريك بعد' : 'Move later'}
                      className="inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-lg border border-[#C6C0B4] bg-white text-[#2B2C30] hover:border-[#8F6309] disabled:cursor-not-allowed disabled:opacity-35"
                    >
                      <NextMoveIcon className="h-3.5 w-3.5" />
                    </button>

                    {!isCover && (
                      <button
                        type="button"
                        onClick={() => handleSetCover(idx)}
                        className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-lg border border-[#C89119] bg-[#FBF3DC] px-2 text-[10.5px] font-extrabold text-[#6B4A06] hover:bg-[#F5E4B2]"
                      >
                        <Star className="h-3 w-3" />
                        <span>{isAr ? 'تعيين كرئيسية' : 'Set Cover'}</span>
                      </button>
                    )}
                  </div>

                  {/* Replace + Delete */}
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => {
                        replaceIndexRef.current = idx;
                        replaceInputRef.current?.click();
                      }}
                      className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-lg border border-[#7BA3C9] bg-[#EEF5FB] px-2 text-[10.5px] font-extrabold text-[#1E4B73] hover:bg-[#DFECF7]"
                    >
                      <RefreshCw className="h-3 w-3" />
                      <span>{isAr ? 'استبدال' : 'Replace'}</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => handleDelete(idx)}
                      aria-label={isAr ? 'حذف الصورة' : 'Delete photo'}
                      className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-lg border border-[#DA8A91] bg-[#FDEAEB] px-2 text-[10.5px] font-extrabold text-[#8F212B] hover:bg-[#F9D8DB]"
                    >
                      <Trash2 className="h-3 w-3" />
                      <span>{isAr ? 'حذف' : 'Del'}</span>
                    </button>
                  </div>
                </div>
              </div>
            </div>
          );
        })}
      </div>

      {/* Full-Screen Zoom Lightbox */}
      {zoomSrc && (
        <div
          className="fixed inset-0 z-[260] flex items-center justify-center bg-[#232427]/85 p-4 backdrop-blur-sm"
          onClick={() => setZoomSrc(null)}
        >
          <button
            type="button"
            onClick={() => setZoomSrc(null)}
            aria-label={isAr ? 'إغلاق المعاينة' : 'Close preview'}
            className="absolute top-4 end-4 inline-flex h-10 w-10 cursor-pointer items-center justify-center rounded-full border-2 border-white/80 bg-white/95 text-[#232427] shadow-md hover:border-[#8F6309]"
          >
            <X className="h-5 w-5" />
          </button>
          <img
            src={zoomSrc}
            alt={apartmentName}
            className="max-h-[88dvh] max-w-[94vw] rounded-2xl border-2 border-white/30 object-contain shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          />
        </div>
      )}

      {/* Bram-themed Upload Progress / Result Modal */}
      <ImageUploadStatusModal
        status={uploadStatus}
        lang={lang}
        onClose={() => setUploadStatus({ phase: 'idle' })}
      />
    </div>
  );
}
