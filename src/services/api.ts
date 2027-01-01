// =====================================================
// Multi-Source API — phimapi.com is PRIMARY
// =====================================================
import { getHistoryItem } from '../utils/history';

const PHIMAPI_URL = 'https://phimapi.com';
const PHIMAPI_IMG = 'https://phimimg.com';

const SLUG_ALIAS_KEY = 'phimcuatoi_slug_aliases';
const MAX_SLUG_ALIASES = 200;

interface SlugAliasEntry {
  slugs: string[];
  name?: string;
  original_name?: string;
  year?: number;
  updatedAt: number;
}

const readSlugAliasMap = (): Record<string, SlugAliasEntry> => {
  try {
    if (typeof localStorage === 'undefined') return {};
    const raw = localStorage.getItem(SLUG_ALIAS_KEY);
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
};

const getSlugAlias = (slug: string): SlugAliasEntry | undefined => {
  if (!slug) return undefined;
  return readSlugAliasMap()[slug];
};

const saveSlugAlias = (
  slugs: string[],
  meta: { name?: string; original_name?: string; year?: number }
) => {
  const uniqueSlugs = Array.from(new Set(slugs.filter(Boolean)));
  if (uniqueSlugs.length === 0) return;
  try {
    if (typeof localStorage === 'undefined') return;
    const map = readSlugAliasMap();
    const now = Date.now();
    const mergedSet = new Set<string>(uniqueSlugs);
    for (const s of uniqueSlugs) {
      for (const existing of map[s]?.slugs || []) {
        if (existing) mergedSet.add(existing);
      }
    }
    const mergedSlugs = Array.from(mergedSet);
    for (const s of uniqueSlugs) {
      const prev = map[s];
      map[s] = {
        slugs: mergedSlugs,
        name: meta.name || prev?.name,
        original_name: meta.original_name || prev?.original_name,
        year: meta.year || prev?.year,
        updatedAt: now,
      };
    }
    const keys = Object.keys(map);
    if (keys.length > MAX_SLUG_ALIASES) {
      keys
        .sort((a, b) => (map[a]?.updatedAt || 0) - (map[b]?.updatedAt || 0))
        .slice(0, keys.length - MAX_SLUG_ALIASES)
        .forEach((k) => delete map[k]);
    }
    localStorage.setItem(SLUG_ALIAS_KEY, JSON.stringify(map));
  } catch {
    // Ignore storage errors (private mode / Node runtime)
  }
};

export const isSameEpisodeSlug = (a?: string, b?: string): boolean => {
  if (!a || !b) return false;
  if (a === b) return true;
  const norm = (s: string) =>
    s.toLowerCase().trim().replace(/(\d+)/g, (_, n) => String(parseInt(n, 10)));
  return norm(a) === norm(b);
};

const stripLeadingArticle = (s?: string): string => {
  if (!s) return '';
  return s.trim().replace(/^(?:the|a|an)\s+/i, '').trim();
};

export const getOptimizedImageUrl = (url: string | undefined, width?: number, quality?: number): string => {
  if (!url || typeof url !== 'string') return '';
  return url;
};

const fixImageUrl = (url: any, width?: number): string => {
  if (!url || typeof url !== 'string') return '';
  if (url.startsWith('http')) return url;
  return `${PHIMAPI_IMG}/${url}`;
};

const ophimFixImageUrl = (url: any, width?: number): string => {
  if (!url || typeof url !== 'string') return '';
  if (url.startsWith('http')) return url;
  return `https://img.ophim.live/uploads/movies/${url}`;
};

export const normalizeName = (name: string | undefined): string => {
  if (!name) return '';
  return name.replace(/[^a-z0-9]/gi, '').toLowerCase();
};

export const getBaseName = (name: string | undefined): string => {
  if (!name) return '';
  // Removes (Phần X), (Season X), - Season X, Phần X, Season X, P.X, etc.
  return name.replace(/\s*\([^)]*(?:phần|season|ss|part|\bp\.)[^)]*\)\s*/i, '')
             .replace(/\s*[-–:|]?\s*(?:phần|season|ss|part|\bp\.)\s*\d+\s*/i, '')
             .replace(/[-–:|]+$/, '')
             .trim();
};

export const getSeasonNumber = (name: string | undefined): number | null => {
  if (!name) return null;
  const match = name.match(/(?:phần|season|ss|part|\bp\.)\s*(\d+)/i);
  return match ? parseInt(match[1], 10) : null;
};

const fetchWithTimeout = (promise: Promise<any>, ms: number = 10000): Promise<any> => {
  return Promise.race([
    promise,
    new Promise((_, reject) => setTimeout(() => reject(new Error('Timeout')), ms)),
  ]);
};

// =====================================================
// phimapi.com — PRIMARY SOURCE
// =====================================================

const phimapiNormalizeListItem = (item: any) => ({
  name: item.name,
  slug: item.slug,
  original_name: item.origin_name,
  thumb_url: fixImageUrl(item.thumb_url, 300) || fixImageUrl(item.poster_url, 300),
  poster_url: fixImageUrl(item.poster_url, 450) || fixImageUrl(item.thumb_url, 450),
  year: item.year,
  _source: 'PhimAPI',
});

const phimapiFetchList = async (endpoint: string, page: number) => {
  let url = '';
  if (endpoint === '/films/phim-moi-cap-nhat') {
    url = `${PHIMAPI_URL}/danh-sach/phim-moi-cap-nhat?page=${page}`;
  } else if (endpoint.startsWith('/films/danh-sach/')) {
    const slug = endpoint.replace('/films/danh-sach/', '');
    url = `${PHIMAPI_URL}/v1/api/danh-sach/${slug}?page=${page}`;
  } else if (endpoint.startsWith('/films/the-loai/')) {
    const slug = endpoint.replace('/films/the-loai/', '');
    url = `${PHIMAPI_URL}/v1/api/the-loai/${slug}?page=${page}`;
  } else if (endpoint.startsWith('/films/quoc-gia/')) {
    const slug = endpoint.replace('/films/quoc-gia/', '');
    url = `${PHIMAPI_URL}/v1/api/quoc-gia/${slug}?page=${page}`;
  } else {
    url = `${PHIMAPI_URL}${endpoint}?page=${page}`;
  }

  const res = await fetch(url);
  if (!res.ok) throw new Error(`phimapi list ${res.status}`);
  const data = await res.json();
  const items = data.items || data.data?.items || [];
  return {
    items: items.map(phimapiNormalizeListItem),
    pagination: data.pagination || data.data?.params?.pagination,
  };
};

const phimapiFetchDetail = async (slug: string) => {
  const res = await fetch(`${PHIMAPI_URL}/phim/${slug}`);
  if (!res.ok) throw new Error(`phimapi detail ${res.status}`);
  const data = await res.json();
  if (!data.status || !data.movie || data.movie === '') {
    throw new Error(`phimapi detail not found`);
  }
  const movie = data.movie;
  const episodes = (data.episodes || []).map((server: any) => ({
    server_name: server.server_name || 'PhimAPI',
    items: (server.server_data || []).map((ep: any) => ({
      name: ep.name,
      slug: ep.slug,
      embed: ep.link_embed || '',
      m3u8: ep.link_m3u8 || '',
    })),
  }));

  return {
    movie: {
      name: movie.name,
      slug: movie.slug,
      original_name: movie.origin_name,
      description: movie.content,
      thumb_url: fixImageUrl(movie.poster_url, 600) || fixImageUrl(movie.thumb_url, 600),
      poster_url: fixImageUrl(movie.thumb_url, 800) || fixImageUrl(movie.poster_url, 800),
      quality: movie.quality,
      language: movie.lang,
      time: movie.time,
      current_episode: movie.episode_current,
      total_episodes: movie.episode_total,
      year: movie.year,
      director: Array.isArray(movie.director) ? movie.director.join(', ') : movie.director,
      casts: Array.isArray(movie.actor) ? movie.actor.join(', ') : movie.actor,
      category: movie.category,
      country: movie.country,
      episodes,
      _source: 'PhimAPI',
    },
  };
};

const phimapiSearch = async (keyword: string) => {
  const res = await fetch(`${PHIMAPI_URL}/v1/api/tim-kiem?keyword=${encodeURIComponent(keyword)}`);
  if (!res.ok) throw new Error(`phimapi search ${res.status}`);
  const data = await res.json();
  const items = data.data?.items || [];
  return {
    items: items.map(phimapiNormalizeListItem),
    pagination: data.data?.params?.pagination,
  };
};

// =====================================================
// phim.nguonc.com — BACKUP SOURCE
// =====================================================
const NGUONC_URL = 'https://phim.nguonc.com/api';

const nguoncFetchList = async (endpoint: string, page: number) => {
  const res = await fetch(`${NGUONC_URL}${endpoint}?page=${page}`);
  if (!res.ok) throw new Error(`nguonc list ${res.status}`);
  const data = await res.json();
  return {
    items: (data.items || []).map((item: any) => ({
      name: item.name,
      slug: item.slug,
      original_name: item.original_name,
      thumb_url: getOptimizedImageUrl(item.poster_url, 300) || getOptimizedImageUrl(item.thumb_url, 300),
      poster_url: getOptimizedImageUrl(item.thumb_url, 450) || getOptimizedImageUrl(item.poster_url, 450),
      year: item.year,
      _source: 'NguonC',
    })),
    pagination: data.pagination,
  };
};

const nguoncFetchDetail = async (slug: string) => {
  const res = await fetch(`${NGUONC_URL}/film/${slug}`);
  if (!res.ok) throw new Error(`nguonc detail ${res.status}`);
  const data = await res.json();
  if (data.status !== 'success' || !data.movie || data.movie === '') {
    throw new Error(`nguonc detail not found`);
  }
  const movie = data.movie;
  const episodes = (movie?.episodes || []).map((server: any) => ({
    server_name: server.server_name || 'NguonC',
    items: (server.server_data || server.items || []).map((ep: any) => {
      const originalEmbed = ep.embed || ep.link_embed || '';
      let m3u8 = ep.m3u8 || ep.link_m3u8 || '';
      if (!m3u8 && originalEmbed && originalEmbed.includes('streamc')) {
        m3u8 = `/api/video/nguonc?embed=${encodeURIComponent(originalEmbed)}`;
      }
      return {
        name: ep.name,
        slug: ep.slug,
        embed: originalEmbed,
        m3u8,
      };
    }),
  }));
  
  return {
    movie: {
      ...movie,
      thumb_url: getOptimizedImageUrl(movie.thumb_url, 600) || getOptimizedImageUrl(movie.poster_url, 600),
      poster_url: getOptimizedImageUrl(movie.poster_url, 800) || getOptimizedImageUrl(movie.thumb_url, 800),
      episodes,
      _source: 'NguonC'
    }
  };
};

const nguoncSearch = async (keyword: string) => {
    const res = await fetch(`${NGUONC_URL}/films/search?keyword=${encodeURIComponent(keyword)}`);
    if (!res.ok) throw new Error(`nguonc search ${res.status}`);
    const data = await res.json();
    return {
      items: (data.items || []).map((item: any) => ({
        name: item.name,
        slug: item.slug,
        original_name: item.original_name,
        thumb_url: getOptimizedImageUrl(item.poster_url) || getOptimizedImageUrl(item.thumb_url),
        poster_url: getOptimizedImageUrl(item.thumb_url) || getOptimizedImageUrl(item.poster_url),
        year: item.year,
        _source: 'NguonC',
      })),
    };
};

// =====================================================
// vsmov.com — BACKUP SOURCE
// =====================================================
const VSMOV_URL = 'https://vsmov.com/api';

const vsmovFetchList = async (endpoint: string, page: number) => {
  let url = '';
  if (endpoint === '/films/phim-moi-cap-nhat') {
    url = `${VSMOV_URL}/danh-sach/phim-moi-cap-nhat?page=${page}`;
  } else if (endpoint.startsWith('/films/danh-sach/')) {
    let slug = endpoint.replace('/films/danh-sach/', '');
    if (slug === 'phim-bo') slug = 'series';
    else if (slug === 'phim-le') slug = 'single';
    else if (slug === 'hoat-hinh') slug = 'hoathinh';
    else if (slug === 'tv-shows') slug = 'tvshows';
    url = `${VSMOV_URL}/danh-sach?type=${slug}&page=${page}`;
  } else if (endpoint.startsWith('/films/the-loai/')) {
    const slug = endpoint.replace('/films/the-loai/', '');
    url = `${VSMOV_URL}/danh-sach?category=${slug}&page=${page}`;
  } else if (endpoint.startsWith('/films/quoc-gia/')) {
    const slug = endpoint.replace('/films/quoc-gia/', '');
    url = `${VSMOV_URL}/danh-sach?country=${slug}&page=${page}`;
  } else if (endpoint.startsWith('/films/nam-phat-hanh/')) {
    const year = endpoint.replace('/films/nam-phat-hanh/', '');
    url = `${VSMOV_URL}/danh-sach?year=${year}&page=${page}`;
  } else {
    url = `${VSMOV_URL}/danh-sach/phim-moi-cap-nhat?page=${page}`;
  }

  const res = await fetch(url);
  if (!res.ok) throw new Error(`vsmov list ${res.status}`);
  const ct = res.headers.get('content-type') || '';
  if (!ct.includes('application/json')) throw new Error('vsmov maintenance/non-json');
  const data = await res.json();
  const items = data.items || data.data?.items || [];
  return {
    items: items.map((item: any) => ({
      name: item.name,
      slug: item.slug,
      original_name: item.origin_name || item.original_name,
      thumb_url: getOptimizedImageUrl(item.poster_url, 300) || getOptimizedImageUrl(item.thumb_url, 300),
      poster_url: getOptimizedImageUrl(item.thumb_url, 450) || getOptimizedImageUrl(item.poster_url, 450),
      year: item.year,
      _source: 'VSMov',
    })),
    pagination: data.pagination || data.data?.params?.pagination,
  };
};

const vsmovFetchDetail = async (slug: string) => {
  const res = await fetch(`${VSMOV_URL}/phim/${slug}`);
  if (!res.ok) throw new Error(`vsmov detail ${res.status}`);
  const ct = res.headers.get('content-type') || '';
  if (!ct.includes('application/json')) throw new Error('vsmov maintenance/non-json');
  const data = await res.json();
  if (data.status === false) {
    throw new Error(`vsmov detail not found`);
  }
  const movie = data.movie || data.data?.item;
  
  if (!movie || movie === '') throw new Error('VSMov no movie data');

  const episodes = (movie.episodes || data.episodes || data.data?.item?.episodes || []).map((server: any) => ({
    server_name: server.server_name || 'VSMov',
    items: (server.server_data || server.items || []).map((ep: any) => {
      const embed = ep.link_embed || ep.embed || '';
      let m3u8 = ep.link_m3u8 || ep.m3u8 || '';
      if (!m3u8 && embed && embed.includes('/video/')) {
        m3u8 = embed.replace(/\/video\/([^/?#]+).*/, '/stream/$1/master.m3u8');
      }
      return {
        name: ep.name,
        slug: ep.slug,
        embed,
        m3u8,
      };
    }),
  }));

  return {
    movie: {
      name: movie.name,
      slug: movie.slug,
      original_name: movie.origin_name || movie.original_name,
      description: movie.content || movie.description,
      thumb_url: getOptimizedImageUrl(movie.thumb_url, 600) || getOptimizedImageUrl(movie.poster_url, 600),
      poster_url: getOptimizedImageUrl(movie.poster_url, 800) || getOptimizedImageUrl(movie.thumb_url, 800),
      quality: movie.quality,
      language: movie.lang || movie.language,
      time: movie.time,
      current_episode: movie.episode_current,
      total_episodes: movie.episode_total,
      year: movie.year,
      director: Array.isArray(movie.director) ? movie.director.join(', ') : movie.director,
      casts: Array.isArray(movie.actor) ? movie.actor.join(', ') : movie.actor,
      category: movie.category,
      country: movie.country,
      episodes,
      _source: 'VSMov',
    }
  };
};

const vsmovSearch = async (keyword: string) => {
  const res = await fetch(`${VSMOV_URL}/tim-kiem?keyword=${encodeURIComponent(keyword)}`);
  if (!res.ok) throw new Error(`vsmov search ${res.status}`);
  const ct = res.headers.get('content-type') || '';
  if (!ct.includes('application/json')) throw new Error('vsmov maintenance/non-json');
  const data = await res.json();
  const items = data.items || data.data?.items || [];
  return {
    items: items.map((item: any) => ({
      name: item.name,
      slug: item.slug,
      original_name: item.origin_name || item.original_name,
      thumb_url: getOptimizedImageUrl(item.poster_url) || getOptimizedImageUrl(item.thumb_url),
      poster_url: getOptimizedImageUrl(item.thumb_url) || getOptimizedImageUrl(item.poster_url),
      year: item.year,
      _source: 'VSMov',
    })),
    pagination: data.pagination || data.data?.params?.pagination,
  };
};


// =====================================================
// ophim1.com — SERVER 4
// =====================================================
const OPHIM_URL = 'https://ophim1.com/v1/api';

const ophimFetchList = async (endpoint: string, page: number) => {
  let url = '';
  if (endpoint === '/films/phim-moi-cap-nhat') {
    url = `https://ophim1.com/danh-sach/phim-moi-cap-nhat?page=${page}`;
  } else if (endpoint.startsWith('/films/danh-sach/')) {
    const slug = endpoint.replace('/films/danh-sach/', '');
    url = `${OPHIM_URL}/danh-sach/${slug}?page=${page}`;
  } else if (endpoint.startsWith('/films/the-loai/')) {
    const slug = endpoint.replace('/films/the-loai/', '');
    url = `${OPHIM_URL}/the-loai/${slug}?page=${page}`;
  } else if (endpoint.startsWith('/films/quoc-gia/')) {
    const slug = endpoint.replace('/films/quoc-gia/', '');
    url = `${OPHIM_URL}/quoc-gia/${slug}?page=${page}`;
  } else {
    url = `https://ophim1.com/danh-sach/phim-moi-cap-nhat?page=${page}`;
  }

  const res = await fetch(url);
  if (!res.ok) throw new Error(`ophim list ${res.status}`);
  const data = await res.json();
  const items = data.items || data.data?.items || [];
  return {
    items: items.map((item: any) => ({
      name: item.name,
      slug: item.slug,
      original_name: item.origin_name,
      thumb_url: ophimFixImageUrl(item.thumb_url, 300) || ophimFixImageUrl(item.poster_url, 300),
      poster_url: ophimFixImageUrl(item.poster_url, 450) || ophimFixImageUrl(item.thumb_url, 450),
      year: item.year,
      _source: 'OPhim',
    })),
    pagination: data.pagination || data.data?.params?.pagination,
  };
};

const ophimFetchDetail = async (slug: string) => {
  const res = await fetch(`${OPHIM_URL}/phim/${slug}`);
  if (!res.ok) throw new Error(`ophim detail ${res.status}`);
  const data = await res.json();
  
  // OPhim v1 API response places movie details in data.item under the data root key
  const movie = data.data?.item;
  if (!movie) {
    throw new Error(`ophim detail not found`);
  }
  const episodes = (movie.episodes || []).map((server: any) => ({
    server_name: server.server_name || 'OPhim',
    items: (server.server_data || []).map((ep: any) => ({
      name: ep.name,
      slug: ep.slug,
      embed: ep.link_embed || '',
      m3u8: ep.link_m3u8 || '',
    })),
  }));

  return {
    movie: {
      name: movie.name,
      slug: movie.slug,
      original_name: movie.origin_name,
      description: movie.content,
      thumb_url: ophimFixImageUrl(movie.poster_url, 600) || ophimFixImageUrl(movie.thumb_url, 600),
      poster_url: ophimFixImageUrl(movie.thumb_url, 800) || ophimFixImageUrl(movie.poster_url, 800),
      quality: movie.quality,
      language: movie.lang,
      time: movie.time,
      current_episode: movie.episode_current,
      total_episodes: movie.episode_total,
      year: movie.year,
      director: Array.isArray(movie.director) ? movie.director.join(', ') : movie.director,
      casts: Array.isArray(movie.actor) ? movie.actor.join(', ') : movie.actor,
      category: movie.category,
      country: movie.country,
      episodes,
      _source: 'OPhim',
    },
  };
};

const ophimSearch = async (keyword: string) => {
  const res = await fetch(`${OPHIM_URL}/tim-kiem?keyword=${encodeURIComponent(keyword)}`);
  if (!res.ok) throw new Error(`ophim search ${res.status}`);
  const data = await res.json();
  const items = data.data?.items || [];
  return {
    items: items.map((item: any) => ({
      name: item.name,
      slug: item.slug,
      original_name: item.origin_name,
      thumb_url: ophimFixImageUrl(item.thumb_url) || ophimFixImageUrl(item.poster_url),
      poster_url: ophimFixImageUrl(item.poster_url) || ophimFixImageUrl(item.thumb_url),
      year: item.year,
      _source: 'OPhim',
    })),
    pagination: data.data?.params?.pagination,
  };
};

// =====================================================
// ontv.icu (OBB) — SERVER 5
// =====================================================
const OBB_URL = 'https://ontv.icu/v1/api';

const obbFetchList = async (endpoint: string, page: number) => {
  let url = '';
  if (endpoint === '/films/phim-moi-cap-nhat') {
    url = `https://ontv.icu/danh-sach/phim-moi-cap-nhat?page=${page}`;
  } else if (endpoint.startsWith('/films/danh-sach/')) {
    const slug = endpoint.replace('/films/danh-sach/', '');
    url = `${OBB_URL}/danh-sach/${slug}?page=${page}`;
  } else if (endpoint.startsWith('/films/the-loai/')) {
    const slug = endpoint.replace('/films/the-loai/', '');
    url = `${OBB_URL}/the-loai/${slug}?page=${page}`;
  } else if (endpoint.startsWith('/films/quoc-gia/')) {
    const slug = endpoint.replace('/films/quoc-gia/', '');
    url = `${OBB_URL}/quoc-gia/${slug}?page=${page}`;
  } else {
    url = `https://ontv.icu/danh-sach/phim-moi-cap-nhat?page=${page}`;
  }

  const res = await fetch(url);
  if (!res.ok) throw new Error(`obb list ${res.status}`);
  const data = await res.json();
  const items = data.items || data.data?.items || [];
  return {
    items: items.map((item: any) => ({
      name: item.name,
      slug: item.slug,
      original_name: item.origin_name,
      thumb_url: fixImageUrl(item.thumb_url, 300) || fixImageUrl(item.poster_url, 300),
      poster_url: fixImageUrl(item.poster_url, 450) || fixImageUrl(item.thumb_url, 450),
      year: item.year,
      _source: 'OBB',
    })),
    pagination: data.pagination || data.data?.params?.pagination,
  };
};

const obbFetchDetail = async (slug: string) => {
  const res = await fetch(`${OBB_URL}/phim/${slug}`);
  if (!res.ok) throw new Error(`obb detail ${res.status}`);
  const data = await res.json();
  
  // OBB v1 API response places movie details in data.item under the data root key
  const movie = data.data?.item;
  if (!movie) {
    throw new Error(`obb detail not found`);
  }
  const episodes = (movie.episodes || []).map((server: any) => ({
    server_name: server.server_name || 'OBB',
    items: (server.server_data || []).map((ep: any) => ({
      name: ep.name,
      slug: ep.slug,
      embed: ep.link_embed || '',
      m3u8: ep.link_m3u8 || '',
    })),
  }));

  return {
    movie: {
      name: movie.name,
      slug: movie.slug,
      original_name: movie.origin_name,
      description: movie.content,
      thumb_url: fixImageUrl(movie.poster_url, 600) || fixImageUrl(movie.thumb_url, 600),
      poster_url: fixImageUrl(movie.thumb_url, 800) || fixImageUrl(movie.poster_url, 800),
      quality: movie.quality,
      language: movie.lang,
      time: movie.time,
      current_episode: movie.episode_current,
      total_episodes: movie.episode_total,
      year: movie.year,
      director: Array.isArray(movie.director) ? movie.director.join(', ') : movie.director,
      casts: Array.isArray(movie.actor) ? movie.actor.join(', ') : movie.actor,
      category: movie.category,
      country: movie.country,
      episodes,
      _source: 'OBB',
    },
  };
};

const obbSearch = async (keyword: string) => {
  const res = await fetch(`${OBB_URL}/tim-kiem?keyword=${encodeURIComponent(keyword)}`);
  if (!res.ok) throw new Error(`obb search ${res.status}`);
  const data = await res.json();
  const items = data.data?.items || [];
  return {
    items: items.map((item: any) => ({
      name: item.name,
      slug: item.slug,
      original_name: item.origin_name,
      thumb_url: fixImageUrl(item.thumb_url) || fixImageUrl(item.poster_url),
      poster_url: fixImageUrl(item.poster_url) || fixImageUrl(item.thumb_url),
      year: item.year,
      _source: 'OBB',
    })),
    pagination: data.data?.params?.pagination,
  };
};


// =====================================================
// PUBLIC API — Auto-failover & Merging
// =====================================================

const normSeason = (s: number | null) => (s === null ? 1 : s);

const isSameMovie = (a: any, b: any): boolean => {
  if (a.slug === b.slug) return true;

  const aSeason = normSeason(getSeasonNumber(a.name) || getSeasonNumber(a.original_name));
  const bSeason = normSeason(getSeasonNumber(b.name) || getSeasonNumber(b.original_name));
  if (aSeason !== bSeason) return false;

  const aYear = Number(a.year) || 0;
  const bYear = Number(b.year) || 0;
  if (aYear > 1900 && bYear > 1900 && Math.abs(aYear - bYear) > 1) return false;

  const aOrig = normalizeName(a.original_name);
  const bOrig = normalizeName(b.original_name);
  const aName = normalizeName(a.name);
  const bName = normalizeName(b.name);
  if (aOrig && bOrig && aOrig === bOrig) return true;
  if (aName && bName && aName === bName) return true;

  const aBaseOrig = normalizeName(getBaseName(a.original_name));
  const bBaseOrig = normalizeName(getBaseName(b.original_name));
  const aBaseName = normalizeName(getBaseName(a.name));
  const bBaseName = normalizeName(getBaseName(b.name));
  return Boolean(
    (aBaseOrig && bBaseOrig && aBaseOrig === bBaseOrig) ||
    (aBaseName && bBaseName && aBaseName === bBaseName)
  );
};

const mergeUniqueMovieItems = (results: PromiseSettledResult<any>[], contextLabel: string) => {
  const allItems: any[] = [];
  const slugs = new Set<string>();
  let latestPagination: any = null;

  results.forEach((res) => {
    if (res.status === 'fulfilled' && res.value?.items) {
      if (!latestPagination && res.value.pagination) {
        latestPagination = res.value.pagination;
      }
      res.value.items.forEach((item: any) => {
        if (!slugs.has(item.slug) && !allItems.some(i => isSameMovie(i, item))) {
          slugs.add(item.slug);
          allItems.push(item);
        }
      });
    } else if (res.status === 'rejected') {
      console.warn(`One of the ${contextLabel} failed`, res.reason);
    }
  });

  return { items: allItems, pagination: latestPagination };
};

export const fetchMovies = async (endpoint: string, page: number = 1) => {
  const results = await Promise.allSettled([
    fetchWithTimeout(phimapiFetchList(endpoint, page), 6000),
    fetchWithTimeout(vsmovFetchList(endpoint, page), 6000),
    fetchWithTimeout(nguoncFetchList(endpoint, page), 6000)
  ]);

  return mergeUniqueMovieItems(results, 'apis');
};

export const fetchMovieDetail = async (slug: string) => {
  // 1. Initial attempt by slug (PhimAPI primary, VSMov & NguonC backup)
  const results = await Promise.allSettled([
    fetchWithTimeout(phimapiFetchDetail(slug), 6000),
    fetchWithTimeout(vsmovFetchDetail(slug), 6000),
    fetchWithTimeout(nguoncFetchDetail(slug), 6000)
  ]);

  let baseMovie: any = null;
  const allEpisodes: any[] = [];
  const matchedSlugs = new Set<string>([slug]);

  const processResult = (result: any, sourceName: string) => {
    if (result.status === 'fulfilled' && result.value?.movie) {
      if (result.value.movie.slug) {
        matchedSlugs.add(result.value.movie.slug);
      }
      if (!baseMovie) {
        baseMovie = { ...result.value.movie, _source: sourceName };
      }
      
      const eps = result.value.movie.episodes;
      if (eps && eps.length > 0) {
        eps.forEach((server: any) => {
          allEpisodes.push({
            ...server,
            server_name: `${server.server_name} (${sourceName})`
          });
        });
      }
      return true;
    }
    return false;
  };

  // Prioritize PhimAPI (primary) -> VSMov -> NguonC
  let hasPhimApi = processResult(results[0], 'PhimAPI');
  let hasVsmov = processResult(results[1], 'VSMov');
  let hasNguonc = processResult(results[2], 'NguonC');

  // 1b. Recovery when direct slug fails on all sources (e.g. VSMov in maintenance)
  if (!baseMovie) {
    const alias = getSlugAlias(slug);
    const hist = getHistoryItem(slug);

    // (i) Try alternate slugs cached in alias map or watch history
    const altSlugs = Array.from(
      new Set([...(alias?.slugs || []), ...(hist?.altSlugs || [])].filter((s) => s && s !== slug))
    );
    for (const altSlug of altSlugs) {
      const altResults = await Promise.allSettled([
        fetchWithTimeout(phimapiFetchDetail(altSlug), 5000),
        fetchWithTimeout(nguoncFetchDetail(altSlug), 5000),
      ]);
      if (processResult(altResults[0], 'PhimAPI')) hasPhimApi = true;
      if (processResult(altResults[1], 'NguonC')) hasNguonc = true;
      if (baseMovie) break;
    }

    // (ii) Try year-stripped slug ONLY when movie year matches closely
    const ym = slug.match(/^(.+)-((?:19|20)\d{2})$/);
    const baseSlug = ym ? ym[1] : '';
    const slugYear = ym ? parseInt(ym[2], 10) : 0;
    const harvestedOrigNames: string[] = [];
    const harvestedViNames: string[] = [];
    if (!baseMovie && baseSlug && slugYear > 1900) {
      const strippedResults = await Promise.allSettled([
        fetchWithTimeout(phimapiFetchDetail(baseSlug), 5000),
        fetchWithTimeout(nguoncFetchDetail(baseSlug), 5000),
      ]);
      const acceptByYear = (res: PromiseSettledResult<any>, sourceName: string) => {
        if (res.status !== 'fulfilled' || !res.value?.movie) return false;
        const m = res.value.movie;
        const mYear = Number(m.year) || 0;
        if (mYear > 1900 && Math.abs(mYear - slugYear) <= 1) {
          return processResult(res, sourceName);
        }
        // Harvest localized/original titles from older namesake movie (e.g. mon-qua 2000 -> "The Gift")
        if (m.original_name) harvestedOrigNames.push(String(m.original_name));
        if (m.name) harvestedViNames.push(String(m.name));
        return false;
      };
      if (acceptByYear(strippedResults[0], 'PhimAPI')) hasPhimApi = true;
      if (acceptByYear(strippedResults[1], 'NguonC')) hasNguonc = true;
    }

    // (iii) Keyword search recovery using alias/history metadata, harvested titles, or slug words
    if (!baseMovie) {
      const keywords = Array.from(
        new Set(
          [
            alias?.original_name,
            hist?.originalName,
            ...harvestedOrigNames.map(stripLeadingArticle),
            ...harvestedOrigNames,
            alias?.name,
            hist?.movieName,
            ...harvestedViNames,
            (baseSlug || slug).replace(/-/g, ' '),
          ]
            .map((k) => (k || '').trim())
            .filter(Boolean)
        )
      );
      const expectedYear = slugYear || Number(alias?.year) || Number(hist?.year) || 0;
      const viTargets = Array.from(
        new Set(
          [normalizeName(baseSlug), normalizeName(hist?.movieName), normalizeName(alias?.name)].filter(Boolean)
        )
      );

      const tryRecoverByKeywords = async (kwList: string[]) => {
        for (const kw of kwList) {
          const kwNorm = normalizeName(kw);
          const kwStrippedNorm = normalizeName(stripLeadingArticle(kw));
          const kwVariants = Array.from(
            new Set(
              [
                kwNorm,
                normalizeName(getBaseName(kw)),
                kwStrippedNorm,
                normalizeName(stripLeadingArticle(getBaseName(kw))),
              ].filter(Boolean)
            )
          );
          if (kwVariants.length === 0) continue;

          const searchResults = await Promise.allSettled([
            fetchWithTimeout(phimapiSearch(kw), 4500),
            fetchWithTimeout(nguoncSearch(kw), 4500),
          ]);

          const pItems =
            searchResults[0].status === 'fulfilled' && Array.isArray(searchResults[0].value?.items)
              ? searchResults[0].value.items
              : [];
          const nItems =
            searchResults[1].status === 'fulfilled' && Array.isArray(searchResults[1].value?.items)
              ? searchResults[1].value.items
              : [];
          const allCandidates = [...pItems, ...nItems];

          let best: any = null;
          let bestScore = -Infinity;
          for (const item of allCandidates) {
            if (!item?.slug) continue;
            const iy = Number(item.year) || 0;
            if (expectedYear > 1900 && !(iy > 1900 && Math.abs(iy - expectedYear) <= 1)) {
              continue;
            }
            const names = [
              normalizeName(item.name),
              normalizeName(item.original_name),
              normalizeName(getBaseName(item.name)),
              normalizeName(getBaseName(item.original_name)),
              normalizeName(stripLeadingArticle(item.name)),
              normalizeName(stripLeadingArticle(item.original_name)),
              normalizeName(stripLeadingArticle(getBaseName(item.name))),
              normalizeName(stripLeadingArticle(getBaseName(item.original_name))),
            ].filter(Boolean);
            if (!names.some((n) => kwVariants.includes(n))) continue;

            let score = 0;
            const itemNameNorm = normalizeName(item.name);
            const itemOrigNorm = normalizeName(item.original_name);
            const itemSlugNorm = normalizeName(item.slug);
            if (expectedYear > 1900 && iy === expectedYear) score += 10;
            if (
              (kwStrippedNorm && itemSlugNorm === kwStrippedNorm) ||
              (kwNorm && itemSlugNorm === kwNorm)
            ) {
              score += 25;
            }
            const matchesViTarget = viTargets.includes(itemNameNorm) || viTargets.includes(itemSlugNorm);
            if (matchesViTarget) {
              score += 40;
            } else if (itemNameNorm && itemOrigNorm && itemNameNorm === itemOrigNorm) {
              score += 30;
            } else if (itemNameNorm && itemOrigNorm && itemNameNorm !== itemOrigNorm) {
              score -= 20;
            }

            if (score > bestScore) {
              bestScore = score;
              best = item;
            }
          }

          const candidateSlug = best?.slug;
          if (candidateSlug) {
            const detailResults = await Promise.allSettled([
              fetchWithTimeout(phimapiFetchDetail(candidateSlug), 5000),
              fetchWithTimeout(nguoncFetchDetail(candidateSlug), 5000),
            ]);
            if (processResult(detailResults[0], 'PhimAPI')) hasPhimApi = true;
            if (processResult(detailResults[1], 'NguonC')) hasNguonc = true;
            if (baseMovie) return true;
          }
        }
        return false;
      };

      await tryRecoverByKeywords(keywords);

      // (iv) Translate accented Vietnamese title to English via /api/translate fallback
      if (!baseMovie) {
        const viCandidate = [hist?.movieName, alias?.name, ...harvestedViNames].find(
          (v) => v && /[^\x00-\x7F]/.test(v)
        );
        if (viCandidate) {
          try {
            const tRes = await fetchWithTimeout(
              fetch(`/api/translate?q=${encodeURIComponent(viCandidate)}`),
              3500
            );
            if (tRes.ok) {
              const tData = await tRes.json();
              const translated = String(tData?.translated || '').trim();
              if (translated) {
                const transKeywords = Array.from(
                  new Set([translated, stripLeadingArticle(translated)].filter(Boolean))
                );
                await tryRecoverByKeywords(transKeywords);
              }
            }
          } catch {
            // Safe no-op if /api/translate is unreachable (e.g. Node runtime)
          }
        }
      }
    }
  }

  if (!baseMovie) {
    throw new Error('All sources failed or movie not found');
  }

  // 2. For any source that failed (404 due to different slugs), try searching by name with strict verification
  const findConfidentMatch = (items: any[]) => {
    const normSeason = (s: number | null) => (s === null ? 1 : s);
    const baseSeason = normSeason(getSeasonNumber(baseMovie.name) || getSeasonNumber(baseMovie.original_name));
    const baseOrig = normalizeName(baseMovie.original_name);
    const baseName = normalizeName(baseMovie.name);
    const baseOrigRoot = normalizeName(getBaseName(baseMovie.original_name));
    const baseNameRoot = normalizeName(getBaseName(baseMovie.name));
    const baseYear = Number(baseMovie.year) || 0;

    return items.find((item: any) => {
      const itemSeason = normSeason(getSeasonNumber(item.name) || getSeasonNumber(item.original_name));
      if (baseSeason !== itemSeason) return false;

      const itemYear = Number(item.year) || 0;
      if (baseYear > 1900 && itemYear > 1900 && Math.abs(baseYear - itemYear) > 1) return false;

      const itemOrig = normalizeName(item.original_name);
      const itemName = normalizeName(item.name);
      const itemOrigRoot = normalizeName(getBaseName(item.original_name));
      const itemNameRoot = normalizeName(getBaseName(item.name));

      if (baseOrig && itemOrig && itemOrig === baseOrig) return true;
      if (baseName && itemName && itemName === baseName) return true;
      if (baseOrigRoot && itemOrigRoot && itemOrigRoot === baseOrigRoot) return true;
      if (baseNameRoot && itemNameRoot && itemNameRoot === baseNameRoot) return true;
      return false;
    });
  };

  const tryFallbackSearch = async (
    hasSource: boolean, 
    sourceName: string, 
    searchFn: (kw: string) => Promise<any>, 
    detailFn: (s: string) => Promise<any>
  ) => {
    if (hasSource || !baseMovie) return;
    try {
      const primaryKw = (baseMovie.original_name || baseMovie.name || '').trim();
      if (!primaryKw) return;

      let match: any = null;
      const searchRes = await fetchWithTimeout(searchFn(primaryKw), 4000);
      if (searchRes.items && searchRes.items.length > 0) {
        match = findConfidentMatch(searchRes.items);
      }

      if (!match) {
        const cleanKw = getBaseName(primaryKw);
        if (cleanKw && cleanKw !== primaryKw) {
          const retryRes = await fetchWithTimeout(searchFn(cleanKw), 4000);
          if (retryRes.items && retryRes.items.length > 0) {
            match = findConfidentMatch(retryRes.items);
          }
        }
      }

      if (match && match.slug !== slug) {
        const detailRes = await fetchWithTimeout(detailFn(match.slug), 4000);
        processResult({ status: 'fulfilled', value: detailRes }, sourceName);
      }
    } catch (e) {
      console.warn(`Fallback for ${sourceName} failed:`, e);
    }
  };

  await Promise.allSettled([
    tryFallbackSearch(hasPhimApi, 'PhimAPI', phimapiSearch, phimapiFetchDetail),
    tryFallbackSearch(hasVsmov, 'VSMov', vsmovSearch, vsmovFetchDetail),
    tryFallbackSearch(hasNguonc, 'NguonC', nguoncSearch, nguoncFetchDetail)
  ]);

  // Deduplicate servers just in case
  baseMovie.episodes = allEpisodes;

  // Persist discovered cross-source slug aliases for future recovery
  const altSlugList = Array.from(matchedSlugs);
  baseMovie._altSlugs = altSlugList;
  saveSlugAlias(altSlugList, {
    name: baseMovie.name,
    original_name: baseMovie.original_name,
    year: Number(baseMovie.year) || undefined,
  });

  return { movie: baseMovie };
};

export const searchMovies = async (keyword: string) => {
  const results = await Promise.allSettled([
    fetchWithTimeout(phimapiSearch(keyword), 6000),
    fetchWithTimeout(vsmovSearch(keyword), 6000),
    fetchWithTimeout(nguoncSearch(keyword), 6000)
  ]);

  const { items } = mergeUniqueMovieItems(results, 'search apis');
  return { items };
};
