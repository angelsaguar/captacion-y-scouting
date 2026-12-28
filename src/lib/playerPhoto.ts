import { isSupabaseConfigured, supabase } from '@/lib/supabase';

export const PLAYER_PHOTO_MAX_WIDTH = 350;
export const PLAYER_PHOTO_MAX_HEIGHT = 350;
export const PLAYER_PHOTO_OUTPUT_SIZE = 350;
export const PLAYER_PHOTO_JPEG_QUALITY = 0.82;
export const PLAYER_PHOTO_MIN_ZOOM = 1;
export const PLAYER_PHOTO_MAX_ZOOM = 3;

export interface ImageDimensions {
  width: number;
  height: number;
}

export interface PhotoCropTransform {
  zoom: number;
  /** Normalized horizontal offset in square viewport side units (0 = centered) */
  panX: number;
  /** Normalized vertical offset in square viewport side units (0 = centered) */
  panY: number;
}

export interface CropDrawRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export function createDefaultPhotoCropTransform(): PhotoCropTransform {
  return { zoom: 1, panX: 0, panY: 0 };
}

/**
 * Computes normalized cover ratios for a 1:1 square viewport without distortion.
 * The shorter image side matches 1.0 of the square side; the longer side is >= 1.0.
 */
export function computeCoverRatios(
  naturalWidth: number,
  naturalHeight: number
): { ratioW: number; ratioH: number } {
  if (naturalWidth <= 0 || naturalHeight <= 0) {
    return { ratioW: 1, ratioH: 1 };
  }
  if (naturalWidth >= naturalHeight) {
    return {
      ratioW: naturalWidth / naturalHeight,
      ratioH: 1,
    };
  }
  return {
    ratioW: 1,
    ratioH: naturalHeight / naturalWidth,
  };
}

/**
 * Returns max allowed normalized pan offsets so the square frame never reveals empty borders.
 */
export function getMaxPhotoPanOffsets(
  zoom: number,
  naturalSize: ImageDimensions
): { maxPanX: number; maxPanY: number } {
  const safeZoom = Math.min(PLAYER_PHOTO_MAX_ZOOM, Math.max(PLAYER_PHOTO_MIN_ZOOM, zoom || 1));
  const { ratioW, ratioH } = computeCoverRatios(naturalSize.width, naturalSize.height);
  return {
    maxPanX: Math.max(0, (ratioW * safeZoom - 1) / 2),
    maxPanY: Math.max(0, (ratioH * safeZoom - 1) / 2),
  };
}

/**
 * Clamps zoom and normalized pan offsets to keep the image covering the entire square frame.
 */
export function clampPhotoCropTransform(
  transform: PhotoCropTransform,
  naturalSize: ImageDimensions
): PhotoCropTransform {
  const zoom = Math.min(
    PLAYER_PHOTO_MAX_ZOOM,
    Math.max(PLAYER_PHOTO_MIN_ZOOM, Number.isFinite(transform.zoom) ? transform.zoom : 1)
  );
  const { maxPanX, maxPanY } = getMaxPhotoPanOffsets(zoom, naturalSize);
  const rawX = Number.isFinite(transform.panX) ? transform.panX : 0;
  const rawY = Number.isFinite(transform.panY) ? transform.panY : 0;

  return {
    zoom,
    panX: Math.min(maxPanX, Math.max(-maxPanX, rawX)),
    panY: Math.min(maxPanY, Math.max(-maxPanY, rawY)),
  };
}

export const PHOTO_PAN_AXIS_EPSILON = 0.0001;

/**
 * Maps a normalized pan offset within [-maxPan, maxPan] to an integer slider percentage [-100, 100].
 * Returns 0 when panning along the axis is locked (maxPan <= epsilon) to avoid empty margins.
 */
export function panOffsetToSliderPercent(pan: number, maxPan: number): number {
  if (!Number.isFinite(maxPan) || maxPan <= PHOTO_PAN_AXIS_EPSILON) {
    return 0;
  }
  const safePan = Number.isFinite(pan) ? pan : 0;
  const pct = Math.round((safePan / maxPan) * 100);
  return Math.min(100, Math.max(-100, pct));
}

/**
 * Converts an integer slider percentage [-100, 100] back to a clamped pan offset in [-maxPan, maxPan].
 */
export function sliderPercentToPanOffset(percent: number, maxPan: number): number {
  if (!Number.isFinite(maxPan) || maxPan <= PHOTO_PAN_AXIS_EPSILON) {
    return 0;
  }
  const safePercent = Number.isFinite(percent)
    ? Math.min(100, Math.max(-100, percent))
    : 0;
  const offset = (safePercent / 100) * maxPan;
  return Math.min(maxPan, Math.max(-maxPan, offset));
}

/**
 * Computes exact draw coordinates inside any square container of size `targetSize` (px).
 * Used identically by both the interactive preview and the 350x350 JPEG export canvas.
 */
export function computeSquareCropDrawRect(
  transform: PhotoCropTransform,
  naturalSize: ImageDimensions,
  targetSize: number
): CropDrawRect {
  const safeTarget = targetSize > 0 ? targetSize : PLAYER_PHOTO_OUTPUT_SIZE;
  const clamped = clampPhotoCropTransform(transform, naturalSize);
  const { ratioW, ratioH } = computeCoverRatios(naturalSize.width, naturalSize.height);

  const scaledRatioW = ratioW * clamped.zoom;
  const scaledRatioH = ratioH * clamped.zoom;

  const width = scaledRatioW * safeTarget;
  const height = scaledRatioH * safeTarget;
  const x = ((1 - scaledRatioW) / 2 + clamped.panX) * safeTarget;
  const y = ((1 - scaledRatioH) / 2 + clamped.panY) * safeTarget;

  return { x, y, width, height };
}

export function dataUrlToJpegFile(dataUrl: string, originalFileName = 'player-photo.jpg'): File {
  const baseName = originalFileName.replace(/\.[^/.]+$/, '') || 'player-photo';
  const targetName = `${baseName}.jpg`;
  const parts = dataUrl.split(',');
  const byteString = atob(parts[1] || '');
  const bytes = new Uint8Array(byteString.length);
  for (let i = 0; i < byteString.length; i++) {
    bytes[i] = byteString.charCodeAt(i);
  }
  const blob = new Blob([bytes], { type: 'image/jpeg' });
  return new File([blob], targetName, { type: 'image/jpeg' });
}

/**
 * Renders the user-framed square crop onto a 350x350 JPEG canvas (quality 0.82)
 * and returns both the optimized Data URL and a JPEG File for upload/fallback.
 */
export async function renderCroppedPlayerPhoto(
  img: HTMLImageElement,
  transform: PhotoCropTransform,
  originalFileName = 'player-photo.jpg',
  outputSize: number = PLAYER_PHOTO_OUTPUT_SIZE
): Promise<{ dataUrl: string; file: File }> {
  const naturalWidth = img.naturalWidth || img.width || outputSize;
  const naturalHeight = img.naturalHeight || img.height || outputSize;

  const canvas = document.createElement('canvas');
  canvas.width = outputSize;
  canvas.height = outputSize;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('No se pudo inicializar el lienzo de encuadre');
  }

  const rect = computeSquareCropDrawRect(
    transform,
    { width: naturalWidth, height: naturalHeight },
    outputSize
  );

  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.fillStyle = '#020617';
  ctx.fillRect(0, 0, outputSize, outputSize);
  ctx.drawImage(img, rect.x, rect.y, rect.width, rect.height);

  const dataUrl = canvas.toDataURL('image/jpeg', PLAYER_PHOTO_JPEG_QUALITY);

  const file = await new Promise<File>((resolve) => {
    const baseName = originalFileName.replace(/\.[^/.]+$/, '') || 'player-photo';
    const targetName = `${baseName}.jpg`;
    if (typeof canvas.toBlob === 'function') {
      canvas.toBlob(
        (blob) => {
          if (blob) {
            resolve(new File([blob], targetName, { type: 'image/jpeg' }));
          } else {
            resolve(dataUrlToJpegFile(dataUrl, originalFileName));
          }
        },
        'image/jpeg',
        PLAYER_PHOTO_JPEG_QUALITY
      );
    } else {
      resolve(dataUrlToJpegFile(dataUrl, originalFileName));
    }
  });

  return { dataUrl, file };
}

export function resizeDimensionsProportionally(
  width: number,
  height: number,
  maxWidth: number = PLAYER_PHOTO_MAX_WIDTH,
  maxHeight: number = PLAYER_PHOTO_MAX_HEIGHT
): { width: number; height: number } {
  if (width <= 0 || height <= 0) {
    return { width: maxWidth, height: maxHeight };
  }
  let targetWidth = width;
  let targetHeight = height;

  if (targetWidth > targetHeight) {
    if (targetWidth > maxWidth) {
      targetHeight *= maxWidth / targetWidth;
      targetWidth = maxWidth;
    }
  } else if (targetHeight > maxHeight) {
    targetWidth *= maxHeight / targetHeight;
    targetHeight = maxHeight;
  }

  return {
    width: Math.max(1, Math.round(targetWidth)),
    height: Math.max(1, Math.round(targetHeight)),
  };
}

/**
 * Optimizes an image file from gallery/computer using the same canvas pipeline
 * (max 350x350 JPEG 0.82) used by PlayerForm.
 */
export function optimizePlayerPhotoFile(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('No se pudo leer el archivo de imagen'));
    reader.onload = (event) => {
      const src = event.target?.result;
      if (typeof src !== 'string' || !src) {
        reject(new Error('Contenido de imagen inválido'));
        return;
      }

      const img = new Image();
      img.onerror = () => reject(new Error('No se pudo procesar la imagen seleccionada'));
      img.onload = () => {
        try {
          const { width, height } = resizeDimensionsProportionally(img.width, img.height);
          const canvas = document.createElement('canvas');
          canvas.width = width;
          canvas.height = height;
          const ctx = canvas.getContext('2d');
          if (!ctx) {
            resolve(src);
            return;
          }
          ctx.drawImage(img, 0, 0, width, height);
          const dataUrl = canvas.toDataURL('image/jpeg', PLAYER_PHOTO_JPEG_QUALITY);
          resolve(dataUrl);
        } catch (err) {
          reject(err);
        }
      };
      img.src = src;
    };
    reader.readAsDataURL(file);
  });
}

export interface ResolvePlayerPhotoParams {
  photo: File | null;
  fotoUrl?: string | null;
  storageClient?: any;
  supabaseConfigured?: boolean;
  optimizeFileFn?: (file: File) => Promise<string>;
}

export interface ResolvePlayerPhotoResult {
  fotoUrl: string | null;
  source: 'storage' | 'base64' | 'url' | 'empty';
}

/**
 * Resolves the final foto_url when saving a player:
 * - If a gallery File is selected and Supabase Storage is configured, attempts upload to 'avatars' bucket.
 * - On storage upload error or local-only mode, persists the optimized Base64 data URL fallback.
 * - If no File is selected, preserves the existing/pasted fotoUrl (or null if cleared).
 */
export async function resolvePlayerPhotoUrlForSave({
  photo,
  fotoUrl,
  storageClient = supabase?.storage,
  supabaseConfigured = isSupabaseConfigured,
  optimizeFileFn = optimizePlayerPhotoFile,
}: ResolvePlayerPhotoParams): Promise<ResolvePlayerPhotoResult> {
  const trimmedUrl = typeof fotoUrl === 'string' ? fotoUrl.trim() : '';

  if (photo) {
    let fallbackDataUrl = trimmedUrl.startsWith('data:') ? trimmedUrl : '';
    if (!fallbackDataUrl) {
      try {
        fallbackDataUrl = await optimizeFileFn(photo);
      } catch {
        fallbackDataUrl = trimmedUrl;
      }
    }

    if (supabaseConfigured && storageClient?.from) {
      const fileExt = photo.name?.split('.').pop() || 'jpg';
      const fileName = `${Math.random()}.${fileExt}`;
      const filePath = `player-photos/${fileName}`;

      try {
        const { error: uploadError } = await storageClient
          .from('avatars')
          .upload(filePath, photo, {
            cacheControl: '3600',
            upsert: false,
          });

        if (!uploadError) {
          const publicUrlResp = storageClient.from('avatars').getPublicUrl(filePath);
          const publicUrl = publicUrlResp?.data?.publicUrl;
          if (typeof publicUrl === 'string' && /^https?:\/\//i.test(publicUrl)) {
            return { fotoUrl: publicUrl, source: 'storage' };
          }
        }
      } catch {
        // Fallback to optimized local Base64 below
      }
    }

    return {
      fotoUrl: fallbackDataUrl || null,
      source: fallbackDataUrl ? 'base64' : 'empty',
    };
  }

  if (trimmedUrl) {
    return { fotoUrl: trimmedUrl, source: trimmedUrl.startsWith('data:') ? 'base64' : 'url' };
  }

  return { fotoUrl: null, source: 'empty' };
}
