import { useState, useEffect, useMemo } from 'react';
import { useSearchParams, useNavigate } from 'react-router-dom';
import { ArrowLeft, AlertCircle, RefreshCw, Info, ExternalLink, Play, Download } from 'lucide-react';
import VideoPlayer from '../components/VideoPlayer';
import { useDownload } from '../contexts/DownloadContext';

const PHIM18_API = import.meta.env.VITE_PHIM18_API || '';
const SOURCE_NAMES: Record<string, string> = {
  javhdz: 'JAVHDz', vlxx: 'VLXX', javsub: 'JAVSub',
  javtiful: 'JavTiful', subjav: 'SubJAV'
};


interface MovieData {
  id: string;
  title: string;
  source: string;
  tag?: string;
  views?: string;
  img?: string;
  link?: string;
  videoUrl?: string;
  embedUrl?: string;
  embedUrls?: { url: string; label?: string }[];
}

interface VideoPayload {
  videoUrl?: string;
  url?: string;
  type?: 'hls' | 'iframe';
  error?: string;
}


async function fetchStaticMovieDetail(source: string, id: string) {
  try {
    const filename = source === 'all' ? 'movies_all.json' : `movies_${source}.json`;
    const res = await fetch(`/data/${filename}?t=${Date.now()}`);
    if (res.ok) {
      const text = await res.text();
      if (text.startsWith('[') || text.startsWith('{')) {
        const parsed = JSON.parse(text);
        const list = Array.isArray(parsed) ? parsed : (parsed[source] || parsed.all || []);
        const found = list.find((m: any) => m.id === id);
        if (found) return found;
      }
    }
  } catch (e) {}

  try {
    const ghUrl = `https://raw.githubusercontent.com/nhhuan90-ux/phimcuatoi/main/server/movies.json?t=${Date.now()}`;
    const ghRes = await fetch(ghUrl);
    if (ghRes.ok) {
      const ghData = await ghRes.json();
      const list = ghData[source] || ghData.all || [];
      const found = list.find((m: any) => m.id === id);
      if (found) return found;
    }
  } catch (e) {}

  return null;
}

export default function Phim18Player() {
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const source = searchParams.get('source') || '';
  const id = searchParams.get('id') || '';

  const [movie, setMovie] = useState<MovieData | null>(null);
  const [videoData, setVideoData] = useState<VideoPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [activeServer, setActiveServer] = useState(1);
  const [retryCount, setRetryCount] = useState(0);
  const { openDownloadModal } = useDownload();
  const [mirrorMatch, setMirrorMatch] = useState<{ source: string; id: string; title: string } | null>(null);

  // Global Popup & Unwanted 3rd-Party Ad Window Blocker
  useEffect(() => {
    try {
      const origOpen = window.open;
      window.open = function(targetUrl) {
        console.warn('[AdBlock] Blocked attempt to open external window/tab:', targetUrl);
        return null;
      };
      return () => {
        window.open = origOpen;
      };
    } catch(e) {}
  }, []);

  // Fetch movie details
  useEffect(() => {
    if (!source || !id) return;
    let isMounted = true;
    const fetchMovie = async () => {
      let data: any = null;
      const apiBase = PHIM18_API || '';
      try {
        const res = await fetch(`${apiBase}/api/movie/${source}/${encodeURIComponent(id)}`);
        if (res.ok) {
          const text = await res.text();
          if (text.startsWith('{')) data = JSON.parse(text);
        }
      } catch (e) {}

      if (!data) {
        data = await fetchStaticMovieDetail(source, id);
      }

      if (isMounted) {
        if (data) {
          setMovie(data);
          document.title = `${data.title || 'Xem Phim 18+'} - Phim 18+`;
        } else {
          setMovie({ id, title: 'Xem Phim 18+', source });
        }
      }
    };
    fetchMovie();
    return () => { isMounted = false; };
  }, [source, id]);

  // Fetch video stream payload for activeServer
  useEffect(() => {
    if (!source || !id) return;
    let isMounted = true;
    const fetchVideoPayload = async () => {
      setLoading(true);
      setError(null);
      try {
        let data: any = null;
        const apiBase = PHIM18_API || '';
        const detail = movie?.link || movie?.videoUrl || movie?.embedUrl ? movie : await fetchStaticMovieDetail(source, id);
        try {
          const params = new URLSearchParams();
          if (['vlxx', 'javsub', 'subjav'].includes(source)) {
            params.set('server', String(activeServer));
          }
          if (detail?.link) {
            params.set('link', detail.link);
          }
          params.set('_t', String(Date.now()));
          const url = `${apiBase}/api/video/${source}/${encodeURIComponent(id)}?${params.toString()}`;
          const res = await fetch(url);
          if (res.ok) {
            const text = await res.text();
            if (text.startsWith('{')) data = JSON.parse(text);
          }
        } catch (e) {}

        // Static fallback resolvers (used when /api/* Worker is unavailable)
        if (!data || (!data.videoUrl && !data.url)) {
          if (source === 'javtiful') {
            const code = (detail?.code || id || '').toUpperCase();
            data = { url: `https://upload18.org/play/index/${code}`, type: 'iframe' };
          } else if (source === 'vlxx') {
            if (detail?.embedUrl) {
              data = { url: detail.embedUrl, type: 'iframe' };
            } else {
              const paddedId = String(id).padStart(5, '0');
              data = { videoUrl: `https://rr3---sn-8pxuuxa-i5ozr.gooqlevideo.com/manifest-s1/${paddedId}.vl`, type: 'hls' };
            }
          } else if (source === 'javsub') {
            const playUrls = detail?.embedUrls || (detail?.embedUrl ? [{ url: detail.embedUrl, label: 'Server 1' }] : []);
            const idx = Math.min(Math.max(0, activeServer - 1), Math.max(0, playUrls.length - 1));
            const chosenUrl = playUrls[idx]?.url || detail?.embedUrl;
            if (chosenUrl) {
              data = { url: chosenUrl.replace(/&amp;/g, '&').replace(/&adTag=[^&]*/g, '').replace(/\?adTag=[^&]*/g, ''), type: 'iframe' };
            }
          } else if (source === 'subjav') {
            if (detail?.videoUrl) {
              data = { videoUrl: detail.videoUrl, type: 'hls' };
            } else {
              data = { url: `https://subjav.video/player/${id}/`, type: 'iframe' };
            }
          } else if (source === 'javhdz') {
            if (detail?.videoUrl) {
              data = { videoUrl: `/api/proxy/hls?url=${encodeURIComponent(detail.videoUrl)}&referer=${encodeURIComponent('https://javhdz.tv/')}`, type: 'hls' };
            }
          }
        }

        if (isMounted) {
          if (data && (data.videoUrl || data.url)) {
            setVideoData(data);
          } else {
            setError(data?.error || `Máy chủ ${SOURCE_NAMES[source] || source.toUpperCase()} chặn tính năng phát nhúng để bảo vệ bản quyền.`);
          }
        }
      } catch (e: any) {
        if (isMounted) {
          setError('Không lấy được link phát video. Video có thể đã bị gỡ hoặc máy chủ đang bận.');
        }
      } finally {
        if (isMounted) setLoading(false);
      }
    };
    fetchVideoPayload();
    return () => { isMounted = false; };
  }, [source, id, activeServer, retryCount, movie?.link]);

  // For iframe-only or WAF-blocked sources (JavTiful / JAVHDz), look up whether the same JAV code exists on an HLS-downloadable mirror
  useEffect(() => {
    setMirrorMatch(null);
    if ((source !== 'javtiful' && source !== 'javhdz') || !id) return;
    const candidateText = `${movie?.img || ''} ${movie?.title || ''} ${movie?.link || ''} ${id}`;
    const codeMatch = candidateText.match(/\b([a-z]{2,7}-\d{2,7}|fc2ppv-\d{5,8})\b/i);
    const javCode = (codeMatch ? codeMatch[1] : (source === 'javtiful' ? id : '')).toLowerCase();
    if (!javCode || javCode.length < 4) return;

    let cancelled = false;
    const mirrorSources = source === 'javhdz'
      ? ['subjav', 'javsub', 'vlxx']
      : ['subjav', 'javsub', 'vlxx', 'javhdz'];

    const searchMirrors = async () => {
      for (const mirrorSource of mirrorSources) {
        try {
          const res = await fetch(`/data/movies_${mirrorSource}.json`);
          if (!res.ok) continue;
          const parsed = await res.json();
          const list: any[] = Array.isArray(parsed) ? parsed : (parsed[mirrorSource] || []);
          const found = list.find(
            (item) =>
              (item.title && item.title.toLowerCase().includes(javCode)) ||
              (item.id && String(item.id).toLowerCase().includes(javCode)) ||
              (item.img && item.img.toLowerCase().includes(javCode))
          );
          if (found && !cancelled) {
            setMirrorMatch({ source: mirrorSource, id: found.id, title: found.title });
            return;
          }
        } catch {}
      }
    };
    searchMirrors();
    return () => { cancelled = true; };
  }, [source, id, movie?.title, movie?.img, movie?.link]);

  // Define server list based on source
  const servers = useMemo(() => {
    switch (source) {
      case 'vlxx':
        return [
          { id: 1, label: 'Server 1' },
          { id: 2, label: 'Server 2' }
        ];
      case 'javsub':
        return [
          { id: 1, label: 'Server 1 (StreamQQ)' },
          { id: 2, label: 'Server 2 (PlayHQ)' }
        ];
      case 'subjav':
        return [
          { id: 1, label: 'Server 1 (HLS)' },
          { id: 2, label: 'Server 2 (Dự phòng)' }
        ];
      default:
        return [{ id: 1, label: 'Server Chính' }];
    }
  }, [source]);

  const m3u8Url = videoData?.type === 'hls' && videoData.videoUrl ? videoData.videoUrl : undefined;
  const embedUrl = videoData?.url || undefined;

  const downloadableMovie = useMemo(() => {
    const title = movie?.title || `Phim 18+ (${id})`;
    const cover = movie?.img || '';
    const srvLabel = servers.find((s) => s.id === activeServer)?.label || `Server ${activeServer}`;
    return {
      id: `${source}-${id}`,
      name: title,
      thumb_url: cover,
      poster_url: cover,
      episodes: [
        {
          server_name: `${SOURCE_NAMES[source] || source.toUpperCase()} - ${srvLabel}`,
          items: [
            {
              name: 'Full',
              slug: 'full',
              m3u8: m3u8Url || '',
              embed: embedUrl || movie?.link || '',
            },
          ],
        },
      ],
    };
  }, [movie, id, source, activeServer, servers, m3u8Url, embedUrl]);

  if (!source || !id) {
    return (
      <div className="container mx-auto px-4 lg:px-8 py-16 text-center text-white">
        <AlertCircle className="w-12 h-12 text-red-500 mx-auto mb-3" />
        <p className="text-lg font-medium mb-4">Thiếu thông tin phim</p>
        <button onClick={() => navigate('/phim-18')} className="px-5 py-2.5 bg-red-600 hover:bg-red-700 text-white rounded-lg text-sm font-semibold">
          Quay lại danh sách
        </button>
      </div>
    );
  }

  return (
    <div className="container mx-auto px-4 lg:px-8 py-4 sm:py-6 max-w-5xl">
      {/* Top Bar / Back button */}
      <div className="flex items-center justify-between gap-4 mb-4">
        <button
          onClick={() => navigate(-1)}
          className="flex items-center gap-2 text-gray-400 hover:text-white transition-colors text-sm font-medium py-1 px-2 rounded-lg hover:bg-white/5"
        >
          <ArrowLeft size={18} />
          <span>Quay lại</span>
        </button>
      </div>

      {/* Video Player Container */}
      <div className="w-full mb-4">
        {loading ? (
          <div className="w-full aspect-video bg-black rounded-xl border border-gray-800 flex flex-col items-center justify-center gap-3 text-gray-400">
            <div className="w-10 h-10 border-4 border-red-600 border-t-transparent rounded-full animate-spin" />
            <p className="text-xs sm:text-sm font-medium">Đang nạp trình phát video...</p>
          </div>
        ) : error ? (
          <div className="w-full aspect-video bg-[#0c0c0e] rounded-xl border border-zinc-800 flex flex-col items-center justify-center p-6 text-center relative overflow-hidden group shadow-2xl">
            {movie?.img && (
              <div 
                className="absolute inset-0 bg-cover bg-center opacity-20 filter blur-xl scale-110 pointer-events-none"
                style={{ backgroundImage: `url(${movie.img})` }}
              />
            )}
            <div className="relative z-10 flex flex-col items-center max-w-md mx-auto">
              <div className="w-14 h-14 rounded-full bg-red-600/20 text-red-500 border border-red-500/30 flex items-center justify-center mb-3.5 shadow-lg shadow-red-950/40">
                <Play size={24} className="ml-1" />
              </div>
              <h3 className="text-white text-base sm:text-lg font-bold mb-2">
                {mirrorMatch ? 'Nguồn này đang bị chặn — Đã tìm thấy nguồn dự phòng!' : 'Không thể phát trực tiếp từ nguồn này'}
              </h3>
              <p className="text-zinc-400 text-xs sm:text-sm mb-5 leading-relaxed">
                {error}
              </p>
              <div className="flex flex-wrap items-center justify-center gap-3">
                {mirrorMatch && (
                  <button
                    type="button"
                    onClick={() =>
                      navigate(
                        `/phim-18/player?source=${encodeURIComponent(mirrorMatch.source)}&id=${encodeURIComponent(mirrorMatch.id)}`
                      )
                    }
                    className="px-6 py-2.5 bg-emerald-600 hover:bg-emerald-500 text-white font-bold rounded-xl text-sm transition-all duration-200 shadow-xl shadow-emerald-900/30 hover:scale-[1.02] inline-flex items-center gap-2 cursor-pointer"
                  >
                    <Play size={16} />
                    <span>Xem &amp; Tải MP4 từ {SOURCE_NAMES[mirrorMatch.source] || mirrorMatch.source.toUpperCase()}</span>
                  </button>
                )}
                {movie?.link && (
                  <a
                    href={movie.link}
                    target="_blank"
                    rel="noreferrer"
                    className="px-6 py-2.5 bg-red-600 hover:bg-red-500 text-white font-bold rounded-xl text-sm transition-all duration-200 shadow-xl shadow-red-900/30 hover:scale-[1.02] inline-flex items-center gap-2"
                  >
                    <span>Mở xem trực tiếp tại trang nguồn</span>
                    <ExternalLink size={16} />
                  </a>
                )}
                <button
                  onClick={() => setRetryCount((c) => c + 1)}
                  className="px-4 py-2.5 bg-zinc-800 hover:bg-zinc-700 text-zinc-300 rounded-xl text-xs font-semibold inline-flex items-center gap-1.5 transition-colors cursor-pointer"
                >
                  <RefreshCw size={14} /> Thử lại
                </button>
              </div>
            </div>
          </div>
        ) : videoData?.type === 'iframe' && videoData?.url ? (
          <div className="relative w-full aspect-video bg-black rounded-xl overflow-hidden shadow-2xl border border-gray-800">
            <iframe
              src={videoData.url}
              allow="autoplay; fullscreen; encrypted-media"
              allowFullScreen
              className="w-full h-full border-0"
              title={movie?.title || 'Xem Phim 18+'}
            />
          </div>
        ) : (
          <VideoPlayer
            m3u8Url={m3u8Url}
            embedUrl={embedUrl}
            title={movie?.title || 'Xem Phim 18+'}
            playerKey={activeServer}
          />
        )}
      </div>

      {/* Movie Details & Server Switcher */}
      <div className="bg-[#1a1a1a] border border-gray-800 rounded-xl p-4 sm:p-5">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h1 className="text-white text-base sm:text-xl font-bold line-clamp-2">
              {movie?.title || 'Xem Phim 18+'}
            </h1>
            <div className="flex items-center gap-3 text-xs text-gray-400 mt-1.5">
              <span className="bg-red-600 text-white text-[10px] font-bold px-2 py-0.5 rounded uppercase">
                {source}
              </span>
              {movie?.views && <span>{movie.views} lượt xem</span>}
              {movie?.link && (
                <a
                  href={movie.link}
                  target="_blank"
                  rel="noreferrer"
                  className="text-zinc-400 hover:text-red-400 inline-flex items-center gap-1 transition-colors ml-1"
                  title="Mở xem trực tiếp tại trang nguồn"
                >
                  <ExternalLink size={12} />
                  <span>Trang nguồn</span>
                </a>
              )}
            </div>
          </div>

          {/* Download button & Server selector */}
          <div className="flex flex-wrap items-center gap-2.5">
            {!loading && (m3u8Url || embedUrl || movie?.link) && (
              <button
                type="button"
                onClick={() =>
                  openDownloadModal({
                    movie: downloadableMovie,
                    initialEpisodeSlug: 'full',
                    initialServerIdx: 0,
                  })
                }
                className="px-4 py-2 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg text-xs sm:text-sm font-semibold transition-colors flex items-center gap-1.5 shadow-lg shadow-emerald-600/20 cursor-pointer"
              >
                <Download size={16} />
                <span>Tải về máy</span>
              </button>
            )}

            {servers.length > 1 && (
              <div className="flex items-center gap-2 bg-[#2b2b2b] p-1 rounded-lg">
                <span className="text-xs text-gray-400 font-medium px-2">Server:</span>
                {servers.map((s) => (
                  <button
                    key={s.id}
                    onClick={() => setActiveServer(s.id)}
                    className={`px-3 py-1.5 rounded-md text-xs font-semibold transition-all ${
                      activeServer === s.id
                        ? 'bg-red-600 text-white shadow-md'
                        : 'text-gray-400 hover:text-white hover:bg-gray-800'
                    }`}
                  >
                    {s.label}
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>

        {source === 'javtiful' && (
          <div className="mt-4 space-y-2.5">
            {mirrorMatch && (
              <div className="p-3 bg-emerald-950/40 border border-emerald-800/50 rounded-lg flex flex-wrap items-center justify-between gap-3 text-xs text-emerald-200">
                <span>
                  Tìm thấy bản phim này trên nguồn{' '}
                  <strong>{SOURCE_NAMES[mirrorMatch.source] || mirrorMatch.source.toUpperCase()}</strong>{' '}
                  (hỗ trợ xem trực tiếp &amp; tải MP4 về máy).
                </span>
                <button
                  type="button"
                  onClick={() =>
                    navigate(
                      `/phim-18/player?source=${encodeURIComponent(mirrorMatch.source)}&id=${encodeURIComponent(mirrorMatch.id)}`
                    )
                  }
                  className="px-3 py-1.5 bg-emerald-600 hover:bg-emerald-500 text-white font-semibold rounded-lg transition-colors cursor-pointer shrink-0"
                >
                  Chuyển sang {SOURCE_NAMES[mirrorMatch.source] || mirrorMatch.source} để tải MP4
                </button>
              </div>
            )}
            <div className="p-3 bg-red-950/40 border border-red-900/50 rounded-lg flex items-start gap-2.5 text-xs text-red-200">
              <Info size={16} className="text-red-400 shrink-0 mt-0.5" />
              <span>
                <strong>Mẹo nhỏ JavTiful:</strong> Nguồn JavTiful phát qua trình phát nhúng (iframe) có cơ chế chống tải trực tiếp từ máy chủ gốc. Để tải MP4 trực tiếp, bạn nên chọn phim từ nguồn <strong>VLXX, JAVSub, SubJAV</strong> hoặc <strong>JAVHDz</strong>.
              </span>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
