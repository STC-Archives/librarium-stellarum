import { createCanvas, loadImage } from '@napi-rs/canvas';
import { readFile } from 'node:fs/promises';
import { inflateRawSync } from 'node:zlib';
import type { PdfMetadataCandidates, PdfProcessingResult } from './pdf-worker.ts';

const MAX_ZIP_ENTRIES = 2_000;
const MAX_UNCOMPRESSED_TOTAL = 80 * 1024 * 1024;
const MAX_CHAPTERS = 1_500;
const MAX_TEXT_CHARACTERS = 2_000_000;
const COVER_W = 384;
const COVER_H = 512;

export type EpubChapter = {
  index: number;
  title: string;
  html: string;
  text: string;
};

export type EpubContentDocument = {
  version: 1;
  chapters: Array<{ index: number; title: string; html: string }>;
};

export type EpubMediaAsset = {
  assetName: string;
  bytes: Buffer;
};

export type EpubProcessingResult = PdfProcessingResult & {
  epubJson: string;
  media: EpubMediaAsset[];
};

type ZipEntry = {
  name: string;
  method: number;
  compressedSize: number;
  uncompressedSize: number;
  localHeaderOffset: number;
};

function sanitizeZipPath(rawName: string): string {
  const normalized = rawName.replaceAll('\\', '/').replace(/^\/+/u, '');
  if (normalized.includes('\0')) throw new Error('EPUB contains an invalid filename');
  const parts = normalized.split('/');
  const resolved: string[] = [];
  for (const part of parts) {
    if (part === '' || part === '.') continue;
    if (part === '..') throw new Error('EPUB archive contains an unsafe path traversal entry');
    resolved.push(part);
  }
  return resolved.join('/');
}

function resolveRelativePath(baseFile: string, href: string): string {
  const cleanHref = decodeURIComponent(href.split('#', 1)[0].split('?', 1)[0]);
  const baseDir = baseFile.includes('/') ? baseFile.slice(0, baseFile.lastIndexOf('/')) : '';
  const combined = baseDir ? `${baseDir}/${cleanHref}` : cleanHref;
  return sanitizeZipPath(combined);
}

function parseZipEntries(buffer: Buffer): Map<string, ZipEntry> {
  // Locate End of Central Directory (0x06054b50) from the tail.
  let eocdOffset = -1;
  const searchStart = Math.max(0, buffer.byteLength - 65_557);
  for (let i = buffer.byteLength - 22; i >= searchStart; i--) {
    if (buffer.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset === -1) throw new Error('EPUB is not a valid ZIP archive');

  const entryCount = buffer.readUInt16LE(eocdOffset + 10);
  if (entryCount > MAX_ZIP_ENTRIES) throw new Error('EPUB contains too many archive entries');
  const cdOffset = buffer.readUInt32LE(eocdOffset + 16);
  const entries = new Map<string, ZipEntry>();
  let cursor = cdOffset;
  let totalUncompressed = 0;

  for (let i = 0; i < entryCount; i++) {
    if (cursor + 46 > buffer.byteLength || buffer.readUInt32LE(cursor) !== 0x02014b50) {
      throw new Error('EPUB central directory is corrupted');
    }
    const method = buffer.readUInt16LE(cursor + 10);
    const compressedSize = buffer.readUInt32LE(cursor + 20);
    const uncompressedSize = buffer.readUInt32LE(cursor + 24);
    const nameLen = buffer.readUInt16LE(cursor + 28);
    const extraLen = buffer.readUInt16LE(cursor + 30);
    const commentLen = buffer.readUInt16LE(cursor + 32);
    const localHeaderOffset = buffer.readUInt32LE(cursor + 42);
    const rawName = buffer.subarray(cursor + 46, cursor + 46 + nameLen).toString('utf8');
    cursor += 46 + nameLen + extraLen + commentLen;

    totalUncompressed += uncompressedSize;
    if (totalUncompressed > MAX_UNCOMPRESSED_TOTAL) {
      throw new Error('EPUB uncompressed content exceeds the safety limit');
    }
    if (!rawName.endsWith('/')) {
      const safePath = sanitizeZipPath(rawName);
      entries.set(safePath, { name: safePath, method, compressedSize, uncompressedSize, localHeaderOffset });
    }
  }
  return entries;
}

function readZipEntry(buffer: Buffer, entry: ZipEntry): Buffer {
  const offset = entry.localHeaderOffset;
  if (offset + 30 > buffer.byteLength || buffer.readUInt32LE(offset) !== 0x04034b50) {
    throw new Error('EPUB local file header is corrupted');
  }
  const nameLen = buffer.readUInt16LE(offset + 26);
  const extraLen = buffer.readUInt16LE(offset + 28);
  const dataStart = offset + 30 + nameLen + extraLen;
  const dataEnd = dataStart + entry.compressedSize;
  if (dataEnd > buffer.byteLength) throw new Error('EPUB entry extends past archive end');
  const slice = buffer.subarray(dataStart, dataEnd);
  if (entry.method === 0) return Buffer.from(slice);
  if (entry.method === 8) return inflateRawSync(slice);
  throw new Error(`EPUB uses unsupported ZIP compression method ${entry.method}`);
}

function decodeXmlEntities(text: string): string {
  return text
    .replace(/&lt;/gu, '<')
    .replace(/&gt;/gu, '>')
    .replace(/&quot;/gu, '"')
    .replace(/&apos;/gu, "'")
    .replace(/&#(\d+);/gu, (_, num) => String.fromCodePoint(Number(num)))
    .replace(/&#x([0-9a-f]+);/giu, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&amp;/gu, '&');
}

function firstTagText(xml: string, localName: string): string {
  const regex = new RegExp(`<(?:[a-z0-9_-]+:)?${localName}\\b[^>]*>([\\s\\S]*?)<\\/(?:[a-z0-9_-]+:)?${localName}>`, 'iu');
  const match = regex.exec(xml);
  if (!match) return '';
  return decodeXmlEntities(match[1].replace(/<[^>]+>/gu, '')).replace(/\s+/gu, ' ').trim();
}

function parseAttributes(tagText: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const regex = /([a-z0-9_:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/giu;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(tagText)) !== null) {
    attrs[match[1].toLowerCase()] = decodeXmlEntities(match[2] ?? match[3] ?? '');
  }
  return attrs;
}

const MAX_MEDIA_BYTES_PER_IMAGE = 8 * 1024 * 1024;
const MAX_MEDIA_TOTAL_BYTES = 48 * 1024 * 1024;
const ALLOWED_EPUB_TAGS: Record<string, true> = {
  p: true, h1: true, h2: true, h3: true, h4: true, blockquote: true,
  ul: true, ol: true, li: true, em: true, strong: true, b: true, i: true,
  br: true, hr: true, pre: true, code: true, section: true, article: true,
  div: true, figure: true, figcaption: true, table: true, thead: true,
  tbody: true, tr: true, th: true, td: true, caption: true, img: true,
};

function detectRasterExt(bytes: Buffer): '.png' | '.jpg' | '.gif' | '.webp' | null {
  if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return '.png';
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return '.jpg';
  if (bytes.length >= 6 && bytes.subarray(0, 6).toString('ascii').startsWith('GIF8')) return '.gif';
  if (bytes.length >= 12 && bytes.subarray(0, 4).toString('ascii') === 'RIFF' && bytes.subarray(8, 12).toString('ascii') === 'WEBP') return '.webp';
  return null;
}

function escapeAttr(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('"', '&quot;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
}

function sanitizeChapterHtml(
  rawHtml: string,
  chapterPath: string,
  resolveImageAsset: (chapterPath: string, rawSrc: string) => string | null,
): { title: string; html: string; text: string } {
  const title = firstTagText(rawHtml, 'h1') || firstTagText(rawHtml, 'h2') || firstTagText(rawHtml, 'title');
  const bodyMatch = /<body\b[^>]*>([\s\S]*?)<\/body>/iu.exec(rawHtml);
  let body = bodyMatch ? bodyMatch[1] : rawHtml;

  // Strip executable, embedded, or external-fetch tags before converting to safe reader HTML.
  body = body
    .replace(/<(script|style|iframe|object|embed|svg|math|form|input|button|link|meta)\b[\s\S]*?<\/\1>/giu, '')
    .replace(/<(script|style|iframe|object|embed|link|meta|audio|video|source)\b[^>]*\/?>/giu, '')
    .replace(/\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/giu, '');

  const safeHtml = body.replace(/<\/?([a-z0-9]+)\b([^>]*)>/giu, (full, tagName: string) => {
    const lower = tagName.toLowerCase();
    if (!ALLOWED_EPUB_TAGS[lower]) return '';
    if (full.startsWith('</')) {
      if (lower === 'br' || lower === 'hr' || lower === 'img') return '';
      return `</${lower}>`;
    }
    if (lower === 'br' || lower === 'hr') return `<${lower} />`;
    if (lower === 'img') {
      const attrs = parseAttributes(full);
      const rawSrc = (attrs.src ?? '').trim();
      if (!rawSrc || /^(?:https?:|data:|javascript:|blob:|\/\/)/iu.test(rawSrc)) return '';
      const assetName = resolveImageAsset(chapterPath, rawSrc);
      if (!assetName) return '';
      const alt = escapeAttr((attrs.alt ?? '').slice(0, 200));
      return `<img data-epub-asset="${assetName}" alt="${alt}" loading="lazy" />`;
    }
    if (lower === 'th' || lower === 'td') {
      const attrs = parseAttributes(full);
      const spanAttrs: string[] = [];
      for (const spanKey of ['colspan', 'rowspan'] as const) {
        const num = Number(attrs[spanKey]);
        if (Number.isInteger(num) && num >= 2 && num <= 20) spanAttrs.push(`${spanKey}="${num}"`);
      }
      return spanAttrs.length ? `<${lower} ${spanAttrs.join(' ')}>` : `<${lower}>`;
    }
    return `<${lower}>`;
  }).trim();

  const plainText = decodeXmlEntities(
    safeHtml
      .replace(/<br\s*\/?>/giu, '\n')
      .replace(/<\/(p|div|h[1-4]|li|blockquote|tr|figcaption|caption)>/giu, '\n')
      .replace(/<\/(th|td)>/giu, '\t')
      .replace(/<[^>]+>/gu, ''),
  )
    .replace(/[ \t]+/gu, ' ')
    .replace(/\n{3,}/gu, '\n\n')
    .trim();

  return { title, html: safeHtml || (plainText ? `<p>${plainText}</p>` : ''), text: plainText };
}

async function generateCoverWebp(imageBytes: Buffer | null, title: string, author: string): Promise<Uint8Array> {
  const canvas = createCanvas(COVER_W, COVER_H);
  const ctx = canvas.getContext('2d');

  if (imageBytes) {
    try {
      const img = await loadImage(imageBytes);
      ctx.fillStyle = '#0c1f29';
      ctx.fillRect(0, 0, COVER_W, COVER_H);
      const scale = Math.max(COVER_W / img.width, COVER_H / img.height);
      const w = img.width * scale;
      const h = img.height * scale;
      ctx.drawImage(img, (COVER_W - w) / 2, (COVER_H - h) / 2, w, h);
      return await canvas.encode('webp', 82);
    } catch {
      // Fall back to typographic cover if embedded cover image cannot be decoded.
    }
  }

  const grad = ctx.createLinearGradient(0, 0, COVER_W, COVER_H);
  grad.addColorStop(0, '#13313d');
  grad.addColorStop(1, '#07141d');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, COVER_W, COVER_H);
  ctx.strokeStyle = '#91e9df';
  ctx.lineWidth = 2;
  ctx.strokeRect(18, 18, COVER_W - 36, COVER_H - 36);
  ctx.strokeStyle = '#d3ae76';
  ctx.lineWidth = 1;
  ctx.strokeRect(28, 28, COVER_W - 56, COVER_H - 56);

  ctx.textAlign = 'center';
  ctx.fillStyle = '#d3ae76';
  ctx.font = '14px monospace';
  ctx.fillText('EPUB · ARCHIVE EDITION', COVER_W / 2, 74);

  ctx.fillStyle = '#edf5f2';
  ctx.font = '600 28px sans-serif';
  const cleanTitle = (title || 'Untitled EPUB').slice(0, 36);
  const lines = cleanTitle.match(/.{1,11}/gu) ?? [cleanTitle];
  lines.slice(0, 4).forEach((lineText, idx) => {
    ctx.fillText(lineText, COVER_W / 2, 200 + idx * 42);
  });

  if (author) {
    ctx.fillStyle = '#91e9df';
    ctx.font = '16px sans-serif';
    ctx.fillText(author.slice(0, 26), COVER_W / 2, 430);
  }
  return await canvas.encode('webp', 82);
}

export async function processEpub(inputPath: string): Promise<EpubProcessingResult> {
  const buffer = await readFile(inputPath);
  const entries = parseZipEntries(buffer);

  const containerEntry = entries.get('META-INF/container.xml');
  if (!containerEntry) throw new Error('EPUB is missing META-INF/container.xml');
  const containerXml = readZipEntry(buffer, containerEntry).toString('utf8');
  const rootfileMatch = /<rootfile\b[^>]*>/iu.exec(containerXml);
  if (!rootfileMatch) throw new Error('EPUB container.xml has no rootfile');
  const opfPath = sanitizeZipPath(parseAttributes(rootfileMatch[0])['full-path'] ?? '');
  const opfEntry = entries.get(opfPath);
  if (!opfEntry) throw new Error('EPUB OPF package document is missing');

  const opfXml = readZipEntry(buffer, opfEntry).toString('utf8');
  const metadata: PdfMetadataCandidates = {
    title: firstTagText(opfXml, 'title').slice(0, 500),
    author: firstTagText(opfXml, 'creator').slice(0, 500),
    description: firstTagText(opfXml, 'description').slice(0, 10_000),
    language: firstTagText(opfXml, 'language').slice(0, 100),
  };

  // Parse manifest items
  const manifest = new Map<string, { href: string; mediaType: string; properties: string }>();
  const itemRegex = /<item\b[^>]*>/giu;
  let itemMatch: RegExpExecArray | null;
  while ((itemMatch = itemRegex.exec(opfXml)) !== null) {
    const attrs = parseAttributes(itemMatch[0]);
    if (attrs.id && attrs.href) {
      manifest.set(attrs.id, {
        href: attrs.href,
        mediaType: attrs['media-type'] ?? '',
        properties: attrs.properties ?? '',
      });
    }
  }

  // Locate optional cover image from properties="cover-image" or <meta name="cover" content="id" />
  let coverId = '';
  for (const [id, item] of manifest) {
    if (item.properties.split(/\s+/u).includes('cover-image')) { coverId = id; break; }
  }
  if (!coverId) {
    const metaRegex = /<meta\b[^>]*>/giu;
    let metaMatch: RegExpExecArray | null;
    while ((metaMatch = metaRegex.exec(opfXml)) !== null) {
      const attrs = parseAttributes(metaMatch[0]);
      if (attrs.name === 'cover' && attrs.content) { coverId = attrs.content; break; }
    }
  }
  let coverBytes: Buffer | null = null;
  if (coverId) {
    const coverItem = manifest.get(coverId);
    if (coverItem && coverItem.mediaType.startsWith('image/')) {
      const coverPath = resolveRelativePath(opfPath, coverItem.href);
      const coverEntry = entries.get(coverPath);
      if (coverEntry) coverBytes = readZipEntry(buffer, coverEntry);
    }
  }

  // Walk spine in reading order
  const spineMatch = /<spine\b[^>]*>([\s\S]*?)<\/spine>/iu.exec(opfXml);
  if (!spineMatch) throw new Error('EPUB OPF has no spine');
  const spineIds: string[] = [];
  const itemrefRegex = /<itemref\b[^>]*>/giu;
  let refMatch: RegExpExecArray | null;
  while ((refMatch = itemrefRegex.exec(spineMatch[1])) !== null) {
    const attrs = parseAttributes(refMatch[0]);
    if (attrs.idref && attrs.linear !== 'no') spineIds.push(attrs.idref);
  }
  if (spineIds.length === 0) throw new Error('EPUB spine contains no readable chapters');
  if (spineIds.length > MAX_CHAPTERS) throw new Error(`EPUB chapter count exceeds ${MAX_CHAPTERS}`);

  const chapters: Array<{ index: number; title: string; html: string }> = [];
  const pages: Array<{ page: number; text: string }> = [];
  const media: EpubMediaAsset[] = [];
  const mediaByZipPath = new Map<string, string>();
  let totalMediaBytes = 0;
  let mediaSeq = 0;

  const resolveImageAsset = (chapterPath: string, rawSrc: string): string | null => {
    let zipPath: string;
    try {
      zipPath = resolveRelativePath(chapterPath, rawSrc);
    } catch {
      return null;
    }
    const cached = mediaByZipPath.get(zipPath);
    if (cached) return cached;
    const imgEntry = entries.get(zipPath);
    if (!imgEntry || imgEntry.uncompressedSize > MAX_MEDIA_BYTES_PER_IMAGE) return null;
    let imgBytes: Buffer;
    try {
      imgBytes = readZipEntry(buffer, imgEntry);
    } catch {
      return null;
    }
    if (imgBytes.byteLength > MAX_MEDIA_BYTES_PER_IMAGE || totalMediaBytes + imgBytes.byteLength > MAX_MEDIA_TOTAL_BYTES) {
      return null;
    }
    const ext = detectRasterExt(imgBytes);
    if (!ext) return null;
    mediaSeq += 1;
    const assetName = `img-${String(mediaSeq).padStart(4, '0')}${ext}`;
    totalMediaBytes += imgBytes.byteLength;
    mediaByZipPath.set(zipPath, assetName);
    media.push({ assetName, bytes: imgBytes });
    return assetName;
  };

  let characters = 0;
  let truncated = false;
  let textAvailable = false;

  for (const idref of spineIds) {
    const item = manifest.get(idref);
    if (!item) continue;
    const chapterPath = resolveRelativePath(opfPath, item.href);
    const entry = entries.get(chapterPath);
    if (!entry) continue;
    const rawHtml = readZipEntry(buffer, entry).toString('utf8');
    const parsed = sanitizeChapterHtml(rawHtml, chapterPath, resolveImageAsset);
    if (!parsed.text && !parsed.html) continue;

    const index = chapters.length + 1;
    const chapterTitle = parsed.title || `第 ${index} 章`;
    chapters.push({ index, title: chapterTitle, html: parsed.html });

    if (!truncated) {
      let pageText = parsed.text;
      const remaining = MAX_TEXT_CHARACTERS - characters;
      if (pageText.length > remaining) {
        pageText = pageText.slice(0, remaining);
        truncated = true;
      }
      if (/\S/u.test(pageText)) textAvailable = true;
      pages.push({ page: index, text: pageText });
      characters += pageText.length;
    }
  }

  if (chapters.length === 0) throw new Error('EPUB contains no readable XHTML chapters');

  const cover = await generateCoverWebp(coverBytes, metadata.title, metadata.author);
  const textJson = JSON.stringify({ version: 1, characters, truncated, pages });
  const epubJson = JSON.stringify({ version: 1, chapters } satisfies EpubContentDocument);

  return {
    pageCount: chapters.length,
    textAvailable,
    metadata,
    cover,
    textJson,
    epubJson,
    media,
  };
}
