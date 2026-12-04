/** Durable attachment vocabulary. @module @redspark/rsh-attachment/types */

import type { AttachmentId, ImageVariantId } from './brand.ts'

export type { AttachmentId } from './brand.ts'

/** Provider-owned image-path lookup. */
export interface AttachmentHostPathProvider {
  /**
   * Resolve one durable image reference to its implementation-owned host path.
   * @param ref - immutable stored image reference.
   * @returns the host path, or undefined when the provider cannot expose it.
   */
  imageHostPath(ref: ImageAttachmentRef): string | undefined
}

/** Image reads needed when a model adapter builds request-specific variants. */
export interface ImageRequestAttachmentStore extends AttachmentHostPathProvider {
  /**
   * Read the request variant for one durable image under the selected model policy.
   * @param ref - durable normalized image reference.
   * @param policy - model request projection limits.
   * @param signal - optional cancellation.
   * @returns verified request bytes and their derived metadata.
   */
  readImageRequest(
    ref: ImageAttachmentRef,
    policy: ImageRequestPolicy,
    signal?: AbortSignal,
  ): Promise<RequestImageAttachment>
}

/** Durable attachment operations provided by one native Host storage owner. */
export interface AttachmentOperations extends ImageRequestAttachmentStore {
  /** Deployment-resolved image admission limits. */
  readonly imageLimits: ImageAttachmentLimits
  /**
   * Validate an encoded raster without writing it.
   * @param input - bytes, media type, and optional name.
   * @returns completion after decoding and validation.
   */
  validateImage(input: SaveImageAttachment): Promise<void>
  /**
   * Validate an ordered batch before publishing durable objects.
   * @param inputs - submitted images in message order.
   * @returns durable references in the same order.
   */
  saveImages(inputs: readonly SaveImageAttachment[]): Promise<readonly ImageAttachmentRef[]>
  /**
   * Validate and publish one normalized image.
   * @param input - submitted encoded image.
   * @returns its durable normalized reference.
   */
  saveImage(input: SaveImageAttachment): Promise<ImageAttachmentRef>
  /**
   * Read and verify one normalized image.
   * @param ref - durable image reference.
   * @param signal - optional read cancellation.
   * @returns verified bytes and the image reference.
   */
  readImage(ref: ImageAttachmentRef, signal?: AbortSignal): Promise<StoredImageAttachment>
  /**
   * Commit one file byte-for-byte.
   * @param input - exact file bytes and optional name.
   * @returns the durable file reference.
   */
  saveFile(input: SaveFileAttachment): Promise<FileAttachmentRef>
  /**
   * Commit one file from bounded chunks with backpressure.
   * @param input - ordered file chunks and optional cancellation.
   * @returns the durable file reference.
   */
  saveFileStream(input: SaveFileStreamAttachment): Promise<FileAttachmentRef>
  /**
   * Read and verify one stored file in bounded chunks.
   * @param ref - durable file reference.
   * @param signal - optional read cancellation.
   * @returns verified file chunks in order.
   */
  readFileStream(ref: FileAttachmentRef, signal?: AbortSignal): AsyncIterable<Uint8Array>
  /**
   * Resolve a file to its Provider-owned host path.
   * @param ref - durable file reference.
   * @returns the absolute path when the Provider can expose one.
   */
  fileHostPath(ref: FileAttachmentRef): string | undefined
  /**
   * Decode and persist a canonical file upload.
   * @param input - base64 file upload and optional name.
   * @returns the durable file reference.
   */
  admitEncodedFile(input: EncodedFileAttachment): Promise<FileAttachmentRef>
  /**
   * Replace prompt image uploads with durable references.
   * @param content - ordered wire prompt content.
   * @returns the admitted content in the original order.
   */
  admitPromptContent(content: readonly AttachmentAdmissionPart[]): Promise<AdmittedPromptContentPart[]>
  /**
   * Identify a failure from attachment operations.
   * @param error - caught failure.
   * @returns whether the failure has a stable attachment error code.
   */
  isAttachmentError(error: unknown): boolean
}

/** Raster image formats accepted by the version-one attachment path. */
export type ImageMediaType = 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif'

/** Durable, serializable reference to one immutable normalized image. */
export interface ImageAttachmentRef {
  /** Opaque storage identifier; never a filesystem path or bearer URL. */
  attachmentId: AttachmentId
  /** Media type verified from the stored bytes. */
  mediaType: ImageMediaType
  /** Exact encoded byte length. */
  bytes: number
  /** Intrinsic encoded width in pixels. */
  width: number
  /** Intrinsic encoded height in pixels. */
  height: number
  /** Optional display name stripped of local path information. */
  name?: string
  /**
   * Input dimensions after applying EXIF orientation and before normalization
   * scaling. Present only when normalization reduced the image.
   */
  originalDimensions?: {
    width: number
    height: number
  }
}

/**
 * Durable, serializable reference to one verbatim stored file. Files are
 * stored byte-for-byte with no normalization; `attachmentId` is the sha256
 * digest of exactly those bytes.
 */
export interface FileAttachmentRef {
  /** Opaque content-addressed storage identifier; never a filesystem path or bearer URL. */
  attachmentId: AttachmentId
  /** Sanitized display filename, also the stored object's leaf name. */
  name: string
  /** Exact byte length. */
  bytes: number
}

/** Base64-encoded file upload accompanying one wire request. */
export interface EncodedFileAttachment {
  /** Canonical base64 encoding of the file bytes. */
  data: string
  /** Optional display name; it is never interpreted as a path. */
  name?: string
}

/** Request to durably commit one file verbatim. */
export interface SaveFileAttachment {
  data: Uint8Array
  /** Optional browser/provider display name; it is never interpreted as a path. */
  name?: string
}

/** Request to durably commit one file from bounded byte chunks. */
export interface SaveFileStreamAttachment {
  /** Exact file bytes in order; providers must not retain the complete sequence in memory. */
  data: AsyncIterable<Uint8Array>
  /** Optional cancellation for source reads and storage writes. */
  signal?: AbortSignal
  /** Optional browser/provider display name; it is never interpreted as a path. */
  name?: string
}

/** Deployment-resolved limits used by upload admission and request buffering. */
export interface ImageAttachmentLimits {
  maxImageBytes: number
  maxImagesPerMessage: number
  maxMessageImageBytes: number
  maxImagePixels: number
  /** Maximum intrinsic width and maximum intrinsic height in pixels for one image. */
  maxImageDimension: number
  mediaTypes: readonly ImageMediaType[]
}

/** Base64-encoded image upload accompanying one wire request. */
export interface EncodedImageAttachment {
  /** Declared media type, verified against the decoded bytes during admission. */
  mediaType: ImageMediaType
  /** Canonical base64 encoding of the image bytes. */
  data: string
  /** Optional display name; it is never interpreted as a path. */
  name?: string
}

/**
 * Browser-submitted prompt content accepted by Host prompt endpoints; the
 * accepting Host promotes image parts to durable references through
 * `admitPromptContent()` before any message is created, so a wire caller can
 * never cite an attachment it did not upload.
 */
export type PromptContentPart =
  | { readonly type: 'text'; readonly text: string }
  | {
    readonly type: 'image'
    readonly mediaType: ImageMediaType
    readonly data: string
    readonly name?: string
  }

/** Host prompt content whose file receipts are resolved and whose image bytes await admission. */
export type AttachmentAdmissionPart =
  | PromptContentPart
  | { readonly type: 'file'; readonly attachment: FileAttachmentRef }

/** Host-admitted prompt content with every attachment represented by its durable reference. */
export type AdmittedPromptContentPart =
  | { readonly type: 'text'; readonly text: string }
  | { readonly type: 'image'; readonly attachment: ImageAttachmentRef }
  | { readonly type: 'file'; readonly attachment: FileAttachmentRef }

/** Request to validate and durably commit one image. */
export interface SaveImageAttachment {
  data: Uint8Array
  /** Caller-declared media type, checked against fully decoded bytes. */
  mediaType: ImageMediaType
  /** Optional browser/provider display name; it is never interpreted as a path. */
  name?: string
}

/** Stored image bytes returned after reference and digest verification. */
export interface StoredImageAttachment {
  ref: ImageAttachmentRef
  data: Uint8Array
}

/** Deterministic request-image policy selected by one exact model route. */
export interface ImageRequestPolicy {
  /** Maximum width multiplied by height after aspect-preserving projection. */
  maxPixels: number
  /** Encoded-byte target before base64 expansion or Files API upload; the smallest quality-ladder output is kept when no quality fits. */
  maxBytes: number
}

/** Cached request version derived from one provider-independent normalized attachment. */
export interface RequestImageAttachment {
  /** Cache and upload-index key over the attachment id, policy, and fixed encoder parameters. */
  variantId: ImageVariantId
  /** Durable normalized attachment from which this request version was derived. */
  attachment: ImageAttachmentRef
  /** Encoded request bytes. */
  data: Uint8Array
  mediaType: ImageMediaType
  bytes: number
  width: number
  height: number
  /** Provider-compatible sample depth proven after request encoding. */
  depth: 'uchar'
  /** Provider-compatible color space proven after request encoding. */
  space: 'srgb'
  /** Whether the encoded request version retains an alpha channel. */
  hasAlpha: boolean
}
