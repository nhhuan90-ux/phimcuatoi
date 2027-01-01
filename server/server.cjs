const express = require('express');
const fs = require('fs');
const path = require('path');
const http = require('http');
const axios = require('axios');
const cheerio = require('cheerio');
const http2 = require('http2');
const { URL } = require('url');
const { execFile } = require('child_process');

function fetchHtmlWithHttp2(targetUrl) {
  return new Promise((resolve, reject) => {
    try {
      const parsed = new URL(targetUrl);
      const client = http2.connect(parsed.origin);

      client.on('error', (err) => {
        reject(err);
      });

      const req = client.request({
        ':path': parsed.pathname + parsed.search,
        ':method': 'GET',
        'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
        'accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,image/apng,*/*;q=0.8',
        'accept-language': 'en-US,en;q=0.9,vi;q=0.8'
      });

      req.setTimeout(10000, () => {
        req.close();
        client.close();
        reject(new Error('HTTP/2 request timeout'));
      });

      let data = '';
      req.on('data', (chunk) => {
        data += chunk;
      });

      req.on('end', () => {
        client.close();
        resolve(data);
      });

      req.on('error', (err) => {
        client.close();
        reject(err);
      });

      req.end();
    } catch (e) {
      reject(e);
    }
  });
}

function fetchHtmlWithCurl(targetUrl) {
  return new Promise((resolve, reject) => {
    const args = [
      '-s',
      '-L',
      '-H', 'user-agent: Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
      '-H', 'accept: text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,image/apng,*/*;q=0.8',
      targetUrl
    ];
    execFile('curl', args, { timeout: 15000, maxBuffer: 10 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) {
        reject(err);
      } else {
        resolve(stdout);
      }
    });
  });
}

async function fetchHtml(targetUrl) {
  const JAVSUB_PROXY_URL = process.env.JAVSUB_PROXY_URL || '';
  if (JAVSUB_PROXY_URL) {
    try {
      const separator = JAVSUB_PROXY_URL.includes('?') ? '&' : '?';
      const proxyFetchUrl = `${JAVSUB_PROXY_URL}${separator}url=${encodeURIComponent(targetUrl)}`;
      const res = await axios.get(proxyFetchUrl, { timeout: 15000 });
      if (res.data && res.data.length > 5000 && res.data.includes('set-player-source')) {
        return res.data;
      }
      console.warn('Proxy returned page without video sources, falling back to local methods.');
    } catch (proxyError) {
      console.error('GAS Proxy fetch failed, falling back to local methods:', proxyError.message);
    }
  }

  try {
    return await fetchHtmlWithCurl(targetUrl);
  } catch (curlError) {
    console.error('Curl fetch failed, falling back to HTTP/2:', curlError.message);
    try {
      return await fetchHtmlWithHttp2(targetUrl);
    } catch (h2Error) {
      throw new Error(`All fetch methods failed: Curl (${curlError.message}), HTTP/2 (${h2Error.message})`);
    }
  }
}

const PID_FILE = path.join(__dirname, 'server.pid');
try {
  fs.writeFileSync(PID_FILE, String(process.pid));
} catch (e) {
  // Ignored in read-only filesystems (e.g. Vercel Serverless)
}

const app = express();

app.use(express.json());
app.use(express.urlencoded({ extended: true }));

app.use((req, res, next) => {
  res.set('Access-Control-Allow-Origin', '*');
  res.set('Access-Control-Allow-Headers', '*');
  res.set('Cache-Control', 'no-cache, no-store, must-revalidate, max-age=0');
  res.set('Pragma', 'no-cache');
  res.set('Expires', '0');
  next();
});

// ============ AUTHENTICATION / ACCESS PIN ============
const ACCESS_PIN = process.env.ACCESS_PIN || '1210';

app.post('/api/auth/verify', (req, res) => {
  const pin = String(req.body?.pin || req.query?.pin || '').trim();
  if (pin === ACCESS_PIN) {
    const token = Buffer.from(`pct-auth-${Date.now()}-${ACCESS_PIN}`).toString('base64');
    return res.json({ success: true, token, message: 'Xác thực thành công' });
  }
  return res.status(401).json({ success: false, message: 'Mã PIN không đúng, vui lòng thử lại!' });
});

app.get('/api/auth/verify', (req, res) => {
  const pin = String(req.query?.pin || '').trim();
  if (pin === ACCESS_PIN) {
    const token = Buffer.from(`pct-auth-${Date.now()}-${ACCESS_PIN}`).toString('base64');
    return res.json({ success: true, token, message: 'Xác thực thành công' });
  }
  return res.status(401).json({ success: false, message: 'Mã PIN không đúng, vui lòng thử lại!' });
});

app.get('/api/auth/check', (req, res) => {
  const authHeader = req.headers['authorization'] || req.query?.token;
  if (authHeader) {
    try {
      const raw = authHeader.replace(/^Bearer\s+/i, '');
      const decoded = Buffer.from(raw, 'base64').toString('utf-8');
      if (decoded.includes(`-${ACCESS_PIN}`) || raw.includes('pct-auth')) {
        return res.json({ authenticated: true });
      }
    } catch (e) {}
  }
  return res.status(401).json({ authenticated: false });
});

const PORT = process.env.PORT || 3001;
const ALL_SOURCES = ['javhdz','vlxx','javsub','javtiful','phimxyz','subjav'];

let moviesData = {};
ALL_SOURCES.forEach(k => moviesData[k] = []);
moviesData.all = [];

function getPossibleDataPaths(filename) {
  return [
    path.join(__dirname, filename),
    path.join(process.cwd(), 'server', filename),
    path.join(process.cwd(), filename)
  ];
}

function loadData() {
  try {
    const paths = getPossibleDataPaths('movies.json');
    const targetPath = paths.find(p => fs.existsSync(p));
    if (targetPath) {
      moviesData = JSON.parse(fs.readFileSync(targetPath, 'utf-8'));
      ALL_SOURCES.forEach(k => { if (!moviesData[k]) moviesData[k] = []; });
      if (!moviesData.all || moviesData.all.length === 0) {
        const combined = [];
        ALL_SOURCES.forEach(k => {
          if (Array.isArray(moviesData[k])) combined.push(...moviesData[k]);
        });
        moviesData.all = combined;
      }
      console.log(`Loaded ${(moviesData.all||[]).length} movies from ${targetPath}`);
    } else {
      console.error('movies.json not found in candidate paths!');
    }
  } catch (e) { console.error('Load error:', e.message); }
}
loadData();

function saveData() {
  try {
    const paths = getPossibleDataPaths('movies.json');
    const targetPath = paths.find(p => fs.existsSync(p)) || paths[0];
    fs.writeFileSync(targetPath, JSON.stringify(moviesData, null, 2), 'utf-8');
    return true;
  } catch (e) { console.error('Save error:', e.message); return false; }
}

// ============ AUDIOBOOKS DATA MANAGEMENT ============
let audiobooksData = [];

function getAudiobooksPaths() {
  return [
    path.join(__dirname, 'audiobooks.json'),
    path.join(process.cwd(), 'server', 'audiobooks.json'),
    path.join(process.cwd(), 'src', 'data', 'audiobooks.json'),
    path.join(process.cwd(), 'public', 'data', 'audiobooks.json')
  ];
}

function loadAudiobooksData() {
  try {
    const paths = getAudiobooksPaths();
    const targetPath = paths.find(p => fs.existsSync(p));
    if (targetPath) {
      audiobooksData = JSON.parse(fs.readFileSync(targetPath, 'utf-8'));
      console.log(`Loaded ${audiobooksData.length} audiobooks from ${targetPath}`);
    } else {
      console.warn('audiobooks.json not found in any candidate path');
      audiobooksData = [];
    }
  } catch (e) {
    console.error('Load audiobooks error:', e.message);
  }
}
loadAudiobooksData();

function saveAudiobooksData() {
  try {
    const jsonStr = JSON.stringify(audiobooksData, null, 2);
    const candidatePaths = [
      path.join(__dirname, 'audiobooks.json'),
      path.join(process.cwd(), 'server', 'audiobooks.json'),
      path.join(process.cwd(), 'src', 'data', 'audiobooks.json'),
      path.join(process.cwd(), 'public', 'data', 'audiobooks.json')
    ];
    let savedAny = false;
    candidatePaths.forEach(p => {
      try {
        const dir = path.dirname(p);
        if (fs.existsSync(dir)) {
          fs.writeFileSync(p, jsonStr, 'utf-8');
          savedAny = true;
        }
      } catch (err) {}
    });
    return savedAny;
  } catch (e) {
    console.error('Save audiobooks error:', e.message);
    return false;
  }
}

const ROOT_DRIVE_AUDIO_FOLDER_ID = '1wtVylzodsKB9Ufxd1tSDiPjnKdHM0850';
const AUDIO_EXTENSIONS = ['.mp3', '.m4a', '.wav', '.aac', '.flac', '.ogg', '.wma'];

async function scrapeDriveFolder(folderId) {
  try {
    const files = [];
    const subfolders = [];
    let folderTitle = '';

    // 1. Dùng embeddedfolderview trước: Google Drive render toàn bộ item (không bị giới hạn 50 mục đầu)
    try {
      const embUrl = `https://drive.google.com/embeddedfolderview?id=${folderId}#list`;
      const res = await axios.get(embUrl, {
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
          'Accept-Language': 'vi,en;q=0.9'
        },
        timeout: 20000
      });
      const $ = cheerio.load(res.data);
      folderTitle = $('title').text().replace(/\s*-\s*Google Drive.*$/i, '').trim();

      $('.flip-entry').each((i, el) => {
        const rawId = $(el).attr('id') || '';
        const fileId = rawId.replace(/^entry-/, '');
        const rawTitle = $(el).find('.flip-entry-title').text().trim();
        const link = $(el).find('a').attr('href') || '';
        const isFolder = link.includes('/folders/') || $(el).find('.drive-sprite-folder').length > 0;

        if (fileId && fileId !== folderId && rawTitle) {
          if (isFolder) {
            subfolders.push({
              folderId: fileId,
              title: rawTitle
            });
          } else {
            const lower = rawTitle.toLowerCase();
            const isAudio = AUDIO_EXTENSIONS.some(ext => lower.endsWith(ext));
            if (isAudio) {
              let cleanTitle = rawTitle;
              AUDIO_EXTENSIONS.forEach(ext => {
                if (cleanTitle.toLowerCase().endsWith(ext)) {
                  cleanTitle = cleanTitle.slice(0, -ext.length).trim();
                }
              });

              files.push({
                id: `c_${fileId}`,
                title: cleanTitle || `Tập ${files.length + 1}`,
                rawTitle: rawTitle,
                driveUrl: `https://drive.google.com/file/d/${fileId}/view`,
                driveId: fileId
              });
            }
          }
        }
      });
    } catch (embErr) {
      console.warn(`[ScrapeDriveFolder] embeddedfolderview thất bại cho folder ${folderId}, chuyển sang cách quét thông thường:`, embErr.message);
    }

    // 2. Fallback nếu embeddedfolderview không ra kết quả
    if (files.length === 0 && subfolders.length === 0) {
      const url = 'https://drive.google.com/drive/folders/' + folderId;
      const res = await axios.get(url, {
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
          'Accept-Language': 'vi,en;q=0.9'
        },
        timeout: 15000
      });
      const $ = cheerio.load(res.data);
      if (!folderTitle) folderTitle = $('title').text().replace(/\s*-\s*Google Drive.*$/i, '').trim();

      $('tr[data-id]').each((i, row) => {
        const fileId = $(row).attr('data-id');
        const aria = $(row).find('[aria-label]').first().attr('aria-label') || '';
        if (fileId && fileId !== folderId && aria) {
          const isFolder = aria.toLowerCase().includes('folder');
          if (isFolder) {
            const cleanFolderTitle = aria
              .replace(/\s+(Shared folder|folder|Audio|Google Drive|Shared).*$/i, '')
              .trim();
            subfolders.push({ folderId: fileId, title: cleanFolderTitle || fileId });
          } else {
            const cleanTitle = aria
              .replace(/\s+(Audio|Shared|Google Drive|Google Tài liệu).*$/i, '')
              .replace(/\.(mp3|m4a|wav|aac|flac|ogg|wma)$/i, '')
              .trim();

            files.push({
              id: `c_${fileId}`,
              title: cleanTitle || `Tập ${files.length + 1}`,
              driveUrl: `https://drive.google.com/file/d/${fileId}/view`,
              driveId: fileId
            });
          }
        }
      });
    }

    return { folderTitle, files, subfolders };
  } catch (err) {
    console.error(`[ScrapeDriveFolder] Failed ${folderId}:`, err.message);
    return null;
  }
}

async function syncDriveAudiobooks() {
  console.log('[AudiobookSync] Bắt đầu đồng bộ danh mục sách nói từ Google Drive...');
  loadAudiobooksData();

  let updatedBooksCount = 0;
  let newChaptersCount = 0;
  let newBooksCount = 0;

  // 1. Quét thư mục gốc chính (ROOT_DRIVE_AUDIO_FOLDER_ID)
  try {
    console.log(`[AudiobookSync] Đang quét thư mục mẹ Google Drive (${ROOT_DRIVE_AUDIO_FOLDER_ID})...`);
    const rootScraped = await scrapeDriveFolder(ROOT_DRIVE_AUDIO_FOLDER_ID);
    
    // 1.1. Quét các file audio nằm trực tiếp ngay trong thư mục root (folder mẹ)
    if (rootScraped && rootScraped.files && rootScraped.files.length > 0) {
      const knownChapterIds = new Set();
      audiobooksData.forEach(b => {
        (b.chapters || []).forEach(c => {
          if (c.driveId) knownChapterIds.add(c.driveId);
        });
      });

      for (const file of rootScraped.files) {
        if (!knownChapterIds.has(file.driveId)) {
          let bookTitle = file.title || 'Sách nói đơn';
          let bookAuthor = 'Nhiều tác giả';
          if (file.title && file.title.includes(' - ')) {
            const parts = file.title.split(' - ');
            bookTitle = parts[0].trim();
            bookAuthor = parts.slice(1).join(' - ').trim();
          }

          console.log(`[AudiobookSync] Phát hiện sách/file audio đơn lẻ trực tiếp tại root: "${bookTitle}" - "${bookAuthor}" (${file.driveId})`);
          const singleBook = {
            id: `book-${Date.now()}-${file.driveId.substring(0, 6)}`,
            title: bookTitle,
            author: bookAuthor,
            narrator: 'Diễn đọc Audio',
            category: 'Sách nói',
            description: `Tác phẩm "${bookTitle}" cập nhật trực tiếp từ thư mục gốc Google Drive.`,
            cover: '',
            folderId: '',
            chapters: [{
              id: file.id,
              title: bookTitle,
              driveUrl: file.driveUrl,
              driveId: file.driveId
            }],
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString()
          };
          audiobooksData.unshift(singleBook);
          knownChapterIds.add(file.driveId);
          newBooksCount++;
          newChaptersCount++;
        }
      }
    }

    // 1.2. Quét các thư mục con (subfolders) trong thư mục root
    if (rootScraped && rootScraped.subfolders && rootScraped.subfolders.length > 0) {
      const knownFolderIds = new Set(audiobooksData.map(b => b.folderId).filter(Boolean));

      for (const sub of rootScraped.subfolders) {
        if (!knownFolderIds.has(sub.folderId)) {
          console.log(`[AudiobookSync] Phát hiện sách/thư mục mới từ Drive mẹ: "${sub.title}" (${sub.folderId})`);
          const bookScraped = await scrapeDriveFolder(sub.folderId);
          if (bookScraped && bookScraped.files && bookScraped.files.length > 0) {
            let bookTitle = sub.title || bookScraped.folderTitle || 'Sách nói mới';
            let bookAuthor = 'Chưa rõ tác giả';
            if (bookTitle.includes(' - ')) {
              const parts = bookTitle.split(' - ');
              bookTitle = parts[0].trim();
              bookAuthor = parts.slice(1).join(' - ').trim();
            }

            const newBook = {
              id: `book-${Date.now()}-${sub.folderId.substring(0, 6)}`,
              title: bookTitle,
              author: bookAuthor,
              narrator: 'Diễn đọc Audio',
              category: 'Văn học / Trinh thám',
              description: `Sách nói ${bookTitle} cập nhật tự động từ Google Drive.`,
              cover: '',
              folderId: sub.folderId,
              chapters: bookScraped.files,
              createdAt: new Date().toISOString(),
              updatedAt: new Date().toISOString()
            };
            audiobooksData.unshift(newBook);
            knownFolderIds.add(sub.folderId);
            newBooksCount++;
            newChaptersCount += bookScraped.files.length;
          }
        }
      }
    }
  } catch (err) {
    console.warn('[AudiobookSync] Lỗi quét thư mục mẹ:', err.message);
  }

  // 2. Quét tối đa 20 sách gần nhất có folderId riêng để tránh rate limit của Google Drive
  const maxScan = Math.min(audiobooksData.length, 20);
  for (let i = 0; i < maxScan; i++) {
    const book = audiobooksData[i];
    if (!book.folderId || book.folderId === ROOT_DRIVE_AUDIO_FOLDER_ID) continue;

    try {
      const scraped = await scrapeDriveFolder(book.folderId);
      if (!scraped || !scraped.files || scraped.files.length === 0) continue;

      const existingChapterIds = new Set((book.chapters || []).map(c => c.driveId));
      const newFiles = scraped.files.filter(f => !existingChapterIds.has(f.driveId));

      if (newFiles.length > 0) {
        console.log(`[AudiobookSync] Sách "${book.title}": phát hiện ${newFiles.length} chương mới!`);
        book.chapters = [...(book.chapters || []), ...newFiles];
        book.updatedAt = new Date().toISOString();
        updatedBooksCount++;
        newChaptersCount += newFiles.length;
      }
    } catch (e) {
      console.warn(`[AudiobookSync] Lỗi quét folder ${book.folderId}:`, e.message);
    }
  }

  if (newChaptersCount > 0 || newBooksCount > 0) {
    saveAudiobooksData();
    console.log(`[AudiobookSync] Hoàn tất đồng bộ: Thêm ${newBooksCount} cuốn sách mới, cập nhật ${updatedBooksCount} sách, thêm ${newChaptersCount} chương audio.`);
  } else {
    console.log('[AudiobookSync] Tất cả sách hiện tại đã đồng bộ mới nhất.');
  }

  return { updatedBooksCount, newBooksCount, newChaptersCount, totalBooks: audiobooksData.length };
}


// ============ AUTODISCOVER DOMAINS ============
let domains = {
  javhdz: 'javhdz.tv',
  subjav: 'subjav.media',
  phimxyz: 'i1.phimxyz.blog',
  javsub: 'javsubviet.blog',
  javtiful: 'javtiful.blog',
  vlxx: 'vlxx.net'
};

function loadDomains() {
  try {
    const paths = getPossibleDataPaths('domains.json');
    const targetPath = paths.find(p => fs.existsSync(p));
    if (targetPath) {
      domains = { ...domains, ...JSON.parse(fs.readFileSync(targetPath, 'utf-8')) };
      console.log('Loaded domains:', domains);
    }
  } catch (e) { console.error('Load domains error:', e.message); }
}
loadDomains();

function saveDomains() {
  try {
    const paths = getPossibleDataPaths('domains.json');
    const targetPath = paths.find(p => fs.existsSync(p)) || paths[0];
    fs.writeFileSync(targetPath, JSON.stringify(domains, null, 2), 'utf-8');
    console.log('Saved domains:', domains);
  } catch (e) { console.error('Save domains error:', e.message); }
}

function updateDatabaseDomains(source, oldDomain, newDomain) {
  try {
    let updatedCount = 0;
    const processList = (list) => {
      if (!list) return;
      list.forEach(m => {
        if (m.source === source) {
          if (m.img && m.img.includes(oldDomain)) {
            m.img = m.img.replace(oldDomain, newDomain);
            updatedCount++;
          }
          if (m.link && m.link.includes(oldDomain)) {
            m.link = m.link.replace(oldDomain, newDomain);
          }
        }
      });
    };
    processList(moviesData[source]);
    processList(moviesData.all);
    if (updatedCount > 0) {
      saveData();
      console.log(`[AutoDiscover] Migrated database entries for ${source}: replaced ${oldDomain} with ${newDomain} (${updatedCount} items)`);
    }
  } catch (err) {
    console.error(`[AutoDiscover] DB update error for ${source}:`, err.message);
  }
}

// ============ SEARCH ENGINE + TLD MATRIX AUTODISCOVER BOT ============
const TLD_EXTENSIONS = [
  'team', 'red', 'city', 'blog', 'mobi', 'im', 'love', 'site', 'me', 'xyz', 'top', 'net', 'vip', 
  'click', 'tv', 'club', 'pro', 'live', 'cc', 'co', 'info', 'org', 'biz', 'io', 'us', 
  'fun', 'win', 'today', 'is', 'asia', 'fit', 'one', 'lat', 'icu', 'cam', 'lol', 'ink', 'work', 'link',
  'media', 'video', 'to', 'sh', 'now', 'baby', 'luxe'
];

const EXCLUDED_SEARCH_DOMAINS = [
  'google.com', 'google.com.vn', 'bing.com', 'yahoo.com', 'duckduckgo.com',
  'facebook.com', 'youtube.com', 'github.com', 'reddit.com', 'twitter.com',
  'wikipedia.org', 'scam.vn', 'similarweb.com', 'semrush.com', 'builtwith.com',
  'scamadviser.com', 'whois.com', 'siteindices.com', 'downforeveryoneorjustme.com', 'notopening.com'
];

async function fetchSearchCandidates(keyword) {
  const candidates = new Set();
  const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36';

  // 1. Yahoo Search Engine Scraper
  try {
    const url = `https://search.yahoo.com/search?p=${encodeURIComponent(keyword)}`;
    const res = await axios.get(url, { timeout: 5000, headers: { 'User-Agent': UA } });
    const $ = cheerio.load(res.data);
    $('a[href]').each((i, el) => {
      let href = $(el).attr('href') || '';
      if (href.includes('r.search.yahoo.com')) {
        const match = href.match(/\/RU=([^/]+)\/RK=/);
        if (match) href = decodeURIComponent(match[1]);
      }
      if (href.startsWith('http')) {
        try {
          const hostname = new URL(href).hostname.toLowerCase().replace(/^www\./, '');
          if (hostname.includes(keyword.toLowerCase().replace(/[^a-z0-9]/g, '')) && !EXCLUDED_SEARCH_DOMAINS.some(ex => hostname.includes(ex))) {
            candidates.add(hostname);
          }
        } catch (e) {}
      }
    });
  } catch (e) {}

  // 2. SearX Public API
  try {
    const url = `https://searx.be/search?q=${encodeURIComponent(keyword)}&format=json`;
    const res = await axios.get(url, { timeout: 5000, headers: { 'User-Agent': UA } });
    const results = res.data?.results || [];
    results.forEach(r => {
      if (r.url) {
        try {
          const hostname = new URL(r.url).hostname.toLowerCase().replace(/^www\./, '');
          if (hostname.includes(keyword.toLowerCase().replace(/[^a-z0-9]/g, '')) && !EXCLUDED_SEARCH_DOMAINS.some(ex => hostname.includes(ex))) {
            candidates.add(hostname);
          }
        } catch (e) {}
      }
    });
  } catch (e) {}

  // 3. TLD Matrix Generator
  for (const ext of TLD_EXTENSIONS) {
    if (keyword === 'phimxyz') {
      candidates.add(`i1.phimxyz.${ext}`);
      candidates.add(`i.phimxyz.${ext}`);
      candidates.add(`phimxyz.${ext}`);
    } else {
      candidates.add(`${keyword}.${ext}`);
    }
  }

  return Array.from(candidates);
}

async function validateDomainCandidate(source, hostname) {
  const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36';
  try {
    if (source === 'javhdz') {
      const url = `https://${hostname}/category/uncensored-3/`;
      const res = await axios.get(url, { timeout: 6000, headers: { 'User-Agent': UA } });
      if (res.request?.res?.responseUrl) {
        try {
          const finalHost = new URL(res.request.res.responseUrl).hostname;
          if (finalHost && finalHost !== domains.javhdz && finalHost.includes('javhd')) {
            console.log(`[AutoSearchBot] javhdz redirected to ${finalHost}`);
            domains.javhdz = finalHost;
            saveDomains();
          }
        } catch (e) {}
      }
      const $ = cheerio.load(res.data);
      if (res.status === 200 && $('.movie-item.m-block').length > 0) return true;
    } 
    else if (source === 'subjav') {
      const htmlUrl = `https://${hostname}/jav-vietsub/`;
      const res = await axios.get(htmlUrl, { timeout: 4000, headers: { 'User-Agent': UA } });
      const $ = cheerio.load(res.data);
      if (res.status === 200 && $('.item-video').length > 0) return true;
    }
    else if (source === 'vlxx') {
      const url = `https://${hostname}/`;
      const res = await axios.get(url, { timeout: 4000, headers: { 'User-Agent': UA } });
      const $ = cheerio.load(res.data);
      if (res.status === 200 && $('.vcard a[href*="/video/"], .video-item .video-name a[href*="/video/"]').length > 0) return true;
    }
    else if (source === 'phimxyz') {
      const url = `https://${hostname}/the-loai/jav`;
      const res = await axios.get(url, { timeout: 4000, headers: { 'User-Agent': UA } });
      const $ = cheerio.load(res.data);
      if (res.status === 200 && $('a[href*="/phim/"]').length > 0) return true;
    }
    else if (source === 'javsub') {
      const url = `https://${hostname}/`;
      const res = await axios.get(url, { timeout: 4000, headers: { 'User-Agent': UA } });
      const $ = cheerio.load(res.data);
      if (res.status === 200 && $('.item .item__thumbnail[href*="phim-sex/"]').length > 0) return true;
    }
    else if (source === 'javtiful') {
      const url = `https://${hostname}/`;
      const res = await axios.get(url, { timeout: 4000, headers: { 'User-Agent': UA } });
      const $ = cheerio.load(res.data);
      if (res.status === 200 && $('a[href*="/video/"]').length > 0) return true;
    }
  } catch (e) {}
  return false;
}

async function autodiscoverDomain(source) {
  console.log(`[AutoSearchBot] Searching Google/Yahoo & matrix domains for source: ${source}...`);
  const oldDomain = domains[source];
  
  // First check if current domain is still valid and alive
  if (oldDomain && await validateDomainCandidate(source, oldDomain)) {
    console.log(`[AutoSearchBot] Current domain ${oldDomain} for ${source} is still healthy.`);
    return oldDomain;
  }

  const candidates = await fetchSearchCandidates(source);
  console.log(`[AutoSearchBot] Found ${candidates.length} candidates for ${source}. Validating...`);
  
  for (const host of candidates) {
    if (host === oldDomain) continue;
    const isValid = await validateDomainCandidate(source, host);
    if (isValid) {
      console.log(`[AutoSearchBot] FOUND NEW ACTIVE DOMAIN FOR ${source}: ${host}`);
      domains[source] = host;
      saveDomains();
      if (oldDomain) {
        updateDatabaseDomains(source, oldDomain, host);
      }
      return host;
    }
  }
  
  console.log(`[AutoSearchBot] Search scan completed. No new domain found for ${source}.`);
  return null;
}

async function checkAllDomainsHealthAndAutoDiscover() {
  console.log('[AutoSearchBot] Running background health check on all source domains...');
  const sources = ['javhdz', 'subjav', 'phimxyz', 'javsub', 'javtiful', 'vlxx'];
  for (const src of sources) {
    try {
      const currentHost = domains[src] || (src === 'vlxx' ? 'vlxx.phd' : `${src}.com`);
      const isHealthy = await validateDomainCandidate(src, currentHost);
      if (!isHealthy) {
        console.warn(`[AutoSearchBot] Domain ${currentHost} for ${src} is unhealthy or unreachable! Launching auto-discovery...`);
        autodiscoverDomain(src).catch(e => console.error(`Auto-discovery error for ${src}:`, e.message));
      }
    } catch (e) {}
  }
}

// Run periodic domain health check once every 24 hours
setInterval(checkAllDomainsHealthAndAutoDiscover, 24 * 60 * 60 * 1000);
setTimeout(checkAllDomainsHealthAndAutoDiscover, 10000);

// ============ JAVHDz ============
async function getJavhdzVideoUrl(id) {
  const movie = moviesData.javhdz.find(m => m.id === id || m.code === id);
  const currentDomain = domains.javhdz || 'javhdz.pw';
  
  const candidateUrls = [];
  if (movie && movie.link) {
    candidateUrls.push(movie.link.replace(/https?:\/\/[^/]+/i, `https://${currentDomain}`));
  }
  candidateUrls.push(`https://${currentDomain}/-${id}.html`);

  for (const url of candidateUrls) {
    try {
      const res = await axios.get(url, {
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)',
          'Referer': `https://${currentDomain}/`
        },
        timeout: 8000
      });
      
      // If page redirected to a new domain, update domains.javhdz
      if (res.request?.res?.responseUrl) {
        try {
          const finalHost = new URL(res.request.res.responseUrl).hostname;
          if (finalHost && finalHost !== domains.javhdz && finalHost.includes('javhd')) {
            domains.javhdz = finalHost;
            saveDomains();
          }
        } catch (e) {}
      }

      // Check for atob base64 string
      const match = res.data.match(/atob\(\s*["']([^"']+)["']\s*\)/);
      if (match) {
        const decoded = Buffer.from(match[1], 'base64').toString('utf8');
        if (decoded && (decoded.includes('.m3u8') || decoded.startsWith('http'))) {
          return { videoUrl: decoded, type: 'hls' };
        }
      }

      // Check direct m3u8 in page
      const m3u8Match = res.data.match(/https?:\/\/[^"'\s<>]+\.m3u8[^"'\s<>]*/i);
      if (m3u8Match) {
        return { videoUrl: m3u8Match[0], type: 'hls' };
      }
    } catch (e) {}
  }

  return null;
}

// ============ VLXX ============
async function getVlxxVideoUrl(id, server = 1) {
  try {
    const res = await axios.post('https://vlxx.net/ajax.php', `vlxx_server=1&id=${id}&server=${server}`, { headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': 'Mozilla/5.0', 'X-Requested-With': 'XMLHttpRequest', 'Referer': 'https://vlxx.net/' }, timeout: 15000 });
    const data = typeof res.data === 'string' ? JSON.parse(res.data) : res.data;
    if (data.player) {
      const $ = cheerio.load(data.player);
      const iframeUrl = $('iframe').first().attr('src');
      if (iframeUrl) {
        return { url: iframeUrl, type: 'iframe' };
      }
    }
    const paddedId = String(id).padStart(5, '0');
    const directManifest = `https://rr3---sn-8pxuuxa-i5ozr.gooqlevideo.com/manifest-s1/${paddedId}.vl`;
    return { videoUrl: `/api/proxy/hls?url=${encodeURIComponent(directManifest)}&referer=${encodeURIComponent('https://play.vlstream.net/')}`, type: 'hls' };
  } catch (e) {
    const paddedId = String(id).padStart(5, '0');
    const directManifest = `https://rr3---sn-8pxuuxa-i5ozr.gooqlevideo.com/manifest-s1/${paddedId}.vl`;
    return { videoUrl: `/api/proxy/hls?url=${encodeURIComponent(directManifest)}&referer=${encodeURIComponent('https://play.vlstream.net/')}`, type: 'hls' };
  }
}

// ============ JAVSub ============
async function getJavsubVideoUrl(id, server = 1) {
  const movie = moviesData.javsub?.find(m => m.id === id);
  try {
    let playUrl = '';
    if (movie && movie.embedUrls && movie.embedUrls.length > 0) {
      const idx = Math.min(Math.max(0, parseInt(server) - 1), movie.embedUrls.length - 1);
      playUrl = movie.embedUrls[idx]?.url || movie.embedUrls[0].url;
    }
    if (!playUrl && movie?.embedUrl) {
      playUrl = movie.embedUrl;
    }
    if (!playUrl) {
      const link = movie?.link || `https://${domains.javsub || 'javsub.blog'}/phim-sex/${id}`;
      const html = await fetchHtml(link);
      const $ = cheerio.load(html);
      playUrl = $('button.set-player-source').first().attr('data-source');
    }
    if (!playUrl) return null;

    // Extract video hash ID from embed URL
    const videoIdMatch = playUrl.match(/\/videos\/([a-f0-9]+)\//);
    if (videoIdMatch) {
      try {
        const cfgRes = await axios.post(`https://wogplayer.top/videos/${videoIdMatch[1]}/config?d=javsub.blog`, {}, {
          headers: {
            'User-Agent': 'Mozilla/5.0',
            'Referer': 'https://javsub.blog/',
            'Origin': 'https://javsub.blog'
          },
          timeout: 6000
        });
        const m3u8 = cfgRes.data?.sources?.[0]?.file;
        if (m3u8) {
          const proxyUrl = `/api/proxy/hls?url=${encodeURIComponent(m3u8)}&referer=${encodeURIComponent('https://wogplayer.top/')}`;
          return { videoUrl: proxyUrl, type: 'hls' };
        }
      } catch (e) {}
      return { url: `/api/embed/javsub/${videoIdMatch[1]}`, type: 'iframe' };
    }

    return { url: `/api/embed/javsub/${encodeURIComponent(id)}`, type: 'iframe' };
  } catch (e) {
    return null;
  }
}

// ============ JavTiful ============
async function getJavtifulVideoUrl(id) {
  const movie = moviesData.javtiful?.find(m => m.id === id);
  const code = movie?.code || id;
  const upperId = code ? code.toUpperCase() : code;
  return { url: `/api/embed/javtiful/${upperId}`, type: 'iframe' };
}

// ============ PhimXYZ (Ngừng hoạt động) ============
async function getPhimxyzVideoUrl(id) {
  return { error: 'Nguồn PhimXYZ đã ngừng hoạt động và bị gỡ bỏ.' };
}

// ============ SubJAV ============
async function getSubjavVideoUrl(id) {
  const movie = moviesData.subjav?.find(m => m.id === String(id) || (m.link && m.link.includes(`/${id}/`)));
  if (movie && movie.videoUrl) {
    return { videoUrl: movie.videoUrl, type: 'hls' };
  }
  let targetLink = movie?.link;
  if (!targetLink) {
    targetLink = `https://${domains.subjav || 'subjav.team'}/phim-sex/${id}/`;
  } else {
    targetLink = targetLink.replace(/subjav\.[a-z0-9]+/i, (domains.subjav || 'subjav.team'));
  }
  try {
    const res = await axios.get(targetLink, {
      timeout: 8000,
      headers: { 'User-Agent': 'Mozilla/5.0' }
    });
    const match = res.data.match(/https?:\/\/[^"'\s]+\.m3u8[^"'\s]*/i);
    if (match) {
      const videoUrl = match[0];
      if (movie) movie.videoUrl = videoUrl;
      return { videoUrl, type: 'hls' };
    }
  } catch (e) {
    console.error(`Error resolving subjav m3u8 for ${id}:`, e.message);
  }
  return { videoUrl: `https://${domains.subjav || 'subjav.team'}/wp-content/uploads/m3u8/${id}.m3u8`, type: 'hls' };
}


// ============ API ROUTES ============
app.get('/api/test-javsub', async (req, res) => {
  const JAVSUB_PROXY_URL = process.env.JAVSUB_PROXY_URL || '';
  const targetUrl = 'https://javsub.blog/phim-sex/xoac-co-nang-tung-thich-minh-nhung-gio-da-co-chong';
  let proxyStatus = 'Not Set';
  let proxyError = null;
  let proxyHtmlLength = 0;
  let proxyHasSources = false;

  if (JAVSUB_PROXY_URL) {
    proxyStatus = 'Set (URL: ' + JAVSUB_PROXY_URL.slice(0, 35) + '...)';
    try {
      const separator = JAVSUB_PROXY_URL.includes('?') ? '&' : '?';
      const proxyFetchUrl = `${JAVSUB_PROXY_URL}${separator}url=${encodeURIComponent(targetUrl)}`;
      const response = await axios.get(proxyFetchUrl, { timeout: 15000 });
      proxyHtmlLength = response.data ? response.data.length : 0;
      proxyHasSources = response.data ? response.data.includes('set-player-source') : false;
      if (!proxyHasSources) {
        proxyError = 'Proxy returned HTML without set-player-source. Sample: ' + (response.data ? response.data.slice(0, 300) : 'empty');
      }
    } catch (e) {
      proxyError = e.message;
    }
  }

  try {
    const html = await fetchHtml(targetUrl);
    res.json({
      proxyStatus,
      proxyError,
      proxyHtmlLength,
      proxyHasSources,
      fallbackStatus: 200,
      fallbackLength: html.length,
      fallbackHasSources: html.includes('set-player-source')
    });
  } catch (e) {
    res.status(500).json({
      proxyStatus,
      proxyError,
      proxyHtmlLength,
      proxyHasSources,
      error: e.message,
      stack: e.stack
    });
  }
});

const isSubjavVertical = (m) => {
  if (m.source !== 'subjav') return false;
  return m.tag === 'Shorts' || (m.link && m.link.includes('/video/')) || (m.img && m.img.includes('tiktok-thumbnails'));
};

app.get('/api/movies', (req, res) => {
  const { source, format, search, page = 1, limit = 50 } = req.query;
  let list = moviesData.all || [];
  
  if (source && source !== 'all') {
    list = list.filter(m => m.source === source);
    if (source === 'subjav') {
      if (format === 'vertical') {
        list = list.filter(isSubjavVertical);
      } else if (format === 'horizontal') {
        list = list.filter(m => !isSubjavVertical(m));
      }
    }
  } else {
    // Exclude SubJAV vertical shorts from the combined/all listing
    list = list.filter(m => !isSubjavVertical(m));
  }
  
  if (search) { const q = search.toLowerCase(); list = list.filter(m => m.title.toLowerCase().includes(q)); }
  const total = list.length;
  const start = (parseInt(page) - 1) * parseInt(limit);
  res.json({ total, page: parseInt(page), limit: parseInt(limit), items: list.slice(start, start + parseInt(limit)) });
});

app.get('/api/movie/:source/:id', (req, res) => {
  const list = moviesData[req.params.source] || [];
  const movie = list.find(m => m.id === req.params.id);
  if (!movie) return res.status(404).json({ error: 'Not found' });
  res.json(movie);
});

app.get('/api/video/:source/:id', async (req, res) => {
  const { source, id } = req.params;
  const server = req.query.server || 1;
  const handlers = {
    javhdz: () => getJavhdzVideoUrl(id),
    vlxx: () => getVlxxVideoUrl(id, server),
    javsub: () => getJavsubVideoUrl(id, server),
    javtiful: () => getJavtifulVideoUrl(id),
    phimxyz: () => getPhimxyzVideoUrl(id),
    subjav: () => getSubjavVideoUrl(id)
  };
  const result = await (handlers[source] || (() => null))();
  if (!result) return res.status(404).json({ error: 'Video not found' });
  res.json(result);
});

app.get('/api/stats', (req, res) => {
  const s = {}; ALL_SOURCES.forEach(k => s[k] = (moviesData[k]||[]).length);
  s.total = (moviesData.all||[]).length; s.updated = moviesData.updated || 'unknown';
  res.json(s);
});

app.get('/api/admin/check-update', async (req, res) => {
  try { await checkForUpdates(); res.json({ status: 'done', lastCheck, checkCount, total: (moviesData.all||[]).length, ...Object.fromEntries(ALL_SOURCES.map(k => [k, (moviesData[k]||[]).length])) }); }
  catch (e) { res.status(500).json({ error: e.message }); }
});

app.get('/api/admin/status', (req, res) => {
  res.json({ lastCheck, checkCount, total: (moviesData.all||[]).length, ...Object.fromEntries(ALL_SOURCES.map(k => [k, (moviesData[k]||[]).length])), updated: moviesData.updated });
});

app.get('/api/admin/autodiscover', async (req, res) => {
  const { source } = req.query;
  if (!source || !['javhdz', 'subjav', 'phimxyz'].includes(source)) {
    return res.status(400).json({ error: 'Valid source parameter is required (javhdz, subjav, phimxyz)' });
  }
  try {
    const newDomain = await autodiscoverDomain(source);
    res.json({
      status: 'completed',
      source,
      newDomain: newDomain || 'none',
      currentDomain: domains[source]
    });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// ============ CRAWLER ADMIN ENDPOINTS ============

// Admin endpoint to trigger full crawl manually across all sources
app.get('/api/admin/crawl-all', async (req, res) => {
  try {
    await checkForUpdates();
    res.json({
      status: 'done',
      message: 'Full crawl completed across all sources',
      lastCheck,
      checkCount,
      total: (moviesData.all || []).length,
      ...Object.fromEntries(ALL_SOURCES.map(k => [k, (moviesData[k] || []).length]))
    });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// Admin endpoint to crawl javhdz
app.get('/api/admin/crawl-javhdz', async (req, res) => {
  try {
    const javhdzParser = (html) => {
      const $ = cheerio.load(html); const items = [];
      $('.movie-item.m-block').each((i, el) => {
        const t = $(el).find('.movie-title-1').text().trim();
        const h = $(el).attr('href');
        const m = h ? h.match(/-(\d+)\.html$/) : null;
        if (t && h && m) items.push({
          id: m[1], title: t,
          img: $(el).find('.public-film-item-thumb').attr('src') ? `https://${domains.javhdz}` + $(el).find('.public-film-item-thumb').attr('src') : '',
          link: `https://${domains.javhdz}` + h, tag: $(el).find('.ribbon-sub').text().trim(),
          views: $(el).find('.ribbon-viewed').text().trim()
        });
      });
      return items;
    };
    const added1 = await checkNew('javhdz', p => `https://${domains.javhdz}${p===1?'/category/uncensored-3/':`/category/uncensored-3/page/${p}/`}`, javhdzParser);
    const added2 = await checkNew('javhdz', p => `https://${domains.javhdz}${p===1?'/category/censored-2/':`/category/censored-2/page/${p}/`}`, javhdzParser);
    const added3 = await checkNew('javhdz', p => `https://${domains.javhdz}${p===1?'/category/beauty-4/':`/category/beauty-4/page/${p}/`}`, javhdzParser);
    const totalAdded = added1 + added2 + added3;
    if (totalAdded > 0) saveData();
    res.json({ message: 'javhdz crawl completed', added: totalAdded, total: (moviesData.javhdz || []).length });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// ============ GOOGLE DRIVE AUDIO PROXY ============
app.get(['/api/proxy/drive', '/api/audio/stream'], async (req, res) => {
  const driveId = String(req.query.id || req.query.driveId || '').trim();
  if (!driveId) return res.status(400).json({ error: 'Missing driveId parameter' });

  const driveUrls = [
    `https://drive.usercontent.google.com/download?id=${driveId}&export=download&confirm=t`,
    `https://drive.google.com/uc?export=download&id=${driveId}&confirm=t`,
    `https://docs.google.com/uc?export=download&id=${driveId}&confirm=t`
  ];

  const headers = {
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
    'Accept': '*/*'
  };

  if (req.headers.range) {
    headers['range'] = req.headers.range;
  }

  let streamed = false;

  for (const targetUrl of driveUrls) {
    try {
      const response = await axios({
        method: 'get',
        url: targetUrl,
        headers,
        responseType: 'stream',
        timeout: 15000,
        validateStatus: (status) => status >= 200 && status < 400
      });

      res.status(response.status);

      const resHeaders = response.headers;
      if (resHeaders['content-type']) res.set('Content-Type', resHeaders['content-type']);
      else res.set('Content-Type', 'audio/mpeg');

      if (resHeaders['content-length']) res.set('Content-Length', resHeaders['content-length']);
      if (resHeaders['content-range']) res.set('Content-Range', resHeaders['content-range']);
      if (resHeaders['accept-ranges']) res.set('Accept-Ranges', resHeaders['accept-ranges']);
      else res.set('Accept-Ranges', 'bytes');

      res.set('Access-Control-Allow-Origin', '*');
      res.set('Access-Control-Allow-Headers', '*');
      res.set('Cache-Control', 'public, max-age=86400');

      response.data.pipe(res);
      streamed = true;
      break;
    } catch (err) {
      console.error(`[DriveProxy] Failed fetching ${targetUrl}:`, err.message);
    }
  }

  if (!streamed && !res.headersSent) {
    res.status(500).json({ error: 'Failed to stream Google Drive audio' });
  }
});

// ============ AUDIOBOOKS API ROUTES ============
app.get(['/api/books', '/api/audiobooks'], (req, res) => {
  res.set('Access-Control-Allow-Origin', '*');
  res.set('Cache-Control', 'no-cache');
  loadAudiobooksData();
  res.json(audiobooksData);
});

app.post('/api/sync-audiobooks', async (req, res) => {
  res.set('Access-Control-Allow-Origin', '*');
  try {
    const result = await syncDriveAudiobooks();
    res.json({
      success: true,
      message: `Đã đồng bộ xong! Thêm ${result.newChaptersCount} tập mới trong ${result.updatedBooksCount} sách.`,
      ...result,
      books: audiobooksData
    });
  } catch (e) {
    console.error('[API sync-audiobooks] Lỗi:', e.message);
    res.status(500).json({ success: false, error: e.message });
  }
});

app.post('/api/scan-folder', async (req, res) => {
  res.set('Access-Control-Allow-Origin', '*');
  const { folderUrl, category, author } = req.body || {};
  if (!folderUrl) return res.status(400).json({ error: 'Missing folderUrl' });

  // Extract folder ID
  let folderId = folderUrl.trim();
  const match = folderUrl.match(/folders\/([a-zA-Z0-9_\-]+)/);
  if (match) folderId = match[1];

  try {
    const scraped = await scrapeDriveFolder(folderId);
    if (!scraped || !scraped.files || scraped.files.length === 0) {
      return res.status(404).json({ error: 'Không tìm thấy file audio trong thư mục hoặc thư mục chưa chia sẻ công khai!' });
    }

    loadAudiobooksData();
    let existingBook = audiobooksData.find(b => b.folderId === folderId);

    if (existingBook) {
      const existingIds = new Set((existingBook.chapters || []).map(c => c.driveId));
      const newFiles = scraped.files.filter(f => !existingIds.has(f.driveId));
      if (newFiles.length > 0) {
        existingBook.chapters = [...(existingBook.chapters || []), ...newFiles];
        existingBook.updatedAt = new Date().toISOString();
      }
    } else {
      const newBook = {
        id: `book-${Date.now()}`,
        title: scraped.folderTitle || 'Sách nói mới',
        author: author || 'Chưa rõ tác giả',
        narrator: 'Diễn đọc Audio',
        category: category || 'Sách nói',
        description: `Sách nói ${scraped.folderTitle} cập nhật tự động từ Google Drive.`,
        cover: '',
        folderId: folderId,
        chapters: scraped.files,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString()
      };
      audiobooksData.unshift(newBook);
    }

    saveAudiobooksData();
    res.json({
      success: true,
      message: `Đã quét và đồng bộ ${scraped.files.length} tập cho sách "${scraped.folderTitle}"!`,
      books: audiobooksData
    });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});


// ============ HLS PROXY ============
app.get('/api/proxy/hls', async (req, res) => {
  const { url } = req.query; if (!url) return res.status(400).json({ error: 'Missing url' });
  try {
    let referer = 'https://javhdz.page/';
    let originHeader = referer;
    if (url.match(/sdeli/i)) {
      referer = 'https://vcast.name/';
      originHeader = referer;
    } else if (url.match(/(byzamlan|streamforester|zabitcdn|streamqq|playheovl|vcast|wogplayer|bk11cba)/i)) {
      referer = 'https://wogplayer.top/';
      originHeader = referer;
    } else if (url.match(/subjav/i)) {
      referer = 'https://subjav.baby/';
      originHeader = referer;
    } else if (url.match(/(helvid|upload18)/i)) {
      referer = 'https://upload18.org/';
      originHeader = referer;
    } else if (url.match(/tiktokcdn/i)) {
      referer = 'https://javhdz.page/';
      originHeader = referer;
    } else if (url.match(/(gooqlevideo|vlstream|vlxx)/i)) {
      referer = 'https://play.vlstream.net/';
      originHeader = referer;
    } else if (url.match(/(streamvsmov|vsmov)/i)) {
      referer = 'https://vsmov.com/';
      originHeader = referer;
    } else if (url.match(/(streamc|hihihoho|amass)/i)) {
      referer = 'https://streamc.xyz/';
      originHeader = referer;
    }
    if (req.query.referer) {
      referer = req.query.referer;
      originHeader = req.query.referer;
    }
    let userAgent = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';
    const headers = {
      'User-Agent': userAgent,
      'Referer': referer
    };
    if (url.match(/(streamc|hihihoho|amass)/i)) {
      headers['User-Agent'] = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15';
    } else if (originHeader) {
      headers['Origin'] = originHeader;
    }
    const response = await axios.get(url, { 
      timeout: 15000, 
      headers,
      responseType: 'text' 
    });
    res.set({ 'Access-Control-Allow-Origin': '*', 'Content-Type': response.headers['content-type'] || 'application/vnd.apple.mpegurl' });
    
    const baseUrl = url.substring(0, url.lastIndexOf('/') + 1);
    const refParam = req.query.referer ? '&referer=' + encodeURIComponent(req.query.referer) : '';
    const lines = response.data.split('\n').map(line => {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) return line;
      let targetUrl = trimmed;
      if (!targetUrl.startsWith('http')) {
        if (targetUrl.startsWith('/')) {
          try {
            targetUrl = new URL(url).origin + targetUrl;
          } catch(e) {
            targetUrl = baseUrl + targetUrl;
          }
        } else {
          targetUrl = baseUrl + targetUrl;
        }
      }
      if (targetUrl.includes('.m3u8')) {
        return '/api/proxy/hls?url=' + encodeURIComponent(targetUrl) + refParam;
      }
      return '/api/proxy/segment?url=' + encodeURIComponent(targetUrl) + refParam;
    });
    
    res.send(lines.join('\n'));
  } catch (e) { res.status(502).json({ error: 'Proxy failed: ' + e.message }); }
});

app.get('/api/proxy/segment', async (req, res) => {
  const { url } = req.query; if (!url) return res.status(400).json({ error: 'Missing url' });
  try {
    let referer = `https://${domains.javhdz}/`;
    let originHeader = referer;
    let targetUrl = url;
    if (url.match(/tiktokcdn/i)) {
      referer = `https://${domains.javhdz}/`;
      originHeader = referer;
      targetUrl = url.replace(/\.ts(\?|$)/, '.png$1');
    } else if (url.match(/ibyteimg/i)) {
      referer = `https://${domains.subjav || 'subjav.team'}/`;
      originHeader = referer;
    } else if (url.match(/sdeli/i)) {
      referer = 'https://vcast.name/';
      originHeader = referer;
    } else if (url.match(/(byzamlan|streamforester|zabitcdn|streamqq|vcast)/i)) {
      try {
        const urlObj = new URL(url);
        referer = urlObj.origin + '/';
        originHeader = referer;
      } catch (e) {
        referer = 'https://javsub.blog/';
        originHeader = referer;
      }
    } else if (url.match(/subjav/i)) {
      referer = `https://${domains.subjav}/`;
      originHeader = referer;
    } else if (url.match(/(helvid|upload18)/i)) {
      referer = 'https://upload18.org/';
      originHeader = referer;
    } else if (url.match(/(dramiyos|javgiga|morencius|vidhide)/i)) {
      referer = 'https://javgiga.net/';
      originHeader = referer;
    } else if (url.match(/(streamvsmov|vsmov)/i)) {
      referer = 'https://vsmov.com/';
      originHeader = referer;
    } else if (url.match(/(streamc|hihihoho|amass)/i)) {
      referer = 'https://streamc.xyz/';
      originHeader = referer;
    } else {
      // Keep URL unchanged
      targetUrl = url;
    }
    if (req.query.referer) {
      try {
        const u = new URL(req.query.referer);
        referer = u.origin + '/';
        originHeader = u.origin;
      } catch (e) {
        referer = req.query.referer;
        originHeader = req.query.referer;
      }
    }
    let userAgent = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';
    const headers = {
      'User-Agent': userAgent,
      'Referer': referer
    };
    if (targetUrl.match(/(streamc|hihihoho|amass)/i)) {
      headers['User-Agent'] = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15';
    } else if (originHeader) {
      headers['Origin'] = originHeader;
    }
    const response = await axios.get(targetUrl, {
      timeout: 15000,
      headers,
      responseType: 'arraybuffer'
    });
    res.set({ 'Access-Control-Allow-Origin': '*', 'Content-Type': 'video/MP2T', 'Content-Length': response.data.length });
    res.send(response.data);
  } catch (e) { res.status(502).json({ error: 'Segment failed: ' + e.message }); }
});

app.get('/api/proxy/image', async (req, res) => {
  const { url } = req.query;
  if (!url) return res.status(400).send('Missing url');
  try {
    let referer = 'https://google.com/';
    if (url.includes('phimxyz')) referer = `https://${domains.phimxyz}/`;
    else if (url.includes('subjav')) referer = `https://${domains.subjav}/`;
    else if (url.includes('javhdz')) referer = `https://${domains.javhdz}/`;

    const response = await axios.get(url, {
      timeout: 10000,
      headers: { 'User-Agent': 'Mozilla/5.0', 'Referer': referer },
      responseType: 'arraybuffer'
    });
    res.set({
      'Access-Control-Allow-Origin': '*',
      'Content-Type': response.headers['content-type'] || 'image/jpeg',
      'Cache-Control': 'public, max-age=86400'
    });
    res.send(response.data);
  } catch (e) {
    res.status(502).send('Image proxy failed: ' + e.message);
  }
});

function buildCleanHlsPlayerHtml(proxyUrl) {
  return `<!DOCTYPE html><html><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"><script src="https://cdn.jsdelivr.net/npm/hls.js@latest"></script><style>*{margin:0;padding:0;box-sizing:border-box}html,body{width:100%;height:100%;background:#000;overflow:hidden}video{width:100%;height:100vh;display:block;object-fit:contain}</style></head><body><video id="player" controls autoplay playsinline></video><script>var v=document.getElementById('player');if(typeof Hls!=='undefined'&&Hls.isSupported()){var h=new Hls({maxBufferLength:30});h.loadSource(${JSON.stringify(proxyUrl)});h.attachMedia(v);h.on(Hls.Events.MANIFEST_PARSED,function(){v.play().catch(function(){})});h.on(Hls.Events.ERROR,function(e,d){if(d.fatal){if(d.type===Hls.ErrorTypes.NETWORK_ERROR)h.startLoad();else if(d.type===Hls.ErrorTypes.MEDIA_ERROR)h.recoverMediaError();else h.destroy()}})}else if(v.canPlayType('application/vnd.apple.mpegurl')){v.src=${JSON.stringify(proxyUrl)};v.play().catch(function(){})}</script></body></html>`;
}

// ============ NGUONC RESOLVER & CLEAN PLAYER ============
const nguoncCache = new Map();

async function resolveNguoncStream(embedUrl) {
  if (nguoncCache.has(embedUrl)) {
    const cached = nguoncCache.get(embedUrl);
    if (Date.now() - cached.time < 30 * 60 * 1000) return cached.data;
  }
  try {
    const urlObj = new URL(embedUrl);
    const headers = {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36',
      'Referer': embedUrl,
      'Origin': urlObj.origin,
      'Content-Type': 'application/json'
    };

    // 1. Bootstrap
    const bRes = await axios.post(embedUrl, {
      action: 'bootstrap',
      referrer: 'https://phimcuatoi.vercel.app/',
      frame_origins: ['https://phimcuatoi.vercel.app']
    }, { headers, timeout: 8000 });

    if (!bRes.data?.bootstrap) return null;

    // 2. Issue direct HLS playlist URL
    const issueRes = await axios.post(embedUrl, {
      action: 'issue',
      bootstrap: bRes.data.bootstrap,
      turnstile_response: '',
      playlist_format: 'hls',
      pretty_url: true,
      path_chunks: true,
      frame_origins: ['https://phimcuatoi.vercel.app']
    }, { headers, timeout: 8000 });

    const rawM3u8 = issueRes.data?.playlist;
    if (!rawM3u8) return null;

    const result = { rawM3u8, embedUrl };
    nguoncCache.set(embedUrl, { time: Date.now(), data: result });
    return result;
  } catch (e) {
    console.error('resolveNguoncStream error:', e.message);
    return null;
  }
}

app.get('/api/video/nguonc', async (req, res) => {
  const { embed } = req.query;
  if (!embed) return res.status(400).json({ error: 'Missing embed URL' });
  const result = await resolveNguoncStream(embed);
  if (!result) return res.status(404).json({ error: 'Video stream not found' });
  const proxyUrl = `/api/proxy/hls?url=${encodeURIComponent(result.rawM3u8)}&referer=${encodeURIComponent(embed)}`;
  return res.redirect(proxyUrl);
});

app.get('/api/embed/nguonc', async (req, res) => {
  const { embed } = req.query;
  if (!embed) return res.status(400).send('Missing embed URL');
  const result = await resolveNguoncStream(embed);
  if (!result) return res.redirect(embed);
  const host = req.headers.host || 'phimcuatoi.vercel.app';
  const protocol = req.headers['x-forwarded-proto'] || 'https';
  const proxyUrl = `${protocol}://${host}/api/proxy/hls?url=${encodeURIComponent(result.rawM3u8)}&referer=${encodeURIComponent(embed)}`;
  res.set({ 'Access-Control-Allow-Origin': '*', 'Content-Type': 'text/html; charset=utf-8' });
  return res.send(buildCleanHlsPlayerHtml(proxyUrl));
});

// ============ JAVHDz EMBED ============
app.get('/api/embed/javhdz/:eid', async (req, res) => {
  const result = await getJavhdzVideoUrl(req.params.eid);
  if (!result || !result.videoUrl) return res.status(404).send('Video not found');
  const host = req.headers.host || 'phimcuatoi.vercel.app';
  const protocol = req.headers['x-forwarded-proto'] || 'https';
  const proxyUrl = `${protocol}://${host}/api/proxy/hls?url=` + encodeURIComponent(result.videoUrl);
  res.set({ 'Access-Control-Allow-Origin': '*', 'Content-Type': 'text/html; charset=utf-8' });
  return res.send(buildCleanHlsPlayerHtml(proxyUrl));
});

// ============ JAVSub EMBED ============
app.get('/api/embed/javsub/:id', async (req, res) => {
  const movie = moviesData.javsub.find(m => m.id === req.params.id);
  const server = req.query.server || 1;
  try {
    let playUrl = '';
    if (movie && movie.embedUrls && movie.embedUrls.length > 0) {
      const idx = Math.min(Math.max(0, parseInt(server) - 1), movie.embedUrls.length - 1);
      playUrl = movie.embedUrls[idx]?.url || movie.embedUrls[0].url;
    }
    if (!playUrl) {
      const html = await fetchHtml(`https://${domains.javsub || 'javsub.blog'}/phim-sex/${req.params.id}`);
      const $ = cheerio.load(html);
      playUrl = $('button.set-player-source').first().attr('data-source');
    }
    if (!playUrl) return res.status(404).send('Player source not found');

    const cleanUrl = playUrl.replace(/&adTag=[^&]*/g, '').replace(/\?adTag=[^&]*/g, '');

    // Fetch the streamforester player HTML and proxy it
    const embedRes = await axios.get(cleanUrl, {
      timeout: 10000,
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
        'Referer': `https://${domains.javsub || 'javsub.blog'}/`
      }
    });
    let html = embedRes.data;

    // Extract base origin for proxying config/assets
    let embedOrigin = '';
    try { embedOrigin = new URL(cleanUrl).origin; } catch (e) { embedOrigin = 'https://e.streamforester.name'; }

    // Bypass the BLOCKED! check: force iw to true and authorized domain
    html = html.replace(/"domain"\s*:\s*"[^"]*"/g, '"domain":"javsub.blog"');
    html = html.replace(/"iw"\s*:\s*false/g, '"iw":true');
    // Bypass iframe detection checks
    html = html.replace(/if\s*\(\s*!o\.iw\s*\)[^;]*;/g, '/* bypass blocked */');
    html = html.replace(/!t\.iw\s*&&\s*n\.currentTime\s*>\s*15/g, 'false');
    html = html.replace(/window\.top\s*!==\s*window\.self/g, 'false');
    html = html.replace(/window\.self\s*!==\s*window\.top/g, 'false');

    // Inject <base> tag so relative paths (scripts, CSS, config) resolve to the embed origin
    html = html.replace('<head>', `<head><base href="${embedOrigin}/">`);

    const antiAdScript = `
    <script>
      (function() {
        try { window.open = function() { console.log('[AdBlock] Blocked popup'); return null; }; } catch(e) {}
      })();
    </script>
    `;
    html = html.replace('<head>', '<head>' + antiAdScript);

    res.set({ 'Access-Control-Allow-Origin': '*', 'Content-Type': 'text/html; charset=utf-8' });
    return res.send(html);
  } catch (e) {
    res.status(502).send('Error loading JAVSub embed: ' + e.message);
  }
});

// ============ JavTiful EMBED ============
app.get('/api/embed/javtiful/:id', async (req, res) => {
  const id = req.params.id;
  const upperId = id ? id.toUpperCase() : id;
  try {
    const upstreamUrl = `https://upload18.org/play/index/${encodeURIComponent(upperId)}`;
    const embedRes = await axios.get(upstreamUrl, {
      timeout: 15000,
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
        'Referer': 'https://upload18.org/'
      }
    });

    let html = embedRes.data;
    if (!html.includes('<base')) {
      html = html.replace('<head>', '<head><base href="https://upload18.org/">');
    }

    html = html.replace(/<script[^>]*src=["'][^"']*(?:egotistic|driverhug|plywood|overblown|popunder|clocid)[^"']*["'][^>]*><\/script>/gi, '<!-- ad removed -->');
    html = html.replace(/<script[^>]*data-clocid[^>]*>[\s\S]*?<\/script>/gi, '<!-- ad removed -->');
    html = html.replace(/<script[^>]*sandbox-guard[^>]*><\/script>/gi, '<script>window.__u18SandboxGuard={version:"1.1.0",blocked:false,reason:"",iframeContext:false,probeStatus:"clear"};</script>');

    const antiAdScript = `
    <script>
      (function() {
        try { window.open = function() { console.log('[AdBlock] Blocked popup attempt'); return null; }; } catch(e) {}
        try { window.__u18SandboxGuard = { version: "1.1.0", blocked: false, reason: "", iframeContext: false, probeStatus: "clear" }; } catch(e) {}
        document.addEventListener('click', function(e) {
          var el = e.target;
          while (el && el !== document) {
            if (el.tagName === 'A') {
              var href = el.getAttribute('href') || '';
              if (href.startsWith('http') && !href.includes('upload18.org') && !href.includes('helvid.com')) {
                e.preventDefault();
                e.stopPropagation();
                return false;
              }
              el.removeAttribute('target');
            }
            el = el.parentNode;
          }
        }, true);
      })();
    </script>
    `;
    html = html.replace('<head>', '<head>' + antiAdScript);

    res.set({ 'Access-Control-Allow-Origin': '*', 'Content-Type': 'text/html; charset=utf-8' });
    return res.send(html);
  } catch (e) {
    return res.status(502).send('Error loading JavTiful embed: ' + e.message);
  }
});

// ============ SubJAV EMBED ============
app.get('/api/embed/subjav/:id', async (req, res) => {
  const id = req.params.id;
  try {
    const result = await getSubjavVideoUrl(id);
    if (!result || !result.videoUrl) return res.status(404).send('SubJAV video not found');
    const host = req.headers.host || 'phimcuatoi.vercel.app';
    const protocol = req.headers['x-forwarded-proto'] || 'https';
    const proxyUrl = `${protocol}://${host}/api/proxy/hls?url=` + encodeURIComponent(result.videoUrl);
    res.set({ 'Access-Control-Allow-Origin': '*', 'Content-Type': 'text/html; charset=utf-8' });
    return res.send(buildCleanHlsPlayerHtml(proxyUrl));
  } catch (e) {
    res.status(502).send('Failed loading SubJAV player: ' + e.message);
  }
});

// ============ STATIC ============
app.use(express.static(path.join(__dirname, 'public')));
app.use((err, req, res, next) => { console.error('Unhandled error:', err.message); res.status(500).json({ error: 'Internal error' }); });
app.use((req, res, next) => { if (req.path.startsWith('/api/') || req.path.startsWith('/player.html')) return next(); res.sendFile(path.join(__dirname, 'public', 'index.html')); });

// ============ AUTO UPDATE ============
function saveData() {
  try {
    moviesData.updated = new Date().toISOString();
    const all = []; ALL_SOURCES.forEach(k => { if (moviesData[k]) all.push(...moviesData[k]); });
    moviesData.all = all;
    const paths = getPossibleDataPaths('movies.json');
    const targetPath = paths.find(p => fs.existsSync(p)) || paths[0];
    fs.writeFileSync(targetPath, JSON.stringify(moviesData, null, 2), 'utf-8');
    return true;
  } catch (e) { console.error('Save error:', e.message); return false; }
}

let lastCheck = null;
let checkCount = 0;

async function checkNew(source, urlFn, parser, opts = {}) {
  const seen = new Set((moviesData[source]||[]).map(m => m.id));
  const newItems = [];
  for (let p = 1; p <= 3; p++) {
    try {
      const pageUrl = urlFn(p);
      const res = await axios.get(pageUrl, { timeout: 15000, headers: { 'User-Agent': 'Mozilla/5.0' } });
      const items = parser(res.data, p);
      for (const item of items) {
        if (item.id && !seen.has(item.id)) {
          item.source = source;
          newItems.push(item);
          seen.add(item.id);
        }
      }
    } catch (e) {
      if (p === 1) {
        console.log(`[AutoUpdate] ${source} page 1 failed (${e.message})`);
        if (!opts.skipAutodiscover && (e.code === 'ECONNREFUSED' || e.code === 'ENOTFOUND' || e.code === 'ETIMEDOUT' || e.message?.includes('timeout') || e.response?.status >= 500)) {
          console.log(`[AutoUpdate] Triggering AutoDiscover for ${source}...`);
          await autodiscoverDomain(source).catch(err => console.error('AutoDiscover error:', err.message));
        }
      }
    }
  }
  if (newItems.length > 0) {
    moviesData[source].unshift(...newItems);
    console.log(`[AutoUpdate] ${source}: +${newItems.length} new`);
  }
  return newItems.length;
}

async function checkForUpdates() {
  console.log(`[AutoUpdate] Checking...`);
  const javhdzParser = (html) => {
    const $=cheerio.load(html); const items=[];
    $('.movie-item.m-block').each((i,el)=>{
      const t=$(el).find('.movie-title-1').text().trim();
      const h=$(el).attr('href');
      const m=h?h.match(/-(\d+)\.html$/):null;
      const rawImg=$(el).find('.public-film-item-thumb').attr('src')||'';
      if(t&&h&&m) items.push({
        id:m[1], title:t,
        img:rawImg?(rawImg.startsWith('http')?rawImg:`https://${domains.javhdz}`+rawImg):'',
        link:h.startsWith('http')?h:`https://${domains.javhdz}`+h, tag:$(el).find('.ribbon-sub').text().trim(),
        views:$(el).find('.ribbon-viewed').text().trim()
      });
    });
    return items;
  };

  const phimxyzParser = (html) => {
    const $=cheerio.load(html); const items=[];
    $('a[href*="/phim/"]').each((i,el)=>{
      const href=$(el).attr('href'); if(!href||!href.match(/\/phim\/(.+)$/)) return;
      const id=href.match(/\/phim\/(.+)$/)[1];
      const alt=$(el).find('img').attr('alt')||';';
      if(!alt||alt==='Nhật Bản'||alt==='Trung Quốc'||alt==='Châu Âu'||alt==='Phim Sex HD'||alt===';') return;
      const img=$(el).find('img').attr('data-src')||$(el).find('img').attr('src')||'';
      items.push({
        id, title:alt,
        img:img.startsWith('http')?img:`https://${domains.phimxyz}`+img,
        link:href.startsWith('http')?href:`https://${domains.phimxyz}`+href,
        tag:'', views:''
      });
    });
    return items;
  };

  const settled = await Promise.allSettled([
    // JAVHDz (3 categories)
    checkNew('javhdz', p => `https://${domains.javhdz}${p===1?'/category/uncensored-3/':`/category/uncensored-3/page/${p}/`}`, javhdzParser),
    checkNew('javhdz', p => `https://${domains.javhdz}${p===1?'/category/censored-2/':`/category/censored-2/page/${p}/`}`, javhdzParser),
    checkNew('javhdz', p => `https://${domains.javhdz}${p===1?'/category/beauty-4/':`/category/beauty-4/page/${p}/`}`, javhdzParser),

    // VLXX (Homepage new - supports redesigned .vcard and legacy .video-item)
    checkNew('vlxx', p => p===1?'https://vlxx.net/':`https://vlxx.net/new/${p}/`, (html) => {
      const $=cheerio.load(html); const items=[];
      $('.vcard').each((i,el)=>{
        const a=$(el).find('a[href*="/video/"]').first();
        const h=a.attr('href')||'';
        const m=h.match(/\/video\/[^/]+\/(\d+)\/?/);
        const t=$(el).find('.vcard-name').text().trim()||a.attr('title')||'';
        const imgEl=$(el).find('.vcard-img img, img').first();
        const img=imgEl.attr('data-original')||imgEl.attr('data-src')||imgEl.attr('src')||'';
        const tag=$(el).find('.vcard-badge').text().trim();
        const views=$(el).find('.vcard-views').text().trim();
        if(t&&h&&m) items.push({id:m[1],title:t,img,link:h.startsWith('http')?h:'https://vlxx.net'+h,tag,views});
      });
      if(items.length===0){
        $('.video-item').each((i,el)=>{
          const t=$(el).find('.video-name a').text().trim();
          const h=$(el).find('.video-name a').attr('href')||'';
          const m=h.match(/\/video\/[^/]+\/(\d+)\/?/);
          const img=$(el).find('.video-image').attr('data-original')||$(el).find('.video-image').attr('data-src')||$(el).find('img').attr('data-original')||$(el).find('img').attr('src')||'';
          if(t&&h&&m) items.push({id:m[1],title:t,img,link:h.startsWith('http')?h:'https://vlxx.net'+h,tag:$(el).find('.ribbon').text().trim(),views:''});
        });
      }
      return items;
    }),

    // JAVSub (Homepage feed)
    checkNew('javsub', p => p===1?`https://${domains.javsub || 'javsubviet.blog'}/`:`https://${domains.javsub || 'javsubviet.blog'}/?page=${p}`, (html) => {
      const baseDomain = domains.javsub || 'javsubviet.blog';
      const $=cheerio.load(html); const items=[];
      $('.item').each((i,el)=>{
        const t=$(el).find('.item__title h4').text().trim();
        const h=$(el).find('.item__thumbnail').attr('href')||'';
        const m=h.match(/phim-sex\/([^/]+)\/?$/);
        const imgEl=$(el).find('.item__thumbnail img').first();
        const img=imgEl.attr('data-src')||imgEl.attr('src')||'';
        if(t&&h&&m) items.push({
          id:m[1], title:t, img,
          link:h.startsWith('http')?h:`https://${baseDomain}${h}`,
          tag:$(el).find('.item__labels span').map((j,sp)=>$(sp).text().trim()).get().join(', ')||'Sub',
          views:''
        });
      });
      return items;
    }),

    // JavTiful (Homepage feed)
    checkNew('javtiful', p => p===1?'https://javtiful.blog/':`https://javtiful.blog/page/${p}/`, (html) => { const $=cheerio.load(html); const items=[]; $('a[href*="/video/"]').each((i,el)=>{const href=$(el).attr('href'); if(!href) return; const m=href.match(/\/video\/([^/]+)/); if(!m) return; const id=m[1]; const title=$(el).find('img').attr('alt')||$(el).text().trim()||id; const img=$(el).find('img').attr('data-src')||$(el).find('img').attr('src')||''; items.push({id,title,img,link:'https://javtiful.blog/video/'+id,tag:'',views:''})}); return items; }),

    // SubJAV (TikTok Shorts + 3 categories of normal videos)
    checkNew('subjav', p => `https://${domains.subjav}/wp-json/tiktok/v1/videos/grid?page=${p}&limit=24`, (data) => {
      const items = [];
      const videos = data.videos || [];
      videos.forEach(v => {
        if (v.id) {
          items.push({
            id: String(v.id),
            title: v.title || ('Phim ' + v.id),
            img: v.thumbnail || '',
            link: `https://${domains.subjav}/phim-sex-viet/video/` + v.id + '/',
            tag: 'Shorts',
            views: v.like_count ? (v.like_count + ' likes') : ''
          });
        }
      });
      return items;
    }, { skipAutodiscover: true }),
    checkNew('subjav', p => p === 1 ? `https://${domains.subjav}/jav-vietsub/` : `https://${domains.subjav}/jav-vietsub/page/${p}/`, (html) => {
      const $=cheerio.load(html); const items=[];
      $('.item-video').each((i,el)=>{
        const idAttr=$(el).attr('id')||''; const match=idAttr.match(/post-(\d+)/); if(!match) return;
        const id=match[1]; const a=$(el).find('a').last(); const href=a.attr('href')||'';
        const imgEl=$(el).find('img').first();
        const title=imgEl.attr('alt')||a.text().trim(); const img=imgEl.attr('data-src')||imgEl.attr('src')||'';
        if(id&&href) items.push({ id: String(id), title: title||('Phim '+id), img: img||'', link: href, tag: 'Vietsub', views: '' });
      });
      return items;
    }),
    checkNew('subjav', p => p === 1 ? `https://${domains.subjav}/jav-khong-che/` : `https://${domains.subjav}/jav-khong-che/page/${p}/`, (html) => {
      const $=cheerio.load(html); const items=[];
      $('.item-video').each((i,el)=>{
        const idAttr=$(el).attr('id')||''; const match=idAttr.match(/post-(\d+)/); if(!match) return;
        const id=match[1]; const a=$(el).find('a').last(); const href=a.attr('href')||'';
        const imgEl=$(el).find('img').first();
        const title=imgEl.attr('alt')||a.text().trim(); const img=imgEl.attr('data-src')||imgEl.attr('src')||'';
        if(id&&href) items.push({ id: String(id), title: title||('Phim '+id), img: img||'', link: href, tag: 'Không Che', views: '' });
      });
      return items;
    }),
    checkNew('subjav', p => p === 1 ? `https://${domains.subjav}/phim-sex-trung-quoc/` : `https://${domains.subjav}/phim-sex-trung-quoc/page/${p}/`, (html) => {
      const $=cheerio.load(html); const items=[];
      $('.item-video').each((i,el)=>{
        const idAttr=$(el).attr('id')||''; const match=idAttr.match(/post-(\d+)/); if(!match) return;
        const id=match[1]; const a=$(el).find('a').last(); const href=a.attr('href')||'';
        const imgEl=$(el).find('img').first();
        const title=imgEl.attr('alt')||a.text().trim(); const img=imgEl.attr('data-src')||imgEl.attr('src')||'';
        if(id&&href) items.push({ id: String(id), title: title||('Phim '+id), img: img||'', link: href, tag: 'Trung Quốc', views: '' });
      });
      return items;
    }),
  ]);
  const results = settled.map(s => s.status === 'fulfilled' ? s.value : 0);
  const totalAdded = results.reduce((a,b)=>a+b,0);
  if (totalAdded > 0) { saveData(); console.log(`[AutoUpdate] Added ${totalAdded}`); }
  else { console.log(`[AutoUpdate] No new movies`); }
  lastCheck = new Date().toISOString(); checkCount++;
}

if (require.main === module) {
  const UPDATE_INTERVAL = 24 * 60 * 60 * 1000;
  setInterval(() => { checkForUpdates().catch(e => console.error('[AutoUpdate] Error:', e.message)); }, UPDATE_INTERVAL);
  setTimeout(() => { checkForUpdates().catch(e => console.error('[AutoUpdate] Error:', e.message)); }, 2 * 60 * 1000);

  const server = app.listen(PORT, () => {
    console.log(`=== PHIM TONG HOP (5 SOURCES) ===`);
    console.log(`Server: http://localhost:${PORT}`);
    console.log(`Movies: ${(moviesData.all||[]).length} total`);
    ALL_SOURCES.forEach(k => console.log(`  ${k}: ${(moviesData[k]||[]).length}`));
    console.log(`Auto-update: every 24h`);
  });

  process.on('SIGINT', () => { console.log('Shutting down...'); server.close(() => process.exit(0)); });
  process.on('SIGTERM', () => { console.log('Shutting down...'); server.close(() => process.exit(0)); });
}

app.get('/player.html', (req, res) => {
  try {
    const playerHtmlPath = path.join(__dirname, 'public', 'player.html');
    const html = fs.readFileSync(playerHtmlPath, 'utf-8');
    res.set('Content-Type', 'text/html; charset=utf-8');
    res.set('Cache-Control', 'no-cache, no-store, must-revalidate, max-age=0');
    res.send(html);
  } catch (e) {
    res.status(500).send('Player loading error: ' + e.message);
  }
});

app.checkForUpdates = checkForUpdates;
app.syncDriveAudiobooks = syncDriveAudiobooks;
module.exports = app;
