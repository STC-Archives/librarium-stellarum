import { randomBytes, timingSafeEqual } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { readFile, realpath, stat } from 'node:fs/promises';
import {
  createServer as createNodeServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from 'node:http';
import { extname, resolve, sep } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { promisify } from 'node:util';
import { brotliCompress, constants as zlibConstants, gzip } from 'node:zlib';
import type { BookQuery, BookSort, DocumentFormat } from '../library-contract.ts';
import { LibraryError, LocalLibrary, MAX_UPLOAD_BYTES } from './library.ts';

const brotliAsync = promisify(brotliCompress);
const gzipAsync = promisify(gzip);

const JSON_BODY_LIMIT = 64 * 1024;
const COMPRESS_MIN_BYTES = 512;
const STATIC_CACHE_MAX_BYTES = 32 * 1024 * 1024;
const STATIC_CACHE_MAX_FILE_BYTES = 8 * 1024 * 1024;
const HASHED_ASSET_RE = /^\/assets\/[^/]+-[A-Za-z0-9_-]{8}\.[a-z0-9]+$/u;
const LONG_LIVED_STATIC_PREFIXES = ['/assets/models/', '/assets/env/', '/pdfjs/', '/vendor/', '/music/', '/books/'];

type ContentEncoding = 'br' | 'gzip' | 'identity';
type CachedBufferEntry = { body: Buffer; etag: string };

const compressedStaticCache = new Map<string, CachedBufferEntry>();
let compressedStaticCacheBytes = 0;

function cachePut(key: string, entry: CachedBufferEntry): void {
  if (entry.body.byteLength > STATIC_CACHE_MAX_FILE_BYTES) return;
  const existing = compressedStaticCache.get(key);
  if (existing) {
    compressedStaticCacheBytes -= existing.body.byteLength;
    compressedStaticCache.delete(key);
  }
  while (compressedStaticCacheBytes + entry.body.byteLength > STATIC_CACHE_MAX_BYTES && compressedStaticCache.size > 0) {
    const oldestKey = compressedStaticCache.keys().next().value;
    if (oldestKey === undefined) break;
    const oldest = compressedStaticCache.get(oldestKey);
    compressedStaticCache.delete(oldestKey);
    if (oldest) compressedStaticCacheBytes -= oldest.body.byteLength;
  }
  compressedStaticCache.set(key, entry);
  compressedStaticCacheBytes += entry.body.byteLength;
}

function negotiateEncoding(request: IncomingMessage): ContentEncoding {
  const header = request.headers['accept-encoding'];
  if (typeof header !== 'string') return 'identity';
  let brQ = 0;
  let gzipQ = 0;
  for (const rawPart of header.split(',')) {
    const [tokenRaw, ...params] = rawPart.trim().toLowerCase().split(';');
    const token = tokenRaw.trim();
    if (token !== 'br' && token !== 'gzip') continue;
    let q = 1;
    for (const p of params) {
      const m = /^\s*q\s*=\s*([01](?:\.\d+)?)\s*$/u.exec(p);
      if (m) q = Number(m[1]);
    }
    if (token === 'br') brQ = q;
    else if (token === 'gzip') gzipQ = q;
  }
  if (brQ > 0 && brQ >= gzipQ) return 'br';
  if (gzipQ > 0) return 'gzip';
  return 'identity';
}

function isCompressibleType(contentType: string): boolean {
  return (
    contentType.startsWith('text/') ||
    contentType.startsWith('application/json') ||
    contentType.startsWith('application/wasm') ||
    contentType.startsWith('model/gltf') ||
    contentType.startsWith('image/svg+xml') ||
    contentType === 'application/octet-stream'
  );
}

async function compressBuffer(raw: Buffer, encoding: ContentEncoding): Promise<Buffer> {
  if (encoding === 'br') {
    return brotliAsync(raw, {
      params: {
        [zlibConstants.BROTLI_PARAM_QUALITY]: 5,
        [zlibConstants.BROTLI_PARAM_SIZE_HINT]: raw.byteLength,
      },
    });
  }
  if (encoding === 'gzip') {
    return gzipAsync(raw, { level: 6 });
  }
  return raw;
}

function etagMatches(request: IncomingMessage, etag: string): boolean {
  const header = request.headers['if-none-match'];
  if (typeof header !== 'string' || header.trim() === '') return false;
  if (header.trim() === '*') return true;
  return header.split(',').some(part => part.trim() === etag);
}

function staticCacheControl(pathname: string): string {
  if (HASHED_ASSET_RE.test(pathname)) return 'public, max-age=31536000, immutable';
  if (LONG_LIVED_STATIC_PREFIXES.some(prefix => pathname.startsWith(prefix))) {
    return 'public, max-age=86400, stale-while-revalidate=604800';
  }
  return 'no-cache';
}
const MIME_TYPES: Record<string, string> = {
  '.css': 'text/css; charset=utf-8',
  '.glb': 'model/gltf-binary',
  '.gltf': 'model/gltf+json',
  '.gif': 'image/gif',
  '.hdr': 'application/octet-stream',
  '.html': 'text/html; charset=utf-8',
  '.ico': 'image/x-icon',
  '.jpeg': 'image/jpeg',
  '.jpg': 'image/jpeg',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.mp3': 'audio/mpeg',
  '.md': 'text/plain; charset=utf-8',
  '.pdf': 'application/pdf',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.txt': 'text/plain; charset=utf-8',
  '.wasm': 'application/wasm',
  '.webp': 'image/webp',
};

type ParsedRange = { start: number; end: number } | 'invalid' | undefined;

async function sendJson(request: IncomingMessage, response: ServerResponse, status: number, value: unknown): Promise<void> {
  const serialized = JSON.stringify(value);
  if (serialized === undefined) throw new Error('API response is not JSON serializable');
  const raw = Buffer.from(serialized);
  const encoding = raw.byteLength >= COMPRESS_MIN_BYTES ? negotiateEncoding(request) : 'identity';
  const body = encoding === 'identity' ? raw : await compressBuffer(raw, encoding);
  const headers: Record<string, string | number> = {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': body.byteLength,
    'Cache-Control': 'no-store',
    'Vary': 'Accept-Encoding',
    'X-Content-Type-Options': 'nosniff',
  };
  if (encoding !== 'identity') headers['Content-Encoding'] = encoding;
  response.writeHead(status, headers);
  response.end(body);
}

function sendError(response: ServerResponse, status: number, message: string): void {
  if (response.headersSent) {
    response.destroy();
    return;
  }
  const body = Buffer.from(JSON.stringify({ error: message }));
  response.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': body.byteLength,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  response.end(body);
}

function sendMethodNotAllowed(response: ServerResponse, methods: string[]): void {
  response.setHeader('Allow', methods.join(', '));
  sendError(response, 405, 'Method not allowed');
}

function tokenMatches(provided: string | string[] | undefined, expected: string): boolean {
  if (typeof provided !== 'string') return false;
  const actualBytes = Buffer.from(provided);
  const expectedBytes = Buffer.from(expected);
  return actualBytes.byteLength === expectedBytes.byteLength && timingSafeEqual(actualBytes, expectedBytes);
}

function requestAuthority(request: IncomingMessage, server: Server): { hostname: string; port: string } | undefined {
  const host = request.headers.host;
  const address = server.address();
  if (typeof host !== 'string' || address === null || typeof address === 'string') return undefined;
  const match = /^(127\.0\.0\.1|localhost):(\d{1,5})$/iu.exec(host);
  if (match === null || match[2] !== String(address.port)) return undefined;
  return { hostname: match[1].toLowerCase(), port: match[2] };
}

function isLocalRequest(request: IncomingMessage, server: Server): boolean {
  const authority = requestAuthority(request, server);
  if (authority === undefined) return false;
  if (typeof request.headers['sec-fetch-site'] === 'string' && request.headers['sec-fetch-site'].toLowerCase() === 'cross-site') return false;
  const originHeader = request.headers.origin;
  if (originHeader === undefined) return true;
  if (typeof originHeader !== 'string') return false;
  try {
    const origin = new URL(originHeader);
    const originPort = origin.port === '' ? '80' : origin.port;
    return origin.protocol === 'http:' &&
      origin.hostname.toLowerCase() === authority.hostname &&
      originPort === authority.port &&
      origin.username === '' && origin.password === '';
  } catch {
    return false;
  }
}

async function readJson(request: IncomingMessage): Promise<unknown> {
  const contentType = request.headers['content-type']?.split(';', 1)[0].trim().toLowerCase();
  if (contentType !== 'application/json') throw new LibraryError(415, 'Content-Type must be application/json');
  const chunks: Buffer[] = [];
  let bytes = 0;
  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    bytes += buffer.byteLength;
    if (bytes > JSON_BODY_LIMIT) throw new LibraryError(413, 'JSON request body is too large');
    chunks.push(buffer);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown;
  } catch {
    throw new LibraryError(400, 'Request body is not valid JSON');
  }
}

function positiveInteger(value: string | null, fallback: number, maximum = Number.MAX_SAFE_INTEGER): number {
  if (value === null || value === '') return fallback;
  if (!/^\d+$/u.test(value)) throw new LibraryError(400, 'Pagination values must be positive integers');
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 1) {
    throw new LibraryError(400, 'Pagination values must be positive integers');
  }
  return Math.min(parsed, maximum);
}

function bookQuery(url: URL): Required<BookQuery> {
  const published = url.searchParams.get('published') ?? 'true';
  if (!['true', 'false', 'all'].includes(published)) {
    throw new LibraryError(400, 'published must be true, false, or all');
  }
  const format = url.searchParams.get('format') ?? '';
  if (!['', 'pdf', 'epub'].includes(format)) {
    throw new LibraryError(400, 'format must be pdf or epub');
  }
  const reading = url.searchParams.get('reading') ?? '';
  if (!['', 'active'].includes(reading)) {
    throw new LibraryError(400, 'reading must be active');
  }
  const sort = url.searchParams.get('sort') ?? 'added';
  if (!['added', 'recent', 'title', 'progress'].includes(sort)) {
    throw new LibraryError(400, 'sort must be added, recent, title, or progress');
  }
  return {
    q: (url.searchParams.get('q') ?? '').slice(0, 500),
    collection: (url.searchParams.get('collection') ?? '').slice(0, 200),
    published: published as Required<BookQuery>['published'],
    format: format as '' | DocumentFormat,
    reading: reading as '' | 'active',
    sort: sort as BookSort,
    page: positiveInteger(url.searchParams.get('page'), 1),
    pageSize: positiveInteger(url.searchParams.get('pageSize'), 24, 720),
  };
}

function parseRange(header: string | undefined, size: number): ParsedRange {
  if (header === undefined) return undefined;
  if (header.includes(',')) return 'invalid';
  const match = /^bytes=(\d*)-(\d*)$/u.exec(header.trim());
  if (match === null || (match[1] === '' && match[2] === '')) return 'invalid';
  if (match[1] === '') {
    const suffix = Number(match[2]);
    if (!Number.isSafeInteger(suffix) || suffix <= 0) return 'invalid';
    return { start: Math.max(0, size - suffix), end: size - 1 };
  }
  const start = Number(match[1]);
  const requestedEnd = match[2] === '' ? size - 1 : Number(match[2]);
  if (
    !Number.isSafeInteger(start) || !Number.isSafeInteger(requestedEnd) ||
    start < 0 || requestedEnd < start || start >= size
  ) return 'invalid';
  return { start, end: Math.min(requestedEnd, size - 1) };
}

async function servePdf(
  request: IncomingMessage,
  response: ServerResponse,
  path: string,
  expectedBytes: number,
): Promise<void> {
  let file;
  try {
    file = await stat(path);
  } catch (error) {
    if (typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT') {
      throw new LibraryError(404, 'PDF original is missing');
    }
    throw error;
  }
  if (!file.isFile() || file.size !== expectedBytes) throw new LibraryError(500, 'Stored PDF is inconsistent');
  const range = parseRange(typeof request.headers.range === 'string' ? request.headers.range : undefined, file.size);
  response.setHeader('Content-Type', 'application/pdf');
  response.setHeader('Accept-Ranges', 'bytes');
  response.setHeader('Cache-Control', 'private, no-cache');
  response.setHeader('X-Content-Type-Options', 'nosniff');
  if (range === 'invalid') {
    response.setHeader('Content-Range', `bytes */${file.size}`);
    response.setHeader('Content-Length', '0');
    response.writeHead(416);
    response.end();
    return;
  }
  const start = range?.start ?? 0;
  const end = range?.end ?? file.size - 1;
  const length = end - start + 1;
  if (range !== undefined) {
    response.statusCode = 206;
    response.setHeader('Content-Range', `bytes ${start}-${end}/${file.size}`);
  }
  response.setHeader('Content-Length', String(length));
  if (request.method === 'HEAD') {
    response.end();
    return;
  }
  await pipeline(createReadStream(path, { start, end }), response);
}

async function serveFile(
  request: IncomingMessage,
  response: ServerResponse,
  path: string,
  contentType: string,
  cacheControl: string,
  useCompressionCache = false,
): Promise<void> {
  let file;
  try {
    file = await stat(path);
  } catch (error) {
    if (typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT') {
      throw new LibraryError(404, 'Resource not found');
    }
    throw error;
  }
  if (!file.isFile()) throw new LibraryError(404, 'Resource not found');

  const compressible = file.size >= COMPRESS_MIN_BYTES && file.size <= STATIC_CACHE_MAX_FILE_BYTES && isCompressibleType(contentType);
  const encoding: ContentEncoding = compressible ? negotiateEncoding(request) : 'identity';
  const etag = `W/"${file.size.toString(16)}-${Math.trunc(file.mtimeMs).toString(16)}-${encoding}"`;

  if (etagMatches(request, etag)) {
    response.writeHead(304, {
      'ETag': etag,
      'Cache-Control': cacheControl,
      'Vary': 'Accept-Encoding',
      'X-Content-Type-Options': 'nosniff',
    });
    response.end();
    return;
  }

  if (encoding !== 'identity') {
    const cacheKey = `${path}:${file.size}:${Math.trunc(file.mtimeMs)}:${encoding}`;
    let cached = useCompressionCache ? compressedStaticCache.get(cacheKey) : undefined;
    if (!cached) {
      const raw = await readFile(path);
      const body = await compressBuffer(raw, encoding);
      cached = { body, etag };
      if (useCompressionCache) cachePut(cacheKey, cached);
    }
    response.writeHead(200, {
      'Content-Type': contentType,
      'Content-Encoding': encoding,
      'Content-Length': cached.body.byteLength,
      'Cache-Control': cacheControl,
      'ETag': etag,
      'Vary': 'Accept-Encoding',
      'X-Content-Type-Options': 'nosniff',
    });
    if (request.method === 'HEAD') {
      response.end();
      return;
    }
    response.end(cached.body);
    return;
  }

  response.writeHead(200, {
    'Content-Type': contentType,
    'Content-Length': file.size,
    'Cache-Control': cacheControl,
    'ETag': etag,
    'Vary': 'Accept-Encoding',
    'X-Content-Type-Options': 'nosniff',
  });
  if (request.method === 'HEAD') {
    response.end();
    return;
  }
  await pipeline(createReadStream(path), response);
}

async function serveStatic(
  request: IncomingMessage,
  response: ServerResponse,
  url: URL,
  staticDirectory: string,
): Promise<void> {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    sendMethodNotAllowed(response, ['GET', 'HEAD']);
    return;
  }
  let pathname: string;
  try {
    pathname = decodeURIComponent(url.pathname);
  } catch {
    throw new LibraryError(400, 'Invalid URL path');
  }
  if (pathname.includes('\0')) throw new LibraryError(400, 'Invalid URL path');
  if (pathname === '/') pathname = '/index.html';
  const root = resolve(staticDirectory);
  const candidate = resolve(root, `.${pathname}`);
  const lowercasePath = pathname.toLowerCase();
  if (lowercasePath === '/data' || lowercasePath.startsWith('/data/')) {
    throw new LibraryError(404, 'Resource not found');
  }
  if (candidate !== root && !candidate.startsWith(`${root}${sep}`)) {
    throw new LibraryError(403, 'Static path is outside the application directory');
  }
  let realRoot: string;
  let realCandidate: string;
  try {
    [realRoot, realCandidate] = await Promise.all([realpath(root), realpath(candidate)]);
  } catch {
    throw new LibraryError(404, 'Resource not found');
  }
  if (realCandidate !== realRoot && !realCandidate.startsWith(`${realRoot}${sep}`)) {
    throw new LibraryError(403, 'Static path is outside the application directory');
  }
  const contentType = MIME_TYPES[extname(realCandidate).toLowerCase()] ?? 'application/octet-stream';
  await serveFile(request, response, realCandidate, contentType, staticCacheControl(pathname), true);
}

export async function createLibraryServer(options: {
  dataDirectory: string;
  staticDirectory?: string;
}): Promise<{ server: Server; close: () => Promise<void> }> {
  const library = await LocalLibrary.create(options.dataDirectory);
  const token = randomBytes(32).toString('base64url');
  let server: Server;
  const inFlight = new Set<Promise<void>>();
  const track = (task: Promise<void>): void => {
    inFlight.add(task);
    void task.then(
      () => inFlight.delete(task),
      () => inFlight.delete(task),
    );
  };


  const handleApi = async (request: IncomingMessage, response: ServerResponse, url: URL): Promise<void> => {
    const method = request.method ?? 'GET';
    if (method !== 'GET' && method !== 'HEAD' && !tokenMatches(request.headers['x-library-token'], token)) {
      throw new LibraryError(403, 'A valid local library token is required');
    }

    if (url.pathname === '/api/library') {
      if (method !== 'GET') return sendMethodNotAllowed(response, ['GET']);
      await sendJson(request, response, 200, {
        mode: 'local',
        dataDirectory: library.dataDirectory,
        maxUploadBytes: MAX_UPLOAD_BYTES,
        token,
      });
      return;
    }
    if (url.pathname === '/api/storage') {
      if (method !== 'GET') return sendMethodNotAllowed(response, ['GET']);
      await sendJson(request, response, 200, await library.storageSummary());
      return;
    }
    if (url.pathname === '/api/storage/cleanup') {
      if (method !== 'POST') return sendMethodNotAllowed(response, ['POST']);
      await sendJson(request, response, 200, await library.cleanupStorage());
      return;
    }
    if (url.pathname === '/api/notes/export') {
      if (method !== 'GET') return sendMethodNotAllowed(response, ['GET']);
      const bookId = url.searchParams.get('bookId');
      const tag = url.searchParams.get('tag') ?? '';
      const md = library.exportNotesMarkdown(
        bookId && bookId.trim() !== '' ? bookId.trim() : undefined,
        tag.trim() !== '' ? tag.trim() : undefined,
      );
      const raw = Buffer.from(md, 'utf8');
      const encoding = raw.byteLength >= COMPRESS_MIN_BYTES ? negotiateEncoding(request) : 'identity';
      const body = encoding === 'identity' ? raw : await compressBuffer(raw, encoding);
      const headers: Record<string, string | number> = {
        'Content-Type': 'text/markdown; charset=utf-8',
        'Content-Length': body.byteLength,
        'Cache-Control': 'no-store',
        'Vary': 'Accept-Encoding',
        'X-Content-Type-Options': 'nosniff',
      };
      if (encoding !== 'identity') headers['Content-Encoding'] = encoding;
      response.writeHead(200, headers);
      response.end(body);
      return;
    }
    if (url.pathname === '/api/reading/stats') {
      if (method !== 'GET') return sendMethodNotAllowed(response, ['GET']);
      const days = positiveInteger(url.searchParams.get('days'), 84, 365);
      const today = url.searchParams.get('today') ?? undefined;
      await sendJson(request, response, 200, library.getReadingStats(days, today));
      return;
    }
    if (url.pathname === '/api/books') {
      if (method !== 'GET') return sendMethodNotAllowed(response, ['GET']);
      await sendJson(request, response, 200, library.listBooks(bookQuery(url)));
      return;
    }
    if (url.pathname === '/api/books/batch') {
      if (method !== 'POST') return sendMethodNotAllowed(response, ['POST']);
      await sendJson(request, response, 200, library.batchUpdateBooks(await readJson(request)));
      return;
    }
    if (url.pathname === '/api/search') {
      if (method !== 'GET') return sendMethodNotAllowed(response, ['GET']);
      const q = url.searchParams.get('q') ?? '';
      const collection = url.searchParams.get('collection') ?? '';
      const published = url.searchParams.get('published') === 'all' ? 'all' : 'true';
      const limit = positiveInteger(url.searchParams.get('limit'), 40, 80);
      await sendJson(request, response, 200, library.searchFullText(q, { published, collection, limit }));
      return;
    }
    if (url.pathname === '/api/annotations/review') {
      if (method !== 'GET') return sendMethodNotAllowed(response, ['GET']);
      const limit = positiveInteger(url.searchParams.get('limit'), 5, 20);
      const tag = url.searchParams.get('tag') ?? '';
      const today = url.searchParams.get('today') ?? undefined;
      const excludeParam = url.searchParams.get('exclude') ?? '';
      const excludeIds = excludeParam.split(',').map(s => s.trim()).filter(Boolean).slice(0, 100);
      await sendJson(request, response, 200, library.reviewAnnotations({ limit, tag, excludeIds, today }));
      return;
    }
    if (url.pathname === '/api/annotations') {
      if (method !== 'GET') return sendMethodNotAllowed(response, ['GET']);
      const q = url.searchParams.get('q') ?? '';
      const color = url.searchParams.get('color') ?? '';
      const collection = url.searchParams.get('collection') ?? '';
      const tag = url.searchParams.get('tag') ?? '';
      const published = url.searchParams.get('published') === 'all' ? 'all' : 'true';
      const limit = positiveInteger(url.searchParams.get('limit'), 60, 120);
      await sendJson(request, response, 200, library.searchAnnotations({ q, color, collection, tag, published, limit }));
      return;
    }
    if (url.pathname === '/api/imports') {
      if (method === 'GET') {
        const page = positiveInteger(url.searchParams.get('page'), 1);
        const pageSize = positiveInteger(url.searchParams.get('pageSize'), 50, 100);
        await sendJson(request, response, 200, library.listImports(page, pageSize));
        return;
      }
      if (method === 'POST') {
        await sendJson(request, response, 201, library.createImport(await readJson(request)));
        return;
      }
      return sendMethodNotAllowed(response, ['GET', 'POST']);
    }

    const bookMatch = /^\/api\/books\/([^/]+)$/u.exec(url.pathname);
    if (bookMatch !== null) {
      if (method === 'GET') await sendJson(request, response, 200, library.getBook(bookMatch[1]));
      else if (method === 'PATCH') await sendJson(request, response, 200, library.updateBook(bookMatch[1], await readJson(request)));
      else if (method === 'DELETE') {
        await library.deleteBook(bookMatch[1]);
        response.writeHead(204, { 'Cache-Control': 'no-store' });
        response.end();
      } else sendMethodNotAllowed(response, ['GET', 'PATCH', 'DELETE']);
      return;
    }
    const fileMatch = /^\/api\/books\/([^/]+)\/file$/u.exec(url.pathname);
    if (fileMatch !== null) {
      if (method !== 'GET' && method !== 'HEAD') return sendMethodNotAllowed(response, ['GET', 'HEAD']);
      const version = url.searchParams.get('version');
      const resource = library.fileResource(fileMatch[1], version === null ? undefined : version);
      const cacheControl = version ? 'private, max-age=31536000, immutable' : 'private, no-cache';
      if (resource.version.format === 'epub') {
        await serveFile(request, response, resource.path, 'application/epub+zip', cacheControl);
      } else {
        await servePdf(request, response, resource.path, resource.bytes);
      }
      return;
    }
    const epubMatch = /^\/api\/books\/([^/]+)\/epub$/u.exec(url.pathname);
    if (epubMatch !== null) {
      if (method !== 'GET' && method !== 'HEAD') return sendMethodNotAllowed(response, ['GET', 'HEAD']);
      const version = url.searchParams.get('version');
      await serveFile(
        request,
        response,
        library.epubContentResource(epubMatch[1], version === null ? undefined : version),
        'application/json; charset=utf-8',
        version ? 'private, max-age=31536000, immutable' : 'private, no-cache',
        Boolean(version),
      );
      return;
    }
    const epubMediaMatch = /^\/api\/books\/([^/]+)\/media\/([^/]+)$/u.exec(url.pathname);
    if (epubMediaMatch !== null) {
      if (method !== 'GET' && method !== 'HEAD') return sendMethodNotAllowed(response, ['GET', 'HEAD']);
      const version = url.searchParams.get('version');
      const mediaPath = library.epubMediaResource(
        epubMediaMatch[1],
        decodeURIComponent(epubMediaMatch[2]),
        version === null ? undefined : version,
      );
      const contentType = MIME_TYPES[extname(mediaPath).toLowerCase()] ?? 'application/octet-stream';
      await serveFile(request, response, mediaPath, contentType, version ? 'private, max-age=31536000, immutable' : 'private, max-age=86400');
      return;
    }
    const coverMatch = /^\/api\/books\/([^/]+)\/cover$/u.exec(url.pathname);
    if (coverMatch !== null) {
      if (method !== 'GET' && method !== 'HEAD') return sendMethodNotAllowed(response, ['GET', 'HEAD']);
      const version = url.searchParams.get('version');
      await serveFile(
        request,
        response,
        library.coverResource(coverMatch[1], version === null ? undefined : version),
        'image/webp',
        version ? 'private, max-age=31536000, immutable' : 'private, no-cache',
      );
      return;
    }
    const rightsMatch = /^\/api\/books\/([^/]+)\/rights$/u.exec(url.pathname);
    if (rightsMatch !== null) {
      if (method !== 'GET') return sendMethodNotAllowed(response, ['GET']);
      const body = Buffer.from(library.rightsText(rightsMatch[1]));
      response.writeHead(200, {
        'Content-Type': 'text/plain; charset=utf-8',
        'Content-Length': body.byteLength,
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      });
      response.end(body);
      return;
    }
    const readingMatch = /^\/api\/books\/([^/]+)\/reading$/u.exec(url.pathname);
    if (readingMatch !== null) {
      if (method === 'GET') await sendJson(request, response, 200, library.getReadingState(readingMatch[1]));
      else if (method === 'PUT') await sendJson(request, response, 200, library.saveReadingState(readingMatch[1], await readJson(request)));
      else sendMethodNotAllowed(response, ['GET', 'PUT']);
      return;
    }
    const readingTimeMatch = /^\/api\/books\/([^/]+)\/reading-time$/u.exec(url.pathname);
    if (readingTimeMatch !== null) {
      if (method !== 'POST') return sendMethodNotAllowed(response, ['POST']);
      await sendJson(request, response, 200, library.recordReadingTime(readingTimeMatch[1], await readJson(request)));
      return;
    }
    const bookmarksMatch = /^\/api\/books\/([^/]+)\/bookmarks$/u.exec(url.pathname);
    if (bookmarksMatch !== null) {
      if (method === 'GET') await sendJson(request, response, 200, library.listBookmarks(bookmarksMatch[1]));
      else if (method === 'POST') await sendJson(request, response, 201, library.createBookmark(bookmarksMatch[1], await readJson(request)));
      else sendMethodNotAllowed(response, ['GET', 'POST']);
      return;
    }
    const bookmarkItemMatch = /^\/api\/books\/([^/]+)\/bookmarks\/([^/]+)$/u.exec(url.pathname);
    if (bookmarkItemMatch !== null) {
      if (method === 'DELETE') {
        library.deleteBookmark(bookmarkItemMatch[1], bookmarkItemMatch[2]);
        response.writeHead(204, { 'Cache-Control': 'no-store' });
        response.end();
      } else sendMethodNotAllowed(response, ['DELETE']);
      return;
    }
    const annotationsMatch = /^\/api\/books\/([^/]+)\/annotations$/u.exec(url.pathname);
    if (annotationsMatch !== null) {
      if (method === 'GET') await sendJson(request, response, 200, library.listAnnotations(annotationsMatch[1]));
      else if (method === 'POST') await sendJson(request, response, 201, library.createAnnotation(annotationsMatch[1], await readJson(request)));
      else sendMethodNotAllowed(response, ['GET', 'POST']);
      return;
    }
    const annotationItemMatch = /^\/api\/books\/([^/]+)\/annotations\/([^/]+)$/u.exec(url.pathname);
    if (annotationItemMatch !== null) {
      if (method === 'PATCH') await sendJson(request, response, 200, library.updateAnnotation(annotationItemMatch[1], annotationItemMatch[2], await readJson(request)));
      else if (method === 'DELETE') {
        library.deleteAnnotation(annotationItemMatch[1], annotationItemMatch[2]);
        response.writeHead(204, { 'Cache-Control': 'no-store' });
        response.end();
      } else sendMethodNotAllowed(response, ['PATCH', 'DELETE']);
      return;
    }
    const annotationReviewMatch = /^\/api\/books\/([^/]+)\/annotations\/([^/]+)\/review$/u.exec(url.pathname);
    if (annotationReviewMatch !== null) {
      if (method !== 'POST') return sendMethodNotAllowed(response, ['POST']);
      await sendJson(request, response, 200, library.markAnnotationReviewed(annotationReviewMatch[1], annotationReviewMatch[2]));
      return;
    }
    const searchMatch = /^\/api\/books\/([^/]+)\/search$/u.exec(url.pathname);
    if (searchMatch !== null) {
      if (method !== 'GET') return sendMethodNotAllowed(response, ['GET']);
      const q = url.searchParams.get('q') ?? '';
      await sendJson(request, response, 200, await library.searchBookText(searchMatch[1], q));
      return;
    }

    const importMatch = /^\/api\/imports\/([^/]+)$/u.exec(url.pathname);
    if (importMatch !== null) {
      if (method !== 'GET') return sendMethodNotAllowed(response, ['GET']);
      await sendJson(request, response, 200, library.getImport(importMatch[1]));
      return;
    }
    const uploadMatch = /^\/api\/imports\/([^/]+)\/file$/u.exec(url.pathname);
    if (uploadMatch !== null) {
      if (method !== 'PUT') return sendMethodNotAllowed(response, ['PUT']);
      await sendJson(request, response, 200, await library.upload(uploadMatch[1], request));
      return;
    }
    const retryMatch = /^\/api\/imports\/([^/]+)\/retry$/u.exec(url.pathname);
    if (retryMatch !== null) {
      if (method !== 'POST') return sendMethodNotAllowed(response, ['POST']);
      await sendJson(request, response, 200, await library.retry(retryMatch[1]));
      return;
    }
    sendError(response, 404, 'API route not found');
  };

  server = createNodeServer((request, response) => {
    if (!isLocalRequest(request, server)) {
      sendError(response, 403, 'Only same-origin localhost requests are allowed');
      return;
    }
    let url: URL;
    try {
      url = new URL(request.url ?? '/', 'http://localhost');
    } catch {
      sendError(response, 400, 'Invalid request URL');
      return;
    }
    if (url.pathname === '/api' || url.pathname.startsWith('/api/')) {
      track(handleApi(request, response, url).catch(error => {
        if (error instanceof LibraryError) sendError(response, error.status, error.message);
        else sendError(response, 500, 'Internal library error');
      }));
      return;
    }
    if (options.staticDirectory !== undefined) {
      track(serveStatic(request, response, url, options.staticDirectory).catch(error => {
        if (error instanceof LibraryError) sendError(response, error.status, error.message);
        else sendError(response, 500, 'Static resource could not be served');
      }));
    }
  });

  let closePromise: Promise<void> | undefined;
  const close = (): Promise<void> => {
    closePromise ??= (async () => {
      if (server.listening) {
        await new Promise<void>(resolveClose => {
          server.close(() => resolveClose());
          server.closeAllConnections();
        });
      }
      await Promise.allSettled([...inFlight]);
      await library.close();
    })();
    return closePromise;
  };
  return { server, close };
}
