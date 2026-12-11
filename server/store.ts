import { randomUUID } from 'node:crypto';
import { DatabaseSync, type StatementSync } from 'node:sqlite';
import type {
  Annotation,
  AnnotationColor,
  AnnotationCreate,
  AnnotationHit,
  Bookmark,
  BookPage,
  BookQuery,
  DocumentFormat,
  FullTextHit,
  HighlightRect,
  ImportJob,
  ImportPage,
  LibraryBook,
  LibraryMetadata,
  ReadingDailyEntry,
  ReadingLayout,
  ReadingState,
  ReadingStateUpdate,
  ReadingStatsSummary,
  ReadingTopBook,
  TagCount,
} from '../library-contract.ts';

type SqlRow = Record<string, string | number | bigint | null | Uint8Array>;

export type StoredVersion = {
  id: string;
  bookId: string;
  sha256: string;
  format: DocumentFormat;
  filename: string;
  bytes: number;
  pageCount: number;
  textAvailable: boolean;
};

export type RecoveryImport = {
  id: string;
  status: ImportJob['status'];
  incomingComplete: boolean;
};

export type StoredImportInput = {
  id: string;
  filename: string;
  bytes: number;
  sha256: string;
};

export type ProcessedDocument = {
  sha256: string;
  format: DocumentFormat;
  filename: string;
  bytes: number;
  pageCount: number;
  textAvailable: boolean;
  metadata: LibraryMetadata;
};

const BOOK_SELECT = `
  SELECT b.id, b.title, b.author, b.description, b.language, b.category,
         b.collection, b.source_url, b.license, b.published, b.added_at,
         b.updated_at, v.id AS version_id, v.format, v.filename, v.bytes, v.page_count,
         v.sha256, v.text_available,
         rs.page AS reading_page, rs.updated_at AS reading_updated_at,
         (SELECT COUNT(*) FROM annotations a WHERE a.book_id = b.id) AS annotation_count
    FROM books b
    JOIN versions v ON v.id = b.current_version_id
    LEFT JOIN reading_state rs ON rs.book_id = b.id`;

function text(row: SqlRow, key: string): string {
  const value = row[key];
  return typeof value === 'string' ? value : '';
}

function number(row: SqlRow, key: string): number {
  const value = row[key];
  return typeof value === 'bigint' ? Number(value) : typeof value === 'number' ? value : 0;
}

function bookFromRow(row: SqlRow): LibraryBook {
  const id = text(row, 'id');
  const versionId = text(row, 'version_id');
  return {
    id,
    title: text(row, 'title'),
    author: text(row, 'author'),
    description: text(row, 'description'),
    language: text(row, 'language'),
    category: text(row, 'category'),
    collection: text(row, 'collection'),
    sourceUrl: text(row, 'source_url'),
    license: text(row, 'license'),
    published: number(row, 'published') === 1,
    addedAt: text(row, 'added_at'),
    updatedAt: text(row, 'updated_at'),
    versionId,
    format: (text(row, 'format') === 'epub' ? 'epub' : 'pdf') as DocumentFormat,
    filename: text(row, 'filename'),
    bytes: number(row, 'bytes'),
    pageCount: number(row, 'page_count'),
    sha256: text(row, 'sha256'),
    fileUrl: `/api/books/${id}/file?version=${versionId}`,
    coverUrl: `/api/books/${id}/cover?version=${versionId}`,
    rightsUrl: `/api/books/${id}/rights`,
    textAvailable: number(row, 'text_available') === 1,
    readingPage: row.reading_page === null || row.reading_page === undefined ? null : number(row, 'reading_page'),
    readingUpdatedAt: row.reading_updated_at === null || row.reading_updated_at === undefined ? null : text(row, 'reading_updated_at'),
    annotationCount: number(row, 'annotation_count'),
  };
}

function importFromRow(row: SqlRow): ImportJob {
  const status = text(row, 'status') as ImportJob['status'];
  const complete = number(row, 'incoming_complete') === 1;
  return {
    id: text(row, 'id'),
    filename: text(row, 'filename'),
    bytes: number(row, 'expected_bytes'),
    status,
    bookId: row.book_id === null ? null : text(row, 'book_id'),
    duplicateBookId: row.duplicate_book_id === null ? null : text(row, 'duplicate_book_id'),
    error: row.error === null ? null : text(row, 'error'),
    createdAt: text(row, 'created_at'),
    updatedAt: text(row, 'updated_at'),
    canRetry: status === 'failed' && complete,
  };
}

function escapeLike(value: string): string {
  return value.replaceAll('\\', '\\\\').replaceAll('%', '\\%').replaceAll('_', '\\_');
}
export function normalizeTags(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    const cleaned = item
      .replaceAll('\0', '')
      .trim()
      .replace(/^#+/u, '')
      .replace(/\s+/gu, ' ')
      .trim()
      .toLowerCase()
      .slice(0, 24);
    if (!cleaned || seen.has(cleaned)) continue;
    seen.add(cleaned);
    out.push(cleaned);
    if (out.length >= 8) break;
  }
  return out;
}

function parseTagsJson(raw: string): string[] {
  try {
    return normalizeTags(JSON.parse(raw));
  } catch {
    return [];
  }
}

function shiftIsoDay(day: string, deltaDays: number): string {
  const [y, m, d] = day.split('-').map(Number);
  const dt = new Date(Date.UTC(y, (m || 1) - 1, (d || 1) + deltaDays));
  return dt.toISOString().slice(0, 10);
}

function annotationHitFromRow(row: SqlRow): AnnotationHit {
  const bookId = text(row, 'book_id');
  const versionId = text(row, 'version_id');
  const reviewed = row.reviewed_at === null || row.reviewed_at === undefined ? undefined : text(row, 'reviewed_at');
  return {
    id: text(row, 'id'),
    bookId,
    title: text(row, 'title'),
    author: text(row, 'author'),
    collection: text(row, 'collection'),
    format: (text(row, 'format') === 'epub' ? 'epub' : 'pdf') as DocumentFormat,
    coverUrl: `/api/books/${bookId}/cover?version=${versionId}`,
    page: number(row, 'page'),
    quote: text(row, 'quote'),
    note: text(row, 'note'),
    color: text(row, 'color') as AnnotationColor,
    tags: parseTagsJson(text(row, 'tags_json')),
    reviewedAt: reviewed || undefined,
    createdAt: text(row, 'created_at'),
    updatedAt: text(row, 'updated_at'),
  };
}

export class LibraryStore {
  readonly #db: DatabaseSync;
  readonly #stmts = new Map<string, StatementSync>();
  #closed = false;

  constructor(databasePath: string) {
    this.#db = new DatabaseSync(databasePath, {
      enableForeignKeyConstraints: true,
      enableDoubleQuotedStringLiterals: false,
      allowExtension: false,
      timeout: 5_000,
    });
    this.#db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA foreign_keys = ON;
      PRAGMA synchronous = NORMAL;
      PRAGMA cache_size = -16000;
      PRAGMA temp_store = MEMORY;
      PRAGMA mmap_size = 67108864;
      CREATE TABLE IF NOT EXISTS books (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        author TEXT NOT NULL,
        description TEXT NOT NULL,
        language TEXT NOT NULL,
        category TEXT NOT NULL,
        collection TEXT NOT NULL,
        source_url TEXT NOT NULL,
        license TEXT NOT NULL,
        published INTEGER NOT NULL CHECK (published IN (0, 1)),
        added_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        current_version_id TEXT NOT NULL UNIQUE
          REFERENCES versions(id) DEFERRABLE INITIALLY DEFERRED
      ) STRICT;
      CREATE TABLE IF NOT EXISTS versions (
        id TEXT PRIMARY KEY,
        book_id TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
        sha256 TEXT NOT NULL UNIQUE,
        format TEXT NOT NULL DEFAULT 'pdf' CHECK (format IN ('pdf', 'epub')),
        filename TEXT NOT NULL,
        bytes INTEGER NOT NULL CHECK (bytes > 0),
        page_count INTEGER NOT NULL CHECK (page_count > 0),
        text_available INTEGER NOT NULL CHECK (text_available IN (0, 1)),
        created_at TEXT NOT NULL
      ) STRICT;
      CREATE INDEX IF NOT EXISTS versions_book_id ON versions(book_id);
      CREATE TABLE IF NOT EXISTS imports (
        id TEXT PRIMARY KEY,
        filename TEXT NOT NULL,
        expected_bytes INTEGER NOT NULL CHECK (expected_bytes > 0),
        actual_bytes INTEGER,
        sha256 TEXT,
        status TEXT NOT NULL CHECK (status IN
          ('uploading', 'queued', 'processing', 'ready', 'failed', 'duplicate')),
        book_id TEXT REFERENCES books(id),
        duplicate_book_id TEXT REFERENCES books(id),
        error TEXT,
        incoming_complete INTEGER NOT NULL CHECK (incoming_complete IN (0, 1)),
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      ) STRICT;
      CREATE INDEX IF NOT EXISTS imports_created_at ON imports(created_at DESC, id);
      CREATE TABLE IF NOT EXISTS reading_state (
        book_id TEXT PRIMARY KEY REFERENCES books(id) ON DELETE CASCADE,
        page INTEGER NOT NULL CHECK (page >= 1),
        layout TEXT NOT NULL CHECK (layout IN ('auto', 'single', 'spread')),
        zoom REAL NOT NULL CHECK (zoom >= 0.5 AND zoom <= 4),
        updated_at TEXT NOT NULL
      ) STRICT;
      CREATE TABLE IF NOT EXISTS bookmarks (
        id TEXT PRIMARY KEY,
        book_id TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
        page INTEGER NOT NULL CHECK (page >= 1),
        label TEXT NOT NULL,
        created_at TEXT NOT NULL
      ) STRICT;
      CREATE INDEX IF NOT EXISTS bookmarks_book_page ON bookmarks(book_id, page ASC, created_at ASC);
      CREATE TABLE IF NOT EXISTS annotations (
        id TEXT PRIMARY KEY,
        book_id TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
        page INTEGER NOT NULL CHECK (page >= 1),
        rects_json TEXT NOT NULL,
        quote TEXT NOT NULL,
        note TEXT NOT NULL,
        color TEXT NOT NULL CHECK (color IN ('gold', 'cyan', 'rose', 'mint')),
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      ) STRICT;
      CREATE INDEX IF NOT EXISTS annotations_book_page ON annotations(book_id, page ASC, created_at ASC);
      CREATE INDEX IF NOT EXISTS books_published_added ON books(published, added_at DESC, id ASC);
      CREATE INDEX IF NOT EXISTS books_collection_published ON books(collection, published);
      CREATE INDEX IF NOT EXISTS reading_state_updated ON reading_state(updated_at DESC);
      CREATE VIRTUAL TABLE IF NOT EXISTS book_pages_fts USING fts5(
        book_id UNINDEXED,
        page UNINDEXED,
        content,
        tokenize = 'trigram'
      );
      CREATE TABLE IF NOT EXISTS reading_daily (
        day TEXT NOT NULL,
        book_id TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
        seconds INTEGER NOT NULL DEFAULT 0 CHECK (seconds >= 0),
        pages_turned INTEGER NOT NULL DEFAULT 0 CHECK (pages_turned >= 0),
        updated_at TEXT NOT NULL,
        PRIMARY KEY (day, book_id)
      ) STRICT;
      CREATE INDEX IF NOT EXISTS reading_daily_book ON reading_daily(book_id, day DESC);
      CREATE INDEX IF NOT EXISTS reading_daily_day ON reading_daily(day DESC);
    `);
    // Migrate pre-EPUB databases cleanly by adding versions.format if missing.
    const versionCols = (this.#db.prepare('PRAGMA table_info(versions)').all() as SqlRow[]).map(row => text(row, 'name'));
    if (!versionCols.includes('format')) {
      this.#db.exec("ALTER TABLE versions ADD COLUMN format TEXT NOT NULL DEFAULT 'pdf' CHECK (format IN ('pdf', 'epub'))");
    }
    const annCols = (this.#db.prepare('PRAGMA table_info(annotations)').all() as SqlRow[]).map(row => text(row, 'name'));
    if (!annCols.includes('tags_json')) {
      this.#db.exec("ALTER TABLE annotations ADD COLUMN tags_json TEXT NOT NULL DEFAULT '[]'");
    }
    if (!annCols.includes('reviewed_at')) {
      this.#db.exec('ALTER TABLE annotations ADD COLUMN reviewed_at TEXT');
    }
  }

  #prepare(sql: string): StatementSync {
    if (this.#closed) throw new Error('Library database is closed');
    let stmt = this.#stmts.get(sql);
    if (stmt === undefined) {
      stmt = this.#db.prepare(sql);
      if (this.#stmts.size > 128) this.#stmts.clear();
      this.#stmts.set(sql, stmt);
    }
    return stmt;
  }

  #transaction<T>(operation: () => T): T {
    this.#db.exec('BEGIN IMMEDIATE');
    try {
      const result = operation();
      this.#db.exec('COMMIT');
      return result;
    } catch (error) {
      this.#db.exec('ROLLBACK');
      throw error;
    }
  }

  getBook(id: string): LibraryBook | undefined {
    const row = this.#prepare(`${BOOK_SELECT} WHERE b.id = ?`).get(id) as SqlRow | undefined;
    return row === undefined ? undefined : bookFromRow(row);
  }

  getVersion(bookId: string, versionId?: string): StoredVersion | undefined {
    const row = versionId === undefined
      ? this.#prepare(`
          SELECT v.id, v.book_id, v.sha256, v.format, v.filename, v.bytes, v.page_count, v.text_available
            FROM books b JOIN versions v ON v.id = b.current_version_id
           WHERE b.id = ?`).get(bookId) as SqlRow | undefined
      : this.#prepare(`
          SELECT id, book_id, sha256, format, filename, bytes, page_count, text_available
            FROM versions WHERE id = ? AND book_id = ?`).get(versionId, bookId) as SqlRow | undefined;
    if (row === undefined) return undefined;
    return {
      id: text(row, 'id'),
      bookId: text(row, 'book_id'),
      sha256: text(row, 'sha256'),
      format: (text(row, 'format') === 'epub' ? 'epub' : 'pdf') as DocumentFormat,
      filename: text(row, 'filename'),
      bytes: number(row, 'bytes'),
      pageCount: number(row, 'page_count'),
      textAvailable: number(row, 'text_available') === 1,
    };
  }

  findBookBySha256(sha256: string): string | undefined {
    const row = this.#prepare('SELECT book_id FROM versions WHERE sha256 = ?').get(sha256) as SqlRow | undefined;
    return row === undefined ? undefined : text(row, 'book_id');
  }

  listBooks(query: Required<BookQuery>): BookPage {
    const clauses: string[] = [];
    const parameters: Array<string | number> = [];
    if (query.published !== 'all') {
      clauses.push('b.published = ?');
      parameters.push(query.published === 'true' ? 1 : 0);
    }
    if (query.collection !== '') {
      clauses.push('b.collection = ?');
      parameters.push(query.collection);
    }
    if (query.format !== '') {
      clauses.push('v.format = ?');
      parameters.push(query.format);
    }
    if (query.reading === 'active') {
      clauses.push('rs.page IS NOT NULL');
    }
    if (query.q !== '') {
      const pattern = `%${escapeLike(query.q)}%`;
      clauses.push(`(
        b.title LIKE ? ESCAPE '\\' OR b.author LIKE ? ESCAPE '\\' OR
        b.description LIKE ? ESCAPE '\\' OR b.category LIKE ? ESCAPE '\\' OR
        b.collection LIKE ? ESCAPE '\\')`);
      parameters.push(pattern, pattern, pattern, pattern, pattern);
    }
    const where = clauses.length === 0 ? '' : ` WHERE ${clauses.join(' AND ')}`;
    const totalRow = this.#prepare(`
      SELECT COUNT(*) AS total
        FROM books b
        JOIN versions v ON v.id = b.current_version_id
        LEFT JOIN reading_state rs ON rs.book_id = b.id${where}`)
      .get(...parameters) as SqlRow;
    const offset = (query.page - 1) * query.pageSize;
    const orderBy = query.sort === 'recent'
      ? 'COALESCE(rs.updated_at, b.added_at) DESC, b.id ASC'
      : query.sort === 'title'
        ? 'b.title COLLATE NOCASE ASC, b.id ASC'
        : query.sort === 'progress'
          ? '(CASE WHEN rs.page IS NULL THEN -1.0 ELSE CAST(rs.page AS REAL) / MAX(1, v.page_count) END) DESC, COALESCE(rs.updated_at, b.added_at) DESC, b.id ASC'
          : 'b.added_at DESC, b.id ASC';
    const rows = this.#prepare(`${BOOK_SELECT}${where}
      ORDER BY ${orderBy} LIMIT ? OFFSET ?`)
      .all(...parameters, query.pageSize, offset) as SqlRow[];

    const collectionParameters: number[] = [];
    const collectionWhere = query.published === 'all' ? '' : ' AND published = ?';
    if (query.published !== 'all') collectionParameters.push(query.published === 'true' ? 1 : 0);
    const collections = (this.#prepare(`
      SELECT DISTINCT collection FROM books
       WHERE collection <> ''${collectionWhere}
       ORDER BY collection COLLATE NOCASE ASC, collection ASC`)
      .all(...collectionParameters) as SqlRow[]).map(row => text(row, 'collection'));

    return {
      items: rows.map(bookFromRow),
      total: number(totalRow, 'total'),
      page: query.page,
      pageSize: query.pageSize,
      collections,
    };
  }

  updateBook(id: string, metadata: LibraryMetadata, published: boolean): LibraryBook | undefined {
    const now = new Date().toISOString();
    const result = this.#prepare(`
      UPDATE books SET title = ?, author = ?, description = ?, language = ?, category = ?,
        collection = ?, source_url = ?, license = ?, published = ?, updated_at = ?
      WHERE id = ?`).run(
        metadata.title,
        metadata.author,
        metadata.description,
        metadata.language,
        metadata.category,
        metadata.collection,
        metadata.sourceUrl,
        metadata.license,
        published ? 1 : 0,
        now,
        id,
      );
    return Number(result.changes) === 0 ? undefined : this.getBook(id);
  }

  createImport(filename: string, bytes: number, bookId?: string): ImportJob {
    const id = randomUUID();
    const now = new Date().toISOString();
    this.#prepare(`
      INSERT INTO imports (
        id, filename, expected_bytes, actual_bytes, sha256, status, book_id,
        duplicate_book_id, error, incoming_complete, created_at, updated_at
      ) VALUES (?, ?, ?, NULL, NULL, 'uploading', ?, NULL, NULL, 0, ?, ?)`)
      .run(id, filename, bytes, bookId ?? null, now, now);
    return this.getImport(id)!;
  }

  getImport(id: string): ImportJob | undefined {
    const row = this.#prepare('SELECT * FROM imports WHERE id = ?').get(id) as SqlRow | undefined;
    return row === undefined ? undefined : importFromRow(row);
  }

  listImports(page: number, pageSize: number): ImportPage {
    const totalRow = this.#prepare('SELECT COUNT(*) AS total FROM imports').get() as SqlRow;
    const rows = this.#prepare(`
      SELECT * FROM imports ORDER BY created_at DESC, id ASC LIMIT ? OFFSET ?`)
      .all(pageSize, (page - 1) * pageSize) as SqlRow[];
    return {
      items: rows.map(importFromRow),
      total: number(totalRow, 'total'),
      page,
      pageSize,
    };
  }

  getProcessingInput(id: string): StoredImportInput | undefined {
    const row = this.#prepare(`
      SELECT id, filename, actual_bytes, sha256 FROM imports
      WHERE id = ? AND status = 'processing' AND incoming_complete = 1`)
      .get(id) as SqlRow | undefined;
    if (row === undefined || row.sha256 === null || row.actual_bytes === null) return undefined;
    return {
      id: text(row, 'id'),
      filename: text(row, 'filename'),
      bytes: number(row, 'actual_bytes'),
      sha256: text(row, 'sha256'),
    };
  }

  completeUpload(id: string, sha256: string, actualBytes: number): ImportJob | undefined {
    const now = new Date().toISOString();
    const result = this.#prepare(`
      UPDATE imports SET actual_bytes = ?, sha256 = ?, status = 'queued',
        incoming_complete = 1, error = NULL, updated_at = ?
      WHERE id = ? AND status = 'uploading'`)
      .run(actualBytes, sha256, now, id);
    return Number(result.changes) === 0 ? undefined : this.getImport(id);
  }

  failUpload(id: string, message: string): ImportJob | undefined {
    const now = new Date().toISOString();
    const result = this.#prepare(`
      UPDATE imports SET status = 'failed', error = ?, incoming_complete = 0, updated_at = ?
      WHERE id = ? AND status = 'uploading'`).run(message, now, id);
    return Number(result.changes) === 0 ? undefined : this.getImport(id);
  }

  markDuplicate(id: string, bookId: string): ImportJob | undefined {
    const now = new Date().toISOString();
    const result = this.#prepare(`
      UPDATE imports SET status = 'duplicate', duplicate_book_id = ?, error = NULL,
        incoming_complete = 0, updated_at = ?
      WHERE id = ? AND status IN ('queued', 'processing')`).run(bookId, now, id);
    return Number(result.changes) === 0 ? undefined : this.getImport(id);
  }

  markProcessing(id: string): boolean {
    const result = this.#prepare(`
      UPDATE imports SET status = 'processing', error = NULL, updated_at = ?
      WHERE id = ? AND status = 'queued'`).run(new Date().toISOString(), id);
    return Number(result.changes) === 1;
  }

  failProcessing(id: string, message: string): ImportJob | undefined {
    const result = this.#prepare(`
      UPDATE imports SET status = 'failed', error = ?, updated_at = ?
      WHERE id = ? AND status = 'processing'`).run(message, new Date().toISOString(), id);
    return Number(result.changes) === 0 ? undefined : this.getImport(id);
  }

  finishProcessing(id: string, document: ProcessedDocument): ImportJob {
    return this.#transaction(() => {
      const importRow = this.#prepare(`
        SELECT * FROM imports WHERE id = ? AND status = 'processing'`).get(id) as SqlRow | undefined;
      if (importRow === undefined) throw new Error('Import is no longer processing');
      const now = new Date().toISOString();
      const requestedBookId = importRow.book_id === null ? undefined : text(importRow, 'book_id');
      const bookId = requestedBookId ?? randomUUID();
      const versionId = randomUUID();

      if (requestedBookId === undefined) {
        this.#prepare(`
          INSERT INTO books (
            id, title, author, description, language, category, collection,
            source_url, license, published, added_at, updated_at, current_version_id
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?)`)
          .run(
            bookId,
            document.metadata.title,
            document.metadata.author,
            document.metadata.description,
            document.metadata.language,
            document.metadata.category,
            document.metadata.collection,
            document.metadata.sourceUrl,
            document.metadata.license,
            now,
            now,
            versionId,
          );
      }

      this.#prepare(`
        INSERT INTO versions (
          id, book_id, sha256, format, filename, bytes, page_count, text_available, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(
          versionId,
          bookId,
          document.sha256,
          document.format,
          document.filename,
          document.bytes,
          document.pageCount,
          document.textAvailable ? 1 : 0,
          now,
        );

      if (requestedBookId !== undefined) {
        const switched = this.#prepare(`
          UPDATE books SET current_version_id = ?, updated_at = ? WHERE id = ?`)
          .run(versionId, now, requestedBookId);
        if (Number(switched.changes) !== 1) throw new Error('Replacement book no longer exists');
      }

      this.#prepare(`
        UPDATE imports SET status = 'ready', book_id = ?, duplicate_book_id = NULL,
          error = NULL, incoming_complete = 0, updated_at = ? WHERE id = ?`)
        .run(bookId, now, id);
      return this.getImport(id)!;
    });
  }

  retryImport(id: string): ImportJob | undefined {
    const result = this.#prepare(`
      UPDATE imports SET status = 'queued', error = NULL, updated_at = ?
      WHERE id = ? AND status = 'failed' AND incoming_complete = 1`)
      .run(new Date().toISOString(), id);
    return Number(result.changes) === 0 ? undefined : this.getImport(id);
  }

  recoveryImports(): RecoveryImport[] {
    return (this.#prepare('SELECT id, status, incoming_complete FROM imports').all() as SqlRow[])
      .map(row => ({
        id: text(row, 'id'),
        status: text(row, 'status') as ImportJob['status'],
        incomingComplete: number(row, 'incoming_complete') === 1,
      }));
  }

  recoverQueued(id: string): void {
    this.#prepare(`
      UPDATE imports SET status = 'queued', error = NULL, updated_at = ?
      WHERE id = ? AND status IN ('queued', 'processing')`)
      .run(new Date().toISOString(), id);
  }

  recoverFailed(id: string, message: string, retainIncoming: boolean): void {
    this.#prepare(`
      UPDATE imports SET status = 'failed', error = ?, incoming_complete = ?, updated_at = ?
      WHERE id = ? AND status IN ('uploading', 'queued', 'processing', 'failed')`)
      .run(message, retainIncoming ? 1 : 0, new Date().toISOString(), id);
  }

  getReadingState(bookId: string): ReadingState | undefined {
    const row = this.#prepare(`
      SELECT book_id, page, layout, zoom, updated_at FROM reading_state WHERE book_id = ?`)
      .get(bookId) as SqlRow | undefined;
    if (row === undefined) return undefined;
    return {
      bookId: text(row, 'book_id'),
      page: number(row, 'page'),
      layout: text(row, 'layout') as ReadingLayout,
      zoom: number(row, 'zoom'),
      updatedAt: text(row, 'updated_at'),
    };
  }

  saveReadingState(bookId: string, update: ReadingStateUpdate): ReadingState {
    const now = new Date().toISOString();
    this.#prepare(`
      INSERT INTO reading_state (book_id, page, layout, zoom, updated_at)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(book_id) DO UPDATE SET
        page = excluded.page,
        layout = excluded.layout,
        zoom = excluded.zoom,
        updated_at = excluded.updated_at`)
      .run(bookId, update.page, update.layout, update.zoom, now);
    return this.getReadingState(bookId)!;
  }

  listBookmarks(bookId: string): Bookmark[] {
    return (this.#prepare(`
      SELECT id, book_id, page, label, created_at FROM bookmarks
      WHERE book_id = ? ORDER BY page ASC, created_at ASC`).all(bookId) as SqlRow[])
      .map(row => ({
        id: text(row, 'id'),
        bookId: text(row, 'book_id'),
        page: number(row, 'page'),
        label: text(row, 'label'),
        createdAt: text(row, 'created_at'),
      }));
  }

  createBookmark(bookId: string, page: number, label: string): Bookmark {
    const id = randomUUID();
    const now = new Date().toISOString();
    this.#prepare(`
      INSERT INTO bookmarks (id, book_id, page, label, created_at)
      VALUES (?, ?, ?, ?, ?)`).run(id, bookId, page, label, now);
    return { id, bookId, page, label, createdAt: now };
  }

  deleteBookmark(bookId: string, bookmarkId: string): boolean {
    const result = this.#prepare('DELETE FROM bookmarks WHERE id = ? AND book_id = ?').run(bookmarkId, bookId);
    return Number(result.changes) > 0;
  }

  listAnnotations(bookId: string): Annotation[] {
    return (this.#prepare(`
      SELECT id, book_id, page, rects_json, quote, note, color, tags_json, reviewed_at, created_at, updated_at
      FROM annotations WHERE book_id = ? ORDER BY page ASC, created_at ASC`).all(bookId) as SqlRow[])
      .map(row => ({
        id: text(row, 'id'),
        bookId: text(row, 'book_id'),
        page: number(row, 'page'),
        rects: JSON.parse(text(row, 'rects_json')) as HighlightRect[],
        quote: text(row, 'quote'),
        note: text(row, 'note'),
        color: text(row, 'color') as AnnotationColor,
        tags: parseTagsJson(text(row, 'tags_json')),
        reviewedAt: row.reviewed_at === null || row.reviewed_at === undefined ? undefined : text(row, 'reviewed_at'),
        createdAt: text(row, 'created_at'),
        updatedAt: text(row, 'updated_at'),
      }));
  }

  createAnnotation(bookId: string, input: Required<AnnotationCreate>): Annotation {
    const id = randomUUID();
    const now = new Date().toISOString();
    const tags = normalizeTags(input.tags);
    this.#prepare(`
      INSERT INTO annotations (id, book_id, page, rects_json, quote, note, color, tags_json, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(id, bookId, input.page, JSON.stringify(input.rects), input.quote, input.note, input.color, JSON.stringify(tags), now, now);
    return {
      id, bookId, page: input.page, rects: input.rects,
      quote: input.quote, note: input.note, color: input.color,
      tags, createdAt: now, updatedAt: now,
    };
  }

  updateAnnotation(bookId: string, annotationId: string, patch: { note?: string; color?: AnnotationColor; tags?: string[] }): Annotation | undefined {
    const row = this.#prepare('SELECT * FROM annotations WHERE id = ? AND book_id = ?').get(annotationId, bookId) as SqlRow | undefined;
    if (row === undefined) return undefined;
    const note = patch.note ?? text(row, 'note');
    const color = patch.color ?? (text(row, 'color') as AnnotationColor);
    const tags = patch.tags !== undefined ? normalizeTags(patch.tags) : parseTagsJson(text(row, 'tags_json'));
    const now = new Date().toISOString();
    this.#prepare('UPDATE annotations SET note = ?, color = ?, tags_json = ?, updated_at = ? WHERE id = ? AND book_id = ?')
      .run(note, color, JSON.stringify(tags), now, annotationId, bookId);
    return {
      id: annotationId,
      bookId,
      page: number(row, 'page'),
      rects: JSON.parse(text(row, 'rects_json')) as HighlightRect[],
      quote: text(row, 'quote'),
      note,
      color,
      tags,
      reviewedAt: row.reviewed_at === null || row.reviewed_at === undefined ? undefined : text(row, 'reviewed_at'),
      createdAt: text(row, 'created_at'),
      updatedAt: now,
    };
  }

  markAnnotationReviewed(bookId: string, annotationId: string): Annotation | undefined {
    const row = this.#prepare('SELECT * FROM annotations WHERE id = ? AND book_id = ?').get(annotationId, bookId) as SqlRow | undefined;
    if (row === undefined) return undefined;
    const now = new Date().toISOString();
    this.#prepare('UPDATE annotations SET reviewed_at = ? WHERE id = ? AND book_id = ?').run(now, annotationId, bookId);
    return {
      id: annotationId,
      bookId,
      page: number(row, 'page'),
      rects: JSON.parse(text(row, 'rects_json')) as HighlightRect[],
      quote: text(row, 'quote'),
      note: text(row, 'note'),
      color: text(row, 'color') as AnnotationColor,
      tags: parseTagsJson(text(row, 'tags_json')),
      reviewedAt: now,
      createdAt: text(row, 'created_at'),
      updatedAt: text(row, 'updated_at'),
    };
  }

  deleteAnnotation(bookId: string, annotationId: string): boolean {
    const result = this.#prepare('DELETE FROM annotations WHERE id = ? AND book_id = ?').run(annotationId, bookId);
    return Number(result.changes) > 0;
  }

  deleteBook(bookId: string): { deleted: boolean; orphanSha256: string[] } {
    return this.#transaction(() => {
      const existing = this.#prepare('SELECT id FROM books WHERE id = ?').get(bookId) as SqlRow | undefined;
      if (existing === undefined) return { deleted: false, orphanSha256: [] };
      const hashes = (this.#prepare('SELECT DISTINCT sha256 FROM versions WHERE book_id = ?').all(bookId) as SqlRow[])
        .map(row => text(row, 'sha256'));
      this.#prepare('UPDATE imports SET book_id = NULL WHERE book_id = ?').run(bookId);
      this.#prepare('UPDATE imports SET duplicate_book_id = NULL WHERE duplicate_book_id = ?').run(bookId);
      this.#prepare('DELETE FROM book_pages_fts WHERE book_id = ?').run(bookId);
      this.#prepare('DELETE FROM books WHERE id = ?').run(bookId);
      const orphanSha256: string[] = [];
      for (const hash of hashes) {
        const remaining = this.#prepare('SELECT COUNT(*) AS total FROM versions WHERE sha256 = ?').get(hash) as SqlRow;
        if (number(remaining, 'total') === 0) orphanSha256.push(hash);
      }
      return { deleted: true, orphanSha256 };
    });
  }

  batchUpdateBooks(ids: string[], patch: { collection?: string; published?: boolean }): number {
    return this.#transaction(() => {
      const now = new Date().toISOString();
      let updated = 0;
      for (const id of ids) {
        const sets: string[] = ['updated_at = ?'];
        const params: Array<string | number> = [now];
        if (patch.collection !== undefined) {
          sets.push('collection = ?');
          params.push(patch.collection);
        }
        if (patch.published !== undefined) {
          sets.push('published = ?');
          params.push(patch.published ? 1 : 0);
        }
        params.push(id);
        const result = this.#prepare(`UPDATE books SET ${sets.join(', ')} WHERE id = ?`).run(...params);
        updated += Number(result.changes);
      }
      return updated;
    });
  }

  replaceBookSearchIndex(bookId: string, pages: Array<{ page: number; text: string }>): void {
    this.#transaction(() => {
      this.#prepare('DELETE FROM book_pages_fts WHERE book_id = ?').run(bookId);
      const insert = this.#prepare('INSERT INTO book_pages_fts (book_id, page, content) VALUES (?, ?, ?)');
      for (const entry of pages) {
        const cleaned = entry.text.replace(/\s+/gu, ' ').trim();
        if (cleaned) insert.run(bookId, entry.page, cleaned);
      }
    });
  }

  listBooksMissingSearchIndex(): Array<{ id: string; sha256: string }> {
    return (this.#prepare(`
      SELECT b.id, v.sha256
      FROM books b
      JOIN versions v ON v.id = b.current_version_id
      WHERE v.text_available = 1
        AND NOT EXISTS (SELECT 1 FROM book_pages_fts f WHERE f.book_id = b.id)`).all() as SqlRow[])
      .map(row => ({ id: text(row, 'id'), sha256: text(row, 'sha256') }));
  }

  searchLibraryFullText(query: string, options: { publishedOnly: boolean; collection: string; limit: number }): FullTextHit[] {
    const trimmed = query.trim();
    if (!trimmed) return [];
    const clauses: string[] = [];
    const params: Array<string | number> = [];

    // Use FTS5 trigram MATCH when the query has >= 3 code points, and fall back to escaped LIKE for 1-2 char CJK terms.
    const useFtsMatch = [...trimmed].length >= 3;
    if (useFtsMatch) {
      const ftsPhrase = `"${trimmed.replaceAll('"', '""')}"`;
      clauses.push('book_pages_fts MATCH ?');
      params.push(ftsPhrase);
    } else {
      clauses.push("f.content LIKE ? ESCAPE '\\'");
      params.push(`%${escapeLike(trimmed)}%`);
    }
    if (options.publishedOnly) clauses.push('b.published = 1');
    if (options.collection !== '') {
      clauses.push('b.collection = ?');
      params.push(options.collection);
    }

    const sql = useFtsMatch
      ? `SELECT f.book_id, f.page, f.content, b.title, b.author, b.collection, b.current_version_id
         FROM book_pages_fts f
         JOIN books b ON b.id = f.book_id
         WHERE ${clauses.join(' AND ')}
         ORDER BY bm25(book_pages_fts), b.added_at DESC, f.page ASC
         LIMIT ?`
      : `SELECT f.book_id, f.page, f.content, b.title, b.author, b.collection, b.current_version_id
         FROM book_pages_fts f
         JOIN books b ON b.id = f.book_id
         WHERE ${clauses.join(' AND ')}
         ORDER BY b.added_at DESC, f.page ASC
         LIMIT ?`;

    const rows = this.#prepare(sql).all(...params, options.limit) as SqlRow[];
    const needle = trimmed.toLocaleLowerCase();
    return rows.map(row => {
      const bookId = text(row, 'book_id');
      const versionId = text(row, 'current_version_id');
      const content = text(row, 'content');
      const idx = content.toLocaleLowerCase().indexOf(needle);
      const start = idx >= 0 ? Math.max(0, idx - 24) : 0;
      const end = idx >= 0 ? Math.min(content.length, idx + trimmed.length + 46) : Math.min(content.length, 80);
      const snippet = `${start > 0 ? '…' : ''}${content.slice(start, end)}${end < content.length ? '…' : ''}`;
      return {
        bookId,
        title: text(row, 'title'),
        author: text(row, 'author'),
        collection: text(row, 'collection'),
        coverUrl: `/api/books/${bookId}/cover?version=${versionId}`,
        page: number(row, 'page'),
        snippet,
      };
    });
  }

  listAllAnnotations(options: {
    q: string;
    color: string;
    collection: string;
    tag?: string;
    publishedOnly: boolean;
    limit: number;
  }): AnnotationHit[] {
    const clauses: string[] = [];
    const params: Array<string | number> = [];
    if (options.publishedOnly) clauses.push('b.published = 1');
    if (options.collection !== '') {
      clauses.push('b.collection = ?');
      params.push(options.collection);
    }
    if (options.color === 'gold' || options.color === 'cyan' || options.color === 'rose' || options.color === 'mint') {
      clauses.push('a.color = ?');
      params.push(options.color);
    }
    if (options.q !== '') {
      const pattern = `%${escapeLike(options.q)}%`;
      clauses.push(`(a.quote LIKE ? ESCAPE '\\' OR a.note LIKE ? ESCAPE '\\' OR b.title LIKE ? ESCAPE '\\')`);
      params.push(pattern, pattern, pattern);
    }
    const normalizedTag = options.tag ? normalizeTags([options.tag])[0] ?? '' : '';
    if (normalizedTag !== '') {
      clauses.push(`a.tags_json LIKE ? ESCAPE '\\'`);
      params.push(`%"${escapeLike(normalizedTag)}"%`);
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const rows = this.#prepare(`
      SELECT a.id, a.book_id, a.page, a.quote, a.note, a.color, a.tags_json, a.reviewed_at, a.created_at, a.updated_at,
             b.title, b.author, b.collection, v.id AS version_id, v.format
        FROM annotations a
        JOIN books b ON b.id = a.book_id
        JOIN versions v ON v.id = b.current_version_id
        ${where}
      ORDER BY a.updated_at DESC, a.created_at DESC
      LIMIT ?`).all(...params, options.limit) as SqlRow[];

    const hits = rows.map(annotationHitFromRow);
    return normalizedTag !== '' ? hits.filter(hit => hit.tags.includes(normalizedTag)) : hits;
  }

  listAnnotationTags(publishedOnly: boolean): TagCount[] {
    const where = publishedOnly ? 'WHERE b.published = 1' : '';
    const rows = this.#prepare(`
      SELECT a.tags_json
        FROM annotations a
        JOIN books b ON b.id = a.book_id
        ${where}`).all() as SqlRow[];
    const counts = new Map<string, number>();
    for (const row of rows) {
      for (const tag of parseTagsJson(text(row, 'tags_json'))) {
        counts.set(tag, (counts.get(tag) ?? 0) + 1);
      }
    }
    return [...counts.entries()]
      .map(([tag, count]) => ({ tag, count }))
      .sort((a, b) => (b.count - a.count) || a.tag.localeCompare(b.tag));
  }

  reviewAnnotations(options: {
    limit: number;
    tag?: string;
    excludeIds?: string[];
    today: string;
  }): { items: AnnotationHit[]; totalMatching: number; reviewedToday: number } {
    const clauses: string[] = ['b.published = 1'];
    const params: Array<string | number> = [];
    const normalizedTag = options.tag ? normalizeTags([options.tag])[0] ?? '' : '';
    if (normalizedTag !== '') {
      clauses.push(`a.tags_json LIKE ? ESCAPE '\\'`);
      params.push(`%"${escapeLike(normalizedTag)}"%`);
    }
    const rows = this.#prepare(`
      SELECT a.id, a.book_id, a.page, a.quote, a.note, a.color, a.tags_json, a.reviewed_at, a.created_at, a.updated_at,
             b.title, b.author, b.collection, v.id AS version_id, v.format
        FROM annotations a
        JOIN books b ON b.id = a.book_id
        JOIN versions v ON v.id = b.current_version_id
       WHERE ${clauses.join(' AND ')}
       ORDER BY CASE WHEN a.reviewed_at IS NULL THEN 0 ELSE 1 END ASC,
                a.reviewed_at ASC,
                a.created_at DESC`).all(...params) as SqlRow[];

    const excludeSet = new Set(options.excludeIds ?? []);
    const allMatching = rows
      .map(annotationHitFromRow)
      .filter(hit => normalizedTag === '' || hit.tags.includes(normalizedTag));
    const reviewedToday = allMatching.filter(hit => hit.reviewedAt?.startsWith(options.today)).length;
    const poolSource = allMatching.filter(hit => !excludeSet.has(hit.id));
    const candidates = (poolSource.length > 0 ? poolSource : allMatching).slice(0, options.limit * 4);
    const unreviewed = candidates.filter(hit => !hit.reviewedAt);
    const reviewed = candidates.filter(hit => Boolean(hit.reviewedAt));
    for (const bucket of [unreviewed, reviewed]) {
      for (let i = bucket.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [bucket[i], bucket[j]] = [bucket[j], bucket[i]];
      }
    }
    return {
      items: [...unreviewed, ...reviewed].slice(0, options.limit),
      totalMatching: allMatching.length,
      reviewedToday,
    };
  }

  recordReadingTime(bookId: string, day: string, seconds: number, pagesTurned: number): number {
    const now = new Date().toISOString();
    this.#prepare(`
      INSERT INTO reading_daily (day, book_id, seconds, pages_turned, updated_at)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(day, book_id) DO UPDATE SET
        seconds = seconds + excluded.seconds,
        pages_turned = pages_turned + excluded.pages_turned,
        updated_at = excluded.updated_at`)
      .run(day, bookId, seconds, pagesTurned, now);
    const row = this.#prepare('SELECT COALESCE(SUM(seconds), 0) AS total FROM reading_daily WHERE book_id = ?').get(bookId) as SqlRow;
    return number(row, 'total');
  }

  readingStats(days: number, today: string): ReadingStatsSummary {
    const startDay = shiftIsoDay(today, -(days - 1));
    const weekStart = shiftIsoDay(today, -6);

    const dailyRows = this.#prepare(`
      SELECT day, SUM(seconds) AS seconds, SUM(pages_turned) AS pages_turned
        FROM reading_daily
       WHERE day >= ? AND day <= ?
       GROUP BY day
       ORDER BY day ASC`).all(startDay, today) as SqlRow[];
    const dailyMap = new Map<string, { seconds: number; pagesTurned: number }>();
    for (const row of dailyRows) {
      dailyMap.set(text(row, 'day'), {
        seconds: number(row, 'seconds'),
        pagesTurned: number(row, 'pages_turned'),
      });
    }
    const daily: ReadingDailyEntry[] = [];
    for (let i = 0; i < days; i++) {
      const day = shiftIsoDay(startDay, i);
      const entry = dailyMap.get(day);
      daily.push({ day, seconds: entry?.seconds ?? 0, pagesTurned: entry?.pagesTurned ?? 0 });
    }

    const totalsRow = this.#prepare(`
      SELECT COALESCE(SUM(seconds), 0) AS total_seconds,
             COALESCE(SUM(pages_turned), 0) AS total_pages
        FROM reading_daily`).get() as SqlRow;

    const allDays = (this.#prepare(`
      SELECT day FROM reading_daily GROUP BY day HAVING SUM(seconds) > 0 ORDER BY day ASC`).all() as SqlRow[])
      .map(row => text(row, 'day'));
    const daySet = new Set(allDays);

    let currentStreakDays = 0;
    let cursor = daySet.has(today) ? today : shiftIsoDay(today, -1);
    while (daySet.has(cursor)) {
      currentStreakDays += 1;
      cursor = shiftIsoDay(cursor, -1);
    }

    let longestStreakDays = 0;
    let run = 0;
    let prevDay = '';
    for (const day of allDays) {
      if (prevDay && shiftIsoDay(prevDay, 1) === day) run += 1;
      else run = 1;
      if (run > longestStreakDays) longestStreakDays = run;
      prevDay = day;
    }

    const bookCounts = this.#prepare(`
      SELECT
        SUM(CASE WHEN rs.page >= v.page_count AND v.page_count > 0 THEN 1 ELSE 0 END) AS finished_books,
        SUM(CASE WHEN rs.page >= 1 AND rs.page < v.page_count THEN 1 ELSE 0 END) AS active_books
      FROM books b
      JOIN versions v ON v.id = b.current_version_id
      JOIN reading_state rs ON rs.book_id = b.id
      WHERE b.published = 1`).get() as SqlRow;

    const topRows = this.#prepare(`
      SELECT rd.book_id, SUM(rd.seconds) AS total_seconds, MAX(rd.day) AS last_day,
             b.title, b.author, v.id AS version_id, v.format, v.page_count,
             rs.page AS reading_page
        FROM reading_daily rd
        JOIN books b ON b.id = rd.book_id
        JOIN versions v ON v.id = b.current_version_id
        LEFT JOIN reading_state rs ON rs.book_id = b.id
       WHERE b.published = 1
       GROUP BY rd.book_id
       ORDER BY total_seconds DESC, last_day DESC
       LIMIT 8`).all() as SqlRow[];

    const topBooks: ReadingTopBook[] = topRows.map(row => {
      const bookId = text(row, 'book_id');
      const versionId = text(row, 'version_id');
      return {
        bookId,
        title: text(row, 'title'),
        author: text(row, 'author'),
        format: (text(row, 'format') === 'epub' ? 'epub' : 'pdf') as DocumentFormat,
        coverUrl: `/api/books/${bookId}/cover?version=${versionId}`,
        totalSeconds: number(row, 'total_seconds'),
        lastReadDay: text(row, 'last_day'),
        currentPage: row.reading_page === null || row.reading_page === undefined ? undefined : number(row, 'reading_page'),
        pageCount: number(row, 'page_count'),
      };
    });

    let weekSeconds = 0;
    for (const entry of daily) {
      if (entry.day >= weekStart && entry.day <= today) weekSeconds += entry.seconds;
    }

    return {
      today,
      todaySeconds: dailyMap.get(today)?.seconds ?? 0,
      weekSeconds,
      totalSeconds: number(totalsRow, 'total_seconds'),
      totalPagesTurned: number(totalsRow, 'total_pages'),
      currentStreakDays,
      longestStreakDays,
      activeBooks: number(bookCounts, 'active_books'),
      finishedBooks: number(bookCounts, 'finished_books'),
      daily,
      topBooks,
    };
  }

  listBooksWithNotes(bookId?: string): Array<{
    book: LibraryBook;
    bookmarks: Bookmark[];
    annotations: Annotation[];
  }> {
    const books = bookId !== undefined
      ? (() => {
          const one = this.getBook(bookId);
          return one ? [one] : [];
        })()
      : (this.#prepare(`${BOOK_SELECT} ORDER BY b.added_at DESC, b.id ASC`).all() as SqlRow[]).map(bookFromRow);

    const results: Array<{ book: LibraryBook; bookmarks: Bookmark[]; annotations: Annotation[] }> = [];
    for (const book of books) {
      const bookmarks = this.listBookmarks(book.id);
      const annotations = this.listAnnotations(book.id);
      if (bookId !== undefined || bookmarks.length > 0 || annotations.length > 0) {
        results.push({ book, bookmarks, annotations });
      }
    }
    return results;
  }

  storageSnapshot(): {
    activeBookCount: number;
    activeVersionCount: number;
    historicalVersionCount: number;
    failedImportIds: string[];
    activeSha256s: string[];
  } {
    const bookCountRow = this.#prepare('SELECT COUNT(*) AS total FROM books').get() as SqlRow;
    const activeVerRow = this.#prepare(`
      SELECT COUNT(*) AS total FROM versions v
      WHERE EXISTS (SELECT 1 FROM books b WHERE b.current_version_id = v.id)`).get() as SqlRow;
    const histVerRow = this.#prepare(`
      SELECT COUNT(*) AS total FROM versions v
      WHERE NOT EXISTS (SELECT 1 FROM books b WHERE b.current_version_id = v.id)`).get() as SqlRow;
    const failedImportIds = (this.#prepare(`
      SELECT id FROM imports WHERE status IN ('failed', 'duplicate')`).all() as SqlRow[])
      .map(row => text(row, 'id'));
    const activeSha256s = (this.#prepare(`
      SELECT DISTINCT v.sha256 FROM books b
      JOIN versions v ON v.id = b.current_version_id`).all() as SqlRow[])
      .map(row => text(row, 'sha256'));
    return {
      activeBookCount: number(bookCountRow, 'total'),
      activeVersionCount: number(activeVerRow, 'total'),
      historicalVersionCount: number(histVerRow, 'total'),
      failedImportIds,
      activeSha256s,
    };
  }

  pruneStorageRecords(): {
    removedVersions: number;
    removedImports: number;
    activeSha256s: Set<string>;
    retainedIncomingFiles: Set<string>;
  } {
    return this.#transaction(() => {
      const verResult = this.#prepare(`
        DELETE FROM versions
        WHERE NOT EXISTS (SELECT 1 FROM books b WHERE b.current_version_id = versions.id)`).run();
      const impResult = this.#prepare(`
        DELETE FROM imports WHERE status IN ('failed', 'duplicate')`).run();
      const activeSha256s = new Set(
        (this.#prepare('SELECT DISTINCT sha256 FROM versions').all() as SqlRow[])
          .map(row => text(row, 'sha256')),
      );
      const retainedIncomingFiles = new Set(
        (this.#prepare(`SELECT id FROM imports WHERE status IN ('uploading', 'queued', 'processing')`).all() as SqlRow[])
          .flatMap(row => {
            const id = text(row, 'id');
            return [`${id}.pdf`, `${id}.part`];
          }),
      );
      return {
        removedVersions: Number(verResult.changes),
        removedImports: Number(impResult.changes),
        activeSha256s,
        retainedIncomingFiles,
      };
    });
  }

  close(): void {
    if (this.#closed) return;
    this.#closed = true;
    this.#stmts.clear();
    this.#db.close();
  }
}

