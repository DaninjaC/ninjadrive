import React, {useEffect, useRef, useState} from 'react';
import {
  Disc3,
  Pause,
  Play,
  SkipBack,
  SkipForward,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import type {DriveFile} from '../types/drive';
import {
  getAudioStreamUrl,
  syncMediaSession,
} from '../services/audioStreamer';

interface AudioPlayerProps {
  currentTrack: DriveFile | null;
  queue: DriveFile[];
  folderName: string;
  onSelectTrack: (track: DriveFile) => void;
  onClose: () => void;
}

function formatTime(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) return '0:00';
  const total = Math.floor(sec);
  const hours = Math.floor(total / 3600);
  const mins = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  if (hours > 0) {
    return `${hours}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }
  return `${mins}:${String(secs).padStart(2, '0')}`;
}

export const AudioPlayer: React.FC<AudioPlayerProps> = ({
  currentTrack,
  queue,
  folderName,
  onSelectTrack,
  onClose,
}) => {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [volume, setVolume] = useState(0.85);
  const [isMuted, setIsMuted] = useState(false);
  const [isBuffering, setIsBuffering] = useState(false);
  const [streamError, setStreamError] = useState<string | null>(null);

  const currentIndex = currentTrack
    ? queue.findIndex((item) => item.id === currentTrack.id)
    : -1;
  const hasPrev = currentIndex > 0;
  const hasNext = currentIndex >= 0 && currentIndex < queue.length - 1;

  const handlePrev = () => {
    if (hasPrev) {
      onSelectTrack(queue[currentIndex - 1]);
    } else if (audioRef.current) {
      audioRef.current.currentTime = 0;
    }
  };

  const handleNext = () => {
    if (hasNext) {
      onSelectTrack(queue[currentIndex + 1]);
    }
  };

  const togglePlayPause = () => {
    const el = audioRef.current;
    if (!el) return;
    if (el.paused) {
      void el.play().catch(() => {
        setIsPlaying(false);
      });
    } else {
      el.pause();
    }
  };

  useEffect(() => {
    const el = audioRef.current;
    if (!el || !currentTrack) return;

    setStreamError(null);
    setCurrentTime(0);
    setDuration(currentTrack.durationSec || 0);
    setIsBuffering(true);

    const src = getAudioStreamUrl(currentTrack);
    el.src = src;
    el.volume = isMuted ? 0 : volume;
    el.load();
    void el.play().catch(() => {
      setIsPlaying(false);
      setIsBuffering(false);
    });
  }, [currentTrack?.id]);

  useEffect(() => {
    const el = audioRef.current;
    if (!el) return;
    el.volume = isMuted ? 0 : volume;
  }, [volume, isMuted]);

  useEffect(() => {
    syncMediaSession({
      track: currentTrack,
      folderName,
      isPlaying,
      onPlay: () => {
        void audioRef.current?.play();
      },
      onPause: () => {
        audioRef.current?.pause();
      },
      onPrev: handlePrev,
      onNext: handleNext,
      onSeekTo: (time) => {
        if (audioRef.current) {
          audioRef.current.currentTime = time;
          setCurrentTime(time);
        }
      },
    });
  }, [currentTrack?.id, folderName, isPlaying, currentIndex, queue.length]);

  if (!currentTrack) return null;

  const cleanTitle = currentTrack.name
    .replace(/\.[^/.]+$/, '')
    .replaceAll('_', ' ');

  return (
    <section
      aria-label="Reprodutor de Áudio"
      className="shrink-0 border-t border-[#1F2A3D] bg-[#0F1623] px-4 py-3"
    >
      <audio
        ref={audioRef}
        preload="metadata"
        onPlay={() => {
          setIsPlaying(true);
          setIsBuffering(false);
        }}
        onPause={() => setIsPlaying(false)}
        onWaiting={() => setIsBuffering(true)}
        onCanPlay={() => setIsBuffering(false)}
        onLoadedMetadata={(e) => {
          const d = e.currentTarget.duration;
          if (Number.isFinite(d) && d > 0) setDuration(d);
        }}
        onTimeUpdate={(e) => {
          setCurrentTime(e.currentTarget.currentTime);
        }}
        onEnded={() => {
          if (hasNext) {
            handleNext();
          } else {
            setIsPlaying(false);
          }
        }}
        onError={() => {
          setIsBuffering(false);
          setIsPlaying(false);
          setStreamError('Não foi possível transmitir este áudio.');
        }}
      />

      <div className="mx-auto flex max-w-[1600px] flex-wrap items-center justify-between gap-3 sm:flex-nowrap sm:gap-6">
        {/* Track Info */}
        <div className="flex min-w-0 flex-1 items-center gap-3 sm:max-w-xs">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-sky-500/30 bg-sky-500/10 text-sky-400">
            <Disc3
              className={`h-5 w-5 ${isPlaying ? 'animate-spin' : ''}`}
              style={{animationDuration: '5s'}}
              aria-hidden="true"
            />
          </div>
          <div className="min-w-0">
            <p
              className="truncate text-sm font-semibold text-slate-100"
              title={currentTrack.name}
            >
              {cleanTitle}
            </p>
            <p className="truncate text-xs text-slate-400">
              {streamError ? (
                <span className="text-rose-400">{streamError}</span>
              ) : (
                <>
                  <span>{folderName || 'Meu Drive'}</span>
                  {queue.length > 1 && currentIndex >= 0 && (
                    <>
                      <span aria-hidden="true"> · </span>
                      <span className="font-mono tabular-nums text-sky-400/90">
                        Faixa {currentIndex + 1} de {queue.length}
                      </span>
                    </>
                  )}
                  <span aria-hidden="true"> · </span>
                  <span>
                    {isBuffering
                      ? 'Carregando bloco...'
                      : currentTrack.isChunked
                        ? 'Stream 206 Multi-Parte'
                        : 'Stream 206 sob demanda'}
                  </span>
                </>
              )}
            </p>
          </div>
        </div>

        {/* Transport & Timeline */}
        <div className="order-3 flex w-full flex-col items-center gap-1.5 sm:order-2 sm:w-auto sm:flex-1 sm:max-w-xl">
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={handlePrev}
              aria-label="Faixa anterior"
              className="rounded-lg p-1.5 text-slate-300 hover:bg-slate-800 hover:text-white transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400"
            >
              <SkipBack className="h-4 w-4" />
            </button>

            <button
              type="button"
              onClick={togglePlayPause}
              aria-label={isPlaying ? 'Pausar áudio' : 'Reproduzir áudio'}
              className="flex h-9 w-9 items-center justify-center rounded-full bg-sky-500 text-slate-950 hover:bg-sky-400 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-300"
            >
              {isPlaying ? (
                <Pause className="h-4 w-4 fill-current" />
              ) : (
                <Play className="h-4 w-4 fill-current translate-x-0.5" />
              )}
            </button>

            <button
              type="button"
              onClick={handleNext}
              disabled={!hasNext}
              aria-label="Próxima faixa"
              className="rounded-lg p-1.5 text-slate-300 hover:bg-slate-800 hover:text-white disabled:opacity-35 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400"
            >
              <SkipForward className="h-4 w-4" />
            </button>
          </div>

          <div className="flex w-full items-center gap-2.5">
            <span className="w-11 text-right font-mono text-[11px] tabular-nums text-slate-400">
              {formatTime(currentTime)}
            </span>
            <input
              type="range"
              aria-label="Progresso da faixa"
              min={0}
              max={Math.max(1, duration)}
              step={0.1}
              value={Math.min(currentTime, Math.max(1, duration))}
              onChange={(e) => {
                const nextTime = parseFloat(e.target.value);
                setCurrentTime(nextTime);
                if (audioRef.current) {
                  audioRef.current.currentTime = nextTime;
                }
              }}
              className="h-1.5 flex-1 cursor-pointer appearance-none rounded-full bg-slate-800 accent-sky-400"
            />
            <span className="w-11 font-mono text-[11px] tabular-nums text-slate-400">
              {formatTime(duration)}
            </span>
          </div>
        </div>

        {/* Volume & Close */}
        <div className="order-2 flex items-center gap-2 sm:order-3 sm:w-44 sm:justify-end">
          <div className="hidden sm:flex items-center gap-2">
            <button
              type="button"
              onClick={() => setIsMuted((m) => !m)}
              aria-label={isMuted || volume === 0 ? 'Ativar som' : 'Silenciar'}
              className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 hover:text-slate-100"
            >
              {isMuted || volume === 0 ? (
                <VolumeX className="h-4 w-4" />
              ) : (
                <Volume2 className="h-4 w-4" />
              )}
            </button>
            <input
              type="range"
              aria-label="Volume"
              min={0}
              max={1}
              step={0.02}
              value={isMuted ? 0 : volume}
              onChange={(e) => {
                const v = parseFloat(e.target.value);
                setVolume(v);
                if (v > 0 && isMuted) setIsMuted(false);
              }}
              className="h-1.5 w-20 cursor-pointer appearance-none rounded-full bg-slate-800 accent-sky-400"
            />
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Fechar reprodutor de áudio"
            className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 hover:text-slate-100 transition-colors"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      </div>
    </section>
  );
};
