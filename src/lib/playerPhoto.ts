import { isSupabaseConfigured, supabase } from '@/lib/supabase';

export const PLAYER_PHOTO_MAX_WIDTH = 350;
export const PLAYER_PHOTO_MAX_HEIGHT = 350;
export const PLAYER_PHOTO_JPEG_QUALITY = 0.82;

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
