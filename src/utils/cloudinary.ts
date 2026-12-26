/**
 * Dual-layer image compression + Cloudinary unsigned upload helper.
 *
 * Layer 1 (Browser): EXIF-aware decoding, progressive multi-step downscaling,
 * and adaptive WebP compression (with JPEG fallback) so large phone/camera
 * photos shrink by ~85-95% before leaving the device.
 *
 * Layer 2 (Cloudinary CDN): Injects automatic format/quality/size delivery
 * transformations (`f_auto,q_auto:good,c_limit,w_1280`) into the returned URL
 * so every visitor receives the lightest optimal image for their device.
 */

export const CLOUDINARY_CLOUD_NAME =
  (import.meta.env.VITE_CLOUDINARY_CLOUD_NAME as string | undefined)?.trim() ||
  'kqbz1gia';

export const CLOUDINARY_UPLOAD_PRESET =
  (import.meta.env.VITE_CLOUDINARY_UPLOAD_PRESET as string | undefined)?.trim() ||
  'bram_unsigned';

const INITIAL_MAX_DIMENSION = 1600;
const FALLBACK_MAX_DIMENSION = 1280;
const TARGET_MAX_BYTES = 320 * 1024; // ~320 KB sweet spot for crisp hotel photos
const HARD_RESIZE_BYTES = 480 * 1024;
const MAX_UPLOAD_BYTES = 5 * 1024 * 1024; // Matches recommended 5 MB preset cap
const MAX_SOURCE_BYTES = 20 * 1024 * 1024;
const UPLOAD_TIMEOUT_MS = 25000;
const DELIVERY_TRANSFORMS = 'f_auto,q_auto:good,c_limit,w_1280';

export interface CloudinaryUploadOptions {
  onStageChange?: (stage: 'compressing' | 'uploading') => void;
}

export interface CloudinaryUploadResult {
  url: string;
  originalUrl: string;
  publicId: string;
  originalBytes: number;
  compressedBytes: number;
  width: number;
  height: number;
  format: 'webp' | 'jpeg';
}

interface DecodedImageSource {
  source: CanvasImageSource;
  width: number;
  height: number;
  cleanup: () => void;
}

let webpSupportCache: boolean | null = null;

function supportsWebPEncoding(): boolean {
  if (webpSupportCache !== null) return webpSupportCache;
  try {
    const canvas = document.createElement('canvas');
    canvas.width = 2;
    canvas.height = 2;
    webpSupportCache = canvas
      .toDataURL('image/webp', 0.8)
      .startsWith('data:image/webp');
  } catch {
    webpSupportCache = false;
  }
  return webpSupportCache;
}

function readAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('READ_FAILED'));
    reader.onload = () => resolve(String(reader.result || ''));
    reader.readAsDataURL(file);
  });
}

async function decodeImageSource(file: File): Promise<DecodedImageSource> {
  if (typeof window.createImageBitmap === 'function') {
    try {
      const bitmap = await window.createImageBitmap(file, {
        imageOrientation: 'from-image',
      });
      return {
        source: bitmap,
        width: bitmap.width,
        height: bitmap.height,
        cleanup: () => bitmap.close(),
      };
    } catch {
      // Fall through to HTMLImageElement decoder for older browsers or edge formats
    }
  }

  const dataUrl = await readAsDataUrl(file);
  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const el = new Image();
    el.onload = () => resolve(el);
    el.onerror = () => reject(new Error('DECODE_FAILED'));
    el.src = dataUrl;
  });

  return {
    source: img,
    width: img.naturalWidth || img.width,
    height: img.naturalHeight || img.height,
    cleanup: () => {
      img.src = '';
    },
  };
}

/**
 * Progressive multi-step downscale avoids jagged edges/blurriness when
 * shrinking huge 4K/12MP originals down to web-ready dimensions.
 */
function drawScaledCanvas(
  source: CanvasImageSource,
  srcWidth: number,
  srcHeight: number,
  maxDimension: number,
  fillWhiteBackground: boolean
): HTMLCanvasElement {
  const longest = Math.max(srcWidth, srcHeight, 1);
  const scale = Math.min(1, maxDimension / longest);
  const targetWidth = Math.max(1, Math.round(srcWidth * scale));
  const targetHeight = Math.max(1, Math.round(srcHeight * scale));

  let currentCanvas = document.createElement('canvas');
  currentCanvas.width = Math.max(1, Math.round(srcWidth));
  currentCanvas.height = Math.max(1, Math.round(srcHeight));
  const baseCtx = currentCanvas.getContext('2d');
  if (!baseCtx) {
    throw new Error('CANVAS_FAILED');
  }

  baseCtx.imageSmoothingEnabled = true;
  baseCtx.imageSmoothingQuality = 'high';
  if (fillWhiteBackground) {
    baseCtx.fillStyle = '#FFFFFF';
    baseCtx.fillRect(0, 0, currentCanvas.width, currentCanvas.height);
  }
  baseCtx.drawImage(source, 0, 0, currentCanvas.width, currentCanvas.height);

  // Step down in halves while source is more than 2x the target size
  while (
    currentCanvas.width > targetWidth * 2 &&
    currentCanvas.height > targetHeight * 2
  ) {
    const nextW = Math.max(targetWidth, Math.round(currentCanvas.width * 0.5));
    const nextH = Math.max(targetHeight, Math.round(currentCanvas.height * 0.5));
    const step = document.createElement('canvas');
    step.width = nextW;
    step.height = nextH;
    const stepCtx = step.getContext('2d');
    if (!stepCtx) break;
    stepCtx.imageSmoothingEnabled = true;
    stepCtx.imageSmoothingQuality = 'high';
    if (fillWhiteBackground) {
      stepCtx.fillStyle = '#FFFFFF';
      stepCtx.fillRect(0, 0, nextW, nextH);
    }
    stepCtx.drawImage(currentCanvas, 0, 0, nextW, nextH);
    currentCanvas = step;
  }

  if (currentCanvas.width === targetWidth && currentCanvas.height === targetHeight) {
    return currentCanvas;
  }

  const finalCanvas = document.createElement('canvas');
  finalCanvas.width = targetWidth;
  finalCanvas.height = targetHeight;
  const finalCtx = finalCanvas.getContext('2d');
  if (!finalCtx) {
    return currentCanvas;
  }
  finalCtx.imageSmoothingEnabled = true;
  finalCtx.imageSmoothingQuality = 'high';
  if (fillWhiteBackground) {
    finalCtx.fillStyle = '#FFFFFF';
    finalCtx.fillRect(0, 0, targetWidth, targetHeight);
  }
  finalCtx.drawImage(currentCanvas, 0, 0, targetWidth, targetHeight);
  return finalCanvas;
}

function canvasToBlob(
  canvas: HTMLCanvasElement,
  mimeType: string,
  quality: number
): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (blob) {
          resolve(blob);
        } else {
          reject(new Error('ENCODE_FAILED'));
        }
      },
      mimeType,
      quality
    );
  });
}

async function encodeAdaptiveBlob(
  canvas: HTMLCanvasElement,
  mimeType: 'image/webp' | 'image/jpeg',
  qualities: number[]
): Promise<Blob> {
  let best = await canvasToBlob(canvas, mimeType, qualities[0]);
  if (best.size <= TARGET_MAX_BYTES) return best;

  for (let i = 1; i < qualities.length; i += 1) {
    const next = await canvasToBlob(canvas, mimeType, qualities[i]);
    if (next.size < best.size) {
      best = next;
    }
    if (best.size <= TARGET_MAX_BYTES) {
      return best;
    }
  }
  return best;
}

export async function compressImageToBlob(file: File): Promise<{
  blob: Blob;
  width: number;
  height: number;
  format: 'webp' | 'jpeg';
}> {
  const format: 'webp' | 'jpeg' = supportsWebPEncoding() ? 'webp' : 'jpeg';
  const mimeType: 'image/webp' | 'image/jpeg' =
    format === 'webp' ? 'image/webp' : 'image/jpeg';
  const fillWhite = format === 'jpeg';

  const decoded = await decodeImageSource(file);
  try {
    let canvas = drawScaledCanvas(
      decoded.source,
      decoded.width,
      decoded.height,
      INITIAL_MAX_DIMENSION,
      fillWhite
    );
    let blob = await encodeAdaptiveBlob(canvas, mimeType, [0.8, 0.72, 0.64]);

    // Extra pass for ultra-dense/noisy photos so files stay snappy and credit-friendly
    if (blob.size > HARD_RESIZE_BYTES && Math.max(canvas.width, canvas.height) > FALLBACK_MAX_DIMENSION) {
      canvas = drawScaledCanvas(
        decoded.source,
        decoded.width,
        decoded.height,
        FALLBACK_MAX_DIMENSION,
        fillWhite
      );
      const smaller = await encodeAdaptiveBlob(canvas, mimeType, [0.74, 0.66, 0.58]);
      if (smaller.size < blob.size) {
        blob = smaller;
      }
    }

    return {
      blob,
      width: canvas.width,
      height: canvas.height,
      format,
    };
  } finally {
    decoded.cleanup();
  }
}

export function optimizeCloudinaryUrl(
  url: string,
  transforms = DELIVERY_TRANSFORMS
): string {
  if (!url || !url.includes('res.cloudinary.com') || !url.includes('/upload/')) {
    return url;
  }
  // Avoid double-injecting if already transformed
  const [, afterUpload] = url.split('/upload/');
  if (!afterUpload) return url;
  const firstSegment = afterUpload.split('/')[0] ?? '';
  if (
    firstSegment.includes('f_auto') ||
    firstSegment.includes('q_auto') ||
    firstSegment.startsWith('w_') ||
    firstSegment.startsWith('c_')
  ) {
    return url;
  }
  return url.replace('/upload/', `/upload/${transforms}/`);
}

function buildUploadFilename(originalName: string, format: 'webp' | 'jpeg'): string {
  const base = originalName
    .replace(/\.[^/.]+$/, '')
    .replace(/[^a-zA-Z0-9_-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 48);
  const ext = format === 'webp' ? 'webp' : 'jpg';
  return `${base || 'bram-photo'}.${ext}`;
}

const IMAGE_EXT_REGEX = /\.(jpe?g|png|webp|gif|bmp|heic|heif|avif)$/i;

export function isSupportedImageFile(file: File): boolean {
  if (file.type && file.type.startsWith('image/')) return true;
  if (!file.type && IMAGE_EXT_REGEX.test(file.name)) return true;
  return false;
}

export async function uploadImageToCloudinary(
  file: File,
  options?: CloudinaryUploadOptions
): Promise<CloudinaryUploadResult> {
  if (!isSupportedImageFile(file)) {
    throw new Error('INVALID_TYPE');
  }
  if (file.size > MAX_SOURCE_BYTES) {
    throw new Error('FILE_TOO_LARGE');
  }

  options?.onStageChange?.('compressing');
  const { blob, width, height, format } = await compressImageToBlob(file);

  if (blob.size > MAX_UPLOAD_BYTES) {
    throw new Error('COMPRESSED_TOO_LARGE');
  }

  options?.onStageChange?.('uploading');
  const uploadFile = new File([blob], buildUploadFilename(file.name, format), {
    type: format === 'webp' ? 'image/webp' : 'image/jpeg',
  });

  const formData = new FormData();
  formData.append('file', uploadFile);
  formData.append('upload_preset', CLOUDINARY_UPLOAD_PRESET);

  const endpoint = `https://api.cloudinary.com/v1_1/${encodeURIComponent(
    CLOUDINARY_CLOUD_NAME
  )}/image/upload`;

  const controller = new AbortController();
  const timeoutId = window.setTimeout(() => controller.abort(), UPLOAD_TIMEOUT_MS);

  let response: Response;
  try {
    response = await fetch(endpoint, {
      method: 'POST',
      body: formData,
      signal: controller.signal,
    });
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      throw new Error('TIMEOUT');
    }
    throw new Error('NETWORK_ERROR');
  } finally {
    window.clearTimeout(timeoutId);
  }

  const data = (await response.json().catch(() => null)) as {
    secure_url?: string;
    public_id?: string;
    error?: { message?: string };
  } | null;

  if (!response.ok || !data?.secure_url) {
    const serverMsg = data?.error?.message?.trim();
    throw new Error(serverMsg ? `UPLOAD_FAILED:${serverMsg}` : 'UPLOAD_FAILED');
  }

  const originalUrl = data.secure_url;
  const optimizedUrl = optimizeCloudinaryUrl(originalUrl);

  return {
    url: optimizedUrl,
    originalUrl,
    publicId: data.public_id ?? '',
    originalBytes: file.size,
    compressedBytes: blob.size,
    width,
    height,
    format,
  };
}

export function getCloudinaryErrorMessage(err: unknown, isAr: boolean): string {
  const code = err instanceof Error ? err.message : '';
  if (code === 'INVALID_TYPE') {
    return isAr
      ? 'يرجى اختيار ملف صورة صالح (JPG, PNG, WebP).'
      : 'Please select a valid image file (JPG, PNG, WebP).';
  }
  if (code === 'FILE_TOO_LARGE') {
    return isAr
      ? 'حجم الصورة الأصلية يتجاوز 20 ميجابايت.'
      : 'Original image exceeds the 20MB limit.';
  }
  if (code === 'COMPRESSED_TOO_LARGE') {
    return isAr
      ? 'حجم الصورة بعد الضغط لا يزال يتجاوز 5 ميجابايت.'
      : 'Compressed image still exceeds the 5MB upload limit.';
  }
  if (code === 'TIMEOUT') {
    return isAr
      ? 'انتهت مهلة الاتصال بخدمة Cloudinary (25 ثانية). قد يكون الإنترنت بطيئاً أو الخدمة محجوبة في منطقتك — يمكنك تجربة VPN أو الانتقال لبديل مجاني يعمل مباشرة بدون حظر.'
      : 'Connection to Cloudinary timed out (25s). Your network may be slow or blocking Cloudinary.';
  }
  if (code === 'NETWORK_ERROR') {
    return isAr
      ? 'تعذر الوصول إلى خادم Cloudinary (خطأ شبكة أو حجب جغرافي). إذا كنت تتصفح من اليمن، قد تكون الخدمة محجوبة من الشبكة أو المزوّد.'
      : 'Could not reach Cloudinary (network error or regional block).';
  }
  if (code.startsWith('UPLOAD_FAILED:')) {
    const detail = code.slice('UPLOAD_FAILED:'.length);
    return isAr
      ? `فشل رفع الصورة إلى Cloudinary (${detail}).`
      : `Cloudinary upload failed (${detail}).`;
  }
  if (code === 'DECODE_FAILED' || code === 'READ_FAILED') {
    return isAr
      ? 'تعذرت قراءة الصورة المختارة، جرّب صورة أخرى.'
      : 'Could not read the selected image.';
  }
  return isAr
    ? 'تعذر ضغط الصورة أو رفعها إلى Cloudinary، حاول مجدداً.'
    : 'Failed to optimize or upload the image to Cloudinary.';
}
