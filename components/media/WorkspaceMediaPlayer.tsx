'use client';

import React, { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  Download,
  ExternalLink,
  File as FileIcon,
  FileCode2,
  FileText,
  Film,
  Image as ImageIcon,
  Maximize2,
  Minimize2,
  Music,
  PictureInPicture2,
  Repeat,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { formatBytes } from '@/components/papihost/types';
import { extractFileName, type MediaKind } from '@/lib/workspaceMedia';

export interface PlayableMediaItem {
  path: string;
  size: number;
  mtime?: string | null;
  sha256?: string;
  mimeType: string;
  kind: MediaKind;
  label: string;
  blobUrl: string | null;
  textPreview?: string;
  pdfValid?: boolean;
}

interface WorkspaceMediaPlayerProps {
  item: PlayableMediaItem | null;
  loading?: boolean;
  hasPrev?: boolean;
  hasNext?: boolean;
  playlistPosition?: { current: number; total: number } | null;
  onPrev?: () => void;
  onNext?: () => void;
  onDownload?: () => void;
  onEditText?: () => void;
  emptyTitle?: string;
  emptyDescription?: string;
}

const PLAYBACK_RATES = [0.5, 0.75, 1, 1.25, 1.5, 2];

const emptySubscribe = () => () => {};

function getPipSupportedSnapshot(): boolean {
  if (typeof document === 'undefined') return false;
  return Boolean(
    (document as Document & { pictureInPictureEnabled?: boolean }).pictureInPictureEnabled
  );
}

function getPipSupportedServerSnapshot(): boolean {
  return false;
}

export default function WorkspaceMediaPlayer({
  item,
  loading = false,
  hasPrev = false,
  hasNext = false,
  playlistPosition = null,
  onPrev,
  onNext,
  onDownload,
  onEditText,
  emptyTitle = 'Select a media file to preview or play',
  emptyDescription = 'Supports images, MP4/WebM videos, MP3/WAV audio, and PDF documents.',
}: WorkspaceMediaPlayerProps) {
  const itemKey = `${item?.path ?? ''}|${item?.blobUrl ?? ''}`;
  const [imageViewState, setImageViewState] = useState<{
    key: string;
    zoomMode: 'fit' | 'custom';
    zoomPercent: number;
    imageDims: { width: number; height: number } | null;
    imageFailed: boolean;
  }>({
    key: itemKey,
    zoomMode: 'fit',
    zoomPercent: 100,
    imageDims: null,
    imageFailed: false,
  });

  const isCurrentImageState = imageViewState.key === itemKey;
  const zoomMode = isCurrentImageState ? imageViewState.zoomMode : 'fit';
  const zoomPercent = isCurrentImageState ? imageViewState.zoomPercent : 100;
  const imageDims = isCurrentImageState ? imageViewState.imageDims : null;
  const imageFailed = isCurrentImageState ? imageViewState.imageFailed : false;

  const [playbackRate, setPlaybackRate] = useState<number>(1);
  const [loopEnabled, setLoopEnabled] = useState<boolean>(false);
  const [autoAdvance, setAutoAdvance] = useState<boolean>(true);
  const [theaterMode, setTheaterMode] = useState<boolean>(false);

  const pipSupported = useSyncExternalStore(
    emptySubscribe,
    getPipSupportedSnapshot,
    getPipSupportedServerSnapshot
  );

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);

  function updateImageView(
    updater: (current: {
      zoomMode: 'fit' | 'custom';
      zoomPercent: number;
      imageDims: { width: number; height: number } | null;
      imageFailed: boolean;
    }) => Partial<{
      zoomMode: 'fit' | 'custom';
      zoomPercent: number;
      imageDims: { width: number; height: number } | null;
      imageFailed: boolean;
    }>
  ) {
    setImageViewState((prev) => {
      const base =
        prev.key === itemKey
          ? prev
          : {
              key: itemKey,
              zoomMode: 'fit' as const,
              zoomPercent: 100,
              imageDims: null,
              imageFailed: false,
            };
      return { ...base, ...updater(base), key: itemKey };
    });
  }

  useEffect(() => {
    if (videoRef.current) {
      videoRef.current.playbackRate = playbackRate;
    }
    if (audioRef.current) {
      audioRef.current.playbackRate = playbackRate;
    }
  }, [playbackRate, item?.blobUrl]);

  useEffect(() => {
    if (!theaterMode) return;
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        setTheaterMode(false);
      } else if (e.key === 'ArrowLeft' && hasPrev && onPrev) {
        onPrev();
      } else if (e.key === 'ArrowRight' && hasNext && onNext) {
        onNext();
      }
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [theaterMode, hasPrev, hasNext, onPrev, onNext]);

  async function handlePictureInPicture() {
    const el = videoRef.current;
    if (!el || typeof document === 'undefined') return;
    try {
      const doc = document as Document & {
        pictureInPictureElement?: Element | null;
        exitPictureInPicture?: () => Promise<void>;
      };
      if (doc.pictureInPictureElement) {
        await doc.exitPictureInPicture?.();
      } else if ('requestPictureInPicture' in el) {
        await (el as HTMLVideoElement & { requestPictureInPicture: () => Promise<unknown> }).requestPictureInPicture();
      }
    } catch {
      // Ignore PiP rejection if browser disallows it in headless or iframe mode
    }
  }

  function handleMediaEnded() {
    if (!loopEnabled && autoAdvance && hasNext && onNext) {
      onNext();
    }
  }

  function handleStepZoom(delta: number) {
    updateImageView((curr) => ({
      zoomMode: 'custom',
      zoomPercent: Math.max(25, Math.min(300, curr.zoomPercent + delta)),
    }));
  }

  if (loading) {
    return (
      <div className="bg-white border border-slate-200 rounded-xl p-10 min-h-[420px] flex flex-col items-center justify-center text-center">
        <div className="w-8 h-8 rounded-full border-2 border-slate-200 border-t-blue-600 animate-spin mb-3" />
        <p className="text-sm font-medium text-slate-800">Loading media preview...</p>
        <p className="mt-1 text-xs text-slate-500">Decoding file stream for playback</p>
      </div>
    );
  }

  if (!item) {
    return (
      <div className="bg-white border border-slate-200 rounded-xl p-10 min-h-[420px] flex flex-col items-center justify-center text-center">
        <Film className="w-8 h-8 text-slate-400 mb-3" aria-hidden="true" />
        <h3 className="font-display text-base font-semibold text-slate-900">{emptyTitle}</h3>
        <p className="mt-1.5 text-sm text-slate-600 max-w-md">{emptyDescription}</p>
      </div>
    );
  }

  const fileName = extractFileName(item.path);
  const canTheater = item.kind === 'image' || item.kind === 'video' || item.kind === 'pdf';

  const stageBody = (isTheater: boolean) => {
    if (item.kind === 'image') {
      return (
        <div className="flex flex-col">
          <div
            className={`relative overflow-auto bg-slate-950 flex items-center justify-center ${
              isTheater ? 'h-[78vh]' : 'min-h-[380px] max-h-[540px]'
            }`}
          >
            {item.blobUrl && !imageFailed ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={item.blobUrl}
                alt={fileName}
                referrerPolicy="no-referrer"
                onLoad={(e) => {
                  const target = e.currentTarget;
                  if (target.naturalWidth && target.naturalHeight) {
                    updateImageView(() => ({
                      imageDims: { width: target.naturalWidth, height: target.naturalHeight },
                    }));
                  }
                }}
                onError={() => updateImageView(() => ({ imageFailed: true }))}
                style={
                  zoomMode === 'custom'
                    ? { width: `${zoomPercent}%`, maxWidth: 'none', height: 'auto' }
                    : undefined
                }
                className={
                  zoomMode === 'fit'
                    ? 'max-w-full max-h-[520px] object-contain select-none'
                    : 'object-contain select-none'
                }
              />
            ) : (
              <div className="p-8 text-center text-slate-300">
                <ImageIcon className="w-8 h-8 mx-auto mb-2 text-slate-500" aria-hidden="true" />
                <p className="text-sm font-medium">Unable to render image preview</p>
                <p className="mt-1 text-xs text-slate-400">
                  The file may use an unsupported codec or corrupted header. Use Download to inspect locally.
                </p>
              </div>
            )}
          </div>

          <div className="px-4 py-2.5 bg-slate-50 border-t border-slate-200 flex flex-wrap items-center justify-between gap-3 text-xs">
            <div className="flex items-center gap-2 text-slate-600 font-mono tabular-nums">
              <span>{item.label}</span>
              {imageDims && (
                <>
                  <span aria-hidden="true">·</span>
                  <span>
                    {imageDims.width} × {imageDims.height} px
                  </span>
                </>
              )}
            </div>

            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => handleStepZoom(-25)}
                aria-label="Zoom out image"
                className="h-7 w-7 bg-white hover:bg-slate-100 border border-slate-300 rounded-md inline-flex items-center justify-center text-slate-700"
              >
                <ZoomOut className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={() =>
                  updateImageView(() => ({
                    zoomMode: 'fit',
                    zoomPercent: 100,
                  }))
                }
                className={`h-7 px-2.5 text-xs font-medium rounded-md border whitespace-nowrap ${
                  zoomMode === 'fit'
                    ? 'bg-blue-600 border-blue-600 text-white'
                    : 'bg-white border-slate-300 text-slate-700 hover:bg-slate-100'
                }`}
              >
                Fit
              </button>
              <button
                type="button"
                onClick={() =>
                  updateImageView(() => ({
                    zoomMode: 'custom',
                    zoomPercent: 100,
                  }))
                }
                className={`h-7 px-2.5 text-xs font-mono tabular-nums font-medium rounded-md border whitespace-nowrap ${
                  zoomMode === 'custom'
                    ? 'bg-slate-900 border-slate-900 text-white'
                    : 'bg-white border-slate-300 text-slate-700 hover:bg-slate-100'
                }`}
              >
                {zoomPercent}%
              </button>
              <button
                type="button"
                onClick={() => handleStepZoom(25)}
                aria-label="Zoom in image"
                className="h-7 w-7 bg-white hover:bg-slate-100 border border-slate-300 rounded-md inline-flex items-center justify-center text-slate-700"
              >
                <ZoomIn className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        </div>
      );
    }

    if (item.kind === 'video') {
      return (
        <div className="flex flex-col">
          <div className={`bg-slate-950 flex items-center justify-center ${isTheater ? 'h-[78vh]' : 'min-h-[340px]'}`}>
            {item.blobUrl ? (
              <video
                ref={videoRef}
                key={item.blobUrl}
                src={item.blobUrl}
                controls
                playsInline
                preload="metadata"
                loop={loopEnabled}
                onEnded={handleMediaEnded}
                className={`w-full ${isTheater ? 'max-h-[78vh]' : 'max-h-[500px]'} bg-black`}
              />
            ) : (
              <div className="p-8 text-center text-slate-300">
                <Film className="w-8 h-8 mx-auto mb-2 text-slate-500" aria-hidden="true" />
                <p className="text-sm">Video stream unavailable.</p>
              </div>
            )}
          </div>

          <div className="px-4 py-2.5 bg-slate-50 border-t border-slate-200 flex flex-wrap items-center justify-between gap-3 text-xs">
            <div className="flex items-center gap-2">
              <span className="text-slate-600 font-medium">Speed</span>
              <div className="inline-flex items-center p-0.5 bg-slate-200/70 rounded-md">
                {PLAYBACK_RATES.map((rate) => (
                  <button
                    key={rate}
                    type="button"
                    onClick={() => setPlaybackRate(rate)}
                    className={`px-2 py-1 text-[11px] font-mono tabular-nums rounded transition-colors ${
                      playbackRate === rate
                        ? 'bg-white text-slate-900 shadow-sm font-semibold'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    {rate}x
                  </button>
                ))}
              </div>
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setLoopEnabled((v) => !v)}
                aria-pressed={loopEnabled}
                className={`h-7 px-2.5 text-xs font-medium rounded-md border inline-flex items-center gap-1 whitespace-nowrap ${
                  loopEnabled
                    ? 'bg-blue-50 border-blue-300 text-blue-700'
                    : 'bg-white border-slate-300 text-slate-700 hover:bg-slate-100'
                }`}
              >
                <Repeat className="w-3.5 h-3.5" />
                <span>Loop</span>
              </button>
              <button
                type="button"
                onClick={() => setAutoAdvance((v) => !v)}
                aria-pressed={autoAdvance}
                className={`h-7 px-2.5 text-xs font-medium rounded-md border whitespace-nowrap ${
                  autoAdvance
                    ? 'bg-slate-900 border-slate-900 text-white'
                    : 'bg-white border-slate-300 text-slate-700 hover:bg-slate-100'
                }`}
              >
                Auto-next
              </button>
              {pipSupported && (
                <button
                  type="button"
                  onClick={() => void handlePictureInPicture()}
                  className="h-7 px-2.5 bg-white hover:bg-slate-100 border border-slate-300 text-slate-700 text-xs font-medium rounded-md inline-flex items-center gap-1 whitespace-nowrap"
                >
                  <PictureInPicture2 className="w-3.5 h-3.5" />
                  <span>PiP</span>
                </button>
              )}
            </div>
          </div>
        </div>
      );
    }

    if (item.kind === 'audio') {
      return (
        <div className="flex flex-col">
          <div className="bg-slate-900 text-white px-6 py-10 flex flex-col items-center text-center">
            <div className="w-16 h-16 rounded-xl bg-slate-800 border border-slate-700 flex items-center justify-center mb-4">
              <Music className="w-7 h-7 text-blue-400" aria-hidden="true" />
            </div>
            <h3 className="font-display text-lg font-semibold text-white max-w-lg truncate">
              {fileName}
            </h3>
            <p className="mt-1 text-xs font-mono text-slate-400 max-w-lg truncate">{item.path}</p>

            <div className="mt-6 w-full max-w-xl">
              {item.blobUrl ? (
                <audio
                  ref={audioRef}
                  key={item.blobUrl}
                  src={item.blobUrl}
                  controls
                  preload="metadata"
                  loop={loopEnabled}
                  onEnded={handleMediaEnded}
                  className="w-full"
                />
              ) : (
                <p className="text-xs text-slate-400">Audio stream unavailable.</p>
              )}
            </div>
          </div>

          <div className="px-4 py-2.5 bg-slate-50 border-t border-slate-200 flex flex-wrap items-center justify-between gap-3 text-xs">
            <div className="flex items-center gap-2">
              <span className="text-slate-600 font-medium">Speed</span>
              <div className="inline-flex items-center p-0.5 bg-slate-200/70 rounded-md">
                {PLAYBACK_RATES.map((rate) => (
                  <button
                    key={rate}
                    type="button"
                    onClick={() => setPlaybackRate(rate)}
                    className={`px-2 py-1 text-[11px] font-mono tabular-nums rounded transition-colors ${
                      playbackRate === rate
                        ? 'bg-white text-slate-900 shadow-sm font-semibold'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    {rate}x
                  </button>
                ))}
              </div>
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setLoopEnabled((v) => !v)}
                aria-pressed={loopEnabled}
                className={`h-7 px-2.5 text-xs font-medium rounded-md border inline-flex items-center gap-1 whitespace-nowrap ${
                  loopEnabled
                    ? 'bg-blue-50 border-blue-300 text-blue-700'
                    : 'bg-white border-slate-300 text-slate-700 hover:bg-slate-100'
                }`}
              >
                <Repeat className="w-3.5 h-3.5" />
                <span>Loop</span>
              </button>
              <button
                type="button"
                onClick={() => setAutoAdvance((v) => !v)}
                aria-pressed={autoAdvance}
                className={`h-7 px-2.5 text-xs font-medium rounded-md border whitespace-nowrap ${
                  autoAdvance
                    ? 'bg-slate-900 border-slate-900 text-white'
                    : 'bg-white border-slate-300 text-slate-700 hover:bg-slate-100'
                }`}
              >
                Auto-next
              </button>
            </div>
          </div>
        </div>
      );
    }

    if (item.kind === 'pdf') {
      if (item.pdfValid === false) {
        return (
          <div className="p-10 text-center space-y-3 bg-slate-50">
            <FileText className="w-8 h-8 text-amber-600 mx-auto" aria-hidden="true" />
            <h3 className="font-display text-sm font-semibold text-slate-900">
              Inline PDF preview blocked
            </h3>
            <p className="text-xs text-slate-600 max-w-md mx-auto">
              This file does not begin with a valid PDF signature (<span className="font-mono">%PDF-</span>).
              Download it to inspect locally.
            </p>
          </div>
        );
      }

      return (
        <div className="flex flex-col">
          {item.blobUrl ? (
            <iframe
              src={item.blobUrl}
              title={`PDF preview: ${fileName}`}
              className={`w-full border-0 bg-slate-100 ${isTheater ? 'h-[80vh]' : 'h-[540px]'}`}
            />
          ) : (
            <div className="p-10 text-center text-xs text-slate-500">PDF document unavailable.</div>
          )}
          <div className="px-4 py-2.5 bg-slate-50 border-t border-slate-200 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600">
            <span>
              If your browser restricts embedded PDF viewers, open the document directly or download a copy.
            </span>
            {item.blobUrl && (
              <a
                href={item.blobUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="font-medium text-blue-700 hover:text-blue-900 inline-flex items-center gap-1 whitespace-nowrap"
              >
                <span>Open PDF in new tab</span>
                <ExternalLink className="w-3.5 h-3.5" />
              </a>
            )}
          </div>
        </div>
      );
    }

    if (item.kind === 'text') {
      return (
        <div className="flex flex-col">
          <pre className="p-4 bg-slate-950 text-slate-100 font-mono text-xs leading-relaxed overflow-auto max-h-[500px] whitespace-pre-wrap break-words">
            {item.textPreview ?? ''}
          </pre>
          {onEditText && (
            <div className="px-4 py-2.5 bg-slate-50 border-t border-slate-200 flex items-center justify-between text-xs">
              <span className="text-slate-600">Read-only text preview</span>
              <button
                type="button"
                onClick={onEditText}
                className="h-7 px-3 bg-blue-600 hover:bg-blue-700 text-white text-xs font-medium rounded-md whitespace-nowrap"
              >
                Edit in Code Editor
              </button>
            </div>
          )}
        </div>
      );
    }

    return (
      <div className="p-10 text-center bg-slate-50 space-y-3">
        <FileIcon className="w-8 h-8 text-slate-400 mx-auto" aria-hidden="true" />
        <h3 className="font-display text-sm font-semibold text-slate-900">{fileName}</h3>
        <p className="text-xs text-slate-600 max-w-md mx-auto">
          Binary file (<span className="font-mono">{item.mimeType}</span> ·{' '}
          <span className="font-mono tabular-nums">{formatBytes(item.size)}</span>). Browser inline
          preview is not available for this format.
        </p>
        {item.sha256 && (
          <p className="text-[11px] font-mono text-slate-500 break-all max-w-md mx-auto">
            SHA-256: {item.sha256}
          </p>
        )}
      </div>
    );
  };

  const renderIcon = () => {
    switch (item.kind) {
      case 'image':
        return <ImageIcon className="w-4 h-4 text-blue-600 shrink-0" aria-hidden="true" />;
      case 'video':
        return <Film className="w-4 h-4 text-blue-600 shrink-0" aria-hidden="true" />;
      case 'audio':
        return <Music className="w-4 h-4 text-blue-600 shrink-0" aria-hidden="true" />;
      case 'pdf':
        return <FileText className="w-4 h-4 text-blue-600 shrink-0" aria-hidden="true" />;
      case 'text':
        return <FileCode2 className="w-4 h-4 text-slate-500 shrink-0" aria-hidden="true" />;
      default:
        return <FileIcon className="w-4 h-4 text-slate-500 shrink-0" aria-hidden="true" />;
    }
  };

  const headerBar = (isTheater: boolean) => (
    <div
      className={`px-4 py-3 border-b flex flex-wrap items-center justify-between gap-3 ${
        isTheater ? 'bg-slate-900 border-slate-800 text-white' : 'bg-white border-slate-200 text-slate-900'
      }`}
    >
      <div className="flex items-center gap-2.5 min-w-0">
        {renderIcon()}
        <div className="min-w-0">
          <div className="text-xs font-mono font-semibold truncate">{item.path}</div>
          <div
            className={`text-[11px] flex flex-wrap items-center gap-1.5 font-mono tabular-nums ${
              isTheater ? 'text-slate-400' : 'text-slate-500'
            }`}
          >
            <span>{item.label}</span>
            <span aria-hidden="true">·</span>
            <span>{formatBytes(item.size)}</span>
            {playlistPosition && (
              <>
                <span aria-hidden="true">·</span>
                <span>
                  {playlistPosition.current} / {playlistPosition.total}
                </span>
              </>
            )}
          </div>
        </div>
      </div>

      <div className="flex items-center gap-1.5 shrink-0">
        {(onPrev || onNext) && (
          <div className="inline-flex items-center gap-1 mr-1">
            <button
              type="button"
              disabled={!hasPrev}
              onClick={onPrev}
              aria-label="Previous media item"
              className={`h-8 w-8 rounded-md border inline-flex items-center justify-center transition-colors disabled:opacity-40 ${
                isTheater
                  ? 'bg-slate-800 border-slate-700 text-slate-100 hover:bg-slate-700'
                  : 'bg-white border-slate-300 text-slate-700 hover:bg-slate-50'
              }`}
            >
              <ChevronLeft className="w-4 h-4" />
            </button>
            <button
              type="button"
              disabled={!hasNext}
              onClick={onNext}
              aria-label="Next media item"
              className={`h-8 w-8 rounded-md border inline-flex items-center justify-center transition-colors disabled:opacity-40 ${
                isTheater
                  ? 'bg-slate-800 border-slate-700 text-slate-100 hover:bg-slate-700'
                  : 'bg-white border-slate-300 text-slate-700 hover:bg-slate-50'
              }`}
            >
              <ChevronRight className="w-4 h-4" />
            </button>
          </div>
        )}

        {onDownload && (
          <button
            type="button"
            onClick={onDownload}
            className={`h-8 px-3 text-xs font-medium rounded-md border inline-flex items-center gap-1.5 whitespace-nowrap ${
              isTheater
                ? 'bg-slate-800 border-slate-700 text-slate-100 hover:bg-slate-700'
                : 'bg-white border-slate-300 text-slate-700 hover:bg-slate-50'
            }`}
          >
            <Download className="w-3.5 h-3.5" />
            <span>Download</span>
          </button>
        )}

        {canTheater && (
          <button
            type="button"
            onClick={() => setTheaterMode((v) => !v)}
            aria-label={isTheater ? 'Exit theater view' : 'Open theater view'}
            className={`h-8 px-2.5 text-xs font-medium rounded-md border inline-flex items-center gap-1 whitespace-nowrap ${
              isTheater
                ? 'bg-blue-600 border-blue-600 text-white hover:bg-blue-700'
                : 'bg-slate-100 border-slate-200 text-slate-800 hover:bg-slate-200'
            }`}
          >
            {isTheater ? <Minimize2 className="w-3.5 h-3.5" /> : <Maximize2 className="w-3.5 h-3.5" />}
            <span>{isTheater ? 'Close' : 'Theater'}</span>
          </button>
        )}
      </div>
    </div>
  );

  return (
    <>
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        {headerBar(false)}
        {stageBody(false)}
      </div>

      {theaterMode && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={`Theater preview: ${fileName}`}
          className="fixed inset-0 z-50 bg-slate-950/90 backdrop-blur-sm p-4 sm:p-6 flex flex-col justify-center"
        >
          <div className="max-w-6xl w-full mx-auto rounded-xl overflow-hidden border border-slate-800 bg-slate-950 shadow-2xl">
            {headerBar(true)}
            {stageBody(true)}
          </div>
        </div>
      )}
    </>
  );
}
