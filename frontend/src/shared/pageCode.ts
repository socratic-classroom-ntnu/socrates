/**
 * For features that read a page ahead: they may not import app/, which knows the page files.
 * app/preloadPages registers how to fetch one.
 */

/** 省流量模式或 2G：什麼都不先抓。 */
export function savingData(): boolean {
  const connection = (navigator as Navigator & { connection?: { saveData?: boolean; effectiveType?: string } }).connection
  return Boolean(connection?.saveData || connection?.effectiveType?.includes('2g'))
}

let loader: (page: string) => unknown = () => undefined

export function setPageCodeLoader(next: (page: string) => unknown): void {
  loader = next
}

export function loadPageCode(page: string): void {
  void loader(page)
}
