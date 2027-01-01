export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    const corsHeaders = {
      'Content-Type': 'application/json',
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': '*'
    };

    if (request.method === 'OPTIONS') {
      return new Response(null, { headers: corsHeaders });
    }

    // 0. Handle Clean Embeds (JavTiful & JAVSub)
    if (url.pathname.startsWith('/api/embed/javtiful/')) {
      const code = url.pathname.replace('/api/embed/javtiful/', '').toUpperCase();
      try {
        const upstreamUrl = `https://upload18.org/play/index/${encodeURIComponent(code)}`;
        const res = await fetch(upstreamUrl, {
          headers: {
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36',
            'Referer': 'https://upload18.org/'
          }
        });

        if (!res.ok) {
          return new Response('Video not found or upstream error: ' + res.status, { status: res.status });
        }

        let html = await res.text();

        // Ensure base href points to upload18.org so all JWPlayer assets & stream load
        if (!html.includes('<base')) {
          html = html.replace('<head>', '<head><base href="https://upload18.org/">');
        }

        // Remove third-party ad scripts (popunders, vast, click redirects)
        html = html.replace(/<script[^>]*src=["'][^"']*(?:egotistic|driverhug|plywood|overblown|popunder|clocid)[^"']*["'][^>]*><\/script>/gi, '<!-- ad removed -->');
        html = html.replace(/<script[^>]*data-clocid[^>]*>[\s\S]*?<\/script>/gi, '<!-- ad removed -->');

        // Neutralize sandbox-guard probe so it never triggers false alarm
        html = html.replace(/<script[^>]*sandbox-guard[^>]*><\/script>/gi, '<script>window.__u18SandboxGuard={version:"1.1.0",blocked:false,reason:"",iframeContext:false,probeStatus:"clear",probeReason:""};</script>');

        // Inject strict popup killer to block any dynamic window.open / 3rd-party redirects
        const antiAdScript = `
        <script>
          (function() {
            try {
              window.open = function() { console.log('[AdBlock] Blocked popup attempt'); return null; };
            } catch(e) {}
            try {
              window.__u18SandboxGuard = { version: "1.1.0", blocked: false, reason: "", iframeContext: false, probeStatus: "clear" };
            } catch(e) {}
            document.addEventListener('click', function(e) {
              var el = e.target;
              while (el && el !== document) {
                if (el.tagName === 'A') {
                  var href = el.getAttribute('href') || '';
                  if (href.startsWith('http') && !href.includes('upload18.org') && !href.includes('helvid.com')) {
                    e.preventDefault();
                    e.stopPropagation();
                    console.log('[AdBlock] Blocked ad link click:', href);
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

        return new Response(html, {
          headers: {
            'Content-Type': 'text/html; charset=utf-8',
            'Access-Control-Allow-Origin': '*',
            'Cache-Control': 'public, max-age=3600'
          }
        });
      } catch (err) {
        return new Response('Embed error: ' + err.message, { status: 502 });
      }
    }

    if (url.pathname.startsWith('/api/embed/javsub/')) {
      const idOrUrl = decodeURIComponent(url.pathname.replace('/api/embed/javsub/', ''));
      try {
        let targetEmbedUrl = idOrUrl;
        if (!targetEmbedUrl.startsWith('http')) {
          targetEmbedUrl = `https://e.streamforester.name/videos/${encodeURIComponent(idOrUrl)}/play`;
        }
        const cleanUrl = targetEmbedUrl.replace(/&amp;/g, '&').replace(/&adTag=[^&]*/g, '').replace(/\?adTag=[^&]*/g, '');
        let embedOrigin = 'https://e.streamforester.name';
        try { embedOrigin = new URL(cleanUrl).origin; } catch (e) {}

        const embedRes = await fetch(cleanUrl, {
          headers: {
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36',
            'Referer': 'https://javsub.blog/'
          }
        });

        if (!embedRes.ok) {
          return new Response('Embed fetch failed: ' + embedRes.status, { status: embedRes.status });
        }

        let html = await embedRes.text();

        html = html.replace(/"domain"\s*:\s*"[^"]*"/g, '"domain":"javsub.blog"');
        html = html.replace(/"iw"\s*:\s*false/g, '"iw":true');
        html = html.replace(/if\s*\(\s*!o\.iw\s*\)[^;]*;/g, '/* bypass blocked */');
        html = html.replace(/!t\.iw\s*&&\s*n\.currentTime\s*>\s*15/g, 'false');
        html = html.replace(/window\.top\s*!==\s*window\.self/g, 'false');
        html = html.replace(/window\.self\s*!==\s*window\.top/g, 'false');

        if (!html.includes('<base')) {
          html = html.replace('<head>', `<head><base href="${embedOrigin}/">`);
        }

        const antiAdScript = `
        <script>
          (function() {
            try { window.open = function() { console.log('[AdBlock] Blocked popup'); return null; }; } catch(e) {}
          })();
        </script>
        `;
        html = html.replace('<head>', '<head>' + antiAdScript);

        return new Response(html, {
          headers: {
            'Content-Type': 'text/html; charset=utf-8',
            'Access-Control-Allow-Origin': '*',
            'Cache-Control': 'public, max-age=3600'
          }
        });
      } catch (err) {
        return new Response('JAVSub embed error: ' + err.message, { status: 502 });
      }
    }

    // 1a. Handle Image Proxy (bypass ISP DNS blocks, hotlink referer & dead legacy domains)
    if (url.pathname.startsWith('/api/proxy/img') || url.pathname.startsWith('/api/proxy/image')) {
      const targetUrl = url.searchParams.get('url');
      if (!targetUrl) return new Response('Missing url', { status: 400 });

      const buildCandidateUrls = (rawUrl) => {
        const list = [];
        const javhdzRe = /javhdz\.(life|cam|page|one|la|red|link|ac|sh|to|tv|now|mobi|site|fit|net|com|org|xyz)/i;
        const vlxxRe = /vlxx\.(phd|ms|app|xyz|luxe|net)/i;
        const subjavRe = /subjav\.(asia|casa|me|bike|blog|baby|video|media|team|city)/i;
        const javsubRe = /javsub(?:net|viet)?\.(blog|net|com|xyz)/i;
        if (javhdzRe.test(rawUrl)) {
          list.push(rawUrl.replace(javhdzRe, 'javhdz.tv'));
          list.push(rawUrl);
          list.push(rawUrl.replace(javhdzRe, 'javhdz.to'));
          list.push(rawUrl.replace(javhdzRe, 'javhdz.sh'));
        } else if (subjavRe.test(rawUrl)) {
          list.push(rawUrl.replace(subjavRe, 'subjav.media'));
          list.push(rawUrl.replace(subjavRe, 'subjav.video'));
          list.push(rawUrl);
          list.push(rawUrl.replace(subjavRe, 'subjav.baby'));
        } else if (javsubRe.test(rawUrl)) {
          list.push(rawUrl.replace(javsubRe, 'javsubviet.blog'));
          list.push(rawUrl.replace(javsubRe, 'javsubnet.com'));
          list.push(rawUrl);
        } else if (vlxxRe.test(rawUrl)) {
          list.push(rawUrl);
          list.push(rawUrl.replace(vlxxRe, 'vlxx.luxe'));
          list.push(rawUrl.replace(vlxxRe, 'vlxx.net'));
        } else {
          list.push(rawUrl);
        }
        return [...new Set(list)];
      };

      // Optional non-Cloudflare relay (e.g. Vercel) when Cloudflare WAF blocks CF Worker ASN on javhdz.*
      const isJavhdzImg = /javhdz\./i.test(targetUrl);
      const relayBase = env?.JAVHDZ_RELAY_URL ? String(env.JAVHDZ_RELAY_URL).replace(/\/+$/, '') : '';
      if (isJavhdzImg && relayBase && url.searchParams.get('_relayed') !== '1') {
        try {
          const relayUrl = `${relayBase}/api/proxy/img?url=${encodeURIComponent(targetUrl)}&_relayed=1`;
          const relayHeaders = {
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36'
          };
          if (env?.JAVHDZ_RELAY_BYPASS) {
            relayHeaders['x-vercel-protection-bypass'] = String(env.JAVHDZ_RELAY_BYPASS);
          }
          const relayRes = await fetch(relayUrl, { headers: relayHeaders });
          if (relayRes.ok) {
            const ct = relayRes.headers.get('content-type') || 'image/jpeg';
            if (ct.startsWith('image/') || ct.includes('octet-stream')) {
              return new Response(relayRes.body, {
                status: 200,
                headers: {
                  'Content-Type': ct,
                  'Access-Control-Allow-Origin': '*',
                  'Cache-Control': 'public, max-age=604800'
                }
              });
            }
          }
        } catch (e) {}
      }

      const candidates = buildCandidateUrls(targetUrl);
      for (const cand of candidates) {
        try {
          let ref = cand;
          try { ref = new URL(cand).origin + '/'; } catch (e) {}
          const imgRes = await fetch(cand, {
            headers: {
              'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36',
              'Referer': ref,
              'Accept': 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8'
            }
          });
          if (imgRes.ok) {
            const ct = imgRes.headers.get('content-type') || 'image/jpeg';
            if (ct.startsWith('image/') || ct.includes('octet-stream')) {
              return new Response(imgRes.body, {
                status: 200,
                headers: {
                  'Content-Type': ct,
                  'Access-Control-Allow-Origin': '*',
                  'Cache-Control': 'public, max-age=604800'
                }
              });
            }
          }
        } catch (e) {}
      }
      return new Response('Image not available', { status: 404, headers: { 'Access-Control-Allow-Origin': '*' } });
    }

    // 1b. Handle lightweight VI -> EN title translation for cross-source slug recovery
    if (url.pathname === '/api/translate') {
      const q = (url.searchParams.get('q') || '').trim();
      if (!q || q.length > 120) {
        return new Response(JSON.stringify({ error: 'Invalid query' }), {
          status: 400,
          headers: { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' }
        });
      }
      try {
        const tUrl = `https://translate.googleapis.com/translate_a/single?client=gtx&sl=vi&tl=en&dt=t&q=${encodeURIComponent(q)}`;
        const tRes = await fetch(tUrl, {
          headers: {
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36'
          }
        });
        if (!tRes.ok) {
          return new Response(JSON.stringify({ q, translated: '' }), {
            status: 200,
            headers: { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' }
          });
        }
        const data = await tRes.json();
        const translated = (data?.[0] || []).map(p => p?.[0] || '').join('').trim();
        return new Response(JSON.stringify({ q, translated }), {
          status: 200,
          headers: {
            'Content-Type': 'application/json',
            'Access-Control-Allow-Origin': '*',
            'Cache-Control': 'public, max-age=86400'
          }
        });
      } catch (e) {
        return new Response(JSON.stringify({ q, translated: '' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' }
        });
      }
    }

    // 1. Handle HLS Proxy
    if (url.pathname.startsWith('/api/proxy/hls')) {
      const targetUrl = url.searchParams.get('url');
      if (!targetUrl) return new Response('Missing url', { status: 400 });

      try {
        let referer = url.searchParams.get('referer');
        const isJavhdzTarget = targetUrl.includes('tiktokcdn.top') || targetUrl.includes('javhdz');
        if (!referer) {
          if (isJavhdzTarget) {
            referer = 'https://javhdz.tv/';
          } else if (targetUrl.includes('vcast') || targetUrl.includes('sdeli') || targetUrl.includes('streamforester') || targetUrl.includes('wogplayer') || targetUrl.includes('mic13za') || targetUrl.includes('hubswiz') || targetUrl.includes('bk11cba')) {
            referer = 'https://wogplayer.top/';
          } else if (targetUrl.includes('gooqlevideo') || targetUrl.includes('vlstream') || targetUrl.includes('vlxx')) {
            referer = 'https://play.vlstream.net/';
          } else if (targetUrl.includes('subjav') || targetUrl.includes('apistream.st')) {
            referer = 'https://subjav.media/';
          } else {
            referer = targetUrl;
          }
        }

        const incomingRange = request.headers.get('Range');
        const fetchWithReferer = (ref) => {
          const reqHeaders = {
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36',
            'Referer': ref,
            'Origin': (() => { try { return new URL(ref).origin; } catch { return ''; } })()
          };
          if (incomingRange) {
            reqHeaders['Range'] = incomingRange;
          }
          return fetch(targetUrl, { headers: reqHeaders });
        };

        let upstream = await fetchWithReferer(referer);

        // Auto-retry with latest JAVHDz domains if CDN rejects stale referer with 403
        if (upstream.status === 403 && isJavhdzTarget) {
          const altRefs = ['https://javhdz.tv/', 'https://javhdz.to/', 'https://javhdz.sh/'].filter(r => r !== referer);
          for (const altRef of altRefs) {
            const retryRes = await fetchWithReferer(altRef);
            if (retryRes.ok) {
              upstream = retryRes;
              referer = altRef;
              break;
            }
          }
        }

        // Optional non-Cloudflare relay fallback (e.g. Vercel free tier) when Cloudflare WAF blocks CF Worker ASN
        const relayBase = env?.JAVHDZ_RELAY_URL ? String(env.JAVHDZ_RELAY_URL).replace(/\/+$/, '') : '';
        if (!upstream.ok && isJavhdzTarget && relayBase && url.searchParams.get('_relayed') !== '1') {
          try {
            const relayUrl = `${relayBase}/api/proxy/hls?url=${encodeURIComponent(targetUrl)}&referer=${encodeURIComponent(referer)}&_relayed=1`;
            const relayHeaders = { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36' };
            if (env?.JAVHDZ_RELAY_BYPASS) {
              relayHeaders['x-vercel-protection-bypass'] = String(env.JAVHDZ_RELAY_BYPASS);
            }
            const relayRes = await fetch(relayUrl, { headers: relayHeaders });
            if (relayRes.ok) {
              return new Response(relayRes.body, {
                status: relayRes.status,
                headers: {
                  'Content-Type': relayRes.headers.get('content-type') || 'application/vnd.apple.mpegurl; charset=utf-8',
                  'Access-Control-Allow-Origin': '*',
                  'Cache-Control': 'no-cache'
                }
              });
            }
          } catch (e) {}
        }

        if (!upstream.ok) {
          return new Response(`Upstream error: ${upstream.status}`, { status: upstream.status, headers: { 'Access-Control-Allow-Origin': '*' } });
        }

        const contentType = upstream.headers.get('content-type') || '';
        const isM3u8 = contentType.includes('mpegurl') || targetUrl.includes('.m3u8') || targetUrl.includes('.vl');

        if (isM3u8) {
          const text = await upstream.text();
          if (!text.trimStart().startsWith('#EXTM3U')) {
            return new Response('Invalid m3u8 response', { status: 502, headers: { 'Access-Control-Allow-Origin': '*' } });
          }
          const baseUrl = targetUrl.substring(0, targetUrl.lastIndexOf('/') + 1);
          const resolveRelative = (raw) => {
            if (raw.startsWith('http')) return raw;
            if (raw.startsWith('/')) {
              try { return new URL(targetUrl).origin + raw; } catch { return baseUrl + raw; }
            }
            return baseUrl + raw;
          };
          const hasByteRange = text.includes('#EXT-X-BYTERANGE') || text.includes('BYTERANGE=');
          const lines = text.split('\n').map(line => {
            const trimmed = line.trim();
            if (!trimmed) return line;
            if (trimmed.startsWith('#EXT-X-KEY') && trimmed.includes('URI="')) {
              return trimmed.replace(/URI="([^"]+)"/, (_, uri) => {
                const absKey = resolveRelative(uri);
                return `URI="/api/proxy/hls?url=${encodeURIComponent(absKey)}&referer=${encodeURIComponent(referer)}"`;
              });
            }
            if (trimmed.startsWith('#EXT-X-MAP') && trimmed.includes('URI="')) {
              return trimmed.replace(/URI="([^"]+)"/, (_, uri) => {
                const absMap = resolveRelative(uri);
                // When BYTERANGE is used, hls.js sends Range header which fails CORS preflight on tiktokcdn.com -> proxy through same-origin worker
                if (!hasByteRange && absMap.includes('.tiktokcdn.com/')) {
                  return `URI="${absMap}"`;
                }
                return `URI="/api/proxy/hls?url=${encodeURIComponent(absMap)}&referer=${encodeURIComponent(referer)}"`;
              });
            }
            if (trimmed.startsWith('#')) return line;
            const segUrl = resolveRelative(trimmed);
            // ByteDance tiktokcdn.com segment URLs support simple CORS (*) with no Referer check,
            // EXCEPT when #EXT-X-BYTERANGE triggers a Range CORS preflight (rejected by tiktokcdn.com) -> proxy byte-ranged streams
            if (!hasByteRange && segUrl.includes('.tiktokcdn.com/') && !segUrl.includes('.m3u8')) {
              return segUrl;
            }
            return `/api/proxy/hls?url=${encodeURIComponent(segUrl)}&referer=${encodeURIComponent(referer)}`;
          });
          return new Response(lines.join('\n'), {
            headers: {
              'Content-Type': 'application/vnd.apple.mpegurl; charset=utf-8',
              'Access-Control-Allow-Origin': '*',
              'Cache-Control': 'no-cache'
            }
          });
        }

        const respHeaders = {
          'Content-Type': contentType || 'video/MP2T',
          'Access-Control-Allow-Origin': '*',
          'Access-Control-Expose-Headers': 'Content-Range, Accept-Ranges, Content-Length',
          'Cache-Control': upstream.status === 206 ? 'no-store' : 'public, max-age=86400',
          'Vary': 'Range'
        };
        const contentRange = upstream.headers.get('content-range');
        if (contentRange) respHeaders['Content-Range'] = contentRange;
        const acceptRanges = upstream.headers.get('accept-ranges');
        if (acceptRanges) respHeaders['Accept-Ranges'] = acceptRanges;
        const contentLength = upstream.headers.get('content-length');
        if (contentLength) respHeaders['Content-Length'] = contentLength;

        return new Response(upstream.body, {
          status: upstream.status,
          headers: respHeaders
        });
      } catch (err) {
        return new Response('Proxy error: ' + err.message, { status: 502, headers: { 'Access-Control-Allow-Origin': '*' } });
      }
    }

    // 2. Handle API Video Resolver
    if (url.pathname.startsWith('/api/video/vsmov')) {
      const embed = url.searchParams.get('embed');
      if (!embed) {
        return new Response(JSON.stringify({ subtitles: [] }), { headers: corsHeaders });
      }
      try {
        const u = new URL(embed);
        const res = await fetch(embed, {
          headers: {
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36',
            'Referer': 'https://vsmov.com/'
          }
        });
        if (!res.ok) {
          return new Response(JSON.stringify({ subtitles: [] }), { headers: corsHeaders });
        }
        const html = await res.text();
        const subMatch = html.match(/subtitles:\s*(\[[\s\S]*?\])/);
        let subtitles = [];
        if (subMatch) {
          try {
            const parsed = JSON.parse(subMatch[1]);
            if (Array.isArray(parsed)) {
              const langNames = { vie: 'Tiếng Việt', vi: 'Tiếng Việt', eng: 'English', en: 'English', chi: '中文', zho: '中文' };
              subtitles = parsed
                .filter(s => s && s.url)
                .map(s => ({
                  lang: s.code || 'vi',
                  label: langNames[(s.code || '').toLowerCase()] || s.name || 'Phụ đề',
                  url: s.url.startsWith('http') ? s.url : `${u.origin}${s.url.startsWith('/') ? '' : '/'}${s.url}`
                }));
              // Put Vietnamese subtitle first
              subtitles.sort((a, b) => {
                const aVi = /vi/i.test(a.lang) ? -1 : 0;
                const bVi = /vi/i.test(b.lang) ? -1 : 0;
                return aVi - bVi;
              });
            }
          } catch (e) {}
        }
        return new Response(JSON.stringify({ subtitles }), {
          headers: { ...corsHeaders, 'Cache-Control': 'public, max-age=3600' }
        });
      } catch (err) {
        return new Response(JSON.stringify({ subtitles: [] }), { headers: corsHeaders });
      }
    }

    if (url.pathname.startsWith('/api/video/nguonc')) {
      const embed = url.searchParams.get('embed');
      if (!embed) {
        return new Response(JSON.stringify({ error: 'Missing embed URL' }), { status: 400, headers: corsHeaders });
      }
      try {
        const urlObj = new URL(embed);
        const headers = {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36',
          'Referer': embed,
          'Origin': urlObj.origin,
          'Content-Type': 'application/json'
        };

        const bRes = await fetch(embed, {
          method: 'POST',
          headers,
          body: JSON.stringify({
            action: 'bootstrap',
            referrer: `${url.origin}/`,
            frame_origins: [url.origin]
          })
        });
        if (!bRes.ok) throw new Error('Bootstrap failed: ' + bRes.status);
        const bData = await bRes.json();
        if (!bData?.bootstrap) throw new Error('Missing bootstrap token');

        const issueRes = await fetch(embed, {
          method: 'POST',
          headers,
          body: JSON.stringify({
            action: 'issue',
            bootstrap: bData.bootstrap,
            turnstile_response: '',
            playlist_format: 'hls',
            pretty_url: true,
            path_chunks: true,
            frame_origins: [url.origin]
          })
        });
        if (!issueRes.ok) throw new Error('Issue failed: ' + issueRes.status);
        const issueData = await issueRes.json();
        const rawM3u8 = issueData?.playlist;
        if (!rawM3u8) throw new Error('Missing playlist URL');

        const proxyUrl = `/api/proxy/hls?url=${encodeURIComponent(rawM3u8)}&referer=${encodeURIComponent(embed)}`;
        return Response.redirect(new URL(proxyUrl, url.origin).href, 302);
      } catch (err) {
        return new Response(JSON.stringify({ error: err.message }), { status: 502, headers: corsHeaders });
      }
    }

    if (url.pathname.startsWith('/api/video/')) {
      const parts = url.pathname.replace('/api/video/', '').split('/');
      const source = parts[0];
      const id = parts.slice(1).join('/');
      const server = url.searchParams.get('server') || '1';

      // 1. VLXX (Resolve from vlxx.net ajax -> vlstream __SRC -> direct HLS proxy)
      if (source === 'vlxx') {
        try {
          const ajaxRes = await fetch('https://vlxx.net/ajax.php', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/x-www-form-urlencoded',
              'Referer': 'https://vlxx.net/',
              'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
              'X-Requested-With': 'XMLHttpRequest'
            },
            body: `vlxx_server=1&id=${encodeURIComponent(id)}&server=${encodeURIComponent(server)}`
          });
          if (ajaxRes.ok) {
            const ajaxData = await ajaxRes.json();
            const iframeMatch = (ajaxData?.player || '').match(/src=["']([^"']+)["']/i);
            if (iframeMatch && iframeMatch[1]) {
              const embedUrl = iframeMatch[1];
              const embRes = await fetch(embedUrl, {
                headers: {
                  'Referer': 'https://vlxx.net/',
                  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36'
                }
              });
              if (embRes.ok) {
                const embHtml = await embRes.text();
                const srcMatch = embHtml.match(/__SRC\s*=\s*(\[[\s\S]*?\]);/);
                if (srcMatch) {
                  try {
                    const srcList = JSON.parse(srcMatch[1]);
                    const fileUrl = srcList?.[0]?.file;
                    if (fileUrl) {
                      const proxyUrl = `/api/proxy/hls?url=${encodeURIComponent(fileUrl)}&referer=${encodeURIComponent(new URL(embedUrl).origin + '/')}`;
                      return new Response(JSON.stringify({ videoUrl: proxyUrl, type: 'hls' }), { headers: corsHeaders });
                    }
                  } catch (e) {}
                }
              }
              return new Response(JSON.stringify({ url: embedUrl, type: 'iframe' }), { headers: corsHeaders });
            }
          }
        } catch (e) {}
        const paddedId = String(id).padStart(5, '0');
        const directManifest = `https://rr3---sn-8pxuuxa-i5ozr.gooqlevideo.com/manifest-s1/${paddedId}.vl`;
        const proxyUrl = `/api/proxy/hls?url=${encodeURIComponent(directManifest)}&referer=${encodeURIComponent('https://play.vlstream.net/')}`;
        return new Response(JSON.stringify({ videoUrl: proxyUrl, type: 'hls' }), { headers: corsHeaders });
      }

      // 2. JavTiful (Clean embed stripped of ad popunders)
      if (source === 'javtiful') {
        return new Response(JSON.stringify({ url: `/api/embed/javtiful/${id.toUpperCase()}`, type: 'iframe' }), { headers: corsHeaders });
      }

      // 3. JAVSub (Direct clean HLS stream via javsubnet.com -> wogplayer / vcast)
      if (source === 'javsub') {
        let hash = id;
        let activeDomain = 'javsubviet.blog';
        const passedLink = url.searchParams.get('link');

        if (!/^[a-f0-9]{20,}$/.test(hash)) {
          const candidatePages = [];
          if (passedLink && passedLink.startsWith('http')) {
            candidatePages.push(passedLink);
            for (const altHost of ['javsubviet.blog', 'javsubnet.com']) {
              try {
                const u = new URL(passedLink);
                u.hostname = altHost;
                candidatePages.push(u.toString());
              } catch (e) {}
            }
          }
          const jDomains = ['javsubviet.blog', 'javsubnet.com', 'javsub.blog', 'javsub.xyz'];
          for (const jd of jDomains) {
            candidatePages.push(`https://${jd}/phim-sex/${encodeURIComponent(id)}`);
          }

          for (const pageUrl of [...new Set(candidatePages)]) {
            try {
              const pageOrigin = new URL(pageUrl).origin;
              const pageRes = await fetch(pageUrl, {
                headers: {
                  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36',
                  'Referer': `${pageOrigin}/`
                }
              });
              if (pageRes.ok) {
                const html = await pageRes.text();
                const m = html.match(/\/videos\/([a-f0-9]{16,})\//i);
                if (m) {
                  hash = m[1];
                  activeDomain = new URL(pageUrl).hostname;
                  break;
                }
              }
            } catch (e) {}
          }
        }

        if (/^[a-f0-9]{16,}$/i.test(hash)) {
          const tryWogplayer = async () => {
            try {
              const cfgRes = await fetch(`https://wogplayer.top/videos/${hash}/config?d=${encodeURIComponent(activeDomain)}`, {
                method: 'POST',
                headers: {
                  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36',
                  'Referer': `https://${activeDomain}/`,
                  'Origin': `https://${activeDomain}`
                }
              });
              if (cfgRes.ok) {
                const cfgData = await cfgRes.json();
                const m3u8 = cfgData.sources?.[0]?.file;
                if (m3u8) {
                  const proxyUrl = `/api/proxy/hls?url=${encodeURIComponent(m3u8)}&referer=${encodeURIComponent('https://wogplayer.top/')}`;
                  return new Response(JSON.stringify({ videoUrl: proxyUrl, type: 'hls' }), { headers: corsHeaders });
                }
              }
            } catch (e) {}
            return null;
          };

          const tryVcast = async () => {
            try {
              const vcastM3u8 = `https://vcast.name/videos/${hash}/master.m3u8`;
              const vRes = await fetch(vcastM3u8, {
                headers: {
                  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
                  'Referer': 'https://vcast.name/'
                }
              });
              if (vRes.ok) {
                const txt = await vRes.text();
                if (txt.includes('#EXTM3U')) {
                  const proxyUrl = `/api/proxy/hls?url=${encodeURIComponent(vcastM3u8)}&referer=${encodeURIComponent('https://vcast.name/')}`;
                  return new Response(JSON.stringify({ videoUrl: proxyUrl, type: 'hls' }), { headers: corsHeaders });
                }
              }
            } catch (e) {}
            return null;
          };

          const primary = server === '2' ? await tryVcast() : await tryWogplayer();
          if (primary) return primary;
          const secondary = server === '2' ? await tryWogplayer() : await tryVcast();
          if (secondary) return secondary;
        }
        return new Response(JSON.stringify({ url: `/api/embed/javsub/${encodeURIComponent(hash || id)}`, type: 'iframe' }), { headers: corsHeaders });
      }

      // 4. SubJAV (Direct HLS from subjav.media / subjav.video / subjav.baby)
      if (source === 'subjav') {
        const subjavDomains = ['subjav.media', 'subjav.video', 'subjav.baby'];
        const serverCandidates = server === '1' ? ['1', '2'] : [server, '1'];
        for (const srv of serverCandidates) {
          for (const sd of subjavDomains) {
            try {
              const pRes = await fetch(`https://${sd}/wp-json/ecyihz/v1/player/?id=${encodeURIComponent(id)}&server=${encodeURIComponent(srv)}`, {
                headers: {
                  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36',
                  'Referer': `https://${sd}/`
                }
              });
              if (pRes.ok) {
                const pData = await pRes.json();
                if (pData && pData.data && typeof pData.data === 'string') {
                  const mMatch = pData.data.match(/file:\s*['"](https?:\/\/[^'"]+\.m3u8[^'"]*)['"]/i)
                    || pData.data.match(/https?:\/\/[^"'\s<>]+\.m3u8[^"'\s<>]*/i);
                  const m3u8Url = mMatch ? (mMatch[1] || mMatch[0]) : null;
                  if (m3u8Url) {
                    const proxyUrl = `/api/proxy/hls?url=${encodeURIComponent(m3u8Url)}&referer=${encodeURIComponent(`https://${sd}/`)}`;
                    return new Response(JSON.stringify({ videoUrl: proxyUrl, type: 'hls' }), { headers: corsHeaders });
                  }
                }
              }
            } catch (e) {}
          }
        }
        return new Response(JSON.stringify({ url: `https://subjav.media/player/${encodeURIComponent(id)}/`, type: 'iframe' }), { headers: corsHeaders });
      }

      // 5. JAVHDz (Stream HLS decoded from javhdz.tv / javhdz.to / javhdz.sh atob or direct m3u8)
      if (source === 'javhdz') {
        const jDomains = ['javhdz.tv', 'javhdz.to', 'javhdz.now', 'javhdz.sh', 'javhdz.page', 'javhdz.cam', 'javhdz.one', 'javhdz.life', 'javhdz.la'];
        const passedLink = url.searchParams.get('link');
        const candidatePages = [];
        if (passedLink && passedLink.startsWith('http')) {
          candidatePages.push(passedLink);
          for (const jd of jDomains) {
            try {
              const u = new URL(passedLink);
              u.hostname = jd;
              candidatePages.push(u.toString());
            } catch (e) {}
          }
        }
        for (const jd of jDomains) {
          candidatePages.push(`https://${jd}/-${encodeURIComponent(id)}.html`);
        }

        for (const pageUrl of [...new Set(candidatePages)]) {
          try {
            const origin = new URL(pageUrl).origin;
            const jRes = await fetch(pageUrl, {
              headers: {
                'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36',
                'Referer': `${origin}/`
              }
            });
            if (jRes.ok) {
              const jHtml = await jRes.text();
              let foundStream = null;
              const atobMatches = [...jHtml.matchAll(/atob\(\s*["']([^"']+)["']\s*\)/g)];
              for (const m of atobMatches) {
                try {
                  const stream = atob(m[1]);
                  if (stream && stream.startsWith('http')) {
                    foundStream = stream;
                    break;
                  }
                } catch (e) {}
              }
              if (!foundStream) {
                const m3u8Match = jHtml.match(/https?:\/\/[^"'\s\\]+\.m3u8[^"'\s\\]*/i);
                if (m3u8Match) foundStream = m3u8Match[0];
              }
              if (foundStream) {
                const streamReferer = foundStream.includes('tiktokcdn.top') ? 'https://javhdz.tv/' : `${origin}/`;
                const proxyUrl = `/api/proxy/hls?url=${encodeURIComponent(foundStream)}&referer=${encodeURIComponent(streamReferer)}`;
                return new Response(JSON.stringify({ videoUrl: proxyUrl, type: 'hls' }), { headers: corsHeaders });
              }
            }
          } catch (e) {}
        }

        // Optional non-Cloudflare relay fallback when Cloudflare WAF blocks CF Worker ASN on javhdz.*
        const relayBase = env?.JAVHDZ_RELAY_URL ? String(env.JAVHDZ_RELAY_URL).replace(/\/+$/, '') : '';
        if (relayBase && url.searchParams.get('_relayed') !== '1') {
          try {
            const relayParams = new URLSearchParams();
            if (passedLink) relayParams.set('link', passedLink);
            relayParams.set('_relayed', '1');
            const relayHeaders = { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36' };
            if (env?.JAVHDZ_RELAY_BYPASS) {
              relayHeaders['x-vercel-protection-bypass'] = String(env.JAVHDZ_RELAY_BYPASS);
            }
            const relayRes = await fetch(`${relayBase}/api/video/javhdz/${encodeURIComponent(id)}?${relayParams.toString()}`, {
              headers: relayHeaders
            });
            if (relayRes.ok) {
              const relayData = await relayRes.json();
              if (relayData?.videoUrl) {
                return new Response(JSON.stringify(relayData), { headers: corsHeaders });
              }
            }
          } catch (e) {}
        }

        return new Response(JSON.stringify({
          error: 'JAVHDz hiện chặn máy chủ Cloudflare Workers (HTTP 403). Vui lòng cấu hình biến môi trường JAVHDZ_RELAY_URL (VD: Vercel miễn phí) hoặc chuyển sang nguồn VLXX / JAVSub / SubJAV.'
        }), { status: 404, headers: corsHeaders });
      }

      return new Response(JSON.stringify({ error: 'Nguồn không hỗ trợ: ' + source }), { status: 404, headers: corsHeaders });
    }

    // 3. Default: Serve static assets
    return env.ASSETS.fetch(request);
  }
};
