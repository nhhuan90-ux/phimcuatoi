import { useState, useEffect, useRef, useMemo } from 'react';
import {
  Download,
  X,
  Minimize2,
  CheckCircle2,
  AlertTriangle,
  Loader2,
  Copy,
  Check,
  ExternalLink,
  HardDrive,
  ShieldCheck,
  Terminal,
  Search,
  RefreshCw,
} from 'lucide-react';
import {
  resolveEpisodeSource,
  extractM3u8FromEpisode,
  loadHlsPlaylist,
  supportsFileSystemAccess,
  formatBytes,
  formatDuration,
  buildFfmpegCommand,
  resolveAbsoluteUrl,
  HlsPlaylistInfo,
  DownloadFormat,
  ResolvedEpisodeSource,
} from '../utils/downloader';
import {
  useDownload,
  getDownloadMovieKey,
  getCompletedEpisodeKey,
} from '../contexts/DownloadContext';

export default function DownloadModal() {
  const {
    target,
    isModalOpen,
    activeJob,
    isDownloading,
    completedKeys,
    minimizeModal,
    closeModal,
    startDownload,
    cancelDownload,
    clearIdleJob,
  } = useDownload();

  const movie = target?.movie;
  const initialEpisodeSlug = target?.initialEpisodeSlug;
  const initialServerIdx = target?.initialServerIdx ?? 0;

  const servers: any[] = useMemo(
    () => (Array.isArray(movie?.episodes) ? movie.episodes : []),
    [movie]
  );

  // Pick a default server that ideally has direct M3U8 links
  const defaultServerIdx = useMemo(() => {
    if (servers.length === 0) return 0;
    const validInit =
      initialServerIdx >= 0 && initialServerIdx < servers.length ? initialServerIdx : 0;
    const initItems = servers[validInit]?.items || [];
    const initEp =
      (initialEpisodeSlug
        ? initItems.find((i: any) => i.slug === initialEpisodeSlug)
        : initItems[0]) || initItems[0];
    if (extractM3u8FromEpisode(initEp)) return validInit;

    const firstDownloadable = servers.findIndex((srv) =>
      srv?.items?.some((ep: any) => Boolean(extractM3u8FromEpisode(ep)))
    );
    return firstDownloadable >= 0 ? firstDownloadable : validInit;
  }, [servers, initialServerIdx, initialEpisodeSlug]);

  const [selectedServerIdx, setSelectedServerIdx] = useState<number>(defaultServerIdx);
  const [selectedEpSlug, setSelectedEpSlug] = useState<string>(initialEpisodeSlug || '');
  const [epSearch, setEpSearch] = useState('');
  const [qualityIdx, setQualityIdx] = useState<number>(0);
  const [format, setFormat] = useState<DownloadFormat>('mp4');
  const [skipAds, setSkipAds] = useState<boolean>(true);
  const [showAdvanced, setShowAdvanced] = useState<boolean>(false);

  const [resolvedSource, setResolvedSource] = useState<ResolvedEpisodeSource | null>(null);
  const [playlistInfo, setPlaylistInfo] = useState<HlsPlaylistInfo | null>(null);
  const [parseLoading, setParseLoading] = useState<boolean>(false);
  const [parseError, setParseError] = useState<string | null>(null);
  const [copiedType, setCopiedType] = useState<'m3u8' | 'ffmpeg' | null>(null);

  const parseAbortRef = useRef<AbortController | null>(null);
  const lastTargetRef = useRef<typeof target>(null);

  // Sync defaults only when target changes (not when restoring a minimized modal for the same target)
  useEffect(() => {
    if (!isModalOpen || !target) return;
    if (lastTargetRef.current === target) return;
    lastTargetRef.current = target;

    setSelectedServerIdx(defaultServerIdx);
    const srvItems = servers[defaultServerIdx]?.items || [];
    const matched =
      (initialEpisodeSlug && srvItems.find((ep: any) => ep.slug === initialEpisodeSlug)) ||
      srvItems[0];
    setSelectedEpSlug(matched?.slug || initialEpisodeSlug || '');
    setQualityIdx(0);
    setParseError(null);
    setEpSearch('');
  }, [isModalOpen, target, defaultServerIdx, initialEpisodeSlug, servers]);

  // Escape minimizes if actively downloading, otherwise closes
  useEffect(() => {
    if (!isModalOpen) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (isDownloading) {
          minimizeModal();
        } else {
          closeModal();
        }
      }
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [isModalOpen, isDownloading, minimizeModal, closeModal]);

  // Abort playlist parse if modal unmounts
  useEffect(() => {
    return () => {
      parseAbortRef.current?.abort();
    };
  }, []);

  // Resolve and parse M3U8 playlist whenever selected server/episode/quality changes
  useEffect(() => {
    if (!isModalOpen || !movie) return;

    parseAbortRef.current?.abort();
    const controller = new AbortController();
    parseAbortRef.current = controller;

    const source = resolveEpisodeSource(movie, selectedEpSlug, selectedServerIdx);
    setResolvedSource(source);
    setPlaylistInfo(null);
    setParseError(null);

    if (!source.m3u8Url) {
      setParseLoading(false);
      return;
    }

    setParseLoading(true);
    loadHlsPlaylist(source.m3u8Url, qualityIdx, controller.signal)
      .then((info) => {
        if (!controller.signal.aborted) {
          setPlaylistInfo(info);
          if (info.isFmp4) {
            setFormat('mp4');
          }
        }
      })
      .catch((err: any) => {
        if (err?.name === 'AbortError' || controller.signal.aborted) return;
        setParseError(
          err?.message || 'Không thể phân tích luồng video. Có thể máy chủ chặn tải trực tiếp.'
        );
      })
      .finally(() => {
        if (!controller.signal.aborted) {
          setParseLoading(false);
        }
      });

    return () => controller.abort();
  }, [isModalOpen, movie, selectedEpSlug, selectedServerIdx, qualityIdx]);

  if (!isModalOpen || !movie) return null;

  const currentServer = servers[selectedServerIdx];
  const currentEpisodes: any[] = Array.isArray(currentServer?.items) ? currentServer.items : [];
  const filteredEpisodes = epSearch.trim()
    ? currentEpisodes.filter((ep) =>
        `${ep.name} ${ep.slug}`.toLowerCase().includes(epSearch.trim().toLowerCase())
      )
    : currentEpisodes;

  const currentMovieKey = getDownloadMovieKey(movie);
  const isDifferentMovieDownloading =
    Boolean(isDownloading && activeJob && activeJob.movieKey !== currentMovieKey);
  const progress = activeJob?.progress;

  const handleServerChange = (idx: number) => {
    if (isDownloading) return;
    setSelectedServerIdx(idx);
    const nextItems = servers[idx]?.items || [];
    const sameEp = nextItems.find((ep: any) => ep.slug === selectedEpSlug);
    setSelectedEpSlug(sameEp ? sameEp.slug : nextItems[0]?.slug || '');
    setQualityIdx(0);
    clearIdleJob();
  };

  const handleEpisodeChange = (epSlug: string) => {
    if (isDownloading) return;
    setSelectedEpSlug(epSlug);
    setQualityIdx(0);
    clearIdleJob();
  };

  const handleStartDownload = async () => {
    if (!playlistInfo || !resolvedSource || isDownloading) return;
    await startDownload({
      movie,
      episodeName: resolvedSource.episodeName,
      episodeSlug: resolvedSource.episodeSlug,
      playlist: playlistInfo,
      format,
      skipAds,
    });
  };

  const handleCopy = async (text: string, type: 'm3u8' | 'ffmpeg') => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedType(type);
      setTimeout(() => setCopiedType(null), 2000);
    } catch {
      const ta = document.createElement('textarea');
      ta.value = text;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      document.body.removeChild(ta);
      setCopiedType(type);
      setTimeout(() => setCopiedType(null), 2000);
    }
  };

  const handleRetryParse = () => {
    if (!resolvedSource?.m3u8Url) return;
    parseAbortRef.current?.abort();
    const controller = new AbortController();
    parseAbortRef.current = controller;
    setParseLoading(true);
    setParseError(null);
    loadHlsPlaylist(resolvedSource.m3u8Url, qualityIdx, controller.signal)
      .then((info) => {
        if (!controller.signal.aborted) setPlaylistInfo(info);
      })
      .catch((err: any) => {
        if (err?.name === 'AbortError' || controller.signal.aborted) return;
        setParseError(err?.message || 'Không thể phân tích luồng video.');
      })
      .finally(() => {
        if (!controller.signal.aborted) setParseLoading(false);
      });
  };

  const hasDirectDisk = supportsFileSystemAccess();
  const isLargeBlobWarning =
    !hasDirectDisk && playlistInfo && playlistInfo.estimatedSizeBytes > 750 * 1024 * 1024;
  const activeSegmentCount = playlistInfo
    ? skipAds
      ? playlistInfo.segments.length - playlistInfo.adSegmentCount
      : playlistInfo.segments.length
    : 0;

  return (
    <div
      className="fixed inset-0 z-[120] flex items-center justify-center p-3 sm:p-4 bg-black/85 backdrop-blur-sm"
      onClick={(e) => {
        if (e.target === e.currentTarget) {
          if (isDownloading) minimizeModal();
          else closeModal();
        }
      }}
    >
      <div className="bg-[#141414] border border-gray-800 rounded-2xl w-full max-w-2xl max-h-[90vh] flex flex-col overflow-hidden shadow-2xl shadow-black/80 text-white">
        {/* Header */}
        <div className="flex items-center gap-4 p-4 sm:p-5 border-b border-gray-800 bg-[#1a1a1a]">
          {(movie.thumb_url || movie.poster_url) && (
            <img
              src={movie.thumb_url || movie.poster_url}
              alt={movie.name}
              className="w-12 h-16 rounded-lg object-cover flex-shrink-0 border border-gray-700"
            />
          )}
          <div className="min-w-0 flex-grow">
            <div className="flex items-center gap-2">
              <Download size={18} className="text-red-500 flex-shrink-0" />
              <h3 className="text-base sm:text-lg font-bold truncate">Tải phim về máy</h3>
            </div>
            <p className="text-sm text-gray-300 truncate mt-0.5">{movie.name}</p>
            {resolvedSource?.episodeName && (
              <span className="inline-block mt-1 text-xs font-semibold px-2 py-0.5 rounded bg-red-600/20 text-red-400 border border-red-600/30">
                Tập: {resolvedSource.episodeName}
              </span>
            )}
          </div>

          <div className="flex items-center gap-1.5 flex-shrink-0">
            {isDownloading && (
              <button
                type="button"
                data-focusable="true"
                onClick={minimizeModal}
                className="px-2.5 py-1.5 rounded-lg bg-emerald-600/20 hover:bg-emerald-600 text-emerald-300 hover:text-white border border-emerald-600/40 focus:ring-2 focus:ring-emerald-400 outline-none transition-colors text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
                title="Ẩn khung tải xuống góc màn hình để tiếp tục xem phim"
              >
                <Minimize2 size={14} />
                <span className="hidden sm:inline">Ẩn chạy nền</span>
              </button>
            )}
            <button
              type="button"
              data-focusable="true"
              onClick={closeModal}
              className="p-2 rounded-lg text-gray-400 hover:text-white hover:bg-gray-800 focus:ring-2 focus:ring-red-500 outline-none transition-colors cursor-pointer"
              title={isDownloading ? 'Ẩn xuống góc màn hình (tiếp tục tải nền)' : 'Đóng'}
            >
              <X size={20} />
            </button>
          </div>
        </div>

        {/* Scrollable Body */}
        <div className="p-4 sm:p-5 overflow-y-auto space-y-5">
          {/* Active Download Progress / Status (shown at top if downloading another movie) */}
          {activeJob && progress && progress.status !== 'idle' && (
            <div className="bg-[#1b1b1b] border border-gray-800 rounded-xl p-4 space-y-3">
              {isDifferentMovieDownloading && (
                <div className="text-xs text-amber-300 bg-amber-500/10 border border-amber-500/25 rounded-lg px-3 py-2">
                  Đang tải nền: <strong>{activeJob.movieName}</strong>
                  {activeJob.episodeName && activeJob.episodeName.toLowerCase() !== 'full'
                    ? ` - Tập ${activeJob.episodeName}`
                    : ''}
                  . Bạn có thể bấm <strong>Ẩn &amp; xem phim tiếp</strong> hoặc hủy để tải phim này.
                </div>
              )}

              {(progress.status === 'downloading' || progress.status === 'saving') && (
                <>
                  <div className="flex items-center justify-between text-sm">
                    <span className="font-semibold flex items-center gap-2 text-white">
                      <Loader2 size={16} className="animate-spin text-red-500" />
                      {progress.status === 'saving'
                        ? 'Đang hoàn tất lưu file vào máy...'
                        : 'Đang tải xuống...'}
                    </span>
                    <span className="font-bold text-red-400">{progress.percent}%</span>
                  </div>

                  <div className="w-full h-2.5 bg-gray-800 rounded-full overflow-hidden">
                    <div
                      className="h-full bg-gradient-to-r from-red-600 to-red-400 transition-all duration-200 rounded-full"
                      style={{ width: `${progress.percent}%` }}
                    />
                  </div>

                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs text-gray-300">
                    <div>
                      <span className="text-gray-500 block">Phân đoạn</span>
                      <span>
                        {progress.downloadedSegments} / {progress.totalSegments}
                      </span>
                    </div>
                    <div>
                      <span className="text-gray-500 block">Đã tải</span>
                      <span>
                        {formatBytes(progress.downloadedBytes)} / ~
                        {formatBytes(progress.estimatedTotalBytes)}
                      </span>
                    </div>
                    <div>
                      <span className="text-gray-500 block">Tốc độ</span>
                      <span>{formatBytes(progress.speedBytesPerSec)}/s</span>
                    </div>
                    <div>
                      <span className="text-gray-500 block">Còn lại</span>
                      <span>~{formatDuration(progress.etaSeconds)}</span>
                    </div>
                  </div>
                </>
              )}

              {progress.status === 'completed' && (
                <div className="flex items-start gap-3 text-emerald-400">
                  <CheckCircle2 size={22} className="flex-shrink-0 mt-0.5" />
                  <div className="text-sm">
                    <p className="font-bold">Tải xuống hoàn tất!</p>
                    <p className="text-xs text-gray-300 mt-1 break-all">
                      Tên file: <span className="text-white font-medium">{progress.filename}</span>{' '}
                      ({formatBytes(progress.writtenBytes || progress.downloadedBytes)})
                    </p>
                    {progress.skippedSegments && progress.skippedSegments > 0 ? (
                      <p className="text-xs text-amber-300 mt-1">
                        Đã tự động bỏ qua {progress.skippedSegments} phân đoạn bị lỗi 404 từ máy chủ gốc.
                      </p>
                    ) : null}
                    <p className="text-xs text-gray-400 mt-1">
                      {progress.filename?.endsWith('.mp4')
                        ? 'File .mp4 tương thích trực tiếp trên Windows, macOS, iPhone, Android và Smart TV.'
                        : 'File .ts phát mượt trên Windows Media Player, VLC, MX Player, Infuse.'}
                    </p>
                  </div>
                </div>
              )}

              {progress.status === 'cancelled' && (
                <div className="flex items-center gap-2 text-sm text-amber-400">
                  <AlertTriangle size={18} />
                  <span>Đã hủy quá trình tải xuống.</span>
                </div>
              )}

              {progress.status === 'error' && (
                <div className="flex items-start gap-3 text-red-400">
                  <AlertTriangle size={20} className="flex-shrink-0 mt-0.5" />
                  <div className="text-sm">
                    <p className="font-semibold">Tải xuống thất bại</p>
                    <p className="text-xs text-gray-400 mt-1">{progress.errorMessage}</p>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Server Selection */}
          {servers.length > 1 && (
            <div>
              <label className="block text-xs font-semibold uppercase tracking-wider text-gray-400 mb-2">
                Chọn máy chủ
              </label>
              <div className="flex flex-wrap gap-2">
                {servers.map((srv, idx) => {
                  const hasM3u8 = srv?.items?.some((ep: any) => Boolean(extractM3u8FromEpisode(ep)));
                  const isActive = idx === selectedServerIdx;
                  return (
                    <button
                      key={idx}
                      data-focusable="true"
                      disabled={isDownloading}
                      onClick={() => handleServerChange(idx)}
                      className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-colors flex items-center gap-1.5 disabled:opacity-50 focus:ring-2 focus:ring-red-500 outline-none cursor-pointer ${
                        isActive
                          ? 'bg-red-600 text-white shadow-md shadow-red-600/20'
                          : 'bg-[#242424] text-gray-300 hover:bg-gray-700'
                      }`}
                    >
                      <span
                        className={`w-2 h-2 rounded-full ${
                          hasM3u8 ? 'bg-emerald-400' : 'bg-gray-500'
                        }`}
                        title={hasM3u8 ? 'Hỗ trợ tải trực tiếp' : 'Chỉ có link nhúng'}
                      />
                      {srv.server_name || `Server ${idx + 1}`}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* Episode Selection (for multi-episode series) */}
          {currentEpisodes.length > 1 && (
            <div>
              <div className="flex items-center justify-between gap-2 mb-2">
                <label className="text-xs font-semibold uppercase tracking-wider text-gray-400">
                  Chọn tập ({currentEpisodes.length} tập)
                </label>
                {currentEpisodes.length > 24 && (
                  <div className="relative w-40">
                    <Search
                      size={13}
                      className="absolute left-2.5 top-1/2 -translate-y-1/2 text-gray-400"
                    />
                    <input
                      type="text"
                      value={epSearch}
                      onChange={(e) => setEpSearch(e.target.value)}
                      placeholder="Tìm tập..."
                      disabled={isDownloading}
                      className="w-full bg-[#242424] text-xs text-white pl-7 pr-2 py-1 rounded-md border border-gray-700 focus:outline-none focus:border-red-500"
                    />
                  </div>
                )}
              </div>
              <div className="grid grid-cols-5 sm:grid-cols-7 md:grid-cols-8 gap-1.5 max-h-36 overflow-y-auto pr-1">
                {filteredEpisodes.map((ep: any, idx: number) => {
                  const isSelected = ep.slug === selectedEpSlug;
                  const isDone = Boolean(completedKeys[getCompletedEpisodeKey(movie, ep.slug)]);
                  return (
                    <button
                      key={`${ep.slug}-${idx}`}
                      data-focusable="true"
                      disabled={isDownloading}
                      onClick={() => handleEpisodeChange(ep.slug)}
                      className={`relative py-1.5 px-2 rounded text-xs font-semibold transition-colors truncate disabled:opacity-50 focus:ring-2 focus:ring-red-500 outline-none cursor-pointer ${
                        isSelected
                          ? 'bg-red-600 text-white'
                          : isDone
                          ? 'bg-emerald-900/40 text-emerald-300 border border-emerald-700/50 hover:bg-emerald-800/50'
                          : 'bg-[#242424] text-gray-300 hover:bg-gray-700'
                      }`}
                    >
                      {ep.name}
                      {isDone && (
                        <CheckCircle2 size={10} className="inline-block ml-1 text-emerald-400" />
                      )}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* Source & Stream Info */}
          <div className="bg-[#1b1b1b] border border-gray-800 rounded-xl p-4 space-y-3">
            {parseLoading ? (
              <div className="flex items-center gap-3 py-4 justify-center text-gray-300">
                <Loader2 size={20} className="animate-spin text-red-500" />
                <span className="text-sm">Đang kiểm tra nguồn video và độ phân giải...</span>
              </div>
            ) : !resolvedSource?.m3u8Url ? (
              <div className="space-y-3">
                <div className="flex items-start gap-3 text-amber-400">
                  <AlertTriangle size={20} className="flex-shrink-0 mt-0.5" />
                  <div className="text-sm">
                    <p className="font-semibold">Phim này hiện chỉ có trình phát nhúng (Embed)</p>
                    <p className="text-gray-400 text-xs mt-1 leading-relaxed">
                      Nguồn phát này không cung cấp luồng video trực tiếp (.m3u8). Bạn có thể mở
                      trình phát gốc bằng trình duyệt Cốc Cốc, IDM (máy tính) hoặc 1DM (điện thoại)
                      để tải về máy.
                    </p>
                  </div>
                </div>
                {resolvedSource?.embedUrl && (
                  <a
                    href={resolvedSource.embedUrl.replace(/^http:\/\//i, 'https://')}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-2 px-4 py-2 bg-red-600 hover:bg-red-700 text-white rounded-lg text-sm font-semibold transition-colors"
                  >
                    <ExternalLink size={16} />
                    Mở nguồn phát gốc
                  </a>
                )}
              </div>
            ) : parseError ? (
              <div className="space-y-3">
                <div className="flex items-start gap-3 text-red-400">
                  <AlertTriangle size={20} className="flex-shrink-0 mt-0.5" />
                  <div className="text-sm">
                    <p className="font-semibold">Không thể kết nối luồng video</p>
                    <p className="text-gray-400 text-xs mt-1">{parseError}</p>
                  </div>
                </div>
                <div className="flex flex-wrap gap-2">
                  <button
                    onClick={handleRetryParse}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-[#2b2b2b] hover:bg-gray-700 text-white rounded-lg text-xs font-medium cursor-pointer"
                  >
                    <RefreshCw size={14} /> Thử lại
                  </button>
                  <button
                    onClick={() => handleCopy(resolveAbsoluteUrl(resolvedSource.m3u8Url!), 'm3u8')}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-[#2b2b2b] hover:bg-gray-700 text-white rounded-lg text-xs font-medium cursor-pointer"
                  >
                    {copiedType === 'm3u8' ? <Check size={14} /> : <Copy size={14} />}
                    {copiedType === 'm3u8' ? 'Đã chép link M3U8' : 'Sao chép link M3U8'}
                  </button>
                </div>
              </div>
            ) : playlistInfo ? (
              <>
                {resolvedSource.matchedFromFallbackServer && (
                  <div className="text-xs text-emerald-400 bg-emerald-500/10 border border-emerald-500/20 rounded-lg px-3 py-2">
                    Đã tự động chuyển sang nguồn tải trực tiếp từ{' '}
                    <span className="font-semibold">{resolvedSource.serverName}</span>.
                  </div>
                )}

                {/* Format selector & Quality selector */}
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <label className="block text-xs text-gray-400 mb-1.5">Định dạng file</label>
                    <div className="inline-flex rounded-lg bg-[#121212] p-0.5 border border-gray-800">
                      <button
                        type="button"
                        data-focusable="true"
                        disabled={isDownloading}
                        onClick={() => setFormat('mp4')}
                        className={`px-3 py-1 rounded-md text-xs font-semibold transition-colors disabled:opacity-50 focus:ring-2 focus:ring-red-500 outline-none cursor-pointer ${
                          format === 'mp4' || playlistInfo.isFmp4
                            ? 'bg-red-600 text-white'
                            : 'text-gray-400 hover:text-white'
                        }`}
                      >
                        {playlistInfo.isFmp4 ? 'MP4 (Gốc - fMP4)' : 'MP4 (Thông dụng)'}
                      </button>
                      {!playlistInfo.isFmp4 && (
                        <button
                          type="button"
                          data-focusable="true"
                          disabled={isDownloading}
                          onClick={() => setFormat('ts')}
                          className={`px-3 py-1 rounded-md text-xs font-semibold transition-colors disabled:opacity-50 focus:ring-2 focus:ring-red-500 outline-none cursor-pointer ${
                            format === 'ts'
                              ? 'bg-red-600 text-white'
                              : 'text-gray-400 hover:text-white'
                          }`}
                        >
                          TS (Gốc)
                        </button>
                      )}
                    </div>
                  </div>

                  {playlistInfo.qualities.length > 1 && (
                    <div>
                      <label className="block text-xs text-gray-400 mb-1.5">Chất lượng video</label>
                      <div className="flex flex-wrap gap-2">
                        {playlistInfo.qualities.map((q, idx) => (
                          <button
                            key={idx}
                            data-focusable="true"
                            disabled={isDownloading}
                            onClick={() => setQualityIdx(idx)}
                            className={`px-3 py-1 rounded-lg text-xs font-semibold transition-colors disabled:opacity-50 focus:ring-2 focus:ring-red-500 outline-none cursor-pointer ${
                              idx === qualityIdx
                                ? 'bg-red-600 text-white'
                                : 'bg-[#2a2a2a] text-gray-300 hover:bg-gray-700'
                            }`}
                          >
                            {q.label}
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                </div>

                {/* Metadata summary */}
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
                  <div className="bg-[#121212] rounded-lg p-2.5 border border-gray-800/80">
                    <span className="text-gray-400 block">Chất lượng</span>
                    <span className="font-bold text-white mt-0.5 block">
                      {playlistInfo.qualities[playlistInfo.selectedQualityIndex]?.label || 'Gốc'}
                    </span>
                  </div>
                  <div className="bg-[#121212] rounded-lg p-2.5 border border-gray-800/80">
                    <span className="text-gray-400 block">Thời lượng</span>
                    <span className="font-bold text-white mt-0.5 block">
                      {formatDuration(playlistInfo.totalDuration)}
                    </span>
                  </div>
                  <div className="bg-[#121212] rounded-lg p-2.5 border border-gray-800/80">
                    <span className="text-gray-400 block">Ước tính</span>
                    <span className="font-bold text-white mt-0.5 block">
                      ~{formatBytes(playlistInfo.estimatedSizeBytes)}
                    </span>
                  </div>
                  <div className="bg-[#121212] rounded-lg p-2.5 border border-gray-800/80">
                    <span className="text-gray-400 block">Phân đoạn</span>
                    <span className="font-bold text-white mt-0.5 block">
                      {activeSegmentCount} đoạn
                    </span>
                  </div>
                </div>

                {/* Ad-skip toggle & disk mode badge */}
                <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                  {playlistInfo.adSegmentCount > 0 ? (
                    <label className="inline-flex items-center gap-2 text-xs text-gray-300 cursor-pointer select-none">
                      <input
                        type="checkbox"
                        checked={skipAds}
                        disabled={isDownloading}
                        onChange={(e) => setSkipAds(e.target.checked)}
                        className="accent-red-600 w-3.5 h-3.5 rounded"
                      />
                      <ShieldCheck size={14} className="text-emerald-400" />
                      Tự động lọc {playlistInfo.adSegmentCount} đoạn quảng cáo chèn giữa phim
                    </label>
                  ) : (
                    <span className="text-xs text-gray-400">
                      {format === 'mp4'
                        ? 'Tự động đóng gói chuẩn MP4 — phát trực tiếp trên mọi thiết bị'
                        : 'Định dạng gốc MPEG-TS (.ts) — không xử lý lại'}
                    </span>
                  )}

                  {hasDirectDisk && (
                    <span className="inline-flex items-center gap-1 text-[11px] font-medium text-emerald-400 bg-emerald-500/10 border border-emerald-500/20 px-2 py-0.5 rounded-full">
                      <HardDrive size={12} /> Lưu trực tiếp ổ cứng
                    </span>
                  )}
                </div>

                {isLargeBlobWarning && (
                  <div className="flex items-start gap-2 text-xs text-amber-300 bg-amber-500/10 border border-amber-500/20 rounded-lg p-2.5">
                    <AlertTriangle size={15} className="flex-shrink-0 mt-0.5" />
                    <span>
                      Dung lượng phim khá lớn (~{formatBytes(playlistInfo.estimatedSizeBytes)}).
                      Trên trình duyệt di động/Safari, nếu bị giới hạn bộ nhớ bạn có thể mở mục{' '}
                      <strong>Tùy chọn nâng cao</strong> bên dưới để chép link M3U8 tải qua 1DM /
                      VLC.
                    </span>
                  </div>
                )}
              </>
            ) : null}
          </div>

          {/* Advanced Options (Copy M3U8 / FFmpeg MP4 command) */}
          {resolvedSource?.m3u8Url && (
            <div className="border-t border-gray-800/80 pt-3">
              <button
                type="button"
                onClick={() => setShowAdvanced((v) => !v)}
                className="text-xs text-gray-400 hover:text-white transition-colors flex items-center gap-1.5 cursor-pointer"
              >
                <Terminal size={13} />
                {showAdvanced
                  ? 'Ẩn tùy chọn nâng cao (M3U8 / FFmpeg MP4)'
                  : 'Tùy chọn nâng cao (Link M3U8 cho IDM, 1DM, VLC, FFmpeg MP4)'}
              </button>

              {showAdvanced && (
                <div className="mt-3 space-y-2.5 bg-[#101010] border border-gray-800 rounded-xl p-3">
                  <div>
                    <div className="flex items-center justify-between mb-1">
                      <span className="text-[11px] font-medium text-gray-400">
                        Link luồng trực tiếp (M3U8)
                      </span>
                      <button
                        type="button"
                        onClick={() => handleCopy(resolveAbsoluteUrl(resolvedSource.m3u8Url!), 'm3u8')}
                        className="text-xs text-red-400 hover:text-red-300 flex items-center gap-1 font-medium cursor-pointer"
                      >
                        {copiedType === 'm3u8' ? <Check size={13} /> : <Copy size={13} />}
                        {copiedType === 'm3u8' ? 'Đã sao chép!' : 'Sao chép'}
                      </button>
                    </div>
                    <div className="text-[11px] font-mono text-gray-300 bg-[#1a1a1a] px-2.5 py-1.5 rounded border border-gray-800 truncate">
                      {resolveAbsoluteUrl(resolvedSource.m3u8Url)}
                    </div>
                  </div>

                  <div>
                    <div className="flex items-center justify-between mb-1">
                      <span className="text-[11px] font-medium text-gray-400">
                        Lệnh FFmpeg (Lưu sang MP4 không giảm chất lượng)
                      </span>
                      <button
                        type="button"
                        onClick={() =>
                          handleCopy(
                            buildFfmpegCommand(
                              resolvedSource.m3u8Url!,
                              movie.name,
                              resolvedSource.episodeName
                            ),
                            'ffmpeg'
                          )
                        }
                        className="text-xs text-red-400 hover:text-red-300 flex items-center gap-1 font-medium cursor-pointer"
                      >
                        {copiedType === 'ffmpeg' ? <Check size={13} /> : <Copy size={13} />}
                        {copiedType === 'ffmpeg' ? 'Đã sao chép!' : 'Sao chép'}
                      </button>
                    </div>
                    <div className="text-[11px] font-mono text-gray-300 bg-[#1a1a1a] px-2.5 py-1.5 rounded border border-gray-800 truncate">
                      {buildFfmpegCommand(
                        resolvedSource.m3u8Url,
                        movie.name,
                        resolvedSource.episodeName
                      )}
                    </div>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>

        {/* Footer Actions */}
        <div className="flex flex-wrap items-center justify-end gap-3 p-4 border-t border-gray-800 bg-[#1a1a1a]">
          {isDownloading ? (
            <>
              <button
                type="button"
                data-focusable="true"
                onClick={cancelDownload}
                className="px-4 py-2.5 rounded-lg bg-[#2b2b2b] hover:bg-red-700/80 focus:ring-2 focus:ring-red-500 outline-none text-gray-200 hover:text-white text-sm font-medium transition-colors cursor-pointer"
              >
                Hủy tải xuống
              </button>
              <button
                type="button"
                data-focusable="true"
                onClick={minimizeModal}
                className="px-5 py-2.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 focus:ring-2 focus:ring-white outline-none text-white text-sm font-bold transition-colors shadow-lg shadow-emerald-600/25 flex items-center gap-2 cursor-pointer"
              >
                <Minimize2 size={16} />
                Ẩn &amp; xem phim tiếp
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                data-focusable="true"
                onClick={closeModal}
                className="px-4 py-2.5 rounded-lg bg-[#2b2b2b] hover:bg-gray-700 focus:ring-2 focus:ring-red-500 outline-none text-gray-200 text-sm font-medium transition-colors cursor-pointer"
              >
                Đóng
              </button>
              {playlistInfo && (
                <button
                  type="button"
                  data-focusable="true"
                  onClick={handleStartDownload}
                  className="px-6 py-2.5 rounded-lg bg-red-600 hover:bg-red-700 focus:ring-2 focus:ring-white outline-none text-white text-sm font-bold transition-colors shadow-lg shadow-red-600/25 flex items-center gap-2 cursor-pointer"
                >
                  <Download size={17} />
                  {progress?.status === 'completed'
                    ? 'Tải lại tập này'
                    : progress?.status === 'error'
                    ? 'Thử tải lại'
                    : 'Tải về máy ngay'}
                </button>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
