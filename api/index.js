import worker from '../worker.js';

export default async function handler(req, res) {
  try {
    const proto = req.headers['x-forwarded-proto'] || 'https';
    const host = req.headers.host || 'localhost';
    const fullUrl = new URL(req.url, `${proto}://${host}`).toString();

    const headers = new Headers();
    for (const [key, value] of Object.entries(req.headers || {})) {
      if (value === undefined) continue;
      if (Array.isArray(value)) {
        headers.set(key, value.join(', '));
      } else {
        headers.set(key, String(value));
      }
    }

    const init = {
      method: req.method || 'GET',
      headers,
    };

    if (req.method && !['GET', 'HEAD'].includes(req.method.toUpperCase()) && req.body !== undefined) {
      init.body = typeof req.body === 'string' ? req.body : JSON.stringify(req.body);
    }

    const webRequest = new Request(fullUrl, init);
    const webResponse = await worker.fetch(webRequest, {
      ASSETS: {
        fetch: async () => new Response('Not Found', { status: 404 }),
      },
    });

    res.status(webResponse.status);
    webResponse.headers.forEach((value, key) => {
      if (key.toLowerCase() === 'transfer-encoding') return;
      res.setHeader(key, value);
    });

    if (webResponse.status === 301 || webResponse.status === 302 || webResponse.status === 307 || webResponse.status === 308) {
      return res.end();
    }

    const buf = Buffer.from(await webResponse.arrayBuffer());
    return res.send(buf);
  } catch (err) {
    res.setHeader('Access-Control-Allow-Origin', '*');
    return res.status(500).json({ error: err?.message || 'Internal proxy error' });
  }
}
