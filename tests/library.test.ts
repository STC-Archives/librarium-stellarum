import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { request as httpRequest } from 'node:http';
import { createHash } from 'node:crypto';
import type { Annotation, AnnotationReviewResult, AnnotationSearchResult, Bookmark, BookPage, ImportJob, LibraryBook, LibraryInfo, ReadingState, ReadingStatsSummary, StorageCleanupResult, StorageSummary } from '../library-contract.ts';

const sample = await readFile(new URL('../public/books/zh-0087_read.pdf', import.meta.url));
const damaged = await readFile(new URL('./fixtures/damaged.pdf', import.meta.url));
const single = await readFile(new URL('./fixtures/single.pdf', import.meta.url));

type Running = { base: string; token: string; close: () => Promise<void> };
async function start(dataDirectory: string): Promise<Running> {
  let implementation;
  try { implementation = await import('../server/http.ts'); }
  catch (error) { assert.fail(`Private library HTTP service is not implemented: ${String(error)}`); }
  const app = await implementation.createLibraryServer({ dataDirectory });
  await new Promise<void>(resolve => app.server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
  const info = await (await fetch(`${base}/api/library`)).json() as LibraryInfo;
  assert.equal(info.mode, 'local');
  return { base, token: info.token, close: app.close };
}
async function json<T>(app: Running, path: string, method = 'GET', body?: unknown): Promise<T> {
  const response = await fetch(`${app.base}${path}`, {
    method,
    headers: { 'X-Library-Token': app.token, 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const value = await response.json();
  assert.ok(response.ok, `${method} ${path}: ${response.status} ${JSON.stringify(value)}`);
  return value as T;
}
async function upload(app: Running, filename: string, content: Uint8Array, bookId?: string): Promise<ImportJob> {
  const job = await json<ImportJob>(app, '/api/imports', 'POST', { filename, bytes: content.byteLength, bookId });
  const response = await fetch(`${app.base}/api/imports/${job.id}/file`, {
    method: 'PUT', headers: { 'X-Library-Token': app.token, 'Content-Type': 'application/pdf' }, body: content as Uint8Array<ArrayBuffer>,
  });
  assert.ok(response.ok, `Upload ${filename}: ${response.status} ${await response.text()}`);
  const deadline = Date.now() + 30000;
  while (Date.now() < deadline) {
    const current = await json<ImportJob>(app, `/api/imports/${job.id}`);
    if (['ready', 'failed', 'duplicate'].includes(current.status)) return current;
    await new Promise(resolve => setTimeout(resolve, 25));
  }
  assert.fail(`Import ${filename} did not finish`);
}
async function isolated(run: (app: Running, directory: string) => Promise<void>) {
  const directory = await mkdtemp(join(tmpdir(), 'stellar-library-test-'));
  let app: Running | undefined;
  try { app = await start(directory); await run(app, directory); }
  finally { await app?.close(); await rm(directory, { recursive: true, force: true }); }
}

test('real PDF import starts as draft, preserves bytes, and publishes searchable metadata', async () => {
  await isolated(async app => {
    const job = await upload(app, '中文故事.pdf', sample);
    assert.equal(job.status, 'ready', job.error ?? '');
    const book = await json<LibraryBook>(app, `/api/books/${job.bookId}`);
    assert.equal(book.pageCount, 10);
    assert.equal(book.bytes, sample.byteLength);
    assert.equal(book.published, false);
    assert.equal((await json<BookPage>(app, '/api/books')).total, 0);
    const cover = await fetch(`${app.base}${book.coverUrl}`);
    assert.equal(cover.headers.get('content-type'), 'image/webp');
    assert.equal(Buffer.from(await cover.arrayBuffer()).subarray(0, 4).toString(), 'RIFF');
    assert.deepEqual(Buffer.from(await (await fetch(`${app.base}${book.fileUrl}`)).arrayBuffer()), sample);
    await json(app, `/api/books/${book.id}`, 'PATCH', { title: '银河中的中文阅读', collection: '文学', published: true });
    const result = await json<BookPage>(app, '/api/books?q=中文&collection=文学');
    assert.deepEqual(result.items.map(item => item.id), [book.id]);
    assert.deepEqual(result.collections, ['文学']);
    await json(app, `/api/books/${book.id}`, 'PATCH', { published: false });
    assert.equal((await json<BookPage>(app, '/api/books')).total, 0);
    assert.equal((await json<BookPage>(app, '/api/books?published=all')).total, 1);
  });
});

test('identical uploads report the existing book rather than creating another record', async () => {
  await isolated(async app => {
    const first = await upload(app, 'first.pdf', sample);
    const second = await upload(app, 'same-bytes.pdf', sample);
    assert.equal(second.status, 'duplicate');
    assert.equal(second.duplicateBookId, first.bookId);
    assert.equal((await json<BookPage>(app, '/api/books?published=all')).total, 1);
  });
});

test('one damaged document does not prevent the next queued PDF from being imported', async () => {
  await isolated(async app => {
    const [bad, good] = await Promise.all([upload(app, 'bad.pdf', damaged), upload(app, 'valid.pdf', single)]);
    assert.equal(bad.status, 'failed');
    assert.ok(bad.error);
    assert.equal(bad.canRetry, true);
    assert.equal(good.status, 'ready', good.error ?? '');
    assert.equal((await json<LibraryBook>(app, `/api/books/${good.bookId}`)).pageCount, 1);
  });
});

test('a failed replacement leaves the readable version unchanged; a successful replacement switches atomically', async () => {
  await isolated(async app => {
    const original = await upload(app, 'original.pdf', sample);
    const before = await json<LibraryBook>(app, `/api/books/${original.bookId}`);
    const failed = await upload(app, 'broken-replacement.pdf', damaged, before.id);
    assert.equal(failed.status, 'failed');
    const preserved = await json<LibraryBook>(app, `/api/books/${before.id}`);
    assert.equal(preserved.versionId, before.versionId);
    assert.equal(preserved.fileUrl, before.fileUrl);
    const replacement = await upload(app, 'replacement.pdf', single, before.id);
    assert.equal(replacement.status, 'ready', replacement.error ?? '');
    const after = await json<LibraryBook>(app, `/api/books/${before.id}`);
    assert.equal(after.id, before.id);
    assert.equal(after.title, before.title);
    assert.notEqual(after.versionId, before.versionId);
    assert.equal(after.pageCount, 1);
    assert.deepEqual(Buffer.from(await (await fetch(`${app.base}${before.fileUrl}`)).arrayBuffer()), sample);
  });
});

test('book IDs, edits and original bytes survive closing and reopening the service', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'stellar-library-restart-'));
  let app = await start(directory);
  try {
    const job = await upload(app, 'persistent.pdf', sample);
    await json(app, `/api/books/${job.bookId}`, 'PATCH', { title: '持久化书目', author: '测试作者', published: true });
    await app.close();
    app = await start(directory);
    const restored = await json<BookPage>(app, '/api/books?q=持久化');
    assert.equal(restored.items[0].id, job.bookId);
    assert.equal(restored.items[0].author, '测试作者');
    assert.deepEqual(Buffer.from(await (await fetch(`${app.base}${restored.items[0].fileUrl}`)).arrayBuffer()), sample);
  } finally { await app.close(); await rm(directory, { recursive: true, force: true }); }
});

test('PDF range responses serve the requested bytes and reject ranges outside the original', async () => {
  await isolated(async app => {
    const job = await upload(app, 'range.pdf', sample);
    const book = await json<LibraryBook>(app, `/api/books/${job.bookId}`);
    const range = await fetch(`${app.base}${book.fileUrl}`, { headers: { Range: 'bytes=10-29' } });
    assert.equal(range.status, 206);
    assert.equal(range.headers.get('content-range'), `bytes 10-29/${sample.byteLength}`);
    assert.deepEqual(Buffer.from(await range.arrayBuffer()), sample.subarray(10, 30));
    const suffix = await fetch(`${app.base}${book.fileUrl}`, { headers: { Range: 'bytes=-8' } });
    assert.equal(suffix.status, 206);
    assert.deepEqual(Buffer.from(await suffix.arrayBuffer()), sample.subarray(-8));
    const invalid = await fetch(`${app.base}${book.fileUrl}`, { headers: { Range: `bytes=${sample.byteLength}-` } });
    assert.equal(invalid.status, 416);
    assert.equal(invalid.headers.get('content-range'), `bytes */${sample.byteLength}`);
  });
});

test('external web origins and writes without the local session token cannot mutate the library', async () => {
  await isolated(async app => {
    const deniedRead = await fetch(`${app.base}/api/library`, { headers: { Origin: 'https://untrusted.example' } });
    assert.equal(deniedRead.status, 403);
    const deniedWrite = await fetch(`${app.base}/api/imports`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ filename: 'attack.pdf', bytes: 10 }),
    });
    assert.equal(deniedWrite.status, 403);
    const externalWrite = await fetch(`${app.base}/api/imports`, {
      method: 'POST', headers: { 'X-Library-Token': app.token, Origin: 'https://untrusted.example', 'Content-Type': 'application/json' },
      body: JSON.stringify({ filename: 'attack.pdf', bytes: 10 }),
    });
    assert.equal(externalWrite.status, 403);
    const imports = await json<{ total: number }>(app, '/api/imports');
    assert.equal(imports.total, 0);
  });
});

test('literal wildcard characters in metadata search do not match every book', async () => {
  await isolated(async app => {
    const job = await upload(app, 'wildcard.pdf', sample);
    await json(app, `/api/books/${job.bookId}`, 'PATCH', { title: '100%_完成', published: true });
    assert.equal((await json<BookPage>(app, '/api/books?q=%25_')).total, 1);
    assert.equal((await json<BookPage>(app, '/api/books?q=missing%25_')).total, 0);
  });
});

test('a second instance cannot recover or alter a live library data directory', async () => {
  await isolated(async (app, directory) => {
    const job = await json<ImportJob>(app, '/api/imports', 'POST', { filename: 'waiting.pdf', bytes: sample.byteLength });
    const { createLibraryServer } = await import('../server/http.ts');
    let second: Awaited<ReturnType<typeof createLibraryServer>> | undefined;
    let failure: unknown;
    try { second = await createLibraryServer({ dataDirectory: directory }); }
    catch (error) { failure = error; }
    finally { await second?.close(); }
    assert.ok(failure instanceof Error, 'Second instance must reject the data directory before recovery');
    assert.equal((await json<ImportJob>(app, `/api/imports/${job.id}`)).status, 'uploading');
  });
});

test('a concurrent PUT is rejected without deleting the upload already receiving bytes', async () => {
  await isolated(async (app, directory) => {
    const job = await json<ImportJob>(app, '/api/imports', 'POST', { filename: 'concurrent.pdf', bytes: sample.byteLength });
    const completed = Promise.withResolvers<number>();
    const uploadRequest = httpRequest(`${app.base}/api/imports/${job.id}/file`, {
      method: 'PUT', headers: { 'X-Library-Token': app.token, 'Content-Type': 'application/pdf', 'Content-Length': sample.byteLength },
    }, response => { response.resume(); response.once('end', () => completed.resolve(response.statusCode ?? 0)); });
    uploadRequest.once('error', completed.reject);
    uploadRequest.write(sample.subarray(0, 100));
    try {
      const deadline = Date.now() + 5000;
      let receiving = false;
      while (Date.now() < deadline) {
        receiving = await stat(join(directory, 'incoming', `${job.id}.part`)).then(file => file.size >= 100, () => false);
        if (receiving) break;
        await new Promise(resolve => setTimeout(resolve, 10));
      }
      assert.ok(receiving, 'First upload must be receiving bytes before the second request');
      const competing = await fetch(`${app.base}/api/imports/${job.id}/file`, {
        method: 'PUT', headers: { 'X-Library-Token': app.token, 'Content-Type': 'application/pdf' }, body: sample,
      });
      uploadRequest.end(sample.subarray(100));
      const firstStatus = await completed.promise;
      assert.equal(competing.status, 409);
      assert.equal(firstStatus, 200);
      const deadlineReady = Date.now() + 30000;
      let final = await json<ImportJob>(app, `/api/imports/${job.id}`);
      while (!['ready', 'failed'].includes(final.status) && Date.now() < deadlineReady) {
        await new Promise(resolve => setTimeout(resolve, 20));
        final = await json<ImportJob>(app, `/api/imports/${job.id}`);
      }
      assert.equal(final.status, 'ready', final.error ?? '');
    } finally { uploadRequest.destroy(); }
  });
});

test('PDF headers accepted by PDF.js within the first kilobyte can be imported without changing the bytes', async () => {
  await isolated(async app => {
    const original = Buffer.concat([Buffer.from('\n'), sample]);
    const job = await upload(app, 'prefixed.pdf', original);
    assert.equal(job.status, 'ready', job.error ?? '');
    const book = await json<LibraryBook>(app, `/api/books/${job.bookId}`);
    assert.equal(book.pageCount, 10);
    assert.deepEqual(Buffer.from(await (await fetch(`${app.base}${book.fileUrl}`)).arrayBuffer()), original);
  });
});

test('restart resumes a processing task even when a crash left partial artifact files', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'stellar-library-recovery-'));
  let app: Running | undefined;
  try {
    app = await start(directory);
    await app.close();
    const { LibraryStore } = await import('../server/store.ts');
    const store = new LibraryStore(join(directory, 'library.sqlite'));
    const job = store.createImport('recovered.pdf', sample.byteLength);
    const hash = createHash('sha256').update(sample).digest('hex');
    store.completeUpload(job.id, hash, sample.byteLength);
    store.markProcessing(job.id);
    store.close();
    const objectDirectory = join(directory, 'objects', hash);
    const derivedDirectory = join(directory, 'derived', hash);
    await mkdir(objectDirectory, { recursive: true });
    await mkdir(derivedDirectory, { recursive: true });
    await writeFile(join(directory, 'incoming', `${job.id}.pdf`), sample);
    await writeFile(join(objectDirectory, `original.${job.id}.tmp`), 'interrupted write');
    await writeFile(join(derivedDirectory, `cover.webp.${job.id}.tmp`), 'interrupted write');
    await writeFile(join(derivedDirectory, `text.json.${job.id}.tmp`), 'interrupted write');
    app = await start(directory);
    const deadline = Date.now() + 30000;
    let final = await json<ImportJob>(app, `/api/imports/${job.id}`);
    while (!['ready', 'failed'].includes(final.status) && Date.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, 25));
      final = await json<ImportJob>(app, `/api/imports/${job.id}`);
    }
    assert.equal(final.status, 'ready', final.error ?? '');
    const book = await json<LibraryBook>(app, `/api/books/${final.bookId}`);
    assert.deepEqual(Buffer.from(await (await fetch(`${app.base}${book.fileUrl}`)).arrayBuffer()), sample);
  } finally { await app?.close(); await rm(directory, { recursive: true, force: true }); }
});

function dimensionPdf(width: number, height: number): Uint8Array {
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${width} ${height}] /Resources << >> /Contents 4 0 R >>`,
    '<< /Length 0 >>\nstream\n\nendstream',
  ];
  let document = '%PDF-1.4\n';
  const offsets = [0];
  for (const [index, object] of objects.entries()) {
    offsets.push(Buffer.byteLength(document));
    document += `${index + 1} 0 obj\n${object}\nendobj\n`;
  }
  const xref = Buffer.byteLength(document);
  document += `xref\n0 5\n0000000000 65535 f \n${offsets.slice(1).map(offset => `${String(offset).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size 5 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(document);
}

test('documents outside 3D reader dimensional bounds are not marked ready by ingestion', async () => {
  await isolated(async app => {
    for (const [width, height] of [[15000, 3000], [8000, 100], [0.5, 1]]) {
      const job = await upload(app, `bounds-${width}-${height}.pdf`, dimensionPdf(width, height));
      assert.equal(job.status, 'failed', `${width}×${height} must not be offered as a readable book`);
      assert.ok(job.error);
    }
    assert.equal((await json<BookPage>(app, '/api/books?published=all')).total, 0);
  });
});

test('reading progress, bookmarks, and in-book text search persist across requests', async () => {
  await isolated(async app => {
    const job = await upload(app, 'zh-0087_read.pdf', sample);
    assert.equal(job.status, 'ready', job.error ?? '');
    const bookId = job.bookId!;

    const initial = await json<{ bookId: string; page: number; layout: string; zoom: number }>(app, `/api/books/${bookId}/reading`);
    assert.equal(initial.page, 1);
    assert.equal(initial.layout, 'auto');

    const saved = await json<{ bookId: string; page: number; layout: string; zoom: number }>(
      app, `/api/books/${bookId}/reading`, 'PUT', { page: 6, layout: 'single', zoom: 1.5 },
    );
    assert.equal(saved.page, 6);
    assert.equal(saved.layout, 'single');
    assert.equal(saved.zoom, 1.5);

    const outOfRange = await fetch(`${app.base}/api/books/${bookId}/reading`, {
      method: 'PUT',
      headers: { 'X-Library-Token': app.token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ page: 999, layout: 'single', zoom: 1 }),
    });
    assert.equal(outOfRange.status, 400);

    const mark = await json<{ id: string; page: number; label: string }>(
      app, `/api/books/${bookId}/bookmarks`, 'POST', { page: 4, label: '重点段落' },
    );
    assert.equal(mark.page, 4);
    assert.equal(mark.label, '重点段落');

    const marks = await json<Array<{ id: string; page: number }>>(app, `/api/books/${bookId}/bookmarks`);
    assert.equal(marks.length, 1);
    assert.equal(marks[0].id, mark.id);

    const removed = await fetch(`${app.base}/api/books/${bookId}/bookmarks/${mark.id}`, {
      method: 'DELETE',
      headers: { 'X-Library-Token': app.token },
    });
    assert.equal(removed.status, 204);
    assert.equal((await json<Array<unknown>>(app, `/api/books/${bookId}/bookmarks`)).length, 0);

    const search = await json<{ textAvailable: boolean; matches: Array<{ page: number; snippet: string }> }>(
      app,
      `/api/books/${bookId}/search?q=${encodeURIComponent('看书')}`,
    );
    assert.equal(search.textAvailable, true);
    assert.ok(search.matches.length >= 1);
    assert.ok(search.matches.some(match => match.snippet.includes('看书')));
  });
});

test('batch updates and book deletion clean up orphan objects and derived files', async () => {
  await isolated(async (app, dir) => {
    const first = await upload(app, 'first.pdf', sample);
    const second = await upload(app, 'second.pdf', single);
    assert.equal(first.status, 'ready');
    assert.equal(second.status, 'ready');
    const firstBook = await json<LibraryBook>(app, `/api/books/${first.bookId}`);
    const secondBook = await json<LibraryBook>(app, `/api/books/${second.bookId}`);

    const batch = await json<{ updated: number }>(app, '/api/books/batch', 'POST', {
      ids: [firstBook.id, secondBook.id],
      collection: '科幻经典',
      published: true,
    });
    assert.equal(batch.updated, 2);
    const listed = await json<BookPage>(app, '/api/books?published=true&collection=%E7%A7%91%E5%B9%BB%E7%BB%8F%E5%85%B8');
    assert.equal(listed.total, 2);

    const deleted = await fetch(`${app.base}/api/books/${firstBook.id}`, {
      method: 'DELETE',
      headers: { 'X-Library-Token': app.token },
    });
    assert.equal(deleted.status, 204);
    assert.equal((await fetch(`${app.base}/api/books/${firstBook.id}`)).status, 404);
    await assert.rejects(() => stat(join(dir, 'objects', firstBook.sha256)));
    await assert.rejects(() => stat(join(dir, 'derived', firstBook.sha256)));
    const remainingObject = await stat(join(dir, 'objects', secondBook.sha256, 'original.pdf'));
    assert.equal(remainingObject.isFile(), true);
  });
});

test('annotations CRUD persists highlight rects, notes, and colors', async () => {
  await isolated(async app => {
    const job = await upload(app, 'annotated.pdf', sample);
    assert.equal(job.status, 'ready');
    const bookId = job.bookId!;

    const created = await json<{ id: string; page: number; quote: string; note: string; color: string; rects: Array<{ x: number }> }>(
      app, `/api/books/${bookId}/annotations`, 'POST', {
        page: 2,
        rects: [{ x: 0.1, y: 0.2, w: 0.4, h: 0.05 }],
        quote: '我喜欢看书',
        note: '开篇第一句',
        color: 'cyan',
      },
    );
    assert.equal(created.color, 'cyan');
    assert.equal(created.rects.length, 1);

    const updated = await json<{ id: string; note: string; color: string }>(
      app, `/api/books/${bookId}/annotations/${created.id}`, 'PATCH', { note: '修改后的笔记', color: 'rose' },
    );
    assert.equal(updated.note, '修改后的笔记');
    assert.equal(updated.color, 'rose');

    const listed = await json<Array<{ id: string }>>(app, `/api/books/${bookId}/annotations`);
    assert.equal(listed.length, 1);

    const deleted = await fetch(`${app.base}/api/books/${bookId}/annotations/${created.id}`, {
      method: 'DELETE',
      headers: { 'X-Library-Token': app.token },
    });
    assert.equal(deleted.status, 204);
    assert.equal((await json<Array<unknown>>(app, `/api/books/${bookId}/annotations`)).length, 0);
  });
});

test('cross-book FTS5 search finds 2-char and 3-char CJK queries and cleans up on delete', async () => {
  await isolated(async app => {
    const job = await upload(app, 'fts-sample.pdf', sample);
    assert.equal(job.status, 'ready');
    const bookId = job.bookId!;
    await json<LibraryBook>(app, `/api/books/${bookId}`, 'PATCH', { published: true, collection: '测试书架' });

    const shortSearch = await json<{ hits: Array<{ bookId: string; page: number; snippet: string }> }>(
      app, `/api/search?q=${encodeURIComponent('看书')}`,
    );
    assert.ok(shortSearch.hits.some(hit => hit.bookId === bookId && hit.snippet.includes('看书')));

    const trigramSearch = await json<{ hits: Array<{ bookId: string; page: number; snippet: string }> }>(
      app, `/api/search?q=${encodeURIComponent('喜欢看')}&collection=${encodeURIComponent('测试书架')}`,
    );
    assert.ok(trigramSearch.hits.some(hit => hit.bookId === bookId && hit.snippet.includes('喜欢看')));

    const del = await fetch(`${app.base}/api/books/${bookId}`, {
      method: 'DELETE',
      headers: { 'X-Library-Token': app.token },
    });
    assert.equal(del.status, 204);

    const afterDelete = await json<{ hits: Array<{ bookId: string }> }>(
      app, `/api/search?q=${encodeURIComponent('喜欢看')}`,
    );
    assert.equal(afterDelete.hits.length, 0);
  });
});

function buildStoredZip(files: Array<{ name: string; content: string | Buffer }>): Buffer {
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;

  for (const file of files) {
    const nameBytes = Buffer.from(file.name, 'utf8');
    const dataBytes = Buffer.isBuffer(file.content) ? file.content : Buffer.from(file.content, 'utf8');

    const local = Buffer.alloc(30 + nameBytes.length);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0, 6);
    local.writeUInt16LE(0, 8); // stored (no compression)
    local.writeUInt32LE(0, 14);
    local.writeUInt32LE(dataBytes.length, 18);
    local.writeUInt32LE(dataBytes.length, 22);
    local.writeUInt16LE(nameBytes.length, 26);
    local.writeUInt16LE(0, 28);
    nameBytes.copy(local, 30);

    const central = Buffer.alloc(46 + nameBytes.length);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0, 8);
    central.writeUInt16LE(0, 10);
    central.writeUInt32LE(0, 16);
    central.writeUInt32LE(dataBytes.length, 20);
    central.writeUInt32LE(dataBytes.length, 24);
    central.writeUInt16LE(nameBytes.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt32LE(offset, 42);
    nameBytes.copy(central, 46);

    localParts.push(local, dataBytes);
    centralParts.push(central);
    offset += local.length + dataBytes.length;
  }

  const centralDir = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(centralDir.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);
  return Buffer.concat([...localParts, centralDir, eocd]);
}

const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64',
);

function makeSampleEpub(unsafePath = false): Buffer {
  return buildStoredZip([
    { name: 'mimetype', content: 'application/epub+zip' },
    {
      name: 'META-INF/container.xml',
      content: '<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>',
    },
    {
      name: 'OEBPS/content.opf',
      content: `<?xml version="1.0" encoding="utf-8"?>
        <package xmlns="http://www.idpf.org/2007/opf" version="3.0">
          <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
            <dc:title>星际航行手记</dc:title>
            <dc:creator>林远航</dc:creator>
            <dc:language>zh-CN</dc:language>
          </metadata>
          <manifest>
            <item id="ch1" href="ch1.xhtml" media-type="application/xhtml+xml"/>
            <item id="ch2" href="ch2.xhtml" media-type="application/xhtml+xml"/>
            <item id="img1" href="images/star-chart.png" media-type="image/png"/>
          </manifest>
          <spine><itemref idref="ch1"/><itemref idref="ch2"/></spine>
        </package>`,
    },
    { name: 'OEBPS/images/star-chart.png', content: TINY_PNG },
    {
      name: unsafePath ? '../evil.xhtml' : 'OEBPS/ch1.xhtml',
      content: '<html><body><h1>第一章 启航</h1><p>跃迁引擎在静默星海点亮。</p><figure><img src="images/star-chart.png" alt="星图示意" onerror="alert(1)"/><figcaption>第一航区星图</figcaption></figure><img src="https://evil.example/track.png"/><table><thead><tr><th>航段</th><th colspan="2">坐标</th></tr></thead><tbody><tr><td>Alpha</td><td>12.4</td><td>88.1</td></tr></tbody></table><script>alert(1)</script></body></html>',
    },
    {
      name: 'OEBPS/ch2.xhtml',
      content: '<html><body><h1>第二章 回声</h1><p>我们在遥远轨道收到了来自地球的电报。</p></body></html>',
    },
  ]);
}

test('EPUB ingestion extracts sanitized chapters, embedded images, tables, FTS5 index, and rejects Zip Slip', async () => {
  await isolated(async app => {
    const validJob = await upload(app, 'voyage.epub', makeSampleEpub(false));
    assert.equal(validJob.status, 'ready', validJob.error ?? '');
    const book = await json<LibraryBook>(app, `/api/books/${validJob.bookId}`);
    assert.equal(book.format, 'epub');
    assert.equal(book.title, '星际航行手记');
    assert.equal(book.author, '林远航');
    assert.equal(book.pageCount, 2);

    const epub = await json<{ chapters: Array<{ index: number; title: string; html: string }> }>(
      app, `/api/books/${book.id}/epub`,
    );
    assert.equal(epub.chapters.length, 2);
    assert.equal(epub.chapters[0].title, '第一章 启航');
    assert.ok(!epub.chapters[0].html.includes('<script>'));
    assert.ok(!epub.chapters[0].html.includes('onerror'));
    assert.ok(!epub.chapters[0].html.includes('evil.example'));
    assert.match(epub.chapters[0].html, /<img data-epub-asset="img-0001\.png" alt="星图示意" loading="lazy" \/>/u);
    assert.match(epub.chapters[0].html, /<table><thead><tr><th>航段<\/th><th colspan="2">坐标<\/th><\/tr><\/thead>/u);

    const mediaResp = await fetch(`${app.base}/api/books/${book.id}/media/img-0001.png?version=${book.versionId}`);
    assert.equal(mediaResp.status, 200);
    assert.equal(mediaResp.headers.get('content-type'), 'image/png');
    assert.deepEqual(Buffer.from(await mediaResp.arrayBuffer()), TINY_PNG);

    const invalidMediaResp = await fetch(`${app.base}/api/books/${book.id}/media/..%2Fepub.json`);
    assert.equal(invalidMediaResp.status, 400);

    await json<LibraryBook>(app, `/api/books/${book.id}`, 'PATCH', { published: true });
    const fts = await json<{ hits: Array<{ bookId: string; page: number }> }>(
      app, `/api/search?q=${encodeURIComponent('跃迁引擎')}`,
    );
    assert.ok(fts.hits.some(hit => hit.bookId === book.id && hit.page === 1));

    const badJob = await upload(app, 'evil.epub', makeSampleEpub(true));
    assert.equal(badJob.status, 'failed');
    assert.match(badJob.error ?? '', /unsafe path traversal/i);
  });
});

test('Markdown notes export covers single EPUB/PDF book and full library', async () => {
  await isolated(async app => {
    const pdfJob = await upload(app, 'book.pdf', sample);
    const epubJob = await upload(app, 'voyage.epub', makeSampleEpub(false));
    assert.equal(pdfJob.status, 'ready');
    assert.equal(epubJob.status, 'ready');
    const pdfId = pdfJob.bookId!;
    const epubId = epubJob.bookId!;

    await json<Bookmark>(app, `/api/books/${epubId}/bookmarks`, 'POST', { page: 1, label: '启航节点' });
    await json<Annotation>(app, `/api/books/${epubId}/annotations`, 'POST', {
      page: 1,
      rects: [{ x: 0, y: 0, w: 1, h: 0.04 }],
      quote: '跃迁引擎在静默星海点亮。',
      note: '关键设定',
      color: 'cyan',
    });
    await json<Annotation>(app, `/api/books/${pdfId}/annotations`, 'POST', {
      page: 2,
      rects: [{ x: 0.1, y: 0.2, w: 0.5, h: 0.05 }],
      quote: '测试摘录片段',
      note: 'PDF 批注',
      color: 'gold',
    });

    const singleResp = await fetch(`${app.base}/api/notes/export?bookId=${encodeURIComponent(epubId)}`);
    assert.equal(singleResp.status, 200);
    assert.match(singleResp.headers.get('content-type') ?? '', /text\/markdown/u);
    const singleMd = await singleResp.text();
    assert.match(singleMd, /# 星际航行手记/u);
    assert.match(singleMd, /第 1 章：启航节点/u);
    assert.match(singleMd, /跃迁引擎在静默星海点亮。/u);
    assert.match(singleMd, /关键设定/u);

    const allResp = await fetch(`${app.base}/api/notes/export`);
    assert.equal(allResp.status, 200);
    const allMd = await allResp.text();
    assert.match(allMd, /共 2 本含标注或书签藏书/u);
    assert.match(allMd, /星际航行手记/u);
    assert.match(allMd, /测试摘录片段/u);
  });
});

test('Storage summary and cleanup reclaim historical versions and failed imports while keeping active books intact', async () => {
  await isolated(async (app, dir) => {
    const initialJob = await upload(app, 'v1.pdf', single);
    assert.equal(initialJob.status, 'ready');
    const bookId = initialJob.bookId!;
    const v1Book = await json<LibraryBook>(app, `/api/books/${bookId}`);

    const replaceJob = await upload(app, 'v2.pdf', sample, bookId);
    assert.equal(replaceJob.status, 'ready');
    const v2Book = await json<LibraryBook>(app, `/api/books/${bookId}`);
    assert.notEqual(v1Book.sha256, v2Book.sha256);

    const failedJob = await upload(app, 'damaged.pdf', damaged);
    assert.equal(failedJob.status, 'failed');

    const before = await json<StorageSummary>(app, '/api/storage');
    assert.equal(before.activeBookCount, 1);
    assert.equal(before.activeVersionCount, 1);
    assert.equal(before.historicalVersionCount, 1);
    assert.ok(before.failedImportCount >= 1);
    assert.ok(before.reclaimableBytes > 0);

    const cleanup = await json<StorageCleanupResult>(app, '/api/storage/cleanup', 'POST');
    assert.equal(cleanup.removedVersions, 1);
    assert.ok(cleanup.removedImports >= 1);
    assert.ok(cleanup.removedObjectDirs >= 1);
    assert.ok(cleanup.reclaimedBytes > 0);

    const after = await json<StorageSummary>(app, '/api/storage');
    assert.equal(after.historicalVersionCount, 0);
    assert.equal(after.failedImportCount, 0);
    assert.equal(after.reclaimableBytes, 0);

    // Active v2 original must still be readable; historical v1 object directory must be gone
    const activeFileResp = await fetch(`${app.base}${v2Book.fileUrl}`);
    assert.equal(activeFileResp.status, 200);
    assert.equal((await activeFileResp.arrayBuffer()).byteLength, sample.byteLength);
    await assert.rejects(stat(join(dir, 'objects', v1Book.sha256)));
  });
});

test('Book list joins reading progress/annotation counts and /api/annotations filters global highlights', async () => {
  await isolated(async app => {
    const epubJob = await upload(app, 'voyage.epub', makeSampleEpub(false));
    assert.equal(epubJob.status, 'ready');
    const bookId = epubJob.bookId!;
    await json<LibraryBook>(app, `/api/books/${bookId}`, 'PATCH', { published: true, collection: '星海馆藏' });
    await json<ReadingState>(app, `/api/books/${bookId}/reading`, 'PUT', { page: 2, layout: 'single', zoom: 1 });
    await json<Annotation>(app, `/api/books/${bookId}/annotations`, 'POST', {
      page: 1,
      rects: [{ x: 0, y: 0, w: 1, h: 0.04 }],
      quote: '跃迁引擎在静默星海点亮。',
      note: '星海笔记',
      color: 'mint',
    });
    await json<Annotation>(app, `/api/books/${bookId}/annotations`, 'POST', {
      page: 2,
      rects: [{ x: 0, y: 0, w: 1, h: 0.04 }],
      quote: '来自地球的电报',
      note: '回声记录',
      color: 'rose',
    });

    const listed = await json<BookPage>(app, '/api/books?published=true');
    const found = listed.items.find(b => b.id === bookId)!;
    assert.equal(found.readingPage, 2);
    assert.ok(found.readingUpdatedAt);
    assert.equal(found.annotationCount, 2);

    const mintHits = await json<AnnotationSearchResult>(app, '/api/annotations?color=mint');
    assert.equal(mintHits.items.length, 1);
    assert.equal(mintHits.items[0].quote, '跃迁引擎在静默星海点亮。');
    assert.equal(mintHits.items[0].format, 'epub');

    const queryHits = await json<AnnotationSearchResult>(app, `/api/annotations?q=${encodeURIComponent('回声记录')}&collection=${encodeURIComponent('星海馆藏')}`);
    assert.equal(queryHits.items.length, 1);
    assert.equal(queryHits.items[0].color, 'rose');
  });
});

test('HTTP layer negotiates compression, serves ETag 304 and immutable versioned cache headers, and allows pageSize up to 720', async () => {
  await isolated(async app => {
    const epubJob = await upload(app, 'voyage.epub', makeSampleEpub(false));
    assert.equal(epubJob.status, 'ready');
    const book = await json<LibraryBook>(app, `/api/books/${epubJob.bookId!}`);

    const coverResp = await fetch(`${app.base}${book.coverUrl}`);
    assert.equal(coverResp.status, 200);
    assert.match(coverResp.headers.get('cache-control') ?? '', /immutable/u);
    const coverEtag = coverResp.headers.get('etag');
    assert.ok(coverEtag);

    const cover304 = await fetch(`${app.base}${book.coverUrl}`, { headers: { 'If-None-Match': coverEtag! } });
    assert.equal(cover304.status, 304);

    const list720 = await json<BookPage>(app, '/api/books?published=all&page=1&pageSize=720');
    assert.equal(list720.pageSize, 720);

    // Verify q-value negotiation (gzip preferred when br;q=0)
    const gzipResp = await fetch(`${app.base}/api/books?published=all&page=1&pageSize=100`, {
      headers: { 'Accept-Encoding': 'br;q=0, gzip;q=0.9' },
    });
    assert.equal(gzipResp.status, 200);
    assert.equal(gzipResp.headers.get('content-encoding'), 'gzip');

    const identityResp = await fetch(`${app.base}/api/books?published=all&page=1&pageSize=100`, {
      headers: { 'Accept-Encoding': 'br;q=0, gzip;q=0' },
    });
    assert.equal(identityResp.status, 200);
    assert.equal(identityResp.headers.get('content-encoding'), null);
  });
});

test('Book list supports format, reading=active, and sort=recent|title|progress filters', async () => {
  await isolated(async app => {
    const pdfJob = await upload(app, 'alpha.pdf', sample);
    const epubJob = await upload(app, 'beta.epub', makeSampleEpub(false));
    assert.equal(pdfJob.status, 'ready');
    assert.equal(epubJob.status, 'ready');
    await json<LibraryBook>(app, `/api/books/${pdfJob.bookId!}`, 'PATCH', { published: true, title: 'Zeta PDF' });
    await json<LibraryBook>(app, `/api/books/${epubJob.bookId!}`, 'PATCH', { published: true, title: 'Alpha EPUB' });
    await json<ReadingState>(app, `/api/books/${epubJob.bookId!}/reading`, 'PUT', { page: 2, layout: 'single', zoom: 1 });

    const onlyEpub = await json<BookPage>(app, '/api/books?published=true&format=epub');
    assert.equal(onlyEpub.total, 1);
    assert.equal(onlyEpub.items[0].format, 'epub');

    const onlyActive = await json<BookPage>(app, '/api/books?published=true&reading=active');
    assert.equal(onlyActive.total, 1);
    assert.equal(onlyActive.items[0].id, epubJob.bookId!);

    const byTitle = await json<BookPage>(app, '/api/books?published=true&sort=title');
    assert.equal(byTitle.items[0].title, 'Alpha EPUB');

    const byProgress = await json<BookPage>(app, '/api/books?published=true&sort=progress');
    assert.equal(byProgress.items[0].id, epubJob.bookId!);
  });
});

test('Reading time tracking aggregates daily minutes and computes streaks', async () => {
  await isolated(async app => {
    const job = await upload(app, 'cosmos.pdf', sample);
    assert.equal(job.status, 'ready');
    const bookId = job.bookId!;
    await json<LibraryBook>(app, `/api/books/${bookId}`, 'PATCH', { published: true });

    await json(app, `/api/books/${bookId}/reading-time`, 'POST', { day: '2026-12-06', seconds: 120, pagesTurned: 4 });
    await json(app, `/api/books/${bookId}/reading-time`, 'POST', { day: '2026-12-07', seconds: 300, pagesTurned: 10 });
    const ack = await json<{ ok: boolean; totalBookSeconds: number }>(
      app,
      `/api/books/${bookId}/reading-time`,
      'POST',
      { day: '2026-12-08', seconds: 999, pagesTurned: 5 },
    );
    assert.equal(ack.ok, true);
    assert.equal(ack.totalBookSeconds, 1020);

    const stats = await json<ReadingStatsSummary>(app, '/api/reading/stats?days=14&today=2026-12-08');
    assert.equal(stats.todaySeconds, 600);
    assert.equal(stats.weekSeconds, 1020);
    assert.equal(stats.totalSeconds, 1020);
    assert.equal(stats.totalPagesTurned, 19);
    assert.equal(stats.currentStreakDays, 3);
    assert.equal(stats.longestStreakDays, 3);
    assert.equal(stats.daily.length, 14);
    assert.equal(stats.topBooks[0]?.bookId, bookId);

    const statsNextDay = await json<ReadingStatsSummary>(app, '/api/reading/stats?days=14&today=2026-12-09');
    assert.equal(statsNextDay.todaySeconds, 0);
    assert.equal(statsNextDay.currentStreakDays, 3);
  });
});

test('Annotation tags normalize, filter, export to Markdown, and power review queue', async () => {
  await isolated(async app => {
    const epubJob = await upload(app, 'notes.epub', makeSampleEpub(false));
    assert.equal(epubJob.status, 'ready');
    const bookId = epubJob.bookId!;
    await json<LibraryBook>(app, `/api/books/${bookId}`, 'PATCH', { published: true });

    const a1 = await json<Annotation>(app, `/api/books/${bookId}/annotations`, 'POST', {
      page: 1,
      rects: [{ x: 0, y: 0, w: 1, h: 0.04 }],
      quote: '群星在静默中运转。',
      note: '开篇意象',
      color: 'gold',
      tags: ['#宇宙学', ' 哲学 ', '宇宙学', 'Philosophy'],
    });
    assert.deepEqual(a1.tags, ['宇宙学', '哲学', 'philosophy']);

    const a2 = await json<Annotation>(app, `/api/books/${bookId}/annotations`, 'POST', {
      page: 2,
      rects: [{ x: 0, y: 0, w: 1, h: 0.04 }],
      quote: '观测者改变了测量结果。',
      note: '',
      color: 'cyan',
      tags: ['量子'],
    });

    const filtered = await json<AnnotationSearchResult>(app, `/api/annotations?tag=${encodeURIComponent('宇宙学')}`);
    assert.equal(filtered.items.length, 1);
    assert.equal(filtered.items[0].id, a1.id);
    assert.ok(filtered.availableTags.some(t => t.tag === '宇宙学' && t.count === 1));

    const mdResp = await fetch(`${app.base}/api/notes/export?tag=${encodeURIComponent('宇宙学')}`);
    assert.equal(mdResp.status, 200);
    const md = await mdResp.text();
    assert.match(md, /群星在静默中运转/u);
    assert.doesNotMatch(md, /观测者改变了测量结果/u);
    assert.match(md, /`#宇宙学`/u);

    const utcToday = new Date().toISOString().slice(0, 10);
    const review1 = await json<AnnotationReviewResult>(app, `/api/annotations/review?limit=1&today=${utcToday}`);
    assert.equal(review1.items.length, 1);
    assert.equal(review1.totalMatching, 2);
    assert.equal(review1.reviewedToday, 0);

    const reviewed = await json<Annotation>(app, `/api/books/${bookId}/annotations/${a1.id}/review`, 'POST', {});
    assert.ok(reviewed.reviewedAt);

    const review2 = await json<AnnotationReviewResult>(app, `/api/annotations/review?limit=1&today=${utcToday}`);
    assert.equal(review2.items[0]?.id, a2.id);
    assert.equal(review2.reviewedToday, 1);
  });
});
