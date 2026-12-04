export type LibraryMetadata = {
  title: string;
  author: string;
  description: string;
  language: string;
  category: string;
  collection: string;
  sourceUrl: string;
  license: string;
};

export type DocumentFormat = 'pdf' | 'epub';

export type LibraryBook = LibraryMetadata & {
  id: string;
  published: boolean;
  addedAt: string;
  updatedAt: string;
  versionId: string;
  format: DocumentFormat;
  filename: string;
  bytes: number;
  pageCount: number;
  sha256: string;
  fileUrl: string;
  coverUrl: string;
  rightsUrl: string;
  textAvailable: boolean;
  readingPage?: number | null;
  readingUpdatedAt?: string | null;
  annotationCount?: number;
};

export type EpubChapter = {
  index: number;
  title: string;
  html: string;
};
export type EpubBookContent = {
  version: 1;
  chapters: EpubChapter[];
};

export type ImportStatus = 'uploading' | 'queued' | 'processing' | 'ready' | 'failed' | 'duplicate';
export type ImportJob = {
  id: string;
  filename: string;
  bytes: number;
  status: ImportStatus;
  bookId: string | null;
  duplicateBookId: string | null;
  error: string | null;
  createdAt: string;
  updatedAt: string;
  canRetry: boolean;
};

export type LibraryInfo = {
  mode: 'local';
  dataDirectory: string;
  maxUploadBytes: number;
  token: string;
};

export type BookPage = {
  items: LibraryBook[];
  total: number;
  page: number;
  pageSize: number;
  collections: string[];
};

export type ImportPage = {
  items: ImportJob[];
  total: number;
  page: number;
  pageSize: number;
};

export type BookSort = 'added' | 'recent' | 'title' | 'progress';

export type BookQuery = {
  q?: string;
  collection?: string;
  published?: 'true' | 'false' | 'all';
  format?: '' | DocumentFormat;
  reading?: '' | 'active';
  sort?: BookSort;
  page?: number;
  pageSize?: number;
};

export type ImportRequest = { filename: string; bytes: number; bookId?: string };
export type BookUpdate = Partial<LibraryMetadata> & { published?: boolean };

export type ReadingLayout = 'auto' | 'single' | 'spread';
export type ReadingState = {
  bookId: string;
  page: number;
  layout: ReadingLayout;
  zoom: number;
  updatedAt: string;
};
export type ReadingStateUpdate = {
  page: number;
  layout: ReadingLayout;
  zoom: number;
};
export type Bookmark = {
  id: string;
  bookId: string;
  page: number;
  label: string;
  createdAt: string;
};
export type BookSearchMatch = {
  page: number;
  snippet: string;
};
export type BookSearchResult = {
  bookId: string;
  query: string;
  matches: BookSearchMatch[];
  textAvailable: boolean;
};

export type BatchBookUpdate = {
  ids: string[];
  collection?: string;
  published?: boolean;
};
export type BatchBookResult = {
  updated: number;
};

export type HighlightRect = { x: number; y: number; w: number; h: number };
export type AnnotationColor = 'gold' | 'cyan' | 'rose' | 'mint';
export type Annotation = {
  id: string;
  bookId: string;
  page: number;
  rects: HighlightRect[];
  quote: string;
  note: string;
  color: AnnotationColor;
  createdAt: string;
  updatedAt: string;
};
export type AnnotationCreate = {
  page: number;
  rects: HighlightRect[];
  quote: string;
  note?: string;
  color?: AnnotationColor;
};
export type AnnotationUpdate = {
  note?: string;
  color?: AnnotationColor;
};

export type FullTextHit = {
  bookId: string;
  title: string;
  author: string;
  collection: string;
  coverUrl: string;
  page: number;
  snippet: string;
};
export type FullTextSearchResult = {
  query: string;
  hits: FullTextHit[];
};

export type AnnotationHit = {
  id: string;
  bookId: string;
  title: string;
  author: string;
  collection: string;
  format: DocumentFormat;
  coverUrl: string;
  page: number;
  quote: string;
  note: string;
  color: AnnotationColor;
  createdAt: string;
  updatedAt: string;
};
export type AnnotationSearchResult = {
  items: AnnotationHit[];
};

export type StorageSummary = {
  activeBookCount: number;
  activeVersionCount: number;
  historicalVersionCount: number;
  failedImportCount: number;
  reclaimableBytes: number;
  totalStoredBytes: number;
};

export type StorageCleanupResult = {
  removedVersions: number;
  removedImports: number;
  removedObjectDirs: number;
  reclaimedBytes: number;
};
