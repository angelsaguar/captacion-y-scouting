import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Check,
  Crosshair,
  Loader2,
  Move,
  RotateCcw,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import {
  clampPhotoCropTransform,
  computeSquareCropDrawRect,
  createDefaultPhotoCropTransform,
  getMaxPhotoPanOffsets,
  ImageDimensions,
  panOffsetToSliderPercent,
  PHOTO_PAN_AXIS_EPSILON,
  PhotoCropTransform,
  PLAYER_PHOTO_MAX_ZOOM,
  PLAYER_PHOTO_MIN_ZOOM,
  renderCroppedPlayerPhoto,
  sliderPercentToPanOffset,
} from '@/lib/playerPhoto';

export interface PlayerPhotoCropResult {
  dataUrl: string;
  file: File;
}

export interface PlayerPhotoCropModalProps {
  file: File | null;
  onCancel: () => void;
  onConfirm: (result: PlayerPhotoCropResult) => void;
}

export function PlayerPhotoCropModal({
  file,
  onCancel,
  onConfirm,
}: PlayerPhotoCropModalProps) {
  const [objectUrl, setObjectUrl] = useState<string | null>(null);
  const [naturalSize, setNaturalSize] = useState<ImageDimensions | null>(null);
  const [transform, setTransform] = useState<PhotoCropTransform>(
    createDefaultPhotoCropTransform
  );
  const [isDragging, setIsDragging] = useState(false);
  const [isConfirming, setIsConfirming] = useState(false);

  const imgRef = useRef<HTMLImageElement | null>(null);
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const dragStateRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    originPanX: number;
    originPanY: number;
    boxSize: number;
  } | null>(null);

  useEffect(() => {
    if (!file) {
      setObjectUrl(null);
      setNaturalSize(null);
      setTransform(createDefaultPhotoCropTransform());
      return;
    }

    const url = URL.createObjectURL(file);
    setObjectUrl(url);
    setNaturalSize(null);
    setTransform(createDefaultPhotoCropTransform());

    return () => {
      URL.revokeObjectURL(url);
    };
  }, [file]);

  useEffect(() => {
    if (!file) return;
    const handleKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape' && !isConfirming) {
        ev.preventDefault();
        onCancel();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [file, isConfirming, onCancel]);

  const effectiveSize: ImageDimensions = naturalSize || { width: 1, height: 1 };

  const clampedTransform = useMemo(
    () => clampPhotoCropTransform(transform, effectiveSize),
    [transform, effectiveSize]
  );

  const { maxPanX, maxPanY } = useMemo(
    () => getMaxPhotoPanOffsets(clampedTransform.zoom, effectiveSize),
    [clampedTransform.zoom, effectiveSize]
  );

  const percentRect = useMemo(
    () => computeSquareCropDrawRect(clampedTransform, effectiveSize, 100),
    [clampedTransform, effectiveSize]
  );

  if (!file || !objectUrl) {
    return null;
  }

  const updateZoom = (nextZoom: number) => {
    setTransform((prev) =>
      clampPhotoCropTransform({ ...prev, zoom: nextZoom }, effectiveSize)
    );
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!naturalSize || isConfirming) return;
    e.preventDefault();
    const rect = viewportRef.current?.getBoundingClientRect();
    const boxSize = rect?.width && rect.width > 0 ? rect.width : 260;

    dragStateRef.current = {
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      originPanX: clampedTransform.panX,
      originPanY: clampedTransform.panY,
      boxSize,
    };
    setIsDragging(true);
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {}
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragStateRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;

    const deltaX = (e.clientX - drag.startX) / drag.boxSize;
    const deltaY = (e.clientY - drag.startY) / drag.boxSize;

    setTransform((prev) =>
      clampPhotoCropTransform(
        {
          zoom: prev.zoom,
          panX: drag.originPanX + deltaX,
          panY: drag.originPanY + deltaY,
        },
        effectiveSize
      )
    );
  };

  const handlePointerUpOrCancel = (e: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragStateRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    dragStateRef.current = null;
    setIsDragging(false);
    try {
      if (e.currentTarget.hasPointerCapture?.(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
    } catch {}
  };

  const handleWheel = (e: React.WheelEvent<HTMLDivElement>) => {
    if (!naturalSize || isConfirming) return;
    e.preventDefault();
    const step = e.deltaY < 0 ? 0.1 : -0.1;
    updateZoom(clampedTransform.zoom + step);
  };

  const handleCenter = () => {
    setTransform((prev) =>
      clampPhotoCropTransform({ ...prev, panX: 0, panY: 0 }, effectiveSize)
    );
  };

  const handleReset = () => {
    setTransform(createDefaultPhotoCropTransform());
  };

  const handleConfirm = async () => {
    if (!imgRef.current || !naturalSize || isConfirming) return;
    setIsConfirming(true);
    try {
      const result = await renderCroppedPlayerPhoto(
        imgRef.current,
        clampedTransform,
        file.name
      );
      onConfirm(result);
    } catch (err) {
      console.error('Error al generar el recorte de fotografía:', err);
      toast.error('No se pudo generar el encuadre de la fotografía.');
    } finally {
      setIsConfirming(false);
    }
  };

  const imageStyle: React.CSSProperties = {
    position: 'absolute',
    left: `${percentRect.x}%`,
    top: `${percentRect.y}%`,
    width: `${percentRect.width}%`,
    height: `${percentRect.height}%`,
    maxWidth: 'none',
    maxHeight: 'none',
    userSelect: 'none',
    pointerEvents: 'none',
  };

  const modalContent = (
    <div
      className="fixed inset-0 z-[90] flex items-center justify-center p-3 sm:p-4 bg-black/85 backdrop-blur-sm overflow-y-auto"
      role="dialog"
      aria-modal="true"
      aria-labelledby="player-photo-crop-title"
    >
      <div className="bg-slate-900 border border-slate-800 rounded-3xl w-full max-w-2xl overflow-hidden shadow-2xl my-auto">
        {/* Header */}
        <div className="px-5 py-4 border-b border-slate-800 flex items-center justify-between bg-slate-950">
          <div>
            <h3
              id="player-photo-crop-title"
              className="font-bold text-white text-base leading-tight"
            >
              Encuadrar Fotografía de Perfil
            </h3>
            <p className="text-xs text-slate-400 mt-0.5">
              Ajusta la posición y el zoom para que la cara y el torso queden centrados en las tarjetas.
            </p>
          </div>
          <button
            type="button"
            disabled={isConfirming}
            onClick={onCancel}
            className="text-slate-400 hover:text-white p-1.5 rounded-lg hover:bg-slate-800 transition-colors disabled:opacity-50"
            aria-label="Cerrar editor de encuadre"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Body */}
        <div className="p-5 space-y-5 max-h-[82vh] overflow-y-auto">
          <div className="grid grid-cols-1 md:grid-cols-[auto_1fr] gap-5 items-start">
            {/* Square Interactive Crop Viewport */}
            <div className="flex flex-col items-center gap-2.5">
              <div
                ref={viewportRef}
                onPointerDown={handlePointerDown}
                onPointerMove={handlePointerMove}
                onPointerUp={handlePointerUpOrCancel}
                onPointerCancel={handlePointerUpOrCancel}
                onLostPointerCapture={handlePointerUpOrCancel}
                onWheel={handleWheel}
                className={`relative w-60 h-60 sm:w-68 sm:h-68 rounded-2xl bg-slate-950 border-2 border-blue-500/70 overflow-hidden shadow-xl touch-none select-none ${
                  isDragging ? 'cursor-grabbing' : 'cursor-grab'
                }`}
              >
                <img
                  ref={imgRef}
                  src={objectUrl}
                  alt="Fotografía a encuadrar"
                  draggable={false}
                  style={imageStyle}
                  onLoad={(e) => {
                    const el = e.currentTarget;
                    if (el.naturalWidth > 0 && el.naturalHeight > 0) {
                      setNaturalSize({
                        width: el.naturalWidth,
                        height: el.naturalHeight,
                      });
                    }
                  }}
                  onError={() => {
                    toast.error('No se pudo cargar la imagen seleccionada.');
                    onCancel();
                  }}
                />

                {!naturalSize && (
                  <div className="absolute inset-0 flex items-center justify-center bg-slate-950/80">
                    <Loader2 className="w-6 h-6 text-blue-400 animate-spin" />
                  </div>
                )}

                {/* Framing Guide Overlay (Rule of thirds + circular head-safe ring) */}
                <div className="pointer-events-none absolute inset-0">
                  <div className="absolute inset-y-0 left-1/3 w-px bg-white/15" />
                  <div className="absolute inset-y-0 left-2/3 w-px bg-white/15" />
                  <div className="absolute inset-x-0 top-1/3 h-px bg-white/15" />
                  <div className="absolute inset-x-0 top-2/3 h-px bg-white/15" />
                  <div className="absolute inset-2 rounded-full border border-dashed border-white/30" />
                </div>
              </div>

              <div className="flex items-center gap-1.5 text-[11px] text-slate-400">
                <Move className="w-3.5 h-3.5 text-blue-400" />
                <span>Arrastra la imagen dentro del recuadro para encuadrar</span>
              </div>
            </div>

            {/* Controls & Live Real Card Previews */}
            <div className="space-y-4">
              {/* Live Real Card Preview */}
              <div className="bg-slate-950/80 border border-slate-800 rounded-2xl p-3.5 space-y-2.5">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] font-bold uppercase tracking-wider text-slate-300">
                    Vista previa real
                  </span>
                  <span className="text-[10px] text-slate-500 font-mono">
                    350×350 px (1:1)
                  </span>
                </div>

                <div className="flex items-center gap-4">
                  <div className="flex flex-col items-center gap-1">
                    <div className="w-16 h-16 rounded-xl bg-slate-900 border border-slate-700 overflow-hidden relative shadow-md">
                      {naturalSize && (
                        <img
                          src={objectUrl}
                          alt="Vista previa tarjeta cuadrada"
                          draggable={false}
                          style={imageStyle}
                        />
                      )}
                    </div>
                    <span className="text-[10px] text-slate-400 font-medium">
                      Tarjeta Plantilla
                    </span>
                  </div>

                  <div className="flex flex-col items-center gap-1">
                    <div className="w-16 h-16 rounded-full bg-slate-900 border-2 border-slate-700 overflow-hidden relative shadow-md">
                      {naturalSize && (
                        <img
                          src={objectUrl}
                          alt="Vista previa perfil circular"
                          draggable={false}
                          style={imageStyle}
                        />
                      )}
                    </div>
                    <span className="text-[10px] text-slate-400 font-medium">
                      Perfil Circular
                    </span>
                  </div>
                </div>
              </div>

              {/* Zoom Slider */}
              <div className="bg-slate-950/60 border border-slate-800 rounded-2xl p-3.5 space-y-3">
                <div className="space-y-2">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-semibold text-slate-300">Zoom</span>
                    <span className="font-mono text-blue-400 font-bold">
                      {clampedTransform.zoom.toFixed(2)}×
                    </span>
                  </div>
                  <div className="flex items-center gap-2.5">
                    <button
                      type="button"
                      disabled={isConfirming || clampedTransform.zoom <= PLAYER_PHOTO_MIN_ZOOM}
                      onClick={() => updateZoom(clampedTransform.zoom - 0.15)}
                      className="p-1.5 rounded-lg bg-slate-900 border border-slate-800 text-slate-300 hover:text-white hover:border-slate-700 disabled:opacity-40"
                      aria-label="Reducir zoom"
                    >
                      <ZoomOut className="w-3.5 h-3.5" />
                    </button>
                    <input
                      type="range"
                      aria-label="Control de zoom"
                      min={PLAYER_PHOTO_MIN_ZOOM}
                      max={PLAYER_PHOTO_MAX_ZOOM}
                      step={0.02}
                      disabled={isConfirming}
                      value={clampedTransform.zoom}
                      onChange={(e) => {
                        const next = parseFloat(e.target.value);
                        if (Number.isFinite(next)) updateZoom(next);
                      }}
                      className="w-full h-2 bg-slate-800 rounded-lg appearance-none cursor-pointer accent-blue-500 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500/60 disabled:opacity-40 disabled:cursor-not-allowed"
                    />
                    <button
                      type="button"
                      disabled={isConfirming || clampedTransform.zoom >= PLAYER_PHOTO_MAX_ZOOM}
                      onClick={() => updateZoom(clampedTransform.zoom + 0.15)}
                      className="p-1.5 rounded-lg bg-slate-900 border border-slate-800 text-slate-300 hover:text-white hover:border-slate-700 disabled:opacity-40"
                      aria-label="Ampliar zoom"
                    >
                      <ZoomIn className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>

                {/* Horizontal / Vertical Position Controls */}
                <div
                  className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1"
                  onPointerDown={(e) => e.stopPropagation()}
                  onTouchStart={(e) => e.stopPropagation()}
                >
                  {(() => {
                    const canPanX = maxPanX > PHOTO_PAN_AXIS_EPSILON;
                    const canPanY = maxPanY > PHOTO_PAN_AXIS_EPSILON;
                    const horizontalPercent = panOffsetToSliderPercent(
                      clampedTransform.panX,
                      maxPanX
                    );
                    const verticalPercent = panOffsetToSliderPercent(
                      clampedTransform.panY,
                      maxPanY
                    );

                    return (
                      <>
                        <div className="space-y-1.5">
                          <div className="flex items-center justify-between gap-2 text-[11px]">
                            <label
                              htmlFor="player-photo-pan-x"
                              className="text-slate-400 font-medium"
                            >
                              Posición horizontal
                            </label>
                            <span className="font-mono text-[10px] text-slate-400">
                              {canPanX
                                ? `${horizontalPercent > 0 ? `+${horizontalPercent}` : horizontalPercent}%`
                                : 'Zoom > 1.00×'}
                            </span>
                          </div>
                          <input
                            id="player-photo-pan-x"
                            type="range"
                            aria-label="Posición horizontal"
                            min={-100}
                            max={100}
                            step={1}
                            disabled={isConfirming || !canPanX}
                            value={horizontalPercent}
                            onPointerDown={(e) => e.stopPropagation()}
                            onTouchStart={(e) => e.stopPropagation()}
                            onChange={(e) => {
                              const nextPercent = Number(e.target.value);
                              if (!Number.isFinite(nextPercent)) return;
                              const nextX = sliderPercentToPanOffset(nextPercent, maxPanX);
                              setTransform((prev) =>
                                clampPhotoCropTransform(
                                  { ...prev, panX: nextX },
                                  effectiveSize
                                )
                              );
                            }}
                            className="w-full h-2 bg-slate-800 rounded-lg appearance-none cursor-pointer touch-manipulation accent-blue-500 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500/60 disabled:opacity-40 disabled:cursor-not-allowed"
                          />
                        </div>

                        <div className="space-y-1.5">
                          <div className="flex items-center justify-between gap-2 text-[11px]">
                            <label
                              htmlFor="player-photo-pan-y"
                              className="text-slate-400 font-medium"
                            >
                              Posición vertical
                            </label>
                            <span className="font-mono text-[10px] text-slate-400">
                              {canPanY
                                ? `${verticalPercent > 0 ? `+${verticalPercent}` : verticalPercent}%`
                                : 'Zoom > 1.00×'}
                            </span>
                          </div>
                          <input
                            id="player-photo-pan-y"
                            type="range"
                            aria-label="Posición vertical"
                            min={-100}
                            max={100}
                            step={1}
                            disabled={isConfirming || !canPanY}
                            value={verticalPercent}
                            onPointerDown={(e) => e.stopPropagation()}
                            onTouchStart={(e) => e.stopPropagation()}
                            onChange={(e) => {
                              const nextPercent = Number(e.target.value);
                              if (!Number.isFinite(nextPercent)) return;
                              const nextY = sliderPercentToPanOffset(nextPercent, maxPanY);
                              setTransform((prev) =>
                                clampPhotoCropTransform(
                                  { ...prev, panY: nextY },
                                  effectiveSize
                                )
                              );
                            }}
                            className="w-full h-2 bg-slate-800 rounded-lg appearance-none cursor-pointer touch-manipulation accent-blue-500 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500/60 disabled:opacity-40 disabled:cursor-not-allowed"
                          />
                        </div>
                      </>
                    );
                  })()}
                </div>

                {/* Action buttons: Centrar / Restablecer */}
                <div className="flex flex-wrap gap-2 pt-1">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={isConfirming || !naturalSize}
                    onClick={handleCenter}
                    className="flex-1 h-8 border-slate-700 bg-slate-900 text-slate-200 hover:bg-slate-800 hover:text-white text-xs gap-1.5"
                  >
                    <Crosshair className="w-3.5 h-3.5 text-blue-400" />
                    Centrar
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={isConfirming || !naturalSize}
                    onClick={handleReset}
                    className="flex-1 h-8 border-slate-700 bg-slate-900 text-slate-200 hover:bg-slate-800 hover:text-white text-xs gap-1.5"
                  >
                    <RotateCcw className="w-3.5 h-3.5 text-slate-400" />
                    Restablecer
                  </Button>
                </div>
              </div>
            </div>
          </div>

          {/* Footer */}
          <div className="pt-3 border-t border-slate-800 flex flex-col-reverse sm:flex-row justify-end gap-2.5">
            <Button
              type="button"
              variant="outline"
              disabled={isConfirming}
              onClick={onCancel}
              className="border-slate-700 text-slate-300 hover:text-white"
            >
              Cancelar
            </Button>
            <Button
              type="button"
              disabled={isConfirming || !naturalSize}
              onClick={handleConfirm}
              className="bg-emerald-600 hover:bg-emerald-500 text-white font-bold gap-1.5"
            >
              {isConfirming ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  Procesando...
                </>
              ) : (
                <>
                  <Check className="w-4 h-4" />
                  Confirmar encuadre
                </>
              )}
            </Button>
          </div>
        </div>
      </div>
    </div>
  );

  if (typeof document === 'undefined') {
    return modalContent;
  }

  return createPortal(modalContent, document.body);
}
