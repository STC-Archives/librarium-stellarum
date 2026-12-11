import type { Annotation, AnnotationCreate, AnnotationReviewResult, AnnotationSearchResult, AnnotationUpdate, BatchBookResult, BatchBookUpdate, Bookmark, BookPage, BookQuery, BookSearchResult, BookUpdate, EpubBookContent, FullTextSearchResult, ImportJob, ImportPage, ImportRequest, LibraryBook, LibraryInfo, ReadingState, ReadingStateUpdate, ReadingStatsSummary, ReadingTimeAck, ReadingTimeReport, StorageCleanupResult, StorageSummary } from './library-contract';

const SERVICE_HINT = '本地书库服务未连接。请运行 npm run dev，或 npm run build 后运行 npm start。';
export function localDateString(date = new Date()): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

async function decode<T>(response: Response): Promise<T> {
  if (!(response.headers.get('content-type') ?? '').includes('application/json')) throw new Error(SERVICE_HINT);
  const value = await response.json();
  if (!response.ok) throw new Error(value.error ?? `书库请求失败（${response.status}）。`);
  return value as T;
}

/** Same-origin client. Files are uploaded as binary streams, never embedded in JSON. */
export class LibraryClient {
  private session: LibraryInfo | null = null;

  async info(): Promise<LibraryInfo> {
    try {
      const response = await fetch('/api/library', { cache: 'no-store' });
      const value = await decode<LibraryInfo>(response);
      if (value.mode !== 'local' || !value.token) throw new Error(SERVICE_HINT);
      this.session = value;
      return value;
    } catch (error) {
      if (error instanceof TypeError) throw new Error(SERVICE_HINT);
      throw error;
    }
  }

  private async request<T>(path: string, method = 'GET', body?: unknown, cache: RequestCache = 'no-store', keepalive = false): Promise<T> {
    const headers: Record<string, string> = {};
    if (method !== 'GET') {
      this.session ??= await this.info();
      headers['X-Library-Token'] = this.session.token;
      headers['Content-Type'] = 'application/json';
    }
    try {
      return await decode<T>(await fetch(`/api/${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), cache, keepalive }));
    } catch (error) {
      if (error instanceof TypeError) throw new Error(SERVICE_HINT);
      throw error;
    }
  }

  books(query: BookQuery = {}) {
    const search = new URLSearchParams();
    for (const [key, value] of Object.entries(query)) if (value !== undefined && value !== '') search.set(key, String(value));
    return this.request<BookPage>(`books?${search}`);
  }

  book(id: string) { return this.request<LibraryBook>(`books/${encodeURIComponent(id)}`); }
  epubContent(id: string, versionId?: string) {
    const query = versionId ? `?version=${encodeURIComponent(versionId)}` : '';
    return this.request<EpubBookContent>(`books/${encodeURIComponent(id)}/epub${query}`, 'GET', undefined, versionId ? 'default' : 'no-store');
  }
  updateBook(id: string, patch: BookUpdate) { return this.request<LibraryBook>(`books/${encodeURIComponent(id)}`, 'PATCH', patch); }
  async deleteBook(id: string): Promise<void> {
    this.session ??= await this.info();
    const response = await fetch(`/api/books/${encodeURIComponent(id)}`, {
      method: 'DELETE',
      headers: { 'X-Library-Token': this.session.token },
      cache: 'no-store',
    });
    if (!response.ok) throw new Error(`删除书籍失败（${response.status}）。`);
  }
  batchUpdateBooks(update: BatchBookUpdate) {
    return this.request<BatchBookResult>('books/batch', 'POST', update);
  }
  readingState(id: string) { return this.request<ReadingState>(`books/${encodeURIComponent(id)}/reading`); }
  saveReadingState(id: string, state: ReadingStateUpdate) { return this.request<ReadingState>(`books/${encodeURIComponent(id)}/reading`, 'PUT', state); }
  bookmarks(id: string) { return this.request<Bookmark[]>(`books/${encodeURIComponent(id)}/bookmarks`); }
  addBookmark(id: string, page: number, label?: string) { return this.request<Bookmark>(`books/${encodeURIComponent(id)}/bookmarks`, 'POST', { page, label }); }
  async deleteBookmark(id: string, bookmarkId: string): Promise<void> {
    this.session ??= await this.info();
    const response = await fetch(`/api/books/${encodeURIComponent(id)}/bookmarks/${encodeURIComponent(bookmarkId)}`, {
      method: 'DELETE',
      headers: { 'X-Library-Token': this.session.token },
      cache: 'no-store',
    });
    if (!response.ok) throw new Error(`删除书签失败（${response.status}）。`);
  }
  annotations(id: string) { return this.request<Annotation[]>(`books/${encodeURIComponent(id)}/annotations`); }
  addAnnotation(id: string, input: AnnotationCreate) { return this.request<Annotation>(`books/${encodeURIComponent(id)}/annotations`, 'POST', input); }
  updateAnnotation(id: string, annotationId: string, patch: AnnotationUpdate) {
    return this.request<Annotation>(`books/${encodeURIComponent(id)}/annotations/${encodeURIComponent(annotationId)}`, 'PATCH', patch);
  }
  async deleteAnnotation(id: string, annotationId: string): Promise<void> {
    this.session ??= await this.info();
    const response = await fetch(`/api/books/${encodeURIComponent(id)}/annotations/${encodeURIComponent(annotationId)}`, {
      method: 'DELETE',
      headers: { 'X-Library-Token': this.session.token },
      cache: 'no-store',
    });
    if (!response.ok) throw new Error(`删除批注失败（${response.status}）。`);
  }
  searchBook(id: string, q: string) {
    const search = new URLSearchParams({ q });
    return this.request<BookSearchResult>(`books/${encodeURIComponent(id)}/search?${search}`);
  }
  searchFullText(q: string, collection = '') {
    const search = new URLSearchParams({ q });
    if (collection) search.set('collection', collection);
    return this.request<FullTextSearchResult>(`search?${search}`);
  }
  allAnnotations(options: { q?: string; color?: string; collection?: string; tag?: string; limit?: number } = {}) {
    const search = new URLSearchParams();
    if (options.q) search.set('q', options.q);
    if (options.color) search.set('color', options.color);
    if (options.collection) search.set('collection', options.collection);
    if (options.tag) search.set('tag', options.tag);
    if (options.limit) search.set('limit', String(options.limit));
    return this.request<AnnotationSearchResult>(`annotations?${search}`);
  }
  reviewAnnotations(options: { limit?: number; tag?: string; exclude?: string[] } = {}) {
    const search = new URLSearchParams();
    if (options.limit) search.set('limit', String(options.limit));
    if (options.tag) search.set('tag', options.tag);
    if (options.exclude?.length) search.set('exclude', options.exclude.join(','));
    search.set('today', localDateString());
    return this.request<AnnotationReviewResult>(`annotations/review?${search}`);
  }
  markAnnotationReviewed(bookId: string, annotationId: string) {
    return this.request<Annotation>(`books/${encodeURIComponent(bookId)}/annotations/${encodeURIComponent(annotationId)}/review`, 'POST', {});
  }
  recordReadingTime(bookId: string, report: ReadingTimeReport, keepalive = false) {
    return this.request<ReadingTimeAck>(`books/${encodeURIComponent(bookId)}/reading-time`, 'POST', report, 'no-store', keepalive);
  }
  readingStats(days = 84) {
    const search = new URLSearchParams({ days: String(days), today: localDateString() });
    return this.request<ReadingStatsSummary>(`reading/stats?${search}`);
  }
  storageSummary() {
    return this.request<StorageSummary>('storage');
  }
  cleanupStorage() {
    return this.request<StorageCleanupResult>('storage/cleanup', 'POST');
  }
  async exportNotesMarkdown(bookId?: string, tag?: string): Promise<string> {
    const search = new URLSearchParams();
    if (bookId) search.set('bookId', bookId);
    if (tag) search.set('tag', tag);
    const qs = search.toString();
    const response = await fetch(`/api/notes/export${qs ? `?${qs}` : ''}`, { cache: 'no-store' });
    if (!response.ok) {
      let detail = `导出书摘失败（${response.status}）。`;
      try {
        const parsed = await response.json();
        if (parsed?.error) detail = parsed.error;
      } catch {}
      throw new Error(detail);
    }
    return response.text();
  }
  imports(page = 1, pageSize = 50) { return this.request<ImportPage>(`imports?page=${page}&pageSize=${pageSize}`); }
  importJob(id: string) { return this.request<ImportJob>(`imports/${encodeURIComponent(id)}`); }
  createImport(request: ImportRequest) { return this.request<ImportJob>('imports', 'POST', request); }
  retry(id: string) { return this.request<ImportJob>(`imports/${encodeURIComponent(id)}/retry`, 'POST'); }

  async upload(id: string, file: File, onProgress?: (fraction: number) => void): Promise<ImportJob> {
    this.session ??= await this.info();
    const token = this.session.token;
    return new Promise((resolve, reject) => {
      const request = new XMLHttpRequest();
      request.open('PUT', `/api/imports/${encodeURIComponent(id)}/file`);
      request.setRequestHeader('X-Library-Token', token);
      request.setRequestHeader('Content-Type', file.name.toLowerCase().endsWith('.epub') ? 'application/epub+zip' : 'application/pdf');
      request.responseType = 'json';
      request.upload.addEventListener('progress', event => { if (event.lengthComputable) onProgress?.(event.loaded / event.total); });
      request.addEventListener('load', () => {
        if (request.status >= 200 && request.status < 300 && request.response?.id) { onProgress?.(1); resolve(request.response as ImportJob); }
        else reject(new Error(request.response?.error ?? `上传失败（${request.status}）。请检查服务连接。`));
      });
      request.addEventListener('error', () => reject(new Error(SERVICE_HINT)));
      request.addEventListener('abort', () => reject(new Error('上传已取消。')));
      request.send(file);
    });
  }
}
