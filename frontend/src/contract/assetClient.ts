/** Puts a built file into the browser's cache (see app/preloadPages). Throws when it did not arrive. */
export async function downloadAsset(url: string, priority: 'low' | 'auto', signal?: AbortSignal): Promise<void> {
  const response = await fetch(url, { priority, signal } as RequestInit)
  if (!response.ok) throw new Error(String(response.status))
  // 讀完整個內容，瀏覽器才會存進快取
  await response.arrayBuffer()
}
