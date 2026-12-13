import { useMemo, useState } from 'react'
import { typedApi } from '../../../contract/classroomClient'
import type { Resource } from '../../../contract/useResource'
import { errorMessage } from '../../../i18n/errors'
import { useT } from '../../../i18n/useT'
import { Button, Chip, ChipGroup, FormError } from '../../../ui'
import type { MyBank, Topic } from './BankPage'
import { BankListPreview } from './BankListPreview'
import { CoursePickerDialog } from './CoursePickerDialog'
import { BookmarkIcon } from './icons'
import { matchesSearch, sameQuestion } from './sameQuestion'
import { useSelectedItem } from './selection'
import { TrialAction, trialNote, useTrialRecords } from './Trial'
import styles from './BankPage.module.css'

type StoreItem = { id: string; title: string; scenario: string; category: Topic['category'] }

// 分類 chip 的順序（學生端 practice.ts 的 category 也是這個順序）
const CATEGORIES = ['life', 'honesty', 'self', 'tech'] as const

/**
 * 題庫頁的「題庫商店」分頁（題庫 1/3〈題庫商店〉；Figma 1721-10791）：蘇格拉底教室整理好的全部題目
 * （學生「我的對話」那份），分類＋搜尋＋預覽；「收進我的題目」存一份副本，「使用這題」開選課視窗。
 * 已經在「我的題目」裡的（sameQuestion，去掉頭尾空白後相同）列表上標「✓ 已收進」，按鈕也換成已收進。
 */
export function StorePanel({ store, bank, query }: {
  store: Resource<Topic[]>
  bank: MyBank
  query: string
}) {
  const { t } = useT('teacherBank')
  const records = useTrialRecords()
  const [category, setCategory] = useState<string | null>(null)
  const [saving, setSaving] = useState<string | null>(null)
  const [saveError, setSaveError] = useState<{ id: string; error: unknown } | null>(null)
  // 「使用這題」開的選課視窗（不換網址）
  const [using, setUsing] = useState<StoreItem | null>(null)

  const all = useMemo<StoreItem[]>(() => (store.data ?? []).map(topic => ({
    id: topic.id, title: topic.title, scenario: topic.body, category: topic.category,
  })), [store.data])
  const shown = useMemo(() => all.filter(item => (category === null || item.category === category) && matchesSearch(item, query)), [all, category, query])
  const [selectedId, select] = useSelectedItem(shown)

  const isSaved = (item: StoreItem) => bank.items?.some(entry => sameQuestion(entry, item)) ?? false

  async function save(item: StoreItem) {
    if (saving) return
    setSaving(item.id)
    setSaveError(null)
    try {
      const result = await typedApi('/teacher-bank/items', 'POST', { body: { title: item.title, scenario: item.scenario } })
      // 存完當下就放進「我的題目」的列表：按鈕馬上變、分頁題數跟著加，不用重新讀
      bank.putOnTop(result.item)
    } catch (error) {
      setSaveError({ id: item.id, error })
    } finally {
      setSaving(null)
    }
  }

  const loading = store.loading && !store.data
  const emptyText = loading ? t('loading') : t('noMatch')

  return <>
    <ChipGroup label={t('store.categories')} className={styles.chips}>
      <Chip pressed={category === null} disabled={loading} onClick={() => setCategory(null)}>{t('store.all', { count: all.length })}</Chip>
      {CATEGORIES.map(key => <Chip key={key} pressed={category === key} disabled={loading} onClick={() => setCategory(key)}>
        {t('store.category', { name: t(`practice:category.${key}`), count: all.filter(item => item.category === key).length })}
      </Chip>)}
    </ChipGroup>
    {store.error && <div className={styles.loadError}>
      <FormError role="alert">{t('loadFailed')}</FormError>
      <Button variant="outline" onClick={() => void store.reload()}>{t('retry')}</Button>
    </div>}
    {!store.error && <BankListPreview
      className={styles.card}
      label={t('store.listLabel')}
      items={shown}
      selectedId={selectedId}
      onSelect={select}
      fieldLabel={t('title')}
      emptyText={emptyText}
      rowDetail={item => <>
        {t(`practice:category.${item.category}`)}
        {isSaved(item) && <span className={styles.savedBadge}>{t('store.savedBadge')}</span>}
      </>}
      sourceTag={{ label: t('tabs.store'), tone: 'store' }}
      tag={item => t(`practice:category.${item.category}`)}
      headerActions={item => <TrialAction source={{ kind: 'topic', id: item.id }} />}
      note={item => trialNote(records.data, item)}
      footnote={t('store.footnote')}
      footerActions={item => {
        const done = isSaved(item)
        return <>
          {saveError?.id === item.id && <FormError role="alert" className={styles.actionError}>{errorMessage(t, saveError.error)}</FormError>}
          <Button variant="outline" className={styles.iconButton} disabled={done || bank.items === null || saving !== null} onClick={() => void save(item)}>
            {done ? t('store.saved') : <><BookmarkIcon />{t('store.save')}</>}
          </Button>
          <Button variant="dark" onClick={() => { setSaveError(null); setUsing(item) }}>{t('use')}</Button>
        </>
      }}
    />}
    {using && <CoursePickerDialog
      source={{ kind: 'topic', id: using.id, title: using.title }}
      save={{ saved: isSaved(using), busy: bank.items === null || saving !== null, error: saveError?.id === using.id ? saveError.error : null, onSave: () => void save(using) }}
      onClose={() => setUsing(null)}
    />}
  </>
}
