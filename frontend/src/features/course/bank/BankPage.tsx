import { useCallback, useEffect, useId, useState } from 'react'
import { Navigate, useNavigate, useParams } from 'react-router-dom'
import type { components } from '../../../contract/classroomTypes'
import { handOffResource, peekResource } from '../../../contract/resourceCache'
import { useResource } from '../../../contract/useResource'
import { useT } from '../../../i18n/useT'
import { Button } from '../../../ui'
import { BankItemDialog } from './BankItemDialog'
import { MinePanel } from './MinePanel'
import { SearchBox } from './SearchBox'
import { StorePanel } from './StorePanel'
import { useLocalizedResource } from '../../../shared/useLocalizedResource'
import { useBankTopics } from './useLocalized'
import { tabPanel, Tabs } from './Tabs'
import styles from './BankPage.module.css'

export type BankItem = components['schemas']['TeacherBankItemView']
export type Topic = components['schemas']['PracticeTopic']
type BankList = components['schemas']['TeacherBankItemList']

export type BankTab = 'mine' | 'store'

const MINE_PATH = '/teacher-bank/items'

/** 老師的「我的題目」：讀進來的列表，加上這次在畫面上建立／收進／編輯／刪除後的樣子（不重新讀） */
export type MyBank = {
  items: BankItem[] | null
  error: unknown
  reload(): Promise<void>
  /** 畫面上是上次讀到的、新的還沒回來：先不能編輯（會拿到舊內容） */
  stale?: boolean
  /** 放進題庫的移到最上面（後端的順序規則）；已經在列表裡的（同一個 id）只搬位置 */
  putOnTop(item: BankItem): void
  remove(id: string): void
}

function useMyBank(): MyBank {
  const resource = useLocalizedResource<BankList>(MINE_PATH, { keep: true })
  const [local, setLocal] = useState<BankItem[] | null>(null)
  const loaded = resource.data?.items ?? null
  // 重新讀到的（換了介面語言、重試）是後端最新的，蓋過畫面上先改的
  useEffect(() => { setLocal(null) }, [resource.data])
  const putOnTop = useCallback((item: BankItem) => {
    setLocal(previous => [item, ...(previous ?? loaded ?? []).filter(entry => entry.id !== item.id)])
  }, [loaded])
  const remove = useCallback((id: string) => {
    setLocal(previous => (previous ?? loaded ?? []).filter(entry => entry.id !== id))
  }, [loaded])
  return { items: local ?? loaded, error: resource.error, reload: resource.reload, stale: resource.stale, putOnTop, remove }
}

/**
 * 打開題庫（側欄、/teach/bank）時先開哪個分頁：有自己的題目就開「我的題目」，沒有就開題庫商店。
 * 「我的題目」讀不到時也開題庫商店：商店不靠這份列表就能挑題，「我的題目」分頁會顯示錯誤和重試。
 */
export function defaultTab(mine: { items: unknown[] } | null, failed: boolean): BankTab | null {
  if (mine) return mine.items.length > 0 ? 'mine' : 'store'
  return failed ? 'store' : null
}

/** /teach/bank：照 defaultTab 換到 /teach/bank/mine 或 /teach/bank/store（replace，上一頁不會回到這裡又被轉走） */
export function BankIndexRedirect() {
  const { t } = useT('teacherBank')
  // 之前讀過就直接照它分頁（Bank 會自己重讀）；沒讀過才在這裡讀，讀到的交給 Bank，不讀第二次
  const [known] = useState(() => peekResource<BankList>(MINE_PATH))
  const mine = useResource<BankList>(known ? null : MINE_PATH, { keep: true })
  if (mine.data) handOffResource(MINE_PATH)
  const tab = defaultTab(known ?? mine.data, mine.error !== null)
  if (tab) return <Navigate to={`/teach/bank/${tab}`} replace />
  return <main className={styles.page}>
    <h1 className={styles.title}>{t('page.title')}</h1>
    <p className={styles.lead} role="status">{t('loading')}</p>
  </main>
}

/** /teach/bank/:tab：分頁在網址上；不認得的分頁回 /teach/bank 照預設規則開 */
export function BankPage() {
  const { tab } = useParams()
  if (tab !== 'mine' && tab !== 'store') return <Navigate to="/teach/bank" replace />
  return <Bank tab={tab} />
}

/**
 * 題庫（題庫 1/3，A 方案「上方切換」）：一頁，標題下切換「我的題目 · 題庫商店」，兩個分頁共用搜尋框、
 * 頁首的「＋ 建立題目」（建立視窗的右半邊就是 AI 出題，所以頁首不另放 AI 出題）。
 * 兩個分頁的「使用這題」都開選課視窗，再帶進那門課的新增活動頁（?topic=／?bankItem=）。
 * 兩份列表都在這裡讀；「我的題目」的列表也在這裡改，題庫商店收進來的題目馬上算進去。
 * 換分頁換網址（push），選中的題目（?item=）屬於分頁，不帶過去。
 */
function Bank({ tab }: { tab: BankTab }) {
  const { t } = useT('teacherBank')
  const navigate = useNavigate()
  const idBase = useId()
  const bank = useMyBank()
  const store = useBankTopics()
  const [query, setQuery] = useState('')
  const [creating, setCreating] = useState(false)

  const mineEmpty = bank.items !== null && bank.items.length === 0
  const mineFailed = bank.error !== null && bank.items === null
  // 「我的題目」空白或讀不到時，建立的按鈕在空白卡片裡（或還不能建立），頁首不重複放；搜尋也沒有東西可搜
  const quietMine = tab === 'mine' && (mineEmpty || mineFailed)

  function created(item: BankItem) {
    setCreating(false)
    setQuery('')
    bank.putOnTop(item)
    navigate(`/teach/bank/mine?item=${encodeURIComponent(item.id)}`, { replace: tab === 'mine' })
  }

  return <main className={styles.page}>
    <header className={styles.headerRow}>
      <h1 className={styles.title}>{t('page.title')}</h1>
      {!quietMine && <Button variant="dark" disabled={bank.items === null} onClick={() => setCreating(true)}>{t('mine.create')}</Button>}
    </header>
    <div className={styles.tabRow}>
      <Tabs
        label={t('page.tabsLabel')}
        idBase={idBase}
        variant="segmented"
        selected={tab}
        onSelect={key => { if (key !== tab) navigate(`/teach/bank/${key}`) }}
        items={[
          { key: 'mine', label: t('tabs.mine') },
          { key: 'store', label: t('tabs.store') },
        ]}
      />
      {!quietMine && <SearchBox value={query} onChange={setQuery} />}
    </div>
    <div {...tabPanel(idBase, tab)} className={styles.panel}>
      {tab === 'mine'
        ? <MinePanel bank={bank} query={query} onCreate={() => setCreating(true)} />
        : <StorePanel store={store} bank={bank} query={query} />}
    </div>
    {creating && <BankItemDialog onClose={() => setCreating(false)} onSaved={created} />}
  </main>
}
