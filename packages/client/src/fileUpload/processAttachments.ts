import type { MultimodalContent } from '@meetsmore-oss/use-ai-core';
import type {
  FileAttachment,
  FileUploadBackend,
  FileUploadResult,
  FileTransformerMap,
  FileTransformer,
  FileTransformerContext,
  FileProcessingState,
} from './types';
import type { Chat } from '../providers/chatRepository/types';
import { findTransformerPattern } from './mimeTypeMatcher';
import { EmbedFileUploadBackend } from './EmbedFileUploadBackend';

/**
 * Group items by a key derived from each item.
 * Based on the Map.groupBy proposal polyfill.
 */
function groupBy<K, V>(items: Iterable<V>, keyFn: (item: V) => K): Map<K, V[]> {
  const map = new Map<K, V[]>();
  for (const item of items) {
    const key = keyFn(item);
    const list = map.get(key);
    list ? list.push(item) : map.set(key, [item]);
  }
  return map;
}

/**
 * Configuration for processing file attachments.
 */
export interface ProcessAttachmentsConfig {
  /** Function to get the current chat (for transformer context) */
  getCurrentChat: () => Promise<Chat | null>;
  /** Backend for converting files to URLs (default: EmbedFileUploadBackend) */
  backend?: FileUploadBackend;
  /** Map of MIME type patterns to transformers */
  transformers?: FileTransformerMap;
  /** Called when a file's processing state changes */
  onFileProgress?: (fileId: string, state: FileProcessingState) => void;
  /** Where transformer results are kept. Without one, every call runs the transformer. */
  cache?: TransformationCache;
}

/**
 * In-memory cache for transformed file content.
 * Keyed by a SHA-256 hash of the file group identity, which includes a
 * SHA-256 hash of each file's bytes.
 *
 * There is no cache of the module: whoever wants results kept makes one and passes it, and
 * the results are gone with it. The provider's is in its `RepositoryScope`, so it ends with
 * the chat repository it was filled under.
 */
export type TransformationCache = Map<string, string[]>;

/** Runs a transformer for a group of files. See {@link getTransformedContent}. */
export type TransformFiles = (
  files: File[],
  transformer: FileTransformer,
  context: FileTransformerContext,
  onProgress?: (progress: number) => void,
) => Promise<string[]>;

/**
 * Hash bytes with SHA-256 and return a lowercase hex string.
 */
async function sha256Hex(data: BufferSource): Promise<string> {
  const hash = await crypto.subtle.digest('SHA-256', data);
  return Array.from(new Uint8Array(hash))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

/**
 * Generate a cache key fragment for a single file.
 *
 * The fragment includes a SHA-256 hash of the file content. Metadata alone
 * (name, size, lastModified) is not enough: two different files can have the
 * same metadata, and one file would then get the other file's result.
 */
async function getFileCacheKey(file: File): Promise<[string, string, number, string]> {
  const contentHash = await sha256Hex(await file.arrayBuffer());
  return [file.name, file.type, file.size, contentHash];
}

/**
 * Hash a group of files into a fixed-length cache key.
 * Each file is identified by name, type, size and a SHA-256 hash of its
 * content. The combined identity is hashed again with SHA-256 to keep the
 * key size constant regardless of how many files are in the group.
 *
 * Order matters: [A, B] and [B, A] produce different cache keys because
 * transformer results are positional (results[i] corresponds to files[i]).
 */
async function hashGroupCacheKey(files: File[]): Promise<string> {
  const fragments = await Promise.all(files.map(getFileCacheKey));
  return sha256Hex(new TextEncoder().encode(JSON.stringify(fragments)));
}

/**
 * Get transformed content for files, using `cache` when one is given.
 * Results are cached per group (same set of files in the same order = cache hit).
 *
 * @param files - The files to transform (must all belong to the same transformer)
 * @param transformer - The transformer to use
 * @param context - Context for the transformer (including current chat)
 * @param onProgress - Optional progress callback (0-100)
 * @param cache - Where results are looked up and kept. Without one the transformer always runs.
 * @returns Transformer results (one or more strings, depending on the transformer)
 */
export async function getTransformedContent(
  files: File[],
  transformer: FileTransformer,
  context: FileTransformerContext,
  onProgress?: (progress: number) => void,
  cache?: TransformationCache,
): Promise<string[]> {
  if (files.length === 0) {
    return [];
  }
  if (!cache) {
    return transformer.transform(files, context, onProgress);
  }

  const cacheKey = await hashGroupCacheKey(files);
  const cached = cache.get(cacheKey);
  if (cached) {
    return cached;
  }

  const results = await transformer.transform(files, context, onProgress);

  cache.set(cacheKey, results);

  return results;
}

/**
 * Normalize a backend result into a {@link FileUploadResult}.
 *
 * A bare string is treated as `{ url }` for backward compatibility. A structured
 * result (`{ url }` or `{ ref }`) is passed through as-is.
 */
function normalizeUploadResult(result: string | FileUploadResult): FileUploadResult {
  return typeof result === 'string' ? { url: result } : result;
}

/**
 * Convert a single attachment into a multimodal content part.
 */
async function toContentPart(
  attachment: FileAttachment,
  backend: FileUploadBackend
): Promise<MultimodalContent> {
  // Pre-transformed content (transformation at attach time)
  if (attachment.transformedContent !== undefined) {
    return {
      type: 'transformed_file',
      text: attachment.transformedContent,
      originalFile: {
        name: attachment.file.name,
        mimeType: attachment.file.type,
        size: attachment.file.size,
      },
    };
  }

  // No transformer — prepare via backend (fast, no progress needed)
  const result = normalizeUploadResult(await backend.prepareForSend(attachment.file));

  const isImage = attachment.file.type.startsWith('image/');

  if ('ref' in result) {
    return isImage
      ? { type: 'image_ref', ref: result.ref }
      : { type: 'file_ref', ref: result.ref, mimeType: attachment.file.type, name: attachment.file.name };
  }

  return isImage
    ? { type: 'image_url', url: result.url }
    : { type: 'file_url', url: result.url, mimeType: attachment.file.type, name: attachment.file.name };
}

/**
 * Process file attachments into multimodal content for AI.
 * Handles transformation (with caching) or URL encoding.
 *
 * Files matching the same transformer are grouped and passed together
 * to `transformer.transform()`.
 *
 * @param attachments - The file attachments to process
 * @param config - Processing configuration
 * @returns Array of multimodal content parts
 * @throws On any processing error - caller should handle and show to user
 *
 * @example
 * ```typescript
 * const content = await processAttachments(attachments, {
 *   transformers: { 'application/pdf': pdfTransformer },
 *   onFileProgress: (id, state) => setProgress(prev => new Map(prev).set(id, state)),
 * });
 * ```
 */
export async function processAttachments(
  attachments: FileAttachment[],
  config: ProcessAttachmentsConfig
): Promise<MultimodalContent[]> {
  const { getCurrentChat, backend = new EmbedFileUploadBackend(), transformers = {}, onFileProgress, cache } = config;
  const contentParts: MultimodalContent[] = [];

  // Get current chat once for all transformers
  const chat = await getCurrentChat();
  const context: FileTransformerContext = { chat };

  // Group attachments by transformer pattern key (null = no transformer)
  const groups = groupBy(attachments, (attachment) =>
    attachment.transformedContent !== undefined
      ? null
      : findTransformerPattern(attachment.file.type, transformers) ?? null
  );

  for (const [key, groupAttachments] of groups) {
    // No transformer matched — convert directly (fast, no progress needed)
    if (key === null) {
      const parts = await Promise.all(
        groupAttachments.map((a) => toContentPart(a, backend))
      );
      contentParts.push(...parts);
      continue;
    }

    // Run the matching transformer for this group
    const transformer = transformers[key];
    const files = groupAttachments.map((a) => a.file);
    groupAttachments.forEach((a) => onFileProgress?.(a.id, { status: 'processing' }));

    try {
      const results = await getTransformedContent(
        files,
        transformer,
        context,
        (progress) => {
          groupAttachments.forEach((a) => onFileProgress?.(a.id, { status: 'processing', progress }));
        },
        cache,
      );

      // Build content parts from transformer results and notify completion
      results.forEach((text, i) => {
        contentParts.push({
          type: 'transformed_file',
          text,
          originalFile: {
            name: files[i].name,
            mimeType: files[i].type,
            size: files[i].size,
          },
        });
        onFileProgress?.(groupAttachments[i].id, { status: 'done' });
      });
    } catch (error) {
      groupAttachments.forEach((a) => onFileProgress?.(a.id, { status: 'error' }));
      throw error;
    }
  }

  return contentParts;
}
