import { createContext, useContext, useState, useRef, useCallback, ReactNode } from 'react';
import {
  downloadHlsVideo,
  requestSaveFileHandle,
  supportsFileSystemAccess,
  buildSafeFilename,
  DownloadProgress,
  DownloadFormat,
  HlsPlaylistInfo,
} from '../utils/downloader';

export const INITIAL_DOWNLOAD_PROGRESS: DownloadProgress = {
  status: 'idle',
  downloadedSegments: 0,
  totalSegments: 0,
  downloadedBytes: 0,
  estimatedTotalBytes: 0,
  percent: 0,
  speedBytesPerSec: 0,
  etaSeconds: 0,
  usedDirectDisk: false,
};

export interface DownloadModalTarget {
  movie: any;
  initialEpisodeSlug?: string;
  initialServerIdx?: number;
}

export interface ActiveDownloadJob {
  movieKey: string;
  movieName: string;
  episodeName: string;
  episodeSlug: string;
  posterUrl?: string;
  format: DownloadFormat;
  progress: DownloadProgress;
}

export interface StartJobParams {
  movie: any;
  episodeName: string;
  episodeSlug: string;
  playlist: HlsPlaylistInfo;
  format: DownloadFormat;
  skipAds: boolean;
}

interface DownloadContextValue {
  target: DownloadModalTarget | null;
  isModalOpen: boolean;
  isMinimized: boolean;
  activeJob: ActiveDownloadJob | null;
  isDownloading: boolean;
  completedKeys: Record<string, boolean>;
  openDownloadModal: (target: DownloadModalTarget) => void;
  minimizeModal: () => void;
  restoreModal: () => void;
  closeModal: () => void;
  startDownload: (params: StartJobParams) => Promise<void>;
  cancelDownload: () => void;
  dismissWidget: () => void;
  clearIdleJob: () => void;
}

const DownloadContext = createContext<DownloadContextValue | null>(null);

export const getDownloadMovieKey = (movie: any): string =>
  String(movie?.slug || movie?.id || movie?.name || 'unknown');

export const getCompletedEpisodeKey = (movie: any, epSlug: string): string =>
  `${getDownloadMovieKey(movie)}::${epSlug}`;

export function DownloadProvider({ children }: { children: ReactNode }) {
  const [target, setTarget] = useState<DownloadModalTarget | null>(null);
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [isMinimized, setIsMinimized] = useState(false);
  const [activeJob, setActiveJob] = useState<ActiveDownloadJob | null>(null);
  const [completedKeys, setCompletedKeys] = useState<Record<string, boolean>>({});

  const abortControllerRef = useRef<AbortController | null>(null);

  const isDownloading =
    activeJob?.progress.status === 'downloading' || activeJob?.progress.status === 'saving';

  const openDownloadModal = useCallback((nextTarget: DownloadModalTarget) => {
    setTarget(nextTarget);
    setIsModalOpen(true);
    setIsMinimized(false);
  }, []);

  const minimizeModal = useCallback(() => {
    setIsModalOpen(false);
    setIsMinimized(true);
  }, []);

  const restoreModal = useCallback(() => {
    setIsModalOpen(true);
    setIsMinimized(false);
  }, []);

  const closeModal = useCallback(() => {
    // If actively downloading, automatically minimize instead of losing progress
    if (
      activeJob?.progress.status === 'downloading' ||
      activeJob?.progress.status === 'saving'
    ) {
      setIsModalOpen(false);
      setIsMinimized(true);
      return;
    }
    setIsModalOpen(false);
    setIsMinimized(false);
  }, [activeJob?.progress.status]);

  const dismissWidget = useCallback(() => {
    if (
      activeJob?.progress.status === 'downloading' ||
      activeJob?.progress.status === 'saving'
    ) {
      return;
    }
    setIsMinimized(false);
    setActiveJob(null);
  }, [activeJob?.progress.status]);

  const clearIdleJob = useCallback(() => {
    if (
      activeJob?.progress.status === 'downloading' ||
      activeJob?.progress.status === 'saving'
    ) {
      return;
    }
    setActiveJob(null);
  }, [activeJob?.progress.status]);

  const cancelDownload = useCallback(() => {
    abortControllerRef.current?.abort();
  }, []);

  const startDownload = useCallback(
    async ({ movie, episodeName, episodeSlug, playlist, format, skipAds }: StartJobParams) => {
      if (
        activeJob?.progress.status === 'downloading' ||
        activeJob?.progress.status === 'saving'
      ) {
        return;
      }

      const effectiveFormat: DownloadFormat = playlist.isFmp4 ? 'mp4' : format;
      const filename = buildSafeFilename(movie?.name || 'phim', episodeName, effectiveFormat);

      // Must be called synchronously inside the user click gesture
      let fileHandle = null;
      if (supportsFileSystemAccess()) {
        try {
          fileHandle = await requestSaveFileHandle(filename, effectiveFormat);
        } catch (err: any) {
          if (err?.name === 'AbortError') {
            return;
          }
          fileHandle = null;
        }
      }

      const controller = new AbortController();
      abortControllerRef.current = controller;

      const movieKey = getDownloadMovieKey(movie);
      const finalName = fileHandle?.name || filename;
      const isProxied = playlist.masterUrl.includes('/api/proxy/hls');

      setActiveJob({
        movieKey,
        movieName: movie?.name || 'Phim',
        episodeName,
        episodeSlug,
        posterUrl: movie?.thumb_url || movie?.poster_url || '',
        format: effectiveFormat,
        progress: {
          ...INITIAL_DOWNLOAD_PROGRESS,
          status: 'downloading',
          filename: finalName,
          usedDirectDisk: Boolean(fileHandle),
        },
      });

      try {
        await downloadHlsVideo({
          playlist,
          filename: finalName,
          format: effectiveFormat,
          skipAds,
          concurrency: isProxied ? 4 : 6,
          fileHandle,
          signal: controller.signal,
          onProgress: (p) => {
            setActiveJob((prev) => (prev ? { ...prev, progress: p } : prev));
          },
        });

        if (!controller.signal.aborted) {
          const doneKey = getCompletedEpisodeKey(movie, episodeSlug);
          setCompletedKeys((prev) => ({ ...prev, [doneKey]: true }));
        }
      } catch (err: any) {
        if (err?.name === 'AbortError' || controller.signal.aborted) return;
        setActiveJob((prev) =>
          prev
            ? {
                ...prev,
                progress: {
                  ...prev.progress,
                  status: 'error',
                  errorMessage:
                    err?.message ||
                    'Quá trình tải bị gián đoạn. Vui lòng thử lại hoặc đổi máy chủ.',
                },
              }
            : prev
        );
      }
    },
    [activeJob?.progress.status]
  );

  return (
    <DownloadContext.Provider
      value={{
        target,
        isModalOpen,
        isMinimized,
        activeJob,
        isDownloading,
        completedKeys,
        openDownloadModal,
        minimizeModal,
        restoreModal,
        closeModal,
        startDownload,
        cancelDownload,
        dismissWidget,
        clearIdleJob,
      }}
    >
      {children}
    </DownloadContext.Provider>
  );
}

export function useDownload(): DownloadContextValue {
  const ctx = useContext(DownloadContext);
  if (!ctx) {
    throw new Error('useDownload must be used within a DownloadProvider');
  }
  return ctx;
}
