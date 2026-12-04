/** Browser contract for a page-owned file upload carrier. */

/**
 * Fetch-shaped carrier installed by a page that owns its Host transport.
 * @param input - absolute same-origin upload URL.
 * @param init - raw request body, headers, and cancellation signal.
 * @returns the Host response.
 */
export type FileUploadFetch = (input: URL, init: RequestInit) => Promise<Response>

/** Hook installed before the Client boots when the page owns the Host transport. */
export interface ClientFileUploadHooks {
  readonly fetch: FileUploadFetch
}
