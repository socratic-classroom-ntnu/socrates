import { useId, useMemo, useState } from 'react'
import type { components } from '../../../contract/classroomTypes'
import { RereadNotice } from '../../../shared/RereadNotice'
import { Dialog } from '../../../components/Dialog'
import { useT } from '../../../i18n/useT'
import { Button, FormError } from '../../../ui'
import { shownScenario } from '../reading'
import { BankListPreview, type BankListItem } from './BankListPreview'
import { TrialAction, trialNote, useTrialRecords } from './Trial'
import { CheckIcon } from './icons'
import { isApplied, type QuestionText } from './sameQuestion'
import { useLocalizedResource } from '../../../shared/useLocalizedResource'
import { useBankTopics } from './useLocalized'
import { tabPanel, Tabs } from './Tabs'
import styles from './PickQuestionDialog.module.css'

type Topic = components['schemas']['PracticeTopic']
type BankList = components['schemas']['TeacherBankItemList']

/** 選中的題目：kind 是新增活動頁網址要帶的參數名（題庫商店 `topic`、個人題庫 `bankItem`） */
export type PickedQuestion = BankListItem & { kind: 'topic' | 'bankItem' }
type StoreRow = PickedQuestion & { category: Topic['category'] }

type Tab = 'store' | 'mine'

type Props = {
  onClose(): void
  /** 課程頁：換頁到新增活動頁；新增活動頁：在原頁帶入（可能先問要不要取代） */
  onUse(question: PickedQuestion): void
  /** 新增活動頁兩欄目前的內容：跟選中的題目完全相同時按鈕變「已帶入」（前面有勾） */
  current?: QuestionText
  /** 新增活動頁正在存檔、恢復提示開著時不能帶入 */
  disabled?: boolean
}

const firstLine = (text: string) => text.split('\n').find(line => line.trim()) ?? ''

/**
 * 從題庫挑選題目（題庫 2/3〈挑選視窗〉；Figma 題庫商店分頁 1721-11156、個人題庫分頁 1718-1448）。
 * 每次打開都從「題庫商店」開始（視窗關掉就卸載）；兩份資料一起讀，一個分頁失敗不影響另一個。
 * 課程頁和新增活動頁共用，差別只在 onUse。視窗不換網址。
 */
export function PickQuestionDialog({ onClose, onUse, current, disabled = false }: Props) {
  const { t } = useT('teacherBank')
  const idBase = useId()
  const store = useBankTopics()
  const mine = useLocalizedResource<BankList>('/teacher-bank/items', { keep: true })
  const records = useTrialRecords()
  const [tab, setTab] = useState<Tab>('store')
  // 每個分頁自己選中的題目；null 表示第一題
  const [picked, setPicked] = useState<Record<Tab, string | null>>({ store: null, mine: null })

  const storeRows = useMemo<StoreRow[]>(() => (store.data ?? []).map(topic => ({
    kind: 'topic', id: topic.id, title: topic.title, scenario: topic.body, category: topic.category,
  })), [store.data])
  const mineRows = useMemo<PickedQuestion[]>(() => (mine.data?.items ?? []).map(item => ({ kind: 'bankItem', ...item })), [mine.data])

  const resource = tab === 'store' ? store : mine
  const rows: PickedQuestion[] = tab === 'store' ? storeRows : mineRows
  const selectedId = rows.some(row => row.id === picked[tab]) ? picked[tab] : rows[0]?.id ?? null
  const selected = rows.find(row => row.id === selectedId) ?? null
  const loading = resource.data === null && resource.error == null
  const applied = selected !== null && current !== undefined && isApplied(current, selected)

  function switchTo(next: Tab) {
    setTab(next)
    // 切過去選那個分頁的第一題
    setPicked(previous => ({ ...previous, [next]: null }))
  }

  return <Dialog
    title={t('pick.title')}
    size="wide"
    onClose={onClose}
    footer={<>
      <Button variant="quiet" onClick={onClose}>{t('cancel')}</Button>
      <Button variant="primary" disabled={selected === null || applied || disabled || (tab === 'mine' && mine.stale)} onClick={() => { if (selected) onUse(selected) }}>
        {applied ? <><CheckIcon />{t('pick.applied')}</> : t('use')}
      </Button>
    </>}
  >
    <div className={styles.pick}>
      <Tabs<Tab>
        className={styles.tabs}
        label={t('pick.tabsLabel')}
        idBase={idBase}
        selected={tab}
        onSelect={switchTo}
        items={[{ key: 'store', label: t('pick.store') }, { key: 'mine', label: t('pick.mine') }]}
      />
      <div {...tabPanel(idBase, tab)} className={styles.panel}>
        {tab === 'mine' && mine.stale && <RereadNotice error={mine.error} retry={mine.reload} />}
        {resource.error != null && resource.data === null
          ? <div className={styles.loadError}>
            <FormError role="alert">{t('loadFailed')}</FormError>
            <Button variant="outline" onClick={() => void resource.reload()}>{t('retry')}</Button>
          </div>
          : tab === 'store'
            ? <BankListPreview<StoreRow>
              className={styles.card}
              compact
              label={t('pick.store')}
              items={storeRows}
              selectedId={selectedId}
              onSelect={id => setPicked(previous => ({ ...previous, store: id }))}
              fieldLabel={t('pick.fieldLabel')}
              emptyText={loading ? t('loading') : t('noMatch')}
              rowDetail={row => t(`practice:category.${row.category}`)}
              tag={row => t(`practice:category.${row.category}`)}
              headerActions={row => <TrialAction source={{ kind: 'topic', id: row.id }} />}
              note={row => trialNote(records.data, row)}
            />
            : <BankListPreview
              className={styles.card}
              compact
              label={t('pick.mine')}
              items={mineRows}
              selectedId={selectedId}
              onSelect={id => setPicked(previous => ({ ...previous, mine: id }))}
              fieldLabel={t('pick.fieldLabel')}
              emptyText={loading ? t('loading') : t('pick.mineEmpty')}
              rowDetail={row => firstLine(shownScenario(row))}
              headerActions={row => <TrialAction source={{ kind: 'bankItem', id: row.id }} />}
              note={row => trialNote(records.data, row)}
            />}
      </div>
    </div>
  </Dialog>
}
