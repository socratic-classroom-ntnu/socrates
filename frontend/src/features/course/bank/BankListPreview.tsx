import type { ReactNode } from 'react'
import { useT } from '../../../i18n/useT'
import { TranslatedText } from '../../../components/TranslatedText'
import { shownScenario, shownTitle } from '../reading'
import styles from './BankListPreview.module.css'

/** title、scenario 是原文；有譯文時畫面顯示譯文，情境標明是譯文並可切換看原文 */
export type BankListItem = {
  id: string
  title: string
  scenario: string
  translated_title?: string | null
  translated_scenario?: string | null
  translation_origin?: string | null
  text_lang?: string | null
  original_lang?: string | null
}

/**
 * 題庫的「列表＋預覽」（題庫 1/3〈共用的列表＋預覽〉；Figma 題庫商店 1721-10791、個人題庫 1706-605）：
 * 左邊可捲動的題目列表，右邊選中那題的預覽。題庫商店、個人題庫和第 2 份的挑選視窗共用。
 * 選中哪一題由使用的地方持有（頁面用 useSelectedItem 放進網址，視窗自己存）。
 * 列表空的時候只顯示 emptyText，不顯示預覽。
 */
export function BankListPreview<T extends BankListItem>({
  label, items, selectedId, onSelect, fieldLabel, emptyText, rowDetail, tag, sourceTag, headerActions, note, footnote, footerActions, className, compact = false,
}: {
  /** 列表的名稱（給螢幕報讀） */
  label: string
  items: T[]
  selectedId: string | null
  onSelect(id: string): void
  /** 預覽的欄位標題：題庫裡是「題目名稱」，挑選視窗裡是「活動名稱」 */
  fieldLabel: string
  emptyText: string
  /** 每列題目名稱下面那一行（分類，或情境描述第一行） */
  rowDetail(item: T): ReactNode
  /** 預覽標題下的標籤（題庫商店的分類） */
  tag?(item: T): ReactNode
  /** 題庫頁：分類前面標出這題來自「我的題目」還是「題庫商店」，兩種顏色 */
  sourceTag?: { label: ReactNode; tone: 'mine' | 'store' }
  /** 預覽右上的按鈕（⋮、第 3 份的「先試一次」） */
  headerActions?(item: T): ReactNode
  /** 情境描述和底部之間的一行（第 3 份的試答紀錄）；回 null 就不排這一行 */
  note?(item: T): ReactNode
  footnote?: ReactNode
  /** 預覽右下的按鈕 */
  footerActions?(item: T): ReactNode
  className?: string
  /** 挑選視窗（題庫 2/3；Figma 1721-11156）：標籤跟題目名稱同一行，題目名稱 20px、內距比較小 */
  compact?: boolean
}) {
  const { t } = useT('teacherBank')
  const current = items.find(item => item.id === selectedId) ?? null
  // 沒有內容（例如沒試過這題）就整行不排，不留空白
  const noteContent = current && note ? note(current) : null
  return <div className={`${styles.card}${compact ? ` ${styles.compact}` : ''}${className ? ` ${className}` : ''}`}>
    <ul className={styles.list} aria-label={label}>
      {items.length === 0 && <li className={styles.empty}>{emptyText}</li>}
      {items.map(item => <li key={item.id}>
        <button type="button" className={styles.row} aria-current={item.id === selectedId ? 'true' : undefined} onClick={() => onSelect(item.id)}>
          <span className={styles.rowTitle}>{shownTitle(item)}</span>
          <span className={styles.rowDetail}>{rowDetail(item)}</span>
        </button>
      </li>)}
    </ul>
    {current && <section className={styles.preview} aria-label={shownTitle(current)}>
      <div className={styles.head}>
        <div className={styles.headText}>
          <p className={styles.fieldLabel}>{fieldLabel}</p>
          <h2 className={styles.title}>{shownTitle(current)}</h2>
          {sourceTag
            ? <span className={styles.tags}>
              <span className={`${styles.tag} ${styles[sourceTag.tone]}`}>{sourceTag.label}</span>
              {tag && <span className={styles.tag}>{tag(current)}</span>}
            </span>
            : tag && <span className={styles.tag}>{tag(current)}</span>}
        </div>
        {headerActions && <div className={styles.headActions}>{headerActions(current)}</div>}
      </div>
      <p className={styles.fieldLabel}>{t('scenario')}</p>
      <BankScenario key={current.id} className={styles.scenario} item={current} />
      <div className={styles.bottom}>
        {noteContent && <div className={styles.note}>{noteContent}</div>}
        {(footnote || footerActions) && <div className={styles.footer}>
          {footnote && <p className={styles.footnote}>{footnote}</p>}
          {footerActions && <div className={styles.footerActions}>{footerActions(current)}</div>}
        </div>}
      </div>
    </section>}
  </div>
}

/** 一題的情境描述：譯文會標明並可切換看原文 */
export function BankScenario({ item, className }: { item: Omit<BankListItem, 'id'>; className?: string }) {
  return <TranslatedText className={className} text={shownScenario(item)} original={item.translated_scenario ? item.scenario : null}
    origin={item.translation_origin} textLang={item.text_lang} originalLang={item.original_lang} />
}
