import { useCallback, useEffect } from 'react'
import { useSearchParams } from 'react-router-dom'

type Identified = { id: string }

/** 想選的那題還在列表裡就選它，不在就選第一題；列表空的時候沒有選中 */
export function resolveSelection(items: Identified[], wanted: string | null): string | null {
  if (wanted !== null && items.some(item => item.id === wanted)) return wanted
  return items[0]?.id ?? null
}

/** 刪掉 `removed` 之後要選的：它的下一題，它是最後一題就選上一題 */
export function nextAfterDelete(items: Identified[], removed: string): string | null {
  const index = items.findIndex(item => item.id === removed)
  if (index < 0) return resolveSelection(items, null)
  return items[index + 1]?.id ?? items[index - 1]?.id ?? null
}

/**
 * 題庫頁的選中題目放在網址 `?item=`（replace，不留上一頁紀錄），重新整理還是同一題。
 * `items` 是畫面上的列表（搜尋、分類之後）；選中的不在裡面就改選第一題並寫回網址，
 * 所以清掉搜尋後不會跳回原本那題。列表空的時候（讀取中、沒有結果）網址不動。
 * 視窗（第 2 份的挑選視窗）不換網址，自己用 resolveSelection 持有選中的題目。
 */
export function useSelectedItem(items: Identified[]): [string | null, (id: string | null) => void] {
  const [params, setParams] = useSearchParams()
  const wanted = params.get('item')
  const selected = resolveSelection(items, wanted)
  const select = useCallback((id: string | null) => {
    setParams(current => {
      const next = new URLSearchParams(current)
      if (id === null) next.delete('item')
      else next.set('item', id)
      return next
    }, { replace: true })
  }, [setParams])
  useEffect(() => {
    if (selected !== null && selected !== wanted) select(selected)
  }, [selected, wanted, select])
  return [selected, select]
}
