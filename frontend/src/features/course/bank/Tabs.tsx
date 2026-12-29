import { type KeyboardEvent, type ReactNode, useRef } from 'react'
import styles from './Tabs.module.css'

export type TabItem<K extends string> = { key: K; label: ReactNode; icon?: ReactNode }

const tabId = (idBase: string, key: string) => `${idBase}-tab-${key}`
const panelId = (idBase: string, key: string) => `${idBase}-panel-${key}`

/** 分頁內容那一塊要帶的屬性 */
export function tabPanel(idBase: string, key: string) {
  return { role: 'tabpanel', id: panelId(idBase, key), 'aria-labelledby': tabId(idBase, key) } as const
}

/**
 * 題庫的分頁（題庫 2/3〈前端〉：挑選視窗和新增活動頁右側欄共用；題庫頁的「我的題目／題庫商店」用 segmented）。
 * ui 沒有分頁元件；照 WAI-ARIA tabs：只有選中的分頁在 Tab 順序裡，左右鍵、Home、End 切換。
 */
export function Tabs<K extends string>({ label, items, selected, onSelect, idBase, className, tone = 'ink', variant = 'underline' }: {
  label: string
  items: TabItem<K>[]
  selected: K
  onSelect(key: K): void
  /** useId() 之類的唯一字串，用來連分頁和內容 */
  idBase: string
  className?: string
  /** 選中分頁的字色：挑選視窗是黑字（Figma 4-3、4-4），右側欄是主色（Figma 4-2） */
  tone?: 'ink' | 'primary'
  /** 底線（挑選視窗、右側欄），或題庫頁標題下的分段切換（灰底、選中的白底） */
  variant?: 'underline' | 'segmented'
}) {
  const refs = useRef<(HTMLButtonElement | null)[]>([])

  function onKeyDown(event: KeyboardEvent) {
    const current = items.findIndex(item => item.key === selected)
    const next = { ArrowRight: current + 1, ArrowLeft: current - 1, Home: 0, End: items.length - 1 }[event.key]
    if (next === undefined) return
    event.preventDefault()
    const index = (next + items.length) % items.length
    onSelect(items[index].key)
    refs.current[index]?.focus()
  }

  return <div role="tablist" aria-label={label} className={`${styles.tabs}${tone === 'primary' ? ` ${styles.primary}` : ''}${variant === 'segmented' ? ` ${styles.segmented}` : ''}${className ? ` ${className}` : ''}`} onKeyDown={onKeyDown}>
    {items.map((item, index) => <button
      key={item.key}
      ref={node => { refs.current[index] = node }}
      type="button"
      role="tab"
      id={tabId(idBase, item.key)}
      // 只畫選中那個分頁的內容，沒選中的分頁不指向不存在的 id
      aria-controls={item.key === selected ? panelId(idBase, item.key) : undefined}
      aria-selected={item.key === selected}
      tabIndex={item.key === selected ? 0 : -1}
      className={styles.tab}
      onClick={() => onSelect(item.key)}
    >{item.icon}{item.label}</button>)}
  </div>
}
