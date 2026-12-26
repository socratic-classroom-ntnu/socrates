import { api, ApiError } from '../../../contract/classroomClient'

/** 發布前最多等 AI 寫立場和理由多久，到了照樣發布。比後端一條連線的上限（130 秒）長一點；用真的 AI 量過再調。 */
export const EXPANSION_WAIT_MS = 135_000

// 同一個活動同時只寫一次：編輯頁與課程頁卡片共用
const inFlight = new Map<string, Promise<void>>()

/**
 * 發布前請 AI 依情境寫立場和理由。寫不出來（沒有連線、失敗、等太久）照樣回來，讓呼叫端繼續發布；
 * 只有 409（已鎖定、情境在期間改過、狀態變了）丟出去，照原本的錯誤處理。
 */
export function prepareExpansion(activityId: string): Promise<void> {
  const running = inFlight.get(activityId)
  if (running) return running
  const work = write(activityId).finally(() => { inFlight.delete(activityId) })
  inFlight.set(activityId, work)
  return work
}

async function write(activityId: string): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const waited = new Promise<void>(resolve => { timer = setTimeout(resolve, EXPANSION_WAIT_MS) })
  const written = (async () => {
    try {
      await api(`/activities/${activityId}/expansion`, 'POST')
    } catch (error) {
      if (error instanceof ApiError && error.status === 409) throw error
    }
  })()
  try {
    await Promise.race([written, waited])
  } finally {
    clearTimeout(timer)
  }
}
