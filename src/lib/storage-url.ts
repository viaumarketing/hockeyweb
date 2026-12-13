// The address of a stored file, safe to use in client components (no storage SDK imported).
export function mediaUrl(key: string | null | undefined): string | null {
  return key ? `/media/${key.replace(/^\/+/, '')}` : null;
}
