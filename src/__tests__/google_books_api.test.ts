import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import handler from '../../api/books/google';

describe('Vercel Serverless Function: /api/books/google', () => {
  let originalEnv: string | undefined;

  beforeEach(() => {
    originalEnv = process.env.GOOGLE_BOOKS_API_KEY;
    process.env.GOOGLE_BOOKS_API_KEY = 'test_secret_api_key_123';
    vi.restoreAllMocks();
  });

  afterEach(() => {
    process.env.GOOGLE_BOOKS_API_KEY = originalEnv;
    vi.restoreAllMocks();
  });

  function createMockReqRes(options: {
    method?: string;
    url?: string;
    query?: Record<string, string>;
  }) {
    const req: any = {
      method: options.method || 'GET',
      url: options.url || '/api/books/google?q=test',
      headers: { host: 'localhost:3000' },
      query: options.query,
    };

    let statusCode = 200;
    const headers: Record<string, string> = {};
    let responseBody = '';

    const res: any = {
      get statusCode() {
        return statusCode;
      },
      set statusCode(val: number) {
        statusCode = val;
      },
      setHeader(name: string, val: string) {
        headers[name.toLowerCase()] = val;
      },
      end(body: string) {
        responseBody = body;
      },
      _getHeaders: () => headers,
      _getBody: () => responseBody,
    };

    return { req, res };
  }

  it('rejects non-GET HTTP methods with 405 Method Not Allowed', async () => {
    const { req, res } = createMockReqRes({ method: 'POST' });
    await handler(req, res);

    expect(res.statusCode).toBe(405);
    const parsed = JSON.parse(res._getBody());
    expect(parsed.error).toMatch(/Method not allowed/i);
  });

  it('rejects requests with missing or empty "q" parameter with 400 Bad Request', async () => {
    const { req, res } = createMockReqRes({
      url: '/api/books/google?q=',
      query: { q: '   ' },
    });
    await handler(req, res);

    expect(res.statusCode).toBe(400);
    const parsed = JSON.parse(res._getBody());
    expect(parsed.error).toMatch(/Missing or empty/i);
  });

  it('safely proxies query to Google Books API attaching server-side key without exposing it', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce({
      status: 200,
      text: async () => JSON.stringify({ kind: 'books#volumes', totalItems: 1, items: [] }),
    } as Response);

    const { req, res } = createMockReqRes({
      url: '/api/books/google?q=philosophy&maxResults=5',
      query: { q: 'philosophy', maxResults: '5' },
    });

    await handler(req, res);

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const calledUrl = fetchSpy.mock.calls[0][0] as string;

    // Verify key was attached server-side
    expect(calledUrl).toContain('key=test_secret_api_key_123');
    expect(calledUrl).toContain('q=philosophy');
    expect(calledUrl).toContain('maxResults=5');

    // Verify response
    expect(res.statusCode).toBe(200);
    expect(res._getHeaders()['content-type']).toBe('application/json');
    expect(res._getHeaders()['cache-control']).toContain('s-maxage=3600');

    const parsed = JSON.parse(res._getBody());
    expect(parsed.kind).toBe('books#volumes');
  });

  it('forwards upstream HTTP error status codes (e.g. 429 quota reached)', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce({
      status: 429,
      text: async () => JSON.stringify({ error: { message: 'Quota exceeded', code: 429 } }),
    } as Response);

    const { req, res } = createMockReqRes({
      query: { q: 'dante' },
    });

    await handler(req, res);

    expect(res.statusCode).toBe(429);
    const parsed = JSON.parse(res._getBody());
    expect(parsed.error.code).toBe(429);
  });
});

