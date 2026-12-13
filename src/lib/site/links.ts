// Links out of the site.

/** A map search for a place: the rink's name and address, as many parts as are known. */
export function mapUrl(...parts: (string | null | undefined)[]): string {
  return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(parts.filter(Boolean).join(', '))}`;
}
