import { createHash } from 'node:crypto';
import {
  constants as fsConstants,
  chmod,
  copyFile,
  lstat,
  mkdir,
  open,
  readdir,
  readFile,
  rename,
  rm,
  stat,
  unlink,
  writeFile,
} from 'node:fs/promises';
import { basename, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type {
  Annotation,
  AnnotationColor,
  AnnotationReviewResult,
  AnnotationSearchResult,
  BatchBookResult,
  BatchBookUpdate,
  Bookmark,
  BookPage,
  BookQuery,
  BookSearchMatch,
  BookSearchResult,
  BookUpdate,
  FullTextSearchResult,
  HighlightRect,
  ImportJob,
  ImportPage,
  ImportRequest,
  LibraryBook,
  LibraryMetadata,
  ReadingLayout,
  ReadingState,
  ReadingStateUpdate,
  ReadingStatsSummary,
  ReadingTimeAck,
  StorageCleanupResult,
  StorageSummary,
} from '../library-contract.ts';
import { startPdfWorker, type PdfWorkerHandle } from './pdf-worker.ts';
import { processEpub, type EpubMediaAsset } from './epub-worker.ts';
import { LibraryStore, normalizeTags, type ProcessedDocument, type StoredVersion } from './store.ts';

function localTodayIso(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export const MAX_UPLOAD_BYTES = 250 * 1024 * 1024;
const WORKER_TIMEOUT_MS = 2 * 60 * 1_000;
const UUID_FILE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.(?:pdf|epub|part)$/i;

function formatFromFilename(filename: string): 'pdf' | 'epub' {
  return filename.toLowerCase().endsWith('.epub') ? 'epub' : 'pdf';
}

const METADATA_LIMITS: Record<keyof LibraryMetadata, number> = {
  title: 500,
  author: 500,
  description: 10_000,
  language: 100,
  category: 200,
  collection: 200,
  sourceUrl: 2_048,
  license: 5_000,
};
const UPDATE_KEYS = new Set<string>([...Object.keys(METADATA_LIMITS), 'published']);

export class LibraryError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = 'LibraryError';
    this.status = status;
  }
}

export type LibraryFileResource = {
  path: string;
  bytes: number;
  version: StoredVersion;
};

function isMissing(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT';
}

async function exists(path: string): Promise<boolean> {
  try {
    const value = await lstat(path);
    return value.isFile();
  } catch (error) {
    if (isMissing(error)) return false;
    throw error;
  }
}

async function syncFile(path: string): Promise<void> {
  const handle = await open(path, 'r');
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}

async function writeAll(file: Awaited<ReturnType<typeof open>>, chunk: Buffer): Promise<void> {
  let offset = 0;
  while (offset < chunk.byteLength) {
    const { bytesWritten } = await file.write(chunk, offset, chunk.byteLength - offset, null);
    if (bytesWritten === 0) throw new Error('Upload write made no progress');
    offset += bytesWritten;
  }
}

async function syncDirectory(path: string): Promise<void> {
  try {
    const handle = await open(path, 'r');
    try {
      await handle.sync();
    } finally {
      await handle.close();
    }
  } catch {
    // Some filesystems do not support directory fsync; file fsync and rename still apply.
  }
}

async function atomicWrite(path: string, data: Uint8Array | string, jobId: string): Promise<void> {
  const temporary = `${path}.${jobId}.tmp`;
  try {
    await writeFile(temporary, data, { flag: 'wx', mode: 0o600 });
    await syncFile(temporary);
    await rename(temporary, path);
    await syncDirectory(resolve(path, '..'));
  } catch (error) {
    await unlink(temporary).catch(() => undefined);
    throw error;
  }
}

function cleanInitialMetadata(value: string, maximum: number): string {
  return value.replaceAll('\0', '').trim().slice(0, maximum);
}

function validateMetadataUpdate(update: unknown, current: LibraryBook): { metadata: LibraryMetadata; published: boolean } {
  if (typeof update !== 'object' || update === null || Array.isArray(update)) {
    throw new LibraryError(400, 'Book update must be a JSON object');
  }
  const record = update as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    if (!UPDATE_KEYS.has(key)) throw new LibraryError(400, `Unknown book field: ${key}`);
  }
  const metadata: LibraryMetadata = {
    title: current.title,
    author: current.author,
    description: current.description,
    language: current.language,
    category: current.category,
    collection: current.collection,
    sourceUrl: current.sourceUrl,
    license: current.license,
  };
  for (const key of Object.keys(METADATA_LIMITS) as Array<keyof LibraryMetadata>) {
    if (!(key in record)) continue;
    const value = record[key];
    if (typeof value !== 'string') throw new LibraryError(400, `${key} must be a string`);
    if (value.length > METADATA_LIMITS[key]) {
      throw new LibraryError(400, `${key} exceeds the ${METADATA_LIMITS[key]}-character limit`);
    }
    if (value.includes('\0')) throw new LibraryError(400, `${key} contains an invalid character`);
    metadata[key] = value.trim();
  }
  if (metadata.title === '') throw new LibraryError(400, 'title cannot be empty');
  if (metadata.sourceUrl !== '') {
    let source: URL;
    try {
      source = new URL(metadata.sourceUrl);
    } catch {
      throw new LibraryError(400, 'sourceUrl must be an HTTP(S) URL');
    }
    if (!['http:', 'https:'].includes(source.protocol) || source.username !== '' || source.password !== '') {
      throw new LibraryError(400, 'sourceUrl must be an HTTP(S) URL without credentials');
    }
    if (source.href.length > METADATA_LIMITS.sourceUrl) {
      throw new LibraryError(400, `sourceUrl exceeds the ${METADATA_LIMITS.sourceUrl}-character limit`);
    }
    metadata.sourceUrl = source.href;
  }
  let published = current.published;
  if ('published' in record) {
    if (typeof record.published !== 'boolean') throw new LibraryError(400, 'published must be a boolean');
    published = record.published;
  }
  return { metadata, published };
}

function validateImportRequest(value: unknown): ImportRequest {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new LibraryError(400, 'Import request must be a JSON object');
  }
  const record = value as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    if (!['filename', 'bytes', 'bookId'].includes(key)) throw new LibraryError(400, `Unknown import field: ${key}`);
  }
  if (typeof record.filename !== 'string') throw new LibraryError(400, 'filename must be a string');
  const filename = record.filename.normalize('NFC');
  const lower = filename.toLowerCase();
  const isPdf = lower.endsWith('.pdf');
  const isEpub = lower.endsWith('.epub');
  const extLen = isEpub ? 5 : 4;
  if (
    filename.length < extLen + 1 || filename.length > 255 ||
    (!isPdf && !isEpub) ||
    filename.includes('/') || filename.includes('\\') ||
    /[\u0000-\u001f\u007f]/u.test(filename) ||
    filename.slice(0, -extLen).trim() === ''
  ) {
    throw new LibraryError(400, 'filename must be a plain PDF or EPUB filename');
  }
  if (!Number.isSafeInteger(record.bytes) || (record.bytes as number) < 1) {
    throw new LibraryError(400, 'bytes must be a positive integer');
  }
  if ((record.bytes as number) > MAX_UPLOAD_BYTES) {
    throw new LibraryError(413, `PDF exceeds the ${MAX_UPLOAD_BYTES}-byte upload limit`);
  }
  if (record.bookId !== undefined && (typeof record.bookId !== 'string' || record.bookId === '')) {
    throw new LibraryError(400, 'bookId must be a non-empty string');
  }
  return {
    filename,
    bytes: record.bytes as number,
    ...(record.bookId === undefined ? {} : { bookId: record.bookId as string }),
  };
}

function safeWorkerError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  if (
    message.startsWith('PDF ') ||
    message.startsWith('EPUB ') ||
    message.startsWith('Import processing timed out') ||
    message.startsWith('PDF worker ')
  ) return message.slice(0, 500);
  return 'Import processing failed while storing the derived document';
}

export class LocalLibrary {
  readonly dataDirectory: string;
  readonly #incomingDirectory: string;
  readonly #objectsDirectory: string;
  readonly #derivedDirectory: string;
  readonly #store: LibraryStore;
  readonly #instanceLock: DatabaseSync;
  readonly #receiving = new Set<string>();
  readonly #queue: string[] = [];
  readonly #queued = new Set<string>();
  #pumpPromise: Promise<void> | undefined;
  #activeWorker: PdfWorkerHandle | undefined;
  #closePromise: Promise<void> | undefined;
  #closed = false;

  private constructor(dataDirectory: string, store: LibraryStore, instanceLock: DatabaseSync) {
    this.dataDirectory = dataDirectory;
    this.#incomingDirectory = join(dataDirectory, 'incoming');
    this.#objectsDirectory = join(dataDirectory, 'objects');
    this.#derivedDirectory = join(dataDirectory, 'derived');
    this.#store = store;
    this.#instanceLock = instanceLock;
  }

  static async create(configuredDirectory: string): Promise<LocalLibrary> {
    const dataDirectory = resolve(configuredDirectory);
    await mkdir(dataDirectory, { recursive: true, mode: 0o700 });
    // A separate SQLite transaction uses OS locks, released even if the process crashes.
    // It never blocks transactions in the book database and needs no stale PID-file logic.
    const instanceLock = new DatabaseSync(join(dataDirectory, 'instance.lock.sqlite'), { timeout: 0 });
    try {
      instanceLock.exec('BEGIN EXCLUSIVE');
    } catch (error) {
      instanceLock.close();
      if (error instanceof Error && 'errcode' in error && error.errcode === 5) {
        throw new LibraryError(409, 'This data directory is already open in another library instance');
      }
      throw error;
    }
    let store: LibraryStore | undefined;
    let library: LocalLibrary | undefined;
    try {
      await Promise.all([
        mkdir(join(dataDirectory, 'incoming'), { recursive: true, mode: 0o700 }),
        mkdir(join(dataDirectory, 'objects'), { recursive: true, mode: 0o700 }),
        mkdir(join(dataDirectory, 'derived'), { recursive: true, mode: 0o700 }),
      ]);
      const databasePath = join(dataDirectory, 'library.sqlite');
      store = new LibraryStore(databasePath);
      await chmod(databasePath, 0o600);
      library = new LocalLibrary(dataDirectory, store, instanceLock);
      await library.#recover();
      await library.#backfillSearchIndex();
      return library;
    } catch (error) {
      if (library) await library.close();
      else { store?.close(); instanceLock.close(); }
      throw error;
    }
  }

  listBooks(query: Required<BookQuery>): BookPage {
    return this.#store.listBooks(query);
  }

  getBook(id: string): LibraryBook {
    const book = this.#store.getBook(id);
    if (book === undefined) throw new LibraryError(404, 'Book not found');
    return book;
  }

  updateBook(id: string, update: BookUpdate | unknown): LibraryBook {
    const current = this.getBook(id);
    const { metadata, published } = validateMetadataUpdate(update, current);
    const updated = this.#store.updateBook(id, metadata, published);
    if (updated === undefined) throw new LibraryError(404, 'Book not found');
    return updated;
  }

  async deleteBook(id: string): Promise<void> {
    const { deleted, orphanSha256 } = this.#store.deleteBook(id);
    if (!deleted) throw new LibraryError(404, 'Book not found');
    for (const hash of orphanSha256) {
      await Promise.all([
        rm(join(this.#objectsDirectory, hash), { recursive: true, force: true }).catch(() => undefined),
        rm(join(this.#derivedDirectory, hash), { recursive: true, force: true }).catch(() => undefined),
      ]);
    }
  }

  batchUpdateBooks(body: BatchBookUpdate | unknown): BatchBookResult {
    if (typeof body !== 'object' || body === null || Array.isArray(body)) {
      throw new LibraryError(400, 'Batch update body must be a JSON object');
    }
    const candidate = body as Record<string, unknown>;
    if (!Array.isArray(candidate.ids) || candidate.ids.length === 0 || candidate.ids.length > 200) {
      throw new LibraryError(400, 'ids must be a non-empty array of up to 200 book IDs');
    }
    const ids = [...new Set(candidate.ids.filter((item): item is string => typeof item === 'string' && item.length > 0))];
    if (ids.length === 0) throw new LibraryError(400, 'ids must contain valid book IDs');
    const patch: { collection?: string; published?: boolean } = {};
    if (candidate.collection !== undefined) {
      if (typeof candidate.collection !== 'string') throw new LibraryError(400, 'collection must be a string');
      if (candidate.collection.includes('\0')) throw new LibraryError(400, 'collection contains an invalid character');
      const trimmed = candidate.collection.trim();
      if (trimmed.length > METADATA_LIMITS.collection) throw new LibraryError(400, 'collection exceeds the length limit');
      patch.collection = trimmed;
    }
    if (candidate.published !== undefined) {
      if (typeof candidate.published !== 'boolean') throw new LibraryError(400, 'published must be a boolean');
      patch.published = candidate.published;
    }
    if (patch.collection === undefined && patch.published === undefined) {
      throw new LibraryError(400, 'At least one of collection or published must be provided');
    }
    return { updated: this.#store.batchUpdateBooks(ids, patch) };
  }

  getReadingState(bookId: string): ReadingState {
    const book = this.getBook(bookId);
    return this.#store.getReadingState(book.id) ?? {
      bookId: book.id,
      page: 1,
      layout: 'auto',
      zoom: 1,
      updatedAt: book.updatedAt,
    };
  }

  saveReadingState(bookId: string, body: unknown): ReadingState {
    const book = this.getBook(bookId);
    if (typeof body !== 'object' || body === null || Array.isArray(body)) {
      throw new LibraryError(400, 'Reading state must be a JSON object');
    }
    const candidate = body as Record<string, unknown>;
    const rawPage = candidate.page;
    if (typeof rawPage !== 'number' || !Number.isSafeInteger(rawPage) || rawPage < 1 || rawPage > book.pageCount) {
      throw new LibraryError(400, `Page must be an integer between 1 and ${book.pageCount}`);
    }
    const rawLayout = candidate.layout;
    if (rawLayout !== 'auto' && rawLayout !== 'single' && rawLayout !== 'spread') {
      throw new LibraryError(400, 'Layout must be auto, single, or spread');
    }
    const rawZoom = candidate.zoom;
    if (typeof rawZoom !== 'number' || !Number.isFinite(rawZoom) || rawZoom < 0.5 || rawZoom > 4) {
      throw new LibraryError(400, 'Zoom must be a number between 0.5 and 4');
    }
    const update: ReadingStateUpdate = { page: rawPage, layout: rawLayout as ReadingLayout, zoom: rawZoom };
    return this.#store.saveReadingState(book.id, update);
  }

  listBookmarks(bookId: string): Bookmark[] {
    this.getBook(bookId);
    return this.#store.listBookmarks(bookId);
  }

  createBookmark(bookId: string, body: unknown): Bookmark {
    const book = this.getBook(bookId);
    if (typeof body !== 'object' || body === null || Array.isArray(body)) {
      throw new LibraryError(400, 'Bookmark request must be a JSON object');
    }
    const candidate = body as Record<string, unknown>;
    const rawPage = candidate.page;
    if (typeof rawPage !== 'number' || !Number.isSafeInteger(rawPage) || rawPage < 1 || rawPage > book.pageCount) {
      throw new LibraryError(400, `Bookmark page must be an integer between 1 and ${book.pageCount}`);
    }
    const rawLabel = candidate.label === undefined ? `第 ${rawPage} 页` : candidate.label;
    if (typeof rawLabel !== 'string') throw new LibraryError(400, 'Bookmark label must be a string');
    const label = rawLabel.replaceAll('\0', '').trim().slice(0, 200) || `第 ${rawPage} 页`;
    return this.#store.createBookmark(book.id, rawPage, label);
  }

  deleteBookmark(bookId: string, bookmarkId: string): void {
    this.getBook(bookId);
    if (!this.#store.deleteBookmark(bookId, bookmarkId)) {
      throw new LibraryError(404, 'Bookmark not found');
    }
  }

  listAnnotations(bookId: string): Annotation[] {
    this.getBook(bookId);
    return this.#store.listAnnotations(bookId);
  }

  createAnnotation(bookId: string, body: unknown): Annotation {
    const book = this.getBook(bookId);
    if (typeof body !== 'object' || body === null || Array.isArray(body)) {
      throw new LibraryError(400, 'Annotation body must be a JSON object');
    }
    const candidate = body as Record<string, unknown>;
    const rawPage = candidate.page;
    if (typeof rawPage !== 'number' || !Number.isSafeInteger(rawPage) || rawPage < 1 || rawPage > book.pageCount) {
      throw new LibraryError(400, `Annotation page must be an integer between 1 and ${book.pageCount}`);
    }
    if (!Array.isArray(candidate.rects) || candidate.rects.length === 0 || candidate.rects.length > 200) {
      throw new LibraryError(400, 'Annotation rects must be a non-empty array');
    }
    const rects: HighlightRect[] = candidate.rects.map(item => {
      if (typeof item !== 'object' || item === null) throw new LibraryError(400, 'Invalid highlight rect');
      const r = item as Record<string, unknown>;
      const x = Number(r.x), y = Number(r.y), w = Number(r.w), h = Number(r.h);
      if (![x, y, w, h].every(v => Number.isFinite(v) && v >= 0 && v <= 1) || w <= 0 || h <= 0) {
        throw new LibraryError(400, 'Highlight rect coordinates must be normalized in [0, 1]');
      }
      return { x, y, w, h };
    });
    if (typeof candidate.quote !== 'string') throw new LibraryError(400, 'Annotation quote must be a string');
    const quote = candidate.quote.replaceAll('\0', '').trim().slice(0, 2000);
    if (!quote) throw new LibraryError(400, 'Annotation quote cannot be empty');
    const rawNote = candidate.note === undefined ? '' : candidate.note;
    if (typeof rawNote !== 'string') throw new LibraryError(400, 'Annotation note must be a string');
    const note = rawNote.replaceAll('\0', '').trim().slice(0, 5000);
    const rawColor = candidate.color === undefined ? 'gold' : candidate.color;
    if (rawColor !== 'gold' && rawColor !== 'cyan' && rawColor !== 'rose' && rawColor !== 'mint') {
      throw new LibraryError(400, 'Annotation color must be gold, cyan, rose, or mint');
    }
    const tags = candidate.tags === undefined ? [] : normalizeTags(candidate.tags);
    return this.#store.createAnnotation(book.id, { page: rawPage, rects, quote, note, color: rawColor as AnnotationColor, tags });
  }

  updateAnnotation(bookId: string, annotationId: string, body: unknown): Annotation {
    this.getBook(bookId);
    if (typeof body !== 'object' || body === null || Array.isArray(body)) {
      throw new LibraryError(400, 'Annotation update body must be a JSON object');
    }
    const candidate = body as Record<string, unknown>;
    const patch: { note?: string; color?: AnnotationColor; tags?: string[] } = {};
    if (candidate.note !== undefined) {
      if (typeof candidate.note !== 'string') throw new LibraryError(400, 'Annotation note must be a string');
      patch.note = candidate.note.replaceAll('\0', '').trim().slice(0, 5000);
    }
    if (candidate.color !== undefined) {
      if (candidate.color !== 'gold' && candidate.color !== 'cyan' && candidate.color !== 'rose' && candidate.color !== 'mint') {
        throw new LibraryError(400, 'Annotation color must be gold, cyan, rose, or mint');
      }
      patch.color = candidate.color;
    }
    if (candidate.tags !== undefined) {
      if (!Array.isArray(candidate.tags)) throw new LibraryError(400, 'Annotation tags must be an array');
      patch.tags = normalizeTags(candidate.tags);
    }
    const updated = this.#store.updateAnnotation(bookId, annotationId, patch);
    if (updated === undefined) throw new LibraryError(404, 'Annotation not found');
    return updated;
  }

  markAnnotationReviewed(bookId: string, annotationId: string): Annotation {
    this.getBook(bookId);
    const updated = this.#store.markAnnotationReviewed(bookId, annotationId);
    if (updated === undefined) throw new LibraryError(404, 'Annotation not found');
    return updated;
  }

  recordReadingTime(bookId: string, body: unknown): ReadingTimeAck {
    this.getBook(bookId);
    if (typeof body !== 'object' || body === null || Array.isArray(body)) {
      throw new LibraryError(400, 'Reading time body must be a JSON object');
    }
    const candidate = body as Record<string, unknown>;
    const rawDay = typeof candidate.day === 'string' ? candidate.day.trim() : '';
    if (!/^\d{4}-\d{2}-\d{2}$/u.test(rawDay)) {
      throw new LibraryError(400, 'Reading day must be YYYY-MM-DD');
    }
    const rawSeconds = typeof candidate.seconds === 'number' ? Math.round(candidate.seconds) : NaN;
    if (!Number.isFinite(rawSeconds) || rawSeconds < 1) {
      throw new LibraryError(400, 'Reading seconds must be a positive integer');
    }
    const seconds = Math.min(600, rawSeconds);
    const rawPages = candidate.pagesTurned === undefined ? 0 : Number(candidate.pagesTurned);
    const pagesTurned = Number.isFinite(rawPages) && rawPages > 0 ? Math.min(500, Math.round(rawPages)) : 0;
    const totalBookSeconds = this.#store.recordReadingTime(bookId, rawDay, seconds, pagesTurned);
    return { ok: true, day: rawDay, totalBookSeconds };
  }

  getReadingStats(days = 84, today?: string): ReadingStatsSummary {
    const clampedDays = Math.min(365, Math.max(7, Math.round(days)));
    const resolvedToday = today && /^\d{4}-\d{2}-\d{2}$/u.test(today)
      ? today
      : localTodayIso();
    return this.#store.readingStats(clampedDays, resolvedToday);
  }

  reviewAnnotations(options?: {
    limit?: number;
    tag?: string;
    excludeIds?: string[];
    today?: string;
  }): AnnotationReviewResult {
    const limit = Math.min(20, Math.max(1, Math.round(options?.limit ?? 5)));
    const resolvedToday = options?.today && /^\d{4}-\d{2}-\d{2}$/u.test(options.today)
      ? options.today
      : localTodayIso();
    return this.#store.reviewAnnotations({
      limit,
      tag: (options?.tag ?? '').trim(),
      excludeIds: options?.excludeIds ?? [],
      today: resolvedToday,
    });
  }

  deleteAnnotation(bookId: string, annotationId: string): void {
    this.getBook(bookId);
    if (!this.#store.deleteAnnotation(bookId, annotationId)) {
      throw new LibraryError(404, 'Annotation not found');
    }
  }

  async searchBookText(bookId: string, query: string): Promise<BookSearchResult> {
    const book = this.getBook(bookId);
    const trimmed = query.trim().slice(0, 200);
    if (!book.textAvailable || trimmed === '') {
      return { bookId: book.id, query: trimmed, matches: [], textAvailable: book.textAvailable };
    }
    const version = this.#store.getVersion(book.id, book.versionId);
    if (version === undefined) throw new LibraryError(404, 'Book version not found');
    const textPath = join(this.#derivedDirectory, version.sha256, 'text.json');
    let parsed: { pages?: Array<{ page?: unknown; text?: unknown }> };
    try {
      parsed = JSON.parse(await readFile(textPath, 'utf8')) as { pages?: Array<{ page?: unknown; text?: unknown }> };
    } catch (error) {
      if (isMissing(error)) return { bookId: book.id, query: trimmed, matches: [], textAvailable: false };
      throw error;
    }
    const needle = trimmed.toLocaleLowerCase();
    const matches: BookSearchMatch[] = [];
    for (const entry of parsed.pages ?? []) {
      if (typeof entry.page !== 'number' || typeof entry.text !== 'string') continue;
      const collapsed = entry.text.replace(/\s+/gu, ' ').trim();
      const index = collapsed.toLocaleLowerCase().indexOf(needle);
      if (index === -1) continue;
      const start = Math.max(0, index - 24);
      const end = Math.min(collapsed.length, index + trimmed.length + 44);
      const snippet = `${start > 0 ? '…' : ''}${collapsed.slice(start, end)}${end < collapsed.length ? '…' : ''}`;
      matches.push({ page: entry.page, snippet });
      if (matches.length >= 60) break;
    }
    return { bookId: book.id, query: trimmed, matches, textAvailable: true };
  }

  searchFullText(query: string, options?: { published?: 'true' | 'all'; collection?: string; limit?: number }): FullTextSearchResult {
    const trimmed = query.trim().slice(0, 200);
    if (!trimmed) return { query: '', hits: [] };
    const hits = this.#store.searchLibraryFullText(trimmed, {
      publishedOnly: (options?.published ?? 'true') !== 'all',
      collection: (options?.collection ?? '').slice(0, 200),
      limit: Math.min(80, Math.max(1, options?.limit ?? 40)),
    });
    return { query: trimmed, hits };
  }

  searchAnnotations(options?: {
    q?: string;
    color?: string;
    collection?: string;
    tag?: string;
    published?: 'true' | 'all';
    limit?: number;
  }): AnnotationSearchResult {
    const publishedOnly = (options?.published ?? 'true') !== 'all';
    return {
      items: this.#store.listAllAnnotations({
        q: (options?.q ?? '').trim().slice(0, 200),
        color: (options?.color ?? '').trim(),
        collection: (options?.collection ?? '').trim().slice(0, 200),
        tag: (options?.tag ?? '').trim(),
        publishedOnly,
        limit: Math.min(120, Math.max(1, options?.limit ?? 60)),
      }),
      availableTags: this.#store.listAnnotationTags(publishedOnly),
    };
  }

  async #indexBookPages(bookId: string, sha256: string): Promise<void> {
    const textPath = join(this.#derivedDirectory, sha256, 'text.json');
    try {
      const parsed = JSON.parse(await readFile(textPath, 'utf8')) as { pages?: Array<{ page?: unknown; text?: unknown }> };
      const validPages = (parsed.pages ?? []).filter(
        (entry): entry is { page: number; text: string } => typeof entry.page === 'number' && typeof entry.text === 'string',
      );
      this.#store.replaceBookSearchIndex(bookId, validPages);
    } catch (error) {
      if (!isMissing(error)) throw error;
    }
  }

  async #backfillSearchIndex(): Promise<void> {
    const missing = this.#store.listBooksMissingSearchIndex();
    for (const entry of missing) {
      await this.#indexBookPages(entry.id, entry.sha256).catch(() => undefined);
    }
  }

  listImports(page: number, pageSize: number): ImportPage {
    return this.#store.listImports(page, pageSize);
  }

  getImport(id: string): ImportJob {
    const job = this.#store.getImport(id);
    if (job === undefined) throw new LibraryError(404, 'Import not found');
    return job;
  }

  createImport(request: ImportRequest | unknown): ImportJob {
    if (this.#closed) throw new LibraryError(503, 'Library is closing');
    const validated = validateImportRequest(request);
    if (validated.bookId !== undefined && this.#store.getBook(validated.bookId) === undefined) {
      throw new LibraryError(404, 'Replacement book not found');
    }
    return this.#store.createImport(validated.filename, validated.bytes, validated.bookId);
  }

  async upload(id: string, body: AsyncIterable<Uint8Array | string>): Promise<ImportJob> {
    if (this.#closed) throw new LibraryError(503, 'Library is closing');
    const job = this.getImport(id);
    if (job.status !== 'uploading') throw new LibraryError(409, 'Import is not waiting for an upload');
    if (this.#receiving.has(id)) throw new LibraryError(409, 'Import is already receiving an upload');
    this.#receiving.add(id);
    try { return await this.#receiveUpload(job, body); }
    finally { this.#receiving.delete(id); }
  }

  async #receiveUpload(job: ImportJob, body: AsyncIterable<Uint8Array | string>): Promise<ImportJob> {
    const id = job.id;
    const incomingPath = this.#incomingPath(id);
    const temporaryPath = this.#partPath(id);
    let file;
    let bytes = 0;
    const prefix = Buffer.alloc(1024);
    let prefixLength = 0;
    const hash = createHash('sha256');
    try {
      file = await open(temporaryPath, 'wx', 0o600);
      for await (const rawChunk of body) {
        const chunk = typeof rawChunk === 'string'
          ? Buffer.from(rawChunk)
          : Buffer.isBuffer(rawChunk)
            ? rawChunk
            : Buffer.from(rawChunk.buffer, rawChunk.byteOffset, rawChunk.byteLength);
        if (bytes + chunk.byteLength > MAX_UPLOAD_BYTES) {
          throw new LibraryError(413, `PDF exceeds the ${MAX_UPLOAD_BYTES}-byte upload limit`);
        }
        if (bytes + chunk.byteLength > job.bytes) {
          throw new LibraryError(400, 'Uploaded bytes exceed the declared length');
        }
        if (prefixLength < prefix.length) {
          const copied = Math.min(prefix.length - prefixLength, chunk.byteLength);
          chunk.copy(prefix, prefixLength, 0, copied);
          prefixLength += copied;
        }
        await writeAll(file, chunk);
        hash.update(chunk);
        bytes += chunk.byteLength;
      }
      if (bytes !== job.bytes) throw new LibraryError(400, 'Uploaded bytes do not match the declared length');
      const format = formatFromFilename(job.filename);
      if (format === 'epub') {
        if (prefixLength < 4 || prefix[0] !== 0x50 || prefix[1] !== 0x4b) {
          throw new LibraryError(400, 'Uploaded file does not have a valid EPUB/ZIP header');
        }
      } else if (prefixLength < 5 || !prefix.subarray(0, prefixLength).includes(Buffer.from('%PDF-'))) {
        throw new LibraryError(400, 'Uploaded file does not have a PDF header');
      }
      await file.sync();
      await file.close();
      file = undefined;
      await rename(temporaryPath, incomingPath);
      await syncDirectory(this.#incomingDirectory);
    } catch (error) {
      await file?.close().catch(() => undefined);
      await unlink(temporaryPath).catch(() => undefined);
      await unlink(incomingPath).catch(() => undefined);
      const message = error instanceof LibraryError ? error.message : 'Upload could not be stored';
      this.#store.failUpload(id, message);
      if (error instanceof LibraryError) throw error;
      throw new LibraryError(500, message);
    }

    const sha256 = hash.digest('hex');
    const queued = this.#store.completeUpload(id, sha256, bytes);
    if (queued === undefined) {
      await unlink(incomingPath).catch(() => undefined);
      throw new LibraryError(409, 'Import state changed during upload');
    }
    const existingBookId = this.#store.findBookBySha256(sha256);
    if (existingBookId !== undefined) {
      const duplicate = this.#store.markDuplicate(id, existingBookId)!;
      await unlink(incomingPath).catch(() => undefined);
      return duplicate;
    }
    this.#enqueue(id);
    return queued;
  }

  async retry(id: string): Promise<ImportJob> {
    if (this.#closed) throw new LibraryError(503, 'Library is closing');
    const job = this.getImport(id);
    if (job.status !== 'failed' || !job.canRetry) {
      throw new LibraryError(409, 'Import cannot be retried in its current state');
    }
    if (!await exists(this.#incomingPath(id))) {
      this.#store.recoverFailed(id, 'The retained upload is missing', false);
      throw new LibraryError(409, 'The retained upload is missing');
    }
    const queued = this.#store.retryImport(id);
    if (queued === undefined) throw new LibraryError(409, 'Import cannot be retried in its current state');
    this.#enqueue(id);
    return queued;
  }

  fileResource(bookId: string, versionId?: string): LibraryFileResource {
    const version = this.#store.getVersion(bookId, versionId);
    if (version === undefined) throw new LibraryError(404, 'Book version not found');
    const filename = version.format === 'epub' ? 'original.epub' : 'original.pdf';
    return {
      path: join(this.#objectsDirectory, version.sha256, filename),
      bytes: version.bytes,
      version,
    };
  }

  epubContentResource(bookId: string, versionId?: string): string {
    const version = this.#store.getVersion(bookId, versionId);
    if (version === undefined) throw new LibraryError(404, 'Book version not found');
    if (version.format !== 'epub') throw new LibraryError(400, 'Book is not an EPUB document');
    return join(this.#derivedDirectory, version.sha256, 'epub.json');
  }

  epubMediaResource(bookId: string, assetName: string, versionId?: string): string {
    if (!/^img-\d{4}\.(?:png|jpg|gif|webp)$/u.test(assetName)) {
      throw new LibraryError(400, 'Invalid EPUB media asset name');
    }
    const version = this.#store.getVersion(bookId, versionId);
    if (version === undefined) throw new LibraryError(404, 'Book version not found');
    if (version.format !== 'epub') throw new LibraryError(400, 'Book is not an EPUB document');
    return join(this.#derivedDirectory, version.sha256, 'media', assetName);
  }

  coverResource(bookId: string, versionId?: string): string {
    const version = this.#store.getVersion(bookId, versionId);
    if (version === undefined) throw new LibraryError(404, 'Book version not found');
    return join(this.#derivedDirectory, version.sha256, 'cover.webp');
  }

  rightsText(bookId: string): string {
    const book = this.getBook(bookId);
    const source = book.sourceUrl === '' ? '未提供来源链接' : book.sourceUrl;
    const license = book.license === '' ? '未提供许可说明' : book.license;
    return [
      book.title,
      `来源：${source}`,
      `许可：${license}`,
      '本地上架仅表示在此个人书库中显示，不代表公开发布、分享或许可已经核验。',
    ].join('\n');
  }

  exportNotesMarkdown(bookId?: string, tag?: string): string {
    if (bookId !== undefined) this.getBook(bookId);
    const normalizedTag = tag ? normalizeTags([tag])[0] ?? '' : '';
    const entries = this.#store.listBooksWithNotes(bookId).map(entry => ({
      book: entry.book,
      bookmarks: normalizedTag ? [] : entry.bookmarks,
      annotations: normalizedTag
        ? entry.annotations.filter(ann => ann.tags.includes(normalizedTag))
        : entry.annotations,
    })).filter(entry => bookId !== undefined || entry.bookmarks.length > 0 || entry.annotations.length > 0);
    if (bookId !== undefined && entries.length === 1) {
      return this.#formatBookNotesMarkdown(entries[0].book, entries[0].bookmarks, entries[0].annotations, 1);
    }
    const lines: string[] = [
      normalizedTag ? `# 星穹档案馆 · 书摘导出（#${normalizedTag}）` : '# 星穹档案馆 · 读书笔记与书摘汇总',
      '',
      `> 导出时间：${new Date().toISOString()} · 共 ${entries.length} 本含标注或书签藏书`,
      '',
    ];
    if (entries.length === 0) {
      lines.push(normalizedTag ? `当前没有包含标签 \`#${normalizedTag}\` 的划线笔记。` : '当前书库暂无已保存的书签或划线笔记。', '');
      return lines.join('\n');
    }
    for (const entry of entries) {
      lines.push(this.#formatBookNotesMarkdown(entry.book, entry.bookmarks, entry.annotations, 2), '');
    }
    return lines.join('\n');
  }

  #formatBookNotesMarkdown(book: LibraryBook, bookmarks: Bookmark[], annotations: Annotation[], headingDepth: 1 | 2): string {
    const hBook = '#'.repeat(headingDepth);
    const hSection = '#'.repeat(headingDepth + 1);
    const hItem = '#'.repeat(headingDepth + 2);
    const unitPrefix = book.format === 'epub' ? '第 ' : 'P.';
    const unitSuffix = book.format === 'epub' ? ' 章' : '';
    const locLabel = (page: number) => `${unitPrefix}${page}${unitSuffix}`;

    const lines: string[] = [`${hBook} ${book.title}`, ''];
    const metaParts = [
      book.author ? `作者：${book.author}` : '',
      book.collection ? `集合：${book.collection}` : '',
      `格式：${book.format.toUpperCase()}`,
    ].filter(Boolean);
    if (metaParts.length > 0) lines.push(`> ${metaParts.join(' · ')}`, '');

    if (bookmarks.length > 0) {
      lines.push(`${hSection} 书签`, '');
      for (const bm of bookmarks) {
        lines.push(`- ${locLabel(bm.page)}：${bm.label}`);
      }
      lines.push('');
    }
    if (annotations.length > 0) {
      lines.push(`${hSection} 划线与笔记`, '');
      for (const ann of annotations) {
        const tagSuffix = ann.tags.length > 0 ? ` · ${ann.tags.map(t => `\`#${t}\``).join(' ')}` : '';
        lines.push(`${hItem} ${locLabel(ann.page)} · [${ann.color}]${tagSuffix}`, '', `> ${ann.quote.replace(/\r?\n/gu, '\n> ')}`);
        if (ann.note) lines.push('', ann.note);
        lines.push('');
      }
    }
    if (bookmarks.length === 0 && annotations.length === 0) {
      lines.push('暂无书签或划线笔记。', '');
    }
    return lines.join('\n').trimEnd() + '\n';
  }

  async #directoryBytes(dirPath: string): Promise<number> {
    let total = 0;
    let entries;
    try {
      entries = await readdir(dirPath, { withFileTypes: true });
    } catch (error) {
      if (isMissing(error)) return 0;
      throw error;
    }
    for (const entry of entries) {
      const child = join(dirPath, entry.name);
      if (entry.isDirectory()) total += await this.#directoryBytes(child);
      else if (entry.isFile()) {
        const info = await stat(child).catch(() => undefined);
        if (info) total += info.size;
      }
    }
    return total;
  }

  async storageSummary(): Promise<StorageSummary> {
    const snap = this.#store.storageSnapshot();
    const activeSet = new Set(snap.activeSha256s);
    let totalStoredBytes = 0;
    let reclaimableBytes = 0;

    for (const baseDir of [this.#objectsDirectory, this.#derivedDirectory]) {
      const entries = await readdir(baseDir, { withFileTypes: true }).catch(() => []);
      for (const entry of entries) {
        const target = join(baseDir, entry.name);
        const bytes = entry.isDirectory()
          ? await this.#directoryBytes(target)
          : (await stat(target).catch(() => undefined))?.size ?? 0;
        totalStoredBytes += bytes;
        if (!activeSet.has(entry.name)) reclaimableBytes += bytes;
      }
    }

    const failedFiles = new Set(snap.failedImportIds.map(id => `${id}.pdf`));
    const incomingEntries = await readdir(this.#incomingDirectory, { withFileTypes: true }).catch(() => []);
    for (const entry of incomingEntries) {
      if (!entry.isFile()) continue;
      const size = (await stat(join(this.#incomingDirectory, entry.name)).catch(() => undefined))?.size ?? 0;
      totalStoredBytes += size;
      if (failedFiles.has(entry.name)) reclaimableBytes += size;
    }

    return {
      activeBookCount: snap.activeBookCount,
      activeVersionCount: snap.activeVersionCount,
      historicalVersionCount: snap.historicalVersionCount,
      failedImportCount: snap.failedImportIds.length,
      reclaimableBytes,
      totalStoredBytes,
    };
  }

  async cleanupStorage(): Promise<StorageCleanupResult> {
    if (this.#closed) throw new LibraryError(503, 'Library is closing');
    if (this.#receiving.size > 0 || this.#pumpPromise !== undefined || this.#queue.length > 0) {
      throw new LibraryError(409, '请等待当前上传与解析任务完成后再执行存储清理');
    }
    const pruned = this.#store.pruneStorageRecords();
    let reclaimedBytes = 0;
    const removedShaDirs = new Set<string>();

    for (const baseDir of [this.#objectsDirectory, this.#derivedDirectory]) {
      const entries = await readdir(baseDir, { withFileTypes: true }).catch(() => []);
      for (const entry of entries) {
        if (pruned.activeSha256s.has(entry.name)) continue;
        const target = join(baseDir, entry.name);
        const bytes = entry.isDirectory()
          ? await this.#directoryBytes(target)
          : (await stat(target).catch(() => undefined))?.size ?? 0;
        await rm(target, { recursive: true, force: true }).catch(() => undefined);
        reclaimedBytes += bytes;
        if (/^[0-9a-f]{64}$/iu.test(entry.name)) removedShaDirs.add(entry.name.toLowerCase());
      }
    }

    const incomingEntries = await readdir(this.#incomingDirectory, { withFileTypes: true }).catch(() => []);
    for (const entry of incomingEntries) {
      if (pruned.retainedIncomingFiles.has(entry.name)) continue;
      const target = join(this.#incomingDirectory, entry.name);
      const bytes = entry.isFile() ? ((await stat(target).catch(() => undefined))?.size ?? 0) : 0;
      await rm(target, { recursive: true, force: true }).catch(() => undefined);
      reclaimedBytes += bytes;
    }

    return {
      removedVersions: pruned.removedVersions,
      removedImports: pruned.removedImports,
      removedObjectDirs: removedShaDirs.size,
      reclaimedBytes,
    };
  }

  close(): Promise<void> {
    this.#closePromise ??= (async () => {
      this.#closed = true;
      this.#queue.length = 0;
      this.#queued.clear();
      await this.#activeWorker?.terminate().catch(() => undefined);
      await this.#pumpPromise?.catch(() => undefined);
      try { this.#store.close(); }
      finally { this.#instanceLock.close(); }
    })();
    return this.#closePromise;
  }

  #incomingPath(id: string): string {
    return join(this.#incomingDirectory, `${id}.pdf`);
  }

  #partPath(id: string): string {
    return join(this.#incomingDirectory, `${id}.part`);
  }

  async #recover(): Promise<void> {
    const retained = new Set<string>();
    const queue: string[] = [];
    for (const job of this.#store.recoveryImports()) {
      const incomingPath = this.#incomingPath(job.id);
      const incomingExists = job.incomingComplete && await exists(incomingPath);
      if ((job.status === 'queued' || job.status === 'processing') && incomingExists) {
        this.#store.recoverQueued(job.id);
        retained.add(`${job.id}.pdf`);
        queue.push(job.id);
      } else if (job.status === 'failed' && incomingExists) {
        retained.add(`${job.id}.pdf`);
      } else if (job.status === 'uploading') {
        this.#store.recoverFailed(job.id, 'Upload was interrupted before completion', false);
      } else if ((job.status === 'queued' || job.status === 'processing' || job.status === 'failed') && !incomingExists) {
        this.#store.recoverFailed(job.id, 'The uploaded PDF is missing', false);
      }
    }

    for (const entry of await readdir(this.#incomingDirectory, { withFileTypes: true })) {
      if (!UUID_FILE.test(entry.name) || retained.has(entry.name)) continue;
      if (entry.isFile() || entry.isSymbolicLink()) {
        await unlink(join(this.#incomingDirectory, entry.name)).catch(() => undefined);
      }
    }
    for (const id of queue) this.#enqueue(id);
  }

  #enqueue(id: string): void {
    if (this.#closed || this.#queued.has(id)) return;
    this.#queued.add(id);
    this.#queue.push(id);
    this.#ensurePump();
  }

  #ensurePump(): void {
    if (this.#closed || this.#pumpPromise !== undefined || this.#queue.length === 0) return;
    const running = this.#pump().catch(() => undefined);
    this.#pumpPromise = running;
    void running.finally(() => {
      if (this.#pumpPromise === running) this.#pumpPromise = undefined;
      this.#ensurePump();
    });
  }

  async #pump(): Promise<void> {
    while (!this.#closed) {
      const id = this.#queue.shift();
      if (id === undefined) return;
      this.#queued.delete(id);
      await this.#process(id);
    }
  }

  async #process(id: string): Promise<void> {
    if (!this.#store.markProcessing(id)) return;
    const input = this.#store.getProcessingInput(id);
    if (input === undefined) {
      this.#store.failProcessing(id, 'Uploaded PDF metadata is incomplete');
      return;
    }
    const incomingPath = this.#incomingPath(id);
    const existingBookId = this.#store.findBookBySha256(input.sha256);
    if (existingBookId !== undefined) {
      this.#store.markDuplicate(id, existingBookId);
      await unlink(incomingPath).catch(() => undefined);
      return;
    }

    let timeout: NodeJS.Timeout | undefined;
    try {
      const format = formatFromFilename(input.filename);
      const originalName = format === 'epub' ? 'original.epub' : 'original.pdf';
      // Only this instance owns the directory. Resume cleanly after interrupted atomic writes.
      for (const path of [
        join(this.#objectsDirectory, input.sha256, `${originalName}.${id}.tmp`),
        join(this.#derivedDirectory, input.sha256, `cover.webp.${id}.tmp`),
        join(this.#derivedDirectory, input.sha256, `text.json.${id}.tmp`),
        join(this.#derivedDirectory, input.sha256, `epub.json.${id}.tmp`),
      ]) {
        await unlink(path).catch(error => { if (!isMissing(error)) throw error; });
      }
      let result;
      let epubJson: string | undefined;
      let epubMedia: EpubMediaAsset[] | undefined;
      if (format === 'epub') {
        const epubResult = await processEpub(incomingPath);
        result = epubResult;
        epubJson = epubResult.epubJson;
        epubMedia = epubResult.media;
      } else {
        const worker = startPdfWorker(incomingPath);
        this.#activeWorker = worker;
        const timedOut = new Promise<never>((_, reject) => {
          timeout = setTimeout(() => {
            void worker.terminate();
            reject(new Error('Import processing timed out after two minutes'));
          }, WORKER_TIMEOUT_MS);
          timeout.unref();
        });
        result = await Promise.race([worker.promise, timedOut]);
      }
      if (this.#closed) return;

      const objectDirectory = join(this.#objectsDirectory, input.sha256);
      const derivedDirectory = join(this.#derivedDirectory, input.sha256);
      await Promise.all([
        mkdir(objectDirectory, { recursive: true, mode: 0o700 }),
        mkdir(derivedDirectory, { recursive: true, mode: 0o700 }),
      ]);
      const originalPath = join(objectDirectory, originalName);
      if (!await exists(originalPath)) {
        const temporaryOriginal = join(objectDirectory, `${originalName}.${id}.tmp`);
        try {
          await copyFile(incomingPath, temporaryOriginal, fsConstants.COPYFILE_EXCL);
          await chmod(temporaryOriginal, 0o600);
          await syncFile(temporaryOriginal);
          await rename(temporaryOriginal, originalPath);
          await syncDirectory(objectDirectory);
        } catch (error) {
          await unlink(temporaryOriginal).catch(() => undefined);
          throw error;
        }
      } else {
        const stored = await stat(originalPath);
        if (!stored.isFile() || stored.size !== input.bytes) {
          throw new Error('Content-addressed original is inconsistent');
        }
      }
      await atomicWrite(join(derivedDirectory, 'cover.webp'), result.cover, id);
      await atomicWrite(join(derivedDirectory, 'text.json'), result.textJson, id);
      if (epubJson !== undefined) {
        await atomicWrite(join(derivedDirectory, 'epub.json'), epubJson, id);
        if (epubMedia && epubMedia.length > 0) {
          const mediaDir = join(derivedDirectory, 'media');
          await mkdir(mediaDir, { recursive: true, mode: 0o700 });
          for (const item of epubMedia) {
            await atomicWrite(join(mediaDir, item.assetName), item.bytes, id);
          }
        }
      }
      if (this.#closed) return;

      const extLen = format === 'epub' ? 5 : 4;
      const filenameTitle = input.filename.slice(0, -extLen).trim();
      const metadata: LibraryMetadata = {
        title: cleanInitialMetadata(result.metadata.title, METADATA_LIMITS.title) || filenameTitle,
        author: cleanInitialMetadata(result.metadata.author, METADATA_LIMITS.author),
        description: cleanInitialMetadata(result.metadata.description, METADATA_LIMITS.description),
        language: cleanInitialMetadata(result.metadata.language, METADATA_LIMITS.language),
        category: '',
        collection: '',
        sourceUrl: '',
        license: '',
      };
      const document: ProcessedDocument = {
        sha256: input.sha256,
        format,
        filename: input.filename,
        bytes: input.bytes,
        pageCount: result.pageCount,
        textAvailable: result.textAvailable,
        metadata,
      };
      const finishedJob = this.#store.finishProcessing(id, document);
      if (finishedJob.bookId) {
        await this.#indexBookPages(finishedJob.bookId, input.sha256).catch(() => undefined);
      }
      await unlink(incomingPath).catch(() => undefined);
    } catch (error) {
      if (!this.#closed) this.#store.failProcessing(id, safeWorkerError(error));
    } finally {
      clearTimeout(timeout);
      const worker = this.#activeWorker;
      this.#activeWorker = undefined;
      await worker?.terminate().catch(() => undefined);
    }
  }
}
