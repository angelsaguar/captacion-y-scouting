import React, { useEffect, useRef, useState } from 'react';
import { Trash2, Upload } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { PlayerPhotoCropModal, PlayerPhotoCropResult } from '@/components/PlayerPhotoCropModal';
import { cn } from '@/lib/utils';

export interface PlayerPhotoSectionProps {
  photo: File | null;
  fotoUrl: string;
  onPhotoChange: (file: File | null) => void;
  onFotoUrlChange: (url: string) => void;
  layout?: 'vertical' | 'compact';
  urlLabel?: string;
  urlInputId?: string;
  urlPlaceholder?: string;
  urlHelperText?: string;
  className?: string;
}

export function PlayerPhotoSection({
  photo,
  fotoUrl,
  onPhotoChange,
  onFotoUrlChange,
  layout = 'vertical',
  urlLabel = 'URL de la Foto (Opcional)',
  urlInputId = 'foto_url',
  urlPlaceholder = 'https://...',
  urlHelperText = 'Puedes pegar un enlace directo a una imagen si la subida falla.',
  className,
}: PlayerPhotoSectionProps) {
  const [objectPreviewUrl, setObjectPreviewUrl] = useState<string | null>(null);
  const [imageError, setImageError] = useState(false);
  const [pendingCropFile, setPendingCropFile] = useState<File | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!photo) {
      setObjectPreviewUrl(null);
      return;
    }
    const url = URL.createObjectURL(photo);
    setObjectPreviewUrl(url);
    return () => {
      URL.revokeObjectURL(url);
    };
  }, [photo]);

  const trimmedUrl = (fotoUrl || '').trim();
  const previewSrc = objectPreviewUrl || trimmedUrl;

  useEffect(() => {
    setImageError(false);
  }, [previewSrc]);

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    // Allow re-selecting the same file later even if user cancels
    e.target.value = '';
    if (!file) return;

    if (file.type && !file.type.startsWith('image/')) {
      toast.error('Por favor, selecciona un archivo de imagen válido.');
      return;
    }

    setPendingCropFile(file);
  };

  const handleCropCancel = () => {
    setPendingCropFile(null);
  };

  const handleCropConfirm = ({ dataUrl, file }: PlayerPhotoCropResult) => {
    setPendingCropFile(null);
    onPhotoChange(file);
    onFotoUrlChange(dataUrl);
  };

  const handleRemovePhoto = () => {
    onPhotoChange(null);
    onFotoUrlChange('');
    if (fileInputRef.current) {
      fileInputRef.current.value = '';
    }
    toast.info('Foto eliminada. Guarda los cambios para aplicar.');
  };

  const handleUrlInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const nextValue = e.target.value;
    if (photo && !nextValue.startsWith('data:')) {
      onPhotoChange(null);
    }
    onFotoUrlChange(nextValue);
  };

  const hasPhoto = Boolean(photo || trimmedUrl);
  const isCompact = layout === 'compact';

  const circularPreview = (
    <div
      className={cn(
        'rounded-full bg-slate-900 overflow-hidden border-4 border-slate-700 shadow-lg relative flex items-center justify-center shrink-0',
        isCompact ? 'w-24 h-24 sm:w-28 sm:h-28' : 'w-32 h-32'
      )}
    >
      {previewSrc && !imageError ? (
        <img
          src={previewSrc}
          key={photo ? photo.name : trimmedUrl}
          alt="Vista previa de perfil"
          className="w-full h-full object-cover"
          referrerPolicy="no-referrer"
          onError={() => setImageError(true)}
        />
      ) : (
        <div className="w-full h-full flex flex-col items-center justify-center text-slate-500 bg-slate-950 gap-1">
          <Upload className={cn('text-slate-400', isCompact ? 'w-5 h-5' : 'w-7 h-7')} />
          <span className="text-[10px] font-bold text-slate-400 uppercase tracking-widest">
            SIN FOTO
          </span>
        </div>
      )}
    </div>
  );

  const galleryControls = (
    <div className="w-full space-y-2">
      <label className="flex items-center justify-center gap-2 px-4 py-2.5 bg-blue-600 hover:bg-blue-500 active:bg-blue-700 text-white font-bold rounded-xl cursor-pointer transition-all duration-200 shadow-md text-center w-full">
        <Upload className="w-4 h-4 text-white shrink-0" />
        <span className="text-xs uppercase tracking-wider">Subir desde Galería</span>
        <input
          ref={fileInputRef}
          type="file"
          className="hidden"
          accept="image/*"
          onChange={handleFileChange}
        />
      </label>

      {hasPhoto && (
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={handleRemovePhoto}
          className="w-full h-9 border-red-500/30 text-red-400 hover:text-red-300 hover:bg-red-500/10 text-xs font-semibold gap-1.5"
        >
          <Trash2 className="w-3.5 h-3.5" />
          Quitar Foto Actual
        </Button>
      )}

      <p
        className={cn(
          'text-[10px] text-slate-500 italic',
          isCompact ? 'text-center sm:text-left' : 'text-center mt-1.5'
        )}
      >
        Pulsa para seleccionar de tu carrete o galería de fotos
      </p>
    </div>
  );

  const urlSection = (
    <div className="space-y-1.5">
      <Label
        htmlFor={urlInputId}
        className={cn(isCompact ? 'text-xs font-semibold text-slate-300' : undefined)}
      >
        {urlLabel}
      </Label>
      <Input
        id={urlInputId}
        type="text"
        value={fotoUrl || ''}
        onChange={handleUrlInputChange}
        placeholder={urlPlaceholder}
        className={cn(
          'text-xs',
          isCompact
            ? 'bg-slate-950 border-slate-800 rounded-xl text-white focus-visible:ring-0 focus-visible:border-blue-500'
            : 'bg-muted/50 border-slate-700'
        )}
      />
      {urlHelperText && (
        <p className="text-[10px] text-slate-500 italic">{urlHelperText}</p>
      )}
    </div>
  );

  const content = isCompact ? (
    <div
      className={cn(
        'bg-slate-950/70 border border-slate-800 rounded-2xl p-4 space-y-3',
        className
      )}
    >
      <div className="flex items-center justify-between">
        <span className="text-xs font-bold uppercase tracking-wider text-slate-300">
          Perfil · Fotografía
        </span>
        {hasPhoto && (
          <span className="text-[10px] font-semibold text-emerald-400">
            Imagen cargada
          </span>
        )}
      </div>

      <div className="flex flex-col sm:flex-row items-center gap-4">
        {circularPreview}
        <div className="flex-1 w-full min-w-0 space-y-3">
          {galleryControls}
        </div>
      </div>

      {urlSection}
    </div>
  ) : (
    <div className={cn('space-y-4', className)}>
      <div className="flex flex-col items-center gap-4">
        {circularPreview}
        {galleryControls}
      </div>
      {urlSection}
    </div>
  );

  return (
    <>
      {content}
      <PlayerPhotoCropModal
        file={pendingCropFile}
        onCancel={handleCropCancel}
        onConfirm={handleCropConfirm}
      />
    </>
  );
}
