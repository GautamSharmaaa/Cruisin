// Governed by .rules v1.0

/**
 * The value as a page on this site, or undefined. Checking the first characters is not enough: browsers read
 * a backslash as a slash and drop tabs and newlines, so "/\host" and "/<tab>/host" both leave the site.
 */
export const internalPath = (value: string | null | undefined): string | undefined => {
  if (!value?.startsWith('/')) return undefined;
  const base = 'https://site.invalid';
  const url = new URL(value, base);
  const path = url.pathname + url.search + url.hash;
  return url.origin === base && !path.startsWith('//') ? path : undefined;
};
