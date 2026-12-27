// =====================================================
// Client-side HLS (.m3u8) Video Downloader
// Supports:
//  - Master & media playlists (quality selection)
//  - AES-128 decryption (Web Crypto API)
//  - Mid-roll ad segment filtering (PhimAPI/KKPhim)
//  - Disguised PNG/fake header stripping on .ts segments
//  - Direct-to-disk streaming via File System Access API (Chrome/Edge)
//  - Automatic Blob download fallback (Safari/Firefox/Mobile/TV)
//  - Concurrent segment downloads with retry & backpressure
// =====================================================

export interface FileSystemWritableFileStreamLike {
  write: (data: BufferSource | Blob | string) => Promise<void>;
  close: () => Promise<void>;
  abort: () => Promise<void>;
}

export interface FileSystemFileHandleLike {
  name: string;
  createWritable: () => Promise<FileSystemWritableFileStreamLike>;
}

export interface ResolvedEpisodeSource {
  m3u8Url: string | null;
  embedUrl: string | null;
  serverName: string;
  episodeName: string;
  episodeSlug: string;
  matchedFromFallbackServer: boolean;
}

export interface HlsQualityOption {
  label: string;
  resolution?: string;
  bandwidth?: number;
  url: string;
}

export interface HlsSegmentKey {
  method: string;
  uri?: string;
  iv?: Uint8Array;
}

export interface HlsByteRange {
  length: number;
  offset: number;
}

export interface HlsSegmentMap {
  uri: string;
  byteRange?: HlsByteRange;
  key?: HlsSegmentKey;
}

export type DownloadFormat = 'mp4' | 'ts';

export interface HlsSegment {
  url: string;
  duration: number;
  index: number;
  isAd: boolean;
  discontinuityBefore: boolean;
  key?: HlsSegmentKey;
  byteRange?: HlsByteRange;
  map?: HlsSegmentMap;
  mediaSequence: number;
}

export interface HlsPlaylistInfo {
  masterUrl: string;
  qualities: HlsQualityOption[];
  selectedQualityIndex: number;
  segments: HlsSegment[];
  adSegmentCount: number;
  totalDuration: number;
  estimatedSizeBytes: number;
  isEncrypted: boolean;
  isFmp4: boolean;
}

export type DownloadStatus =
  | 'idle'
  | 'parsing'
  | 'downloading'
  | 'saving'
  | 'completed'
  | 'cancelled'
  | 'error';

export interface DownloadProgress {
  status: DownloadStatus;
  downloadedSegments: number;
  totalSegments: number;
  skippedSegments?: number;
  downloadedBytes: number;
  writtenBytes?: number;
  estimatedTotalBytes: number;
  percent: number;
  speedBytesPerSec: number;
  etaSeconds: number;
  usedDirectDisk: boolean;
  errorMessage?: string;
  filename?: string;
}

// Known ad-insertion path patterns inside HLS media playlists (bounded by DISCONTINUITY)
const AD_SEGMENT_PATTERNS = [
  /\/v\d+\/[0-9a-f]{24,}\/segment_\d+\.ts/i,
  /\/(?:ads?|quangcao|banner|preroll|midroll)\//i,
];

export const supportsFileSystemAccess = (): boolean => {
  return typeof window !== 'undefined' && typeof (window as any).showSaveFilePicker === 'function';
};

export const formatBytes = (bytes: number): string => {
  if (!bytes || bytes <= 0 || !Number.isFinite(bytes)) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  let idx = 0;
  let val = bytes;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx++;
  }
  return `${val.toFixed(idx >= 2 ? 1 : 0)} ${units[idx]}`;
};

export const formatDuration = (seconds: number): string => {
  if (!seconds || seconds <= 0 || !Number.isFinite(seconds)) return '0:00';
  const total = Math.round(seconds);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) {
    return `${h}g ${m.toString().padStart(2, '0')}p`;
  }
  if (m > 0) {
    return `${m}p ${s.toString().padStart(2, '0')}s`;
  }
  return `${s}s`;
};

export const buildSafeFilename = (
  movieName: string,
  epName?: string,
  ext: string = 'mp4'
): string => {
  const cleanPart = (str: string) =>
    str
      .replace(/[<>:"/\\|?*\x00-\x1F]/g, '')
      .replace(/[\u{1F000}-\u{1FFFF}]/gu, '')
      .replace(/\s+/g, ' ')
      .replace(/^[.\s]+|[.\s]+$/g, '')
      .trim();

  const base = cleanPart(movieName || 'phim').slice(0, 75) || 'phim';
  const epClean = epName ? cleanPart(epName) : '';
  const epLabel =
    epClean && epClean.toLowerCase() !== 'full'
      ? /^tập\s/i.test(epClean)
        ? ` - ${epClean}`
        : ` - Tap ${epClean}`
      : epClean
      ? ` - ${epClean}`
      : '';

  return `${base}${epLabel}.${ext}`;
};

export const resolveAbsoluteUrl = (rawUrl: string, baseHref?: string): string => {
  const trimmed = rawUrl.trim();
  const normalized = trimmed.startsWith('//') ? `https:${trimmed}` : trimmed;
  if (/^https?:\/\//i.test(normalized)) {
    return normalized.replace(/^http:\/\//i, 'https://');
  }
  const fallbackBase =
    baseHref || (typeof window !== 'undefined' ? window.location.href : 'https://localhost/');
  return new URL(normalized, fallbackBase).href;
};

/**
 * Resolves a sub-resource URI (like an AES-128 key URI) inside a media playlist.
 * If the playlist itself is served via `/api/proxy/hls?url=...&referer=...`,
 * resolves against the upstream URL and re-wraps through the HLS proxy.
 */
const resolvePlaylistResourceUrl = (uri: string, playlistUrl: string): string => {
  try {
    const parsedPl = new URL(playlistUrl);
    if (parsedPl.pathname.startsWith('/api/proxy/hls')) {
      const upstream = parsedPl.searchParams.get('url');
      const referer = parsedPl.searchParams.get('referer');
      if (upstream) {
        const resolvedUpstream = new URL(uri, upstream).href;
        const proxy = new URL('/api/proxy/hls', parsedPl.origin);
        proxy.searchParams.set('url', resolvedUpstream);
        if (referer) proxy.searchParams.set('referer', referer);
        return proxy.href;
      }
    }
  } catch {
    // Fall through to standard resolution
  }
  return resolveAbsoluteUrl(uri, playlistUrl);
};

export const extractM3u8FromEpisode = (ep: any): string | null => {
  if (!ep) return null;
  const direct = ep.m3u8 || ep.link_m3u8;
  if (typeof direct === 'string' && direct.trim()) {
    const trimmed = direct.trim();
    if (trimmed.startsWith('/')) return trimmed;
    if (trimmed.startsWith('//')) return `https:${trimmed}`;
    return trimmed.replace(/^http:\/\//i, 'https://');
  }
  const embed = ep.embed || ep.link_embed;
  if (typeof embed === 'string' && embed.trim()) {
    try {
      const parsed = new URL(embed.trim());
      const nestedUrl = parsed.searchParams.get('url');
      if (nestedUrl && /\.m3u8(\?|$)/i.test(nestedUrl)) {
        return nestedUrl.trim().replace(/^http:\/\//i, 'https://');
      }
    } catch {
      // Ignore malformed embed URLs
    }
  }
  return null;
};

const normalizeEpisodeKey = (slugOrName: string | undefined): string => {
  if (!slugOrName) return '';
  const lower = slugOrName.toLowerCase().trim();
  if (lower === 'full' || lower === 'tap-full' || lower === 'full-hd') return 'full';
  const numMatch = lower.match(/(\d+)/);
  if (numMatch) {
    return String(parseInt(numMatch[1], 10));
  }
  return lower.replace(/[^a-z0-9]/g, '');
};

/**
 * Finds the best downloadable M3U8 source for a given movie episode.
 * If the preferred server does not have an M3U8 link (e.g. NguonC / VSMov embed-only),
 * automatically searches all other servers in `movie.episodes` for the matching episode.
 */
export const resolveEpisodeSource = (
  movie: any,
  targetEpisodeSlug?: string,
  preferredServerIdx: number = 0
): ResolvedEpisodeSource => {
  const servers: any[] = Array.isArray(movie?.episodes) ? movie.episodes : [];
  if (servers.length === 0) {
    return {
      m3u8Url: null,
      embedUrl: null,
      serverName: '',
      episodeName: targetEpisodeSlug || '',
      episodeSlug: targetEpisodeSlug || '',
      matchedFromFallbackServer: false,
    };
  }

  const safeServerIdx =
    preferredServerIdx >= 0 && preferredServerIdx < servers.length ? preferredServerIdx : 0;
  const preferredServer = servers[safeServerIdx];
  const preferredItems: any[] = Array.isArray(preferredServer?.items) ? preferredServer.items : [];

  const targetEp =
    (targetEpisodeSlug
      ? preferredItems.find((item) => item.slug === targetEpisodeSlug)
      : preferredItems[0]) || preferredItems[0];

  const preferredM3u8 = extractM3u8FromEpisode(targetEp);
  if (preferredM3u8) {
    return {
      m3u8Url: preferredM3u8,
      embedUrl: targetEp?.embed || targetEp?.link_embed || null,
      serverName: preferredServer?.server_name || `Server ${safeServerIdx + 1}`,
      episodeName: targetEp?.name || targetEpisodeSlug || 'Full',
      episodeSlug: targetEp?.slug || targetEpisodeSlug || 'full',
      matchedFromFallbackServer: false,
    };
  }

  // Fallback: scan all other servers for a matching episode with a direct M3U8 stream
  const targetKey = normalizeEpisodeKey(targetEp?.slug || targetEpisodeSlug || targetEp?.name);
  const isSingleEpMovie = preferredItems.length === 1;

  for (let i = 0; i < servers.length; i++) {
    if (i === safeServerIdx) continue;
    const srv = servers[i];
    const items: any[] = Array.isArray(srv?.items) ? srv.items : [];
    if (items.length === 0) continue;

    let match = items.find((item) => targetEp?.slug && item.slug === targetEp.slug);
    if (!match && targetKey) {
      match = items.find(
        (item) =>
          normalizeEpisodeKey(item.slug) === targetKey ||
          normalizeEpisodeKey(item.name) === targetKey
      );
    }
    if (!match && isSingleEpMovie && items.length === 1) {
      match = items[0];
    }

    const candidateM3u8 = extractM3u8FromEpisode(match);
    if (candidateM3u8) {
      return {
        m3u8Url: candidateM3u8,
        embedUrl: match?.embed || match?.link_embed || targetEp?.embed || null,
        serverName: srv?.server_name || `Server ${i + 1}`,
        episodeName: targetEp?.name || match?.name || 'Full',
        episodeSlug: targetEp?.slug || match?.slug || 'full',
        matchedFromFallbackServer: true,
      };
    }
  }

  return {
    m3u8Url: null,
    embedUrl: targetEp?.embed || targetEp?.link_embed || null,
    serverName: preferredServer?.server_name || '',
    episodeName: targetEp?.name || targetEpisodeSlug || 'Full',
    episodeSlug: targetEp?.slug || targetEpisodeSlug || 'full',
    matchedFromFallbackServer: false,
  };
};

const parseAttributes = (attrStr: string): Record<string, string> => {
  const attrs: Record<string, string> = {};
  const regex = /([A-Z0-9-]+)=("([^"]*)"|([^,]*))/g;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(attrStr)) !== null) {
    attrs[match[1]] = match[3] !== undefined ? match[3] : match[4];
  }
  return attrs;
};

const hexToBytes = (hex: string): Uint8Array => {
  const clean = hex.replace(/^0x/i, '').padStart(32, '0');
  const bytes = new Uint8Array(16);
  for (let i = 0; i < 16; i++) {
    bytes[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16) || 0;
  }
  return bytes;
};

const formatQualityLabel = (resolution?: string, bandwidth?: number): string => {
  if (resolution) {
    const parts = resolution.toLowerCase().split('x');
    const h = parseInt(parts[1] || '0', 10);
    if (h >= 2160) return `4K (${h}p)`;
    if (h >= 1000) return `Full HD (${h}p)`;
    if (h >= 700) return `HD (${h}p)`;
    if (h >= 460) return `SD (${h}p)`;
    if (h > 0) return `${h}p`;
  }
  if (bandwidth && bandwidth > 0) {
    return `${(bandwidth / 1_000_000).toFixed(1)} Mbps`;
  }
  return 'Chất lượng gốc';
};

const parseByteRangeValue = (
  raw: string,
  prevOffset: number
): HlsByteRange | undefined => {
  const parts = raw.trim().split('@');
  const length = parseInt(parts[0], 10);
  if (!Number.isFinite(length) || length <= 0) return undefined;
  const offset =
    parts.length > 1 && parts[1] !== ''
      ? parseInt(parts[1], 10)
      : prevOffset;
  if (!Number.isFinite(offset) || offset < 0) return undefined;
  return { length, offset };
};

const parseMediaPlaylistText = (
  text: string,
  playlistUrl: string,
  bandwidth?: number
): {
  segments: HlsSegment[];
  adSegmentCount: number;
  totalDuration: number;
  estimatedSizeBytes: number;
  isEncrypted: boolean;
  isFmp4: boolean;
} => {
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  let mediaSequence = 0;
  let currentKey: HlsSegmentKey | undefined;
  let currentMap: HlsSegmentMap | undefined;
  let pendingDuration = 0;
  let pendingByteRange: HlsByteRange | undefined;
  let lastByteRangeEnd = 0;
  let lastSegUrl = '';
  let inDiscontinuityBlock = false;
  let pendingDiscontinuity = false;
  let isEncrypted = false;
  let isFmp4 = false;

  const segments: HlsSegment[] = [];
  let seqOffset = 0;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];

    if (line.startsWith('#EXT-X-MEDIA-SEQUENCE:')) {
      mediaSequence = parseInt(line.split(':')[1] || '0', 10) || 0;
    } else if (line.startsWith('#EXT-X-DISCONTINUITY')) {
      inDiscontinuityBlock = true;
      pendingDiscontinuity = true;
    } else if (line.startsWith('#EXT-X-MAP:')) {
      const attrs = parseAttributes(line.slice('#EXT-X-MAP:'.length));
      if (attrs['URI']) {
        isFmp4 = true;
        const mapUri = attrs['URI'].startsWith('/api/proxy/hls')
          ? resolveAbsoluteUrl(attrs['URI'], playlistUrl)
          : resolvePlaylistResourceUrl(attrs['URI'], playlistUrl);
        const mapRange = attrs['BYTERANGE']
          ? parseByteRangeValue(attrs['BYTERANGE'], 0)
          : undefined;
        currentMap = {
          uri: mapUri,
          byteRange: mapRange,
          key: currentKey ? { ...currentKey } : undefined,
        };
      }
    } else if (line.startsWith('#EXT-X-BYTERANGE:')) {
      const rawBr = line.slice('#EXT-X-BYTERANGE:'.length);
      pendingByteRange = parseByteRangeValue(rawBr, lastByteRangeEnd);
    } else if (line.startsWith('#EXT-X-KEY:')) {
      const attrs = parseAttributes(line.slice('#EXT-X-KEY:'.length));
      const method = (attrs['METHOD'] || 'NONE').toUpperCase();
      if (method === 'NONE') {
        currentKey = undefined;
      } else {
        isEncrypted = true;
        currentKey = {
          method,
          uri: attrs['URI']
            ? attrs['URI'].startsWith('/api/proxy/hls')
              ? resolveAbsoluteUrl(attrs['URI'], playlistUrl)
              : resolvePlaylistResourceUrl(attrs['URI'], playlistUrl)
            : undefined,
          iv: attrs['IV'] ? hexToBytes(attrs['IV']) : undefined,
        };
      }
    } else if (line.startsWith('#EXTINF:')) {
      const val = line.slice('#EXTINF:'.length).split(',')[0];
      pendingDuration = parseFloat(val) || 0;
    } else if (!line.startsWith('#')) {
      const segUrl = resolveAbsoluteUrl(line, playlistUrl);
      const matchesAdPattern = AD_SEGMENT_PATTERNS.some((re) => re.test(line) || re.test(segUrl));
      const isAd = inDiscontinuityBlock && matchesAdPattern;

      let segByteRange = pendingByteRange;
      if (segByteRange) {
        if (segUrl !== lastSegUrl && !line.includes('@') && segByteRange.offset === lastByteRangeEnd) {
          // Explicit offset was already parsed; only update running offset for same-URI sequential sub-ranges
        }
        lastByteRangeEnd = segByteRange.offset + segByteRange.length;
      } else {
        lastByteRangeEnd = 0;
      }
      lastSegUrl = segUrl;

      segments.push({
        url: segUrl,
        duration: pendingDuration,
        index: segments.length,
        isAd,
        discontinuityBefore: pendingDiscontinuity,
        key: currentKey ? { ...currentKey } : undefined,
        byteRange: segByteRange,
        map: currentMap ? { ...currentMap } : undefined,
        mediaSequence: mediaSequence + seqOffset,
      });

      seqOffset++;
      pendingDuration = 0;
      pendingByteRange = undefined;
      pendingDiscontinuity = false;
      // Keep inDiscontinuityBlock true while consecutive ad segments match; reset once normal segment resumes
      if (!matchesAdPattern) {
        inDiscontinuityBlock = false;
      }
    }
  }

  const adSegmentCount = segments.filter((s) => s.isAd).length;
  const nonAdSegments = segments.filter((s) => !s.isAd);
  const totalDuration = nonAdSegments.reduce((sum, s) => sum + s.duration, 0);
  // If byte-ranges are declared on all segments, compute exact size directly!
  const exactByteRangeSum =
    nonAdSegments.length > 0 && nonAdSegments.every((s) => s.byteRange && s.byteRange.length > 0)
      ? nonAdSegments.reduce((sum, s) => sum + (s.byteRange?.length || 0), 0)
      : 0;
  // Estimate size from exact byte ranges, declared bandwidth, or default ~2.8 Mbps
  const bitsPerSec = bandwidth && bandwidth > 100_000 ? bandwidth : 2_800_000;
  const estimatedSizeBytes =
    exactByteRangeSum > 0
      ? exactByteRangeSum
      : Math.round((bitsPerSec / 8) * totalDuration);

  return {
    segments,
    adSegmentCount,
    totalDuration,
    estimatedSizeBytes,
    isEncrypted,
    isFmp4,
  };
};

export const loadHlsPlaylist = async (
  m3u8Url: string,
  qualityIndex: number = 0,
  signal?: AbortSignal
): Promise<HlsPlaylistInfo> => {
  const safeUrl = resolveAbsoluteUrl(m3u8Url);
  const res = await fetch(safeUrl, { signal });
  if (!res.ok) {
    throw new Error(`Không thể tải danh sách phát M3U8 (HTTP ${res.status})`);
  }
  const finalMasterUrl = res.url || safeUrl;
  const text = await res.text();
  if (!text.includes('#EXTM3U')) {
    throw new Error('Nguồn video không phải định dạng HLS (.m3u8) hợp lệ.');
  }

  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  // Check if this is a Master Playlist
  const qualities: HlsQualityOption[] = [];
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].startsWith('#EXT-X-STREAM-INF:')) {
      const attrs = parseAttributes(lines[i].slice('#EXT-X-STREAM-INF:'.length));
      const nextLine = lines[i + 1];
      if (nextLine && !nextLine.startsWith('#')) {
        const bandwidth = attrs['BANDWIDTH'] ? parseInt(attrs['BANDWIDTH'], 10) : undefined;
        const resolution = attrs['RESOLUTION'];
        qualities.push({
          label: formatQualityLabel(resolution, bandwidth),
          resolution,
          bandwidth,
          url: resolveAbsoluteUrl(nextLine, finalMasterUrl),
        });
      }
    }
  }

  if (qualities.length > 0) {
    // Sort highest quality first
    qualities.sort((a, b) => (b.bandwidth || 0) - (a.bandwidth || 0));
    const idx = Math.min(Math.max(0, qualityIndex), qualities.length - 1);
    const chosen = qualities[idx];
    const subRes = await fetch(chosen.url, { signal });
    if (!subRes.ok) {
      throw new Error(`Không thể tải luồng video chất lượng ${chosen.label} (HTTP ${subRes.status})`);
    }
    const finalSubUrl = subRes.url || chosen.url;
    const subText = await subRes.text();
    const parsed = parseMediaPlaylistText(subText, finalSubUrl, chosen.bandwidth);

    return {
      masterUrl: finalMasterUrl,
      qualities,
      selectedQualityIndex: idx,
      ...parsed,
    };
  }

  // Already a media playlist
  const parsed = parseMediaPlaylistText(text, finalMasterUrl);
  return {
    masterUrl: finalMasterUrl,
    qualities: [{ label: 'Chất lượng gốc', url: finalMasterUrl }],
    selectedQualityIndex: 0,
    ...parsed,
  };
};

/**
 * Prompts the user for a destination file on disk using File System Access API.
 * Must be called directly inside a user click gesture!
 */
export const requestSaveFileHandle = async (
  suggestedName: string,
  format: DownloadFormat = 'mp4'
): Promise<FileSystemFileHandleLike | null> => {
  if (!supportsFileSystemAccess()) return null;
  const picker = (window as any).showSaveFilePicker;
  const handle = await picker({
    suggestedName,
    types:
      format === 'mp4'
        ? [
            {
              description: 'Video MP4 (.mp4)',
              accept: { 'video/mp4': ['.mp4'] },
            },
          ]
        : [
            {
              description: 'Video MPEG-TS (.ts)',
              accept: { 'video/mp2t': ['.ts'] },
            },
          ],
  });
  return handle as FileSystemFileHandleLike;
};

// =====================================================
// ISO BMFF / MP4 Box Patching & mux.js Transmuxer
// =====================================================

const readBoxType = (buf: Uint8Array, pos: number): string =>
  String.fromCharCode(buf[pos + 4], buf[pos + 5], buf[pos + 6], buf[pos + 7]);

const isIsoBmffSegment = (data: Uint8Array): boolean => {
  if (data.length < 8) return false;
  const boxType = readBoxType(data, 0);
  return boxType === 'ftyp' || boxType === 'styp' || boxType === 'moof' || boxType === 'sidx';
};

/**
 * Checks whether a valid ISO BMFF box header (ftyp/styp/moof) begins at `offset`.
 */
const isValidIsoBoxAt = (data: Uint8Array, offset: number): boolean => {
  if (offset < 0 || offset + 8 > data.length) return false;
  const b4 = data[offset + 4];
  const b5 = data[offset + 5];
  const b6 = data[offset + 6];
  const b7 = data[offset + 7];
  const isFtyp = b4 === 0x66 && b5 === 0x74 && b6 === 0x79 && b7 === 0x70; // ftyp
  const isStyp = b4 === 0x73 && b5 === 0x74 && b6 === 0x79 && b7 === 0x70; // styp
  const isMoof = b4 === 0x6d && b5 === 0x6f && b6 === 0x6f && b7 === 0x66; // moof
  if (!isFtyp && !isStyp && !isMoof) return false;
  const size =
    ((data[offset] << 24) |
      (data[offset + 1] << 16) |
      (data[offset + 2] << 8) |
      data[offset + 3]) >>>
    0;
  return size >= 8 && offset + size <= data.length;
};

/**
 * Patches mvhd, tkhd, and mdhd durations in an MP4 init segment (ftyp + moov)
 * so media players immediately show the exact total movie duration and allow seeking.
 */
const patchInitSegmentDuration = (initSegment: Uint8Array, totalDurationSec: number): Uint8Array => {
  if (!totalDurationSec || totalDurationSec <= 0) return initSegment;
  const out = new Uint8Array(initSegment);
  const view = new DataView(out.buffer, out.byteOffset, out.byteLength);

  let mvhdTimescale = 90000;

  const walk = (start: number, end: number) => {
    let pos = start;
    while (pos + 8 <= end) {
      let size = view.getUint32(pos, false);
      if (size === 0) size = end - pos;
      if (size < 8 || pos + size > end) break;
      const type = readBoxType(out, pos);

      if (type === 'mvhd' && pos + 28 <= end) {
        const version = out[pos + 8];
        if (version === 0 && pos + 28 <= pos + size) {
          mvhdTimescale = view.getUint32(pos + 20, false) || 90000;
          const dur = Math.min(0xfffffffe, Math.round(totalDurationSec * mvhdTimescale));
          view.setUint32(pos + 24, dur >>> 0, false);
        } else if (version === 1 && pos + 40 <= pos + size) {
          mvhdTimescale = view.getUint32(pos + 28, false) || 90000;
          const dur = BigInt(Math.round(totalDurationSec * mvhdTimescale));
          view.setBigUint64(pos + 32, dur, false);
        }
      } else if (type === 'tkhd') {
        const version = out[pos + 8];
        if (version === 0 && pos + 32 <= pos + size) {
          const dur = Math.min(0xfffffffe, Math.round(totalDurationSec * mvhdTimescale));
          view.setUint32(pos + 28, dur >>> 0, false);
        } else if (version === 1 && pos + 44 <= pos + size) {
          const dur = BigInt(Math.round(totalDurationSec * mvhdTimescale));
          view.setBigUint64(pos + 36, dur, false);
        }
      } else if (type === 'mdhd') {
        const version = out[pos + 8];
        if (version === 0 && pos + 28 <= pos + size) {
          const ts = view.getUint32(pos + 20, false) || 90000;
          const dur = Math.min(0xfffffffe, Math.round(totalDurationSec * ts));
          view.setUint32(pos + 24, dur >>> 0, false);
        } else if (version === 1 && pos + 40 <= pos + size) {
          const ts = view.getUint32(pos + 28, false) || 90000;
          const dur = BigInt(Math.round(totalDurationSec * ts));
          view.setBigUint64(pos + 32, dur, false);
        }
      } else if (type === 'moov' || type === 'trak' || type === 'mdia') {
        walk(pos + 8, pos + size);
      }

      pos += size;
    }
  };

  walk(0, out.length);
  return out;
};

/**
 * Ensures moof -> mfhd sequence numbers increase monotonically across the entire MP4 file
 * (including across #EXT-X-DISCONTINUITY transmuxer resets).
 */
const patchMoofSequenceNumbers = (
  fragment: Uint8Array,
  seqRef: { value: number }
): Uint8Array => {
  const out = new Uint8Array(fragment);
  const view = new DataView(out.buffer, out.byteOffset, out.byteLength);

  let pos = 0;
  while (pos + 8 <= out.length) {
    let size = view.getUint32(pos, false);
    if (size === 0) size = out.length - pos;
    if (size < 8 || pos + size > out.length) break;
    const type = readBoxType(out, pos);

    if (type === 'moof') {
      let cpos = pos + 8;
      const cend = pos + size;
      while (cpos + 8 <= cend) {
        let csize = view.getUint32(cpos, false);
        if (csize === 0) csize = cend - cpos;
        if (csize < 8 || cpos + csize > cend) break;
        if (readBoxType(out, cpos) === 'mfhd' && cpos + 16 <= cend) {
          view.setUint32(cpos + 12, seqRef.value >>> 0, false);
          seqRef.value++;
          break;
        }
        cpos += csize;
      }
    }

    pos += size;
  }

  return out;
};

interface Mp4TransmuxerController {
  processSegment: (
    tsData: Uint8Array,
    durationSec: number,
    isDiscontinuity: boolean
  ) => Uint8Array[];
  dispose: () => void;
}

const createMp4Transmuxer = async (
  totalDurationSec: number
): Promise<Mp4TransmuxerController> => {
  const muxMod: any = await import('mux.js');
  const mp4 = muxMod?.default?.mp4 || muxMod?.mp4;
  if (!mp4?.Transmuxer) {
    throw new Error('Không thể khởi tạo bộ chuyển đổi MP4 (mux.js).');
  }

  let transmuxer = new mp4.Transmuxer({
    keepOriginalTimestamps: false,
    remux: true,
  });
  let hasEmittedInit = false;
  let cumulativeTimeSec = 0;
  const seqRef = { value: 1 };

  const processSegment = (
    rawData: Uint8Array,
    durationSec: number,
    isDiscontinuity: boolean
  ): Uint8Array[] => {
    // If stream segments are already ISO BMFF / fMP4 (.m4s / CMAF), pass through with monotonic mfhd seq numbers
    if (isIsoBmffSegment(rawData)) {
      cumulativeTimeSec += durationSec;
      return [patchMoofSequenceNumbers(rawData, seqRef)];
    }

    if (isDiscontinuity && hasEmittedInit) {
      try {
        transmuxer.dispose();
      } catch {
        // ignore
      }
      transmuxer = new mp4.Transmuxer({
        keepOriginalTimestamps: false,
        remux: true,
      });
      transmuxer.setBaseMediaDecodeTime(Math.round(cumulativeTimeSec * 90000));
    }

    const emitted: Uint8Array[] = [];
    const onData = (segment: { initSegment?: Uint8Array; data?: Uint8Array }) => {
      if (!hasEmittedInit && segment.initSegment && segment.initSegment.byteLength > 0) {
        emitted.push(patchInitSegmentDuration(segment.initSegment, totalDurationSec));
        hasEmittedInit = true;
      }
      if (segment.data && segment.data.byteLength > 0) {
        emitted.push(patchMoofSequenceNumbers(segment.data, seqRef));
      }
    };

    transmuxer.on('data', onData);
    try {
      transmuxer.push(rawData);
      transmuxer.flush();
    } finally {
      transmuxer.off('data', onData);
    }

    cumulativeTimeSec += durationSec;
    return emitted;
  };

  const dispose = () => {
    try {
      transmuxer.dispose();
    } catch {
      // ignore
    }
  };

  return { processSegment, dispose };
};

/**
 * Strips any fake/disguised header (e.g., PNG/BMP/JPEG header) prepended before either:
 *  - An ISO BMFF / fMP4 box (`ftyp`, `styp`, `moof`)
 *  - An MPEG-TS sync byte (`0x47` repeating every 188 bytes)
 * Returns a fresh tightly-aligned Uint8Array (byteOffset === 0).
 */
const sanitizeMediaSegment = (data: Uint8Array): Uint8Array => {
  if (data.length < 8) return data;
  // Already starts with a valid ISO BMFF box (ftyp / styp / moof / sidx)
  if (isIsoBmffSegment(data)) {
    return data.byteOffset === 0 ? data : data.slice();
  }
  // Already starts with MPEG-TS sync byte
  if (data.length >= 188 && data[0] === 0x47 && (data.length < 376 || data[188] === 0x47)) {
    return data.byteOffset === 0 ? data : data.slice();
  }

  // Scan for disguised ISO BMFF box header (e.g. 54-byte BMP / PNG prefix before ftyp/styp/moof)
  const isoScanLimit = Math.min(data.length - 8, 8192);
  for (let i = 1; i < isoScanLimit; i++) {
    if (isValidIsoBoxAt(data, i)) {
      return data.slice(i);
    }
  }

  // Scan for disguised MPEG-TS sync byte (0x47 every 188 bytes)
  if (data.length >= 377) {
    const tsScanLimit = Math.min(data.length - 376, 65536);
    for (let i = 0; i < tsScanLimit; i++) {
      if (data[i] === 0x47 && data[i + 188] === 0x47 && data[i + 376] === 0x47) {
        return data.slice(i);
      }
    }
  }

  return data;
};

const createSequenceIv = (seq: number): Uint8Array => {
  const iv = new Uint8Array(16);
  const view = new DataView(iv.buffer);
  view.setUint32(12, seq >>> 0, false);
  return iv;
};

const isSameOriginUrl = (rawUrl: string): boolean => {
  if (typeof window === 'undefined') return false;
  try {
    return new URL(rawUrl, window.location.href).origin === window.location.origin;
  } catch {
    return false;
  }
};

const fetchSegmentWithRetry = async (
  url: string,
  signal: AbortSignal,
  maxRetries: number = 3,
  byteRange?: HlsByteRange,
  preferRangeHeader: boolean = false
): Promise<Uint8Array> => {
  let lastError: any;
  // Use HTTP Range header only when same-origin (proxy) or when single-file byte-ranged stream needs it;
  // cross-origin per-segment disguised files (e.g. tiktokcdn.com BMP-wrapped fMP4) often reject CORS OPTIONS preflight on Range!
  let tryRangeHeader = Boolean(byteRange && (preferRangeHeader || isSameOriginUrl(url)));

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    if (signal.aborted) {
      throw new DOMException('Aborted', 'AbortError');
    }
    try {
      const fetchInit: RequestInit = { signal };
      if (tryRangeHeader && byteRange) {
        fetchInit.headers = {
          Range: `bytes=${byteRange.offset}-${byteRange.offset + byteRange.length - 1}`,
        };
      }
      const res = await fetch(url, fetchInit);
      if (!res.ok) {
        // If server rejected Range header (e.g. 403/416), fall back to full GET + local slice
        if (tryRangeHeader && (res.status === 403 || res.status === 416 || res.status === 400)) {
          tryRangeHeader = false;
          continue;
        }
        throw new Error(`HTTP ${res.status}`);
      }
      const buffer = await res.arrayBuffer();
      let bytes = new Uint8Array(buffer);
      if (byteRange) {
        if (res.status === 206 && bytes.byteLength === byteRange.length) {
          return bytes;
        }
        if (byteRange.offset < bytes.byteLength) {
          const end = Math.min(bytes.byteLength, byteRange.offset + byteRange.length);
          bytes = bytes.slice(byteRange.offset, end);
        }
      }
      return bytes;
    } catch (err: any) {
      if (err?.name === 'AbortError' || signal.aborted) {
        throw err;
      }
      // CORS preflight rejection on Range throws TypeError -> immediately retry without Range header
      if (tryRangeHeader) {
        tryRangeHeader = false;
        continue;
      }
      lastError = err;
      if (attempt < maxRetries) {
        await new Promise((r) => setTimeout(r, 500 * Math.pow(2, attempt)));
      }
    }
  }
  throw lastError || new Error('Tải phân đoạn video thất bại');
};

export interface StartDownloadOptions {
  playlist: HlsPlaylistInfo;
  filename: string;
  format?: DownloadFormat;
  skipAds?: boolean;
  concurrency?: number;
  fileHandle?: FileSystemFileHandleLike | null;
  signal: AbortSignal;
  onProgress: (progress: DownloadProgress) => void;
}

export const downloadHlsVideo = async ({
  playlist,
  filename,
  format = 'mp4',
  skipAds = true,
  concurrency = 6,
  fileHandle = null,
  signal,
  onProgress,
}: StartDownloadOptions): Promise<void> => {
  // Preserve discontinuity marker if an ad block right before a segment was skipped
  const segments: HlsSegment[] = [];
  let skippedBeforeNext = false;
  for (const s of playlist.segments) {
    if (skipAds && s.isAd) {
      skippedBeforeNext = true;
      continue;
    }
    segments.push(
      skippedBeforeNext && !s.discontinuityBefore
        ? { ...s, discontinuityBefore: true }
        : s
    );
    skippedBeforeNext = false;
  }

  if (segments.length === 0) {
    throw new Error('Không tìm thấy phân đoạn video nào để tải xuống.');
  }

  const totalSegments = segments.length;
  const effectiveDuration = segments.reduce((sum, s) => sum + s.duration, 0);
  const usedDirectDisk = Boolean(fileHandle);
  let writable: FileSystemWritableFileStreamLike | null = null;
  const memoryChunks: Uint8Array[] = [];

  // Native fMP4 streams (#EXT-X-MAP) are always MP4 even if caller passed 'ts'
  const effectiveFormat: DownloadFormat = playlist.isFmp4 ? 'mp4' : format;
  // Detect single-file byte-ranged playlists (multiple segments sharing the exact same URL)
  const uniqueSegUrls = new Set(segments.map((s) => s.url));
  const isSharedFileByteRange =
    segments.some((s) => Boolean(s.byteRange)) && uniqueSegUrls.size < segments.length;

  const mp4Controller =
    effectiveFormat === 'mp4' ? await createMp4Transmuxer(effectiveDuration) : null;

  if (fileHandle) {
    writable = await fileHandle.createWritable();
  }

  const keyCache = new Map<string, CryptoKey>();
  const getCryptoKey = async (uri: string): Promise<CryptoKey> => {
    const cached = keyCache.get(uri);
    if (cached) return cached;
    const keyRes = await fetch(uri, { signal });
    if (!keyRes.ok) {
      throw new Error(`Không thể tải khóa giải mã video (HTTP ${keyRes.status})`);
    }
    const rawKey = await keyRes.arrayBuffer();
    const cryptoKey = await crypto.subtle.importKey(
      'raw',
      rawKey,
      { name: 'AES-CBC' },
      false,
      ['decrypt']
    );
    keyCache.set(uri, cryptoKey);
    return cryptoKey;
  };

  let nextToFetch = 0;
  let nextToWrite = 0;
  let downloadedSegments = 0;
  let skippedSegments = 0;
  let downloadedBytes = 0;
  let writtenBytes = 0;
  let hasWrittenFmp4Init = false;
  let forceNextDiscontinuity = false;
  // Value is Uint8Array for valid segment, or null for skipped/broken 404 segment
  const readyMap = new Map<number, Uint8Array | null>();
  const startTime = Date.now();
  let lastProgressEmit = 0;
  let fatalError: any = null;

  // Pre-fetch #EXT-X-MAP initialization segment (ftyp + moov) for native fMP4/CMAF streams
  const firstSegmentMap = segments.find((s) => s.map)?.map;
  let fmp4InitSegment: Uint8Array | null = null;
  if (firstSegmentMap) {
    let mapData = await fetchSegmentWithRetry(
      firstSegmentMap.uri,
      signal,
      3,
      firstSegmentMap.byteRange,
      isSharedFileByteRange
    );
    if (
      firstSegmentMap.key &&
      firstSegmentMap.key.method === 'AES-128' &&
      firstSegmentMap.key.uri
    ) {
      const cryptoKey = await getCryptoKey(firstSegmentMap.key.uri);
      const iv = firstSegmentMap.key.iv || createSequenceIv(0);
      const decrypted = await crypto.subtle.decrypt(
        { name: 'AES-CBC', iv: iv as BufferSource },
        cryptoKey,
        mapData as BufferSource
      );
      mapData = new Uint8Array(decrypted);
    }
    const cleanInit = sanitizeMediaSegment(mapData);
    fmp4InitSegment = patchInitSegmentDuration(cleanInit, effectiveDuration);
  }

  const maxAllowedSkipped = Math.max(10, Math.ceil(totalSegments * 0.1));
  const maxBufferAhead = Math.max(concurrency * 3, 18);

  const emitProgress = (status: DownloadStatus, force = false) => {
    const now = Date.now();
    if (!force && now - lastProgressEmit < 150) return;
    lastProgressEmit = now;

    const elapsedSec = Math.max((now - startTime) / 1000, 0.1);
    const speedBytesPerSec = downloadedBytes / elapsedSec;
    const processedCount = downloadedSegments + skippedSegments;
    const estimatedTotalBytes =
      downloadedSegments >= 5
        ? Math.round((downloadedBytes / downloadedSegments) * totalSegments)
        : playlist.estimatedSizeBytes;
    const remainingBytes = Math.max(0, estimatedTotalBytes - downloadedBytes);
    const etaSeconds = speedBytesPerSec > 0 ? remainingBytes / speedBytesPerSec : 0;
    const percent = Math.min(99, Math.round((processedCount / totalSegments) * 100));

    onProgress({
      status,
      downloadedSegments: processedCount,
      totalSegments,
      skippedSegments,
      downloadedBytes,
      writtenBytes,
      estimatedTotalBytes,
      percent: status === 'completed' ? 100 : percent,
      speedBytesPerSec,
      etaSeconds,
      usedDirectDisk,
      filename,
    });
  };

  let flushPromise: Promise<void> = Promise.resolve();
  const scheduleFlush = () => {
    flushPromise = flushPromise.then(async () => {
      while (readyMap.has(nextToWrite)) {
        const rawChunk = readyMap.get(nextToWrite);
        const segMeta = segments[nextToWrite];
        readyMap.delete(nextToWrite);
        nextToWrite++;

        if (!rawChunk || rawChunk.byteLength === 0) {
          // Skipped 404/broken segment -> force discontinuity reset on the next valid segment
          forceNextDiscontinuity = true;
          continue;
        }

        let outputChunks: Uint8Array[] = [];
        if (mp4Controller) {
          try {
            if (fmp4InitSegment && !hasWrittenFmp4Init) {
              outputChunks.push(fmp4InitSegment);
              hasWrittenFmp4Init = true;
            }
            const processed = mp4Controller.processSegment(
              rawChunk,
              segMeta.duration,
              segMeta.discontinuityBefore || forceNextDiscontinuity
            );
            for (const c of processed) outputChunks.push(c);
            forceNextDiscontinuity = false;
          } catch (transmuxErr) {
            console.warn('[Downloader] Segment transmux skipped:', transmuxErr);
            forceNextDiscontinuity = true;
            continue;
          }
        } else {
          outputChunks = [rawChunk];
        }

        for (const outChunk of outputChunks) {
          if (!outChunk || outChunk.byteLength === 0) continue;
          if (writable) {
            await writable.write(outChunk as BufferSource);
          } else {
            memoryChunks.push(outChunk);
          }
          writtenBytes += outChunk.byteLength;
        }
      }
    });
    return flushPromise;
  };

  emitProgress('downloading', true);

  const worker = async () => {
    while (!fatalError && !signal.aborted) {
      // Backpressure for direct-disk mode so RAM stays low
      if (usedDirectDisk && nextToFetch - nextToWrite >= maxBufferAhead) {
        await new Promise((r) => setTimeout(r, 40));
        continue;
      }

      const idx = nextToFetch;
      if (idx >= totalSegments) break;
      nextToFetch++;

      const seg = segments[idx];
      let cleanData: Uint8Array | null = null;
      try {
        let data = await fetchSegmentWithRetry(
          seg.url,
          signal,
          3,
          seg.byteRange,
          isSharedFileByteRange
        );

        if (seg.key && seg.key.method === 'AES-128' && seg.key.uri) {
          const cryptoKey = await getCryptoKey(seg.key.uri);
          const iv = seg.key.iv || createSequenceIv(seg.mediaSequence);
          const decrypted = await crypto.subtle.decrypt(
            { name: 'AES-CBC', iv: iv as BufferSource },
            cryptoKey,
            data as BufferSource
          );
          data = new Uint8Array(decrypted);
        }

        cleanData = sanitizeMediaSegment(data);
        downloadedSegments++;
        downloadedBytes += cleanData.byteLength;
      } catch (err: any) {
        if (err?.name === 'AbortError' || signal.aborted) {
          if (!fatalError) fatalError = err;
          break;
        }
        // Tolerate isolated missing/404 segments on upstream CDNs instead of aborting the whole movie
        skippedSegments++;
        if (skippedSegments > maxAllowedSkipped) {
          if (!fatalError) fatalError = err;
          break;
        }
        console.warn(`[Downloader] Skipping failed segment #${idx} (${err?.message || 'error'})`);
        cleanData = null;
      }

      readyMap.set(idx, cleanData);
      if (idx === nextToWrite) {
        try {
          await scheduleFlush();
        } catch (writeErr: any) {
          if (!fatalError) fatalError = writeErr;
          break;
        }
      }
      emitProgress('downloading');
    }
  };

  try {
    const workers = Array.from({ length: Math.min(concurrency, totalSegments) }, () => worker());
    await Promise.all(workers);
    await scheduleFlush();

    if (signal.aborted || fatalError?.name === 'AbortError') {
      mp4Controller?.dispose();
      if (writable) {
        try {
          await writable.abort();
        } catch {
          // ignore
        }
      }
      onProgress({
        status: 'cancelled',
        downloadedSegments: downloadedSegments + skippedSegments,
        totalSegments,
        skippedSegments,
        downloadedBytes,
        writtenBytes,
        estimatedTotalBytes: playlist.estimatedSizeBytes,
        percent: Math.round(((downloadedSegments + skippedSegments) / totalSegments) * 100),
        speedBytesPerSec: 0,
        etaSeconds: 0,
        usedDirectDisk,
        filename,
      });
      return;
    }

    if (fatalError) {
      throw fatalError;
    }

    if (writtenBytes === 0) {
      throw new Error(
        format === 'mp4'
          ? 'Không ghi được dữ liệu MP4 (0 byte) — luồng video này có thể không tương thích chuyển đổi MP4. Vui lòng chọn định dạng "TS (Gốc)" và tải lại.'
          : 'Không ghi được dữ liệu video (0 byte). Vui lòng thử lại hoặc đổi máy chủ khác.'
      );
    }

    emitProgress('saving', true);

    if (writable) {
      await writable.close();
    } else {
      const mimeType = effectiveFormat === 'mp4' ? 'video/mp4' : 'video/mp2t';
      const blob = new Blob(memoryChunks as BlobPart[], { type: mimeType });
      if (blob.size === 0) {
        throw new Error('Trình duyệt không đủ bộ nhớ đệm để xuất file lớn. Hãy chọn chất lượng thấp hơn (720p/480p) hoặc dùng Chrome/Edge trên máy tính.');
      }
      const blobUrl = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = blobUrl;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(() => URL.revokeObjectURL(blobUrl), 60_000);
    }

    mp4Controller?.dispose();
    emitProgress('completed', true);
  } catch (err: any) {
    mp4Controller?.dispose();
    if (writable) {
      try {
        await writable.abort();
      } catch {
        // ignore
      }
    }
    throw err;
  }
};

/**
 * Generates an FFmpeg command for users who prefer converting the M3U8 directly to MP4 locally.
 */
export const buildFfmpegCommand = (m3u8Url: string, movieName: string, epName?: string): string => {
  const mp4Name = buildSafeFilename(movieName, epName, 'mp4');
  const fullUrl = resolveAbsoluteUrl(m3u8Url);
  return `ffmpeg -i "${fullUrl}" -c copy "${mp4Name}"`;
};
