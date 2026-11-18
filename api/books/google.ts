import type { IncomingMessage, ServerResponse } from 'http';

/**
 * Vercel Serverless Function — Google Books API Proxy
 * Securely proxies Google Books volume searches on Vercel production without exposing GOOGLE_BOOKS_API_KEY to client JS.
 */
export default async function handler(
  req: IncomingMessage & { query?: Record<string, string | string[]> },
  res: ServerResponse
) {
  // Allow GET requests only
  if (req.method && req.method !== 'GET') {
    res.statusCode = 405;
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ error: 'Method not allowed. Use GET.' }));
    return;
  }

  try {
    // Parse query parameters safely (supporting Vercel req.query or standard URL)
    let q = '';
    let maxResults = '20';
    let startIndex = '0';

    if (req.query && typeof req.query === 'object') {
      q = Array.isArray(req.query.q) ? req.query.q[0] : req.query.q || '';
      maxResults = Array.isArray(req.query.maxResults)
        ? req.query.maxResults[0]
        : req.query.maxResults || '20';
      startIndex = Array.isArray(req.query.startIndex)
        ? req.query.startIndex[0]
        : req.query.startIndex || '0';
    } else {
      const parsedUrl = new URL(req.url || '', `http://${req.headers.host || 'localhost'}`);
      q = parsedUrl.searchParams.get('q') || '';
      maxResults = parsedUrl.searchParams.get('maxResults') || '20';
      startIndex = parsedUrl.searchParams.get('startIndex') || '0';
    }

    const trimmedQuery = q.trim();
    if (!trimmedQuery) {
      res.statusCode = 400;
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ error: 'Missing or empty search query parameter "q".' }));
      return;
    }

    // Read API key securely from server-side environment
    const apiKey =
      process.env.GOOGLE_BOOKS_API_KEY ||
      process.env.VITE_GOOGLE_BOOKS_API_KEY ||
      '';

    const limit = Math.min(40, Math.max(1, parseInt(maxResults, 10) || 20));
    const offset = Math.max(0, parseInt(startIndex, 10) || 0);

    const targetParams = new URLSearchParams();
    targetParams.set('q', trimmedQuery);
    targetParams.set('maxResults', String(limit));
    targetParams.set('startIndex', String(offset));
    targetParams.set('printType', 'books');

    // Attach API key server-side only
    if (apiKey) {
      targetParams.set('key', apiKey);
    }

    const targetUrl = `https://www.googleapis.com/books/v1/volumes?${targetParams.toString()}`;
    const apiRes = await fetch(targetUrl, {
      headers: {
        'User-Agent': 'DeadPoetsClub/1.0 (literary-archive-research; mailto:contact@deadpoets.club)',
        Accept: 'application/json',
      },
    });

    res.statusCode = apiRes.status;
    res.setHeader('Content-Type', 'application/json');
    res.setHeader('Cache-Control', 'public, s-maxage=3600, stale-while-revalidate=86400');

    const body = await apiRes.text();
    res.end(body);
  } catch (err: any) {
    res.statusCode = 500;
    res.setHeader('Content-Type', 'application/json');
    res.end(
      JSON.stringify({
        error: err?.message || 'Internal server error while querying Google Books API.',
      })
    );
  }
}

