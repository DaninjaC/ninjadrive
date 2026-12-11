import React, {useCallback, useEffect, useState} from 'react';
import {
  AlertTriangle,
  Download,
  Loader2,
  RefreshCw,
  RotateCcw,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import type {DriveFile} from '../types/drive';
import {
  formatBytes,
  loadFileBlobFromDrive,
} from '../services/chunkTransfer';
import {streamTelegramMessageChunk} from '../services/telegramClient';

interface ImageLightboxModalProps {
  file: DriveFile | null;
  onClose: () => void;
  onDownloadFile: (file: DriveFile) => void;
}

const ZOOM_STEPS = [1, 1.5, 2, 3];

export const ImageLightboxModal: React.FC<ImageLightboxModalProps> = ({
  file,
  onClose,
  onDownloadFile,
}) => {
  const [imageUrl, setImageUrl] = useState<string | null>(null);
  const [loadedBlob, setLoadedBlob] = useState<Blob | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadedBytes, setLoadedBytes] = useState(0);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [zoom, setZoom] = useState(1);
  const [dimensions, setDimensions] = useState<{
    width: number;
    height: number;
  } | null>(null);
  const [reloadNonce, setReloadNonce] = useState(0);

  useEffect(() => {
    if (!file) {
      setImageUrl(null);
      setLoadedBlob(null);
      setLoading(false);
      setLoadedBytes(0);
      setErrorMsg(null);
      setZoom(1);
      setDimensions(null);
      return;
    }

    const controller = new AbortController();
    let activeObjectUrl: string | null = null;
    let active = true;

    setImageUrl(null);
    setLoadedBlob(null);
    setLoading(true);
    setLoadedBytes(0);
    setErrorMsg(null);
    setZoom(1);
    setDimensions(null);

    const run = async () => {
      try {
        const blob = await loadFileBlobFromDrive({
          file,
          downloadChunkFromTelegram: streamTelegramMessageChunk,
          onProgress: (received) => {
            if (active) {
              setLoadedBytes(received);
            }
          },
          signal: controller.signal,
        });
        if (!active) return;
        activeObjectUrl = URL.createObjectURL(blob);
        setLoadedBlob(blob);
        setImageUrl(activeObjectUrl);
        setLoading(false);
      } catch (err) {
        if (!active || controller.signal.aborted) return;
        setLoading(false);
        setErrorMsg(
          err instanceof Error
            ? err.message
            : 'Não foi possível carregar a imagem original do Telegram.'
        );
      }
    };

    void run();

    return () => {
      active = false;
      controller.abort();
      if (activeObjectUrl) {
        URL.revokeObjectURL(activeObjectUrl);
      }
    };
  }, [file, reloadNonce]);

  const handleZoomIn = useCallback(() => {
    setZoom((prev) => {
      const next = ZOOM_STEPS.find((step) => step > prev + 0.01);
      return next ?? ZOOM_STEPS[ZOOM_STEPS.length - 1];
    });
  }, []);

  const handleZoomOut = useCallback(() => {
    setZoom((prev) => {
      const lower = [...ZOOM_STEPS].reverse().find((step) => step < prev - 0.01);
      return lower ?? ZOOM_STEPS[0];
    });
  }, []);

  const handleResetZoom = useCallback(() => {
    setZoom(1);
  }, []);

  const handleToggleZoom = useCallback(() => {
    setZoom((prev) => (prev > 1 ? 1 : 2));
  }, []);

  useEffect(() => {
    if (!file) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      } else if (e.key === '+' || e.key === '=') {
        e.preventDefault();
        handleZoomIn();
      } else if (e.key === '-') {
        e.preventDefault();
        handleZoomOut();
      } else if (e.key === '0') {
        e.preventDefault();
        handleResetZoom();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [file, onClose, handleZoomIn, handleZoomOut, handleResetZoom]);

  if (!file) return null;

  const progressPct =
    file.size > 0
      ? Math.min(100, Math.round((loadedBytes / file.size) * 100))
      : 0;
  const fallbackThumb = file.thumbnail || file.previewUrl;

  const handleDownloadClick = () => {
    // If full uncompressed blob is already in memory, save immediately without re-downloading
    if (loadedBlob && imageUrl) {
      const anchor = document.createElement('a');
      anchor.href = imageUrl;
      anchor.download = file.name;
      document.body.appendChild(anchor);
      anchor.click();
      document.body.removeChild(anchor);
      return;
    }
    onDownloadFile(file);
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="image-lightbox-title"
      className="fixed inset-0 z-50 flex flex-col bg-[#05080F]/95 backdrop-blur-md"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      {/* Top Action Bar */}
      <header className="flex shrink-0 items-center justify-between gap-3 border-b border-[#1F2A3D] bg-[#0B0F17]/90 px-3 py-2.5 sm:px-5 sm:py-3">
        <div className="min-w-0">
          <h2
            id="image-lightbox-title"
            className="truncate text-xs sm:text-sm font-semibold text-slate-100"
            title={file.name}
          >
            {file.name}
          </h2>
          <p className="mt-0.5 truncate font-mono text-[11px] tabular-nums text-slate-400">
            {formatBytes(file.size)}
            {dimensions
              ? ` · ${dimensions.width} × ${dimensions.height}px`
              : ''}
            {' · Original sem compressão'}
          </p>
        </div>

        <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
          {imageUrl && (
            <div
              role="group"
              aria-label="Controles de zoom"
              className="hidden sm:flex items-center rounded-lg border border-[#1F2A3D] bg-[#111827] p-0.5"
            >
              <button
                type="button"
                onClick={handleZoomOut}
                disabled={zoom <= ZOOM_STEPS[0]}
                aria-label="Diminuir zoom"
                className="rounded-md p-1.5 text-slate-300 hover:bg-slate-800 hover:text-white disabled:opacity-40 transition-colors"
              >
                <ZoomOut className="h-4 w-4" />
              </button>
              <button
                type="button"
                onClick={handleResetZoom}
                aria-label="Resetar zoom"
                className="min-w-[50px] rounded-md px-2 py-1 font-mono text-[11px] font-medium tabular-nums text-slate-200 hover:bg-slate-800 transition-colors"
              >
                {Math.round(zoom * 100)}%
              </button>
              <button
                type="button"
                onClick={handleZoomIn}
                disabled={zoom >= ZOOM_STEPS[ZOOM_STEPS.length - 1]}
                aria-label="Aumentar zoom"
                className="rounded-md p-1.5 text-slate-300 hover:bg-slate-800 hover:text-white disabled:opacity-40 transition-colors"
              >
                <ZoomIn className="h-4 w-4" />
              </button>
            </div>
          )}

          <button
            type="button"
            onClick={handleDownloadClick}
            className="inline-flex items-center gap-1.5 rounded-lg bg-sky-500 px-3 py-1.5 text-xs font-semibold text-slate-950 hover:bg-sky-400 transition-colors whitespace-nowrap"
          >
            <Download className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Baixar</span>
          </button>

          <button
            type="button"
            onClick={onClose}
            aria-label="Fechar visualização da imagem"
            className="rounded-lg border border-[#1F2A3D] bg-[#111827] p-1.5 text-slate-300 hover:bg-slate-800 hover:text-white transition-colors"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      </header>

      {/* Main Viewport */}
      <div
        className="relative flex flex-1 items-center justify-center overflow-auto p-4 sm:p-6"
        onClick={(e) => {
          if (e.target === e.currentTarget) onClose();
        }}
      >
        {loading && (
          <div className="relative flex w-full max-w-sm flex-col items-center justify-center rounded-2xl border border-[#1F2A3D] bg-[#111827]/95 p-6 text-center shadow-2xl">
            {fallbackThumb && (
              <img
                src={fallbackThumb}
                alt=""
                aria-hidden="true"
                className="mb-4 h-28 w-28 rounded-xl object-cover opacity-50 blur-[2px] border border-[#1F2A3D]"
              />
            )}
            <Loader2
              className="h-7 w-7 animate-spin text-sky-400"
              aria-hidden="true"
            />
            <p className="mt-3 text-xs font-medium text-slate-100">
              Baixando imagem original do Telegram...
            </p>
            <div className="mt-3 h-1.5 w-full overflow-hidden rounded-full bg-slate-800">
              <div
                className="h-full rounded-full bg-sky-400 transition-all duration-150"
                style={{width: `${progressPct}%`}}
              />
            </div>
            <p className="mt-2 font-mono text-[11px] tabular-nums text-slate-400">
              {formatBytes(loadedBytes)} / {formatBytes(file.size)} ({progressPct}%)
            </p>
          </div>
        )}

        {!loading && errorMsg && (
          <div
            role="alert"
            className="flex w-full max-w-md flex-col items-center rounded-2xl border border-rose-500/40 bg-[#111827] p-6 text-center shadow-2xl"
          >
            <div className="flex h-11 w-11 items-center justify-center rounded-xl border border-rose-500/35 bg-rose-500/15 text-rose-400">
              <AlertTriangle className="h-5 w-5" aria-hidden="true" />
            </div>
            <h3 className="mt-3 text-sm font-semibold text-slate-100">
              Falha ao carregar imagem
            </h3>
            <p className="mt-1.5 text-xs leading-relaxed text-slate-400">
              {errorMsg}
            </p>
            <div className="mt-5 flex items-center gap-2.5">
              <button
                type="button"
                onClick={() => setReloadNonce((n) => n + 1)}
                className="inline-flex items-center gap-1.5 rounded-lg bg-sky-500 px-3.5 py-2 text-xs font-semibold text-slate-950 hover:bg-sky-400 transition-colors"
              >
                <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Tentar novamente</span>
              </button>
              <button
                type="button"
                onClick={onClose}
                className="rounded-lg border border-[#1F2A3D] bg-[#161F30] px-3.5 py-2 text-xs font-medium text-slate-300 hover:bg-slate-800 transition-colors"
              >
                Fechar
              </button>
            </div>
          </div>
        )}

        {!loading && !errorMsg && imageUrl && (
          <div className="flex min-h-full min-w-full items-center justify-center">
            <img
              src={imageUrl}
              alt={file.name}
              onClick={handleToggleZoom}
              onLoad={(e) => {
                const target = e.currentTarget;
                if (target.naturalWidth && target.naturalHeight) {
                  setDimensions({
                    width: target.naturalWidth,
                    height: target.naturalHeight,
                  });
                }
              }}
              style={
                zoom === 1
                  ? undefined
                  : {
                      width: `${Math.round(zoom * 100)}%`,
                      maxWidth: 'none',
                      maxHeight: 'none',
                    }
              }
              className={`rounded-lg shadow-2xl select-none transition-all duration-150 ${
                zoom === 1
                  ? 'max-h-[calc(100dvh-7.5rem)] max-w-full object-contain cursor-zoom-in'
                  : 'h-auto object-contain cursor-zoom-out'
              }`}
            />
          </div>
        )}
      </div>

      {/* Compact Mobile Zoom Controls Footer */}
      {imageUrl && (
        <div className="flex sm:hidden shrink-0 items-center justify-center gap-2 border-t border-[#1F2A3D] bg-[#0B0F17]/90 px-4 py-2">
          <button
            type="button"
            onClick={handleZoomOut}
            disabled={zoom <= ZOOM_STEPS[0]}
            aria-label="Diminuir zoom"
            className="rounded-lg border border-[#1F2A3D] bg-[#111827] p-2 text-slate-200 disabled:opacity-40"
          >
            <ZoomOut className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={handleResetZoom}
            className="inline-flex items-center gap-1.5 rounded-lg border border-[#1F2A3D] bg-[#111827] px-3 py-1.5 font-mono text-xs tabular-nums text-slate-200"
          >
            <RotateCcw className="h-3.5 w-3.5 text-slate-400" aria-hidden="true" />
            <span>{Math.round(zoom * 100)}%</span>
          </button>
          <button
            type="button"
            onClick={handleZoomIn}
            disabled={zoom >= ZOOM_STEPS[ZOOM_STEPS.length - 1]}
            aria-label="Aumentar zoom"
            className="rounded-lg border border-[#1F2A3D] bg-[#111827] p-2 text-slate-200 disabled:opacity-40"
          >
            <ZoomIn className="h-4 w-4" />
          </button>
        </div>
      )}
    </div>
  );
};
