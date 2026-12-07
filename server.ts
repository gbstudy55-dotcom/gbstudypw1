import express from 'express';
import type { Request, Response } from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';

const PORT = Number(process.env.PORT || 3000);
const UPSTREAM_ORIGIN = 'https://web.pwmarco.xyz';
const UPSTREAM_HOST = 'web.pwmarco.xyz';

const TARGET_NAME = 'GB STUDY';
const TARGET_TELEGRAM_HANDLE = 'GBFreestudy';
const TARGET_TELEGRAM_URL = 'https://t.me/GBFreestudy';
const TARGET_ICON_SOURCE_URL = 'https://i.ibb.co/Q3g9fGSt/1791541921524.png';
const TARGET_ICON_PAGE_URL = 'https://ibb.co/0R7qc34v';
const LOCAL_ICON_PATH = '/gb-icon.png';

const ALLOWED_ICON_HOSTS = new Set(['ibb.co', 'i.ibb.co']);
const FALLBACK_ICON_FILE = path.resolve(process.cwd(), 'assets', 'gb-icon.png');

let cachedIconBuffer: Buffer | null = null;
let cachedIconFetchedAt = 0;
const ICON_CACHE_TTL_MS = 60 * 60 * 1000; // 1 hour

// Cache rewritten immutable Next.js static chunks & stylesheets in memory
const staticAssetCache = new Map<
  string,
  { body: Buffer; contentType: string; cacheControl: string }
>();
const MAX_STATIC_CACHE_ENTRIES = 200;

function isSafeAllowedUrl(urlString: string, allowedHosts: Set<string>): boolean {
  try {
    const parsed = new URL(urlString);
    return (
      (parsed.protocol === 'https:' || parsed.protocol === 'http:') &&
      allowedHosts.has(parsed.hostname)
    );
  } catch {
    return false;
  }
}

async function getIconBuffer(): Promise<Buffer> {
  const now = Date.now();
  if (cachedIconBuffer && now - cachedIconFetchedAt < ICON_CACHE_TTL_MS) {
    return cachedIconBuffer;
  }

  try {
    if (isSafeAllowedUrl(TARGET_ICON_SOURCE_URL, ALLOWED_ICON_HOSTS)) {
      const res = await fetch(TARGET_ICON_SOURCE_URL, {
        headers: { 'user-agent': 'Mozilla/5.0' },
        signal: AbortSignal.timeout(8000),
      });
      const contentType = res.headers.get('content-type') || '';
      if (res.ok && contentType.startsWith('image/')) {
        const buf = Buffer.from(await res.arrayBuffer());
        if (buf.length > 1000) {
          cachedIconBuffer = buf;
          cachedIconFetchedAt = now;
          return buf;
        }
      }
    }

    // Fallback: resolve og:image from https://ibb.co/0R7qc34v
    if (isSafeAllowedUrl(TARGET_ICON_PAGE_URL, ALLOWED_ICON_HOSTS)) {
      const pageRes = await fetch(TARGET_ICON_PAGE_URL, {
        headers: { 'user-agent': 'Mozilla/5.0' },
        signal: AbortSignal.timeout(8000),
      });
      if (pageRes.ok) {
        const html = await pageRes.text();
        const match = html.match(
          /<meta\s+property=["']og:image["']\s+content=["']([^"']+)["']/i
        );
        const resolvedUrl = match?.[1];
        if (resolvedUrl && isSafeAllowedUrl(resolvedUrl, ALLOWED_ICON_HOSTS)) {
          const imgRes = await fetch(resolvedUrl, {
            headers: { 'user-agent': 'Mozilla/5.0' },
            signal: AbortSignal.timeout(8000),
          });
          if (imgRes.ok) {
            const buf = Buffer.from(await imgRes.arrayBuffer());
            if (buf.length > 1000) {
              cachedIconBuffer = buf;
              cachedIconFetchedAt = now;
              return buf;
            }
          }
        }
      }
    }
  } catch {
    // Fall through to bundled local fallback icon
  }

  if (cachedIconBuffer) {
    return cachedIconBuffer;
  }

  if (fs.existsSync(FALLBACK_ICON_FILE)) {
    cachedIconBuffer = fs.readFileSync(FALLBACK_ICON_FILE);
    cachedIconFetchedAt = now;
    return cachedIconBuffer;
  }

  throw new Error('Icon asset unavailable');
}

function rewriteBranding(text: string): string {
  return text
    // 1. Telegram URLs and handles -> https://t.me/GBFreestudy / GBFreestudy
    .replace(
      /https?:(?:\\?\/){2}t\.me\\?\/official_?marco_?22/gi,
      TARGET_TELEGRAM_URL
    )
    .replace(/official_?marco_?22/gi, TARGET_TELEGRAM_HANDLE)
    // 2. Icon URLs -> local cached icon from https://ibb.co/0R7qc34v
    .replace(
      /https?:(?:\\?\/){2}i\.ibb\.co\\?\/YBbwNGxz\\?\/Logo-pw-removebg-preview\.png/gi,
      LOCAL_ICON_PATH
    )
    .replace(
      /https?:(?:\\?\/){2}(?:web\.)?pwmarco\.xyz\\?\/icon-(?:192|512)\.png/gi,
      LOCAL_ICON_PATH
    )
    .replace(
      /https?:(?:\\?\/){2}(?:web\.)?pwmarco\.xyz\\?\/favicon\.ico/gi,
      '/favicon.ico'
    )
    .replace(
      /https?:(?:\\?\/){2}(?:web\.)?pwmarco\.xyz\\?\/apple-touch-icon\.png/gi,
      '/apple-touch-icon.png'
    )
    // 3. Brand name -> GB STUDY
    .replace(/PW-MARCO SECURITY VERIFICATION/g, `${TARGET_NAME} SECURITY VERIFICATION`)
    .replace(/PW-MARCO USER/g, `${TARGET_NAME} USER`)
    .replace(/Powered by MARCO/g, `Powered by ${TARGET_NAME}`)
    .replace(/PW[- ]MARCO/gi, TARGET_NAME)
    // 4. Hide "Can't find your batch? Try Deep Search" link on /study/batches
    .replace(
      /className:"text-center text-sm text-muted-foreground mt-3",children:\["Can't find your batch\?"/g,
      'className:"hidden",children:["Can\'t find your batch?"'
    )
    .replace(
      /<\/head>/i,
      '<style>a[href="/study/batches/deepsearch"],p:has(>a[href="/study/batches/deepsearch"]){display:none!important;}</style></head>'
    )
    // 5. Keep absolute upstream page URLs on this proxy origin
    .replace(/https?:\/\/web\.pwmarco\.xyz\//gi, '/');
}

function rewriteSetCookie(cookieStr: string, isHttps: boolean): string {
  // Remove upstream Domain attribute so cookies bind to the proxy host
  let updated = cookieStr.replace(/;\s*Domain=[^;]*/gi, '');

  if (isHttps) {
    if (!/;\s*SameSite=/i.test(updated)) {
      updated += '; SameSite=None';
    }
    if (!/;\s*Secure/i.test(updated)) {
      updated += '; Secure';
    }
    if (!/;\s*Partitioned/i.test(updated)) {
      updated += '; Partitioned';
    }
  } else {
    // Allow cookies over plain HTTP localhost during local non-HTTPS checks
    updated = updated
      .replace(/;\s*Secure/gi, '')
      .replace(/;\s*Partitioned/gi, '')
      .replace(/;\s*SameSite=None/gi, '; SameSite=Lax');
  }

  return updated;
}

function isRewritableContentType(contentType: string, pathname: string): boolean {
  const ct = contentType.toLowerCase();
  if (
    ct.includes('text/html') ||
    ct.includes('text/x-component') ||
    ct.includes('application/javascript') ||
    ct.includes('text/javascript') ||
    ct.includes('application/x-javascript')
  ) {
    return true;
  }
  if (ct.includes('application/json') || ct.includes('text/plain')) {
    // Skip rewriting binary-like or encrypted API payloads unless text/RSC
    return !pathname.startsWith('/api/') || ct.includes('text/x-component');
  }
  return false;
}

const HOP_BY_HOP_RESPONSE_HEADERS = new Set([
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailers',
  'transfer-encoding',
  'upgrade',
  'content-encoding',
  'content-length',
  'set-cookie',
  // Strip iframe-blocking and upstream-telemetry headers
  'x-frame-options',
  'content-security-policy',
  'content-security-policy-report-only',
  'x-powered-by',
  'nel',
  'report-to',
  'reporting-endpoints',
  'alt-svc',
]);

async function startServer() {
  const app = express();
  app.set('trust proxy', 1);
  app.disable('x-powered-by');

  // Preserve raw request body for all API/form requests
  app.use(express.raw({ type: '*/*', limit: '25mb' }));

  // Serve the custom icon (from https://ibb.co/0R7qc34v) for all icon/favicon paths
  const iconRoutes = [
    LOCAL_ICON_PATH,
    '/favicon.ico',
    '/icon-192.png',
    '/icon-512.png',
    '/apple-touch-icon.png',
  ];
  app.get(iconRoutes, async (_req: Request, res: Response) => {
    try {
      const iconBuf = await getIconBuffer();
      res.setHeader('Content-Type', 'image/png');
      res.setHeader('Cache-Control', 'public, max-age=86400');
      res.status(200).send(iconBuf);
    } catch {
      res.status(502).send('Failed to load icon');
    }
  });

  // Serve updated PWA manifest with GB STUDY name and icon
  app.get('/site.webmanifest', (_req: Request, res: Response) => {
    res.setHeader('Content-Type', 'application/manifest+json');
    res.setHeader('Cache-Control', 'public, max-age=3600');
    res.status(200).json({
      name: TARGET_NAME,
      short_name: TARGET_NAME,
      icons: [
        { src: '/icon-192.png', sizes: '192x192', type: 'image/png' },
        { src: '/icon-512.png', sizes: '512x512', type: 'image/png' },
      ],
      start_url: '/study/batches',
      display: 'standalone',
      background_color: '#000000',
      theme_color: '#000000',
    });
  });

  // Redirect root browser navigation straight to /study/batches
  app.get('/', (req: Request, res: Response, next) => {
    const isRsc = Boolean(req.headers['rsc'] || req.query._rsc);
    const accept = String(req.headers['accept'] || '');
    if (!isRsc && accept.includes('text/html')) {
      return res.redirect(302, '/study/batches');
    }
    return next();
  });

  // Hide deepsearch route by redirecting back to /study/batches
  app.get('/study/batches/deepsearch', (_req: Request, res: Response) => {
    return res.redirect(302, '/study/batches');
  });

  // Proxy all remaining routes transparently to https://web.pwmarco.xyz
  app.all('*', async (req: Request, res: Response) => {
    try {
      // Prevent protocol-relative path confusion (e.g. //evil.com)
      const normalizedPath = req.originalUrl.replace(/^\/+/, '/');
      const targetUrl = new URL(normalizedPath, UPSTREAM_ORIGIN);
      if (targetUrl.origin !== UPSTREAM_ORIGIN) {
        return res.status(400).send('Invalid request path');
      }

      // Route simple batch search (/api/searchBatch) through /api/deep-search
      // so all 19,292+ Deep Search batches are searchable from the main search bar
      if (targetUrl.pathname === '/api/searchBatch') {
        const searchName = targetUrl.searchParams.get('name') ?? '';
        const page = targetUrl.searchParams.get('page') ?? '1';
        targetUrl.pathname = '/api/deep-search';
        targetUrl.search = new URLSearchParams({
          q: searchName,
          page,
          size: '12',
        }).toString();
      }

      const isImmutableChunk =
        req.method === 'GET' && targetUrl.pathname.startsWith('/_next/static/');
      if (isImmutableChunk) {
        const cached = staticAssetCache.get(targetUrl.pathname);
        if (cached) {
          res.setHeader('Content-Type', cached.contentType);
          res.setHeader('Cache-Control', cached.cacheControl);
          return res.status(200).send(cached.body);
        }
      }

      const forwardHeaders = new Headers();
      const allowedForwardHeaders = [
        'accept',
        'accept-language',
        'authorization',
        'content-type',
        'cookie',
        'range',
        'user-agent',
        'rsc',
        'next-router-state-tree',
        'next-router-prefetch',
        'next-router-segment-prefetch',
        'next-url',
        'x-deployment-id',
        'x-requested-with',
      ];

      for (const name of allowedForwardHeaders) {
        const value = req.headers[name];
        if (typeof value === 'string') {
          forwardHeaders.set(name, value);
        } else if (Array.isArray(value)) {
          forwardHeaders.set(name, value.join(', '));
        }
      }

      forwardHeaders.set('host', UPSTREAM_HOST);
      forwardHeaders.set('origin', UPSTREAM_ORIGIN);
      if (typeof req.headers.referer === 'string') {
        try {
          const refUrl = new URL(req.headers.referer);
          forwardHeaders.set(
            'referer',
            `${UPSTREAM_ORIGIN}${refUrl.pathname}${refUrl.search}`
          );
        } catch {
          forwardHeaders.set('referer', `${UPSTREAM_ORIGIN}/study/batches`);
        }
      } else {
        forwardHeaders.set('referer', `${UPSTREAM_ORIGIN}/study/batches`);
      }

      // Only pass conditional headers for non-rewritten static/media assets
      if (
        !isImmutableChunk &&
        !targetUrl.pathname.startsWith('/study') &&
        !targetUrl.pathname.startsWith('/contact')
      ) {
        if (typeof req.headers['if-none-match'] === 'string') {
          forwardHeaders.set('if-none-match', req.headers['if-none-match']);
        }
        if (typeof req.headers['if-modified-since'] === 'string') {
          forwardHeaders.set(
            'if-modified-since',
            req.headers['if-modified-since']
          );
        }
      }

      const hasBody =
        req.method !== 'GET' &&
        req.method !== 'HEAD' &&
        Buffer.isBuffer(req.body) &&
        req.body.length > 0;

      const upstreamRes = await fetch(targetUrl.toString(), {
        method: req.method,
        headers: forwardHeaders,
        body: hasBody ? new Uint8Array(req.body) : undefined,
        redirect: 'manual',
      });

      res.status(upstreamRes.status);

      const isHttps =
        req.secure || req.headers['x-forwarded-proto'] === 'https';

      // Forward and adapt Set-Cookie headers
      const setCookies =
        typeof upstreamRes.headers.getSetCookie === 'function'
          ? upstreamRes.headers.getSetCookie()
          : [];
      for (const cookie of setCookies) {
        res.append('Set-Cookie', rewriteSetCookie(cookie, isHttps));
      }

      const contentType = upstreamRes.headers.get('content-type') || '';
      const shouldRewriteText = isRewritableContentType(
        contentType,
        targetUrl.pathname
      );

      upstreamRes.headers.forEach((value, key) => {
        const lower = key.toLowerCase();
        if (HOP_BY_HOP_RESPONSE_HEADERS.has(lower)) {
          return;
        }
        if (shouldRewriteText && lower === 'etag') {
          return;
        }
        if (lower === 'location') {
          try {
            const locUrl = new URL(value, UPSTREAM_ORIGIN);
            if (locUrl.origin === UPSTREAM_ORIGIN) {
              res.setHeader('Location', `${locUrl.pathname}${locUrl.search}${locUrl.hash}`);
              return;
            }
          } catch {
            // Keep relative or external location as-is
          }
        }
        res.setHeader(key, value);
      });

      if (req.method === 'HEAD' || !upstreamRes.body) {
        return res.end();
      }

      if (shouldRewriteText) {
        const rawText = await upstreamRes.text();
        const rewrittenText = rewriteBranding(rawText);
        const buf = Buffer.from(rewrittenText, 'utf8');

        if (isImmutableChunk && upstreamRes.status === 200) {
          if (staticAssetCache.size >= MAX_STATIC_CACHE_ENTRIES) {
            const oldestKey = staticAssetCache.keys().next().value;
            if (oldestKey) {
              staticAssetCache.delete(oldestKey);
            }
          }
          staticAssetCache.set(targetUrl.pathname, {
            body: buf,
            contentType: contentType || 'application/javascript; charset=utf-8',
            cacheControl:
              upstreamRes.headers.get('cache-control') ||
              'public, max-age=31536000, immutable',
          });
        }

        return res.send(buf);
      }

      // Stream binary assets, PDFs, media, and API encrypted payloads directly
      const nodeStream = Readable.fromWeb(
        upstreamRes.body as unknown as import('node:stream/web').ReadableStream
      );
      nodeStream.on('error', () => {
        if (!res.headersSent) {
          res.status(502);
        }
        res.end();
      });
      return nodeStream.pipe(res);
    } catch (error) {
      console.error('Proxy error:', error);
      if (!res.headersSent) {
        res.status(502).send('Upstream service temporarily unavailable');
      }
    }
  });

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`GB STUDY proxy listening on http://0.0.0.0:${PORT}`);
  });
}

startServer();
