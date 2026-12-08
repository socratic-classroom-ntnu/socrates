import { useMemo, useState } from 'react'
import { typedApi } from '../../../contract/classroomClient'
import type { components } from '../../../contract/classroomTypes'
import { useResource } from '../../../contract/useResource'
import { errorMessage } from '../../../i18n/errors'
import { useT } from '../../../i18n/useT'
import { Button, Chip, ChipGroup, FormError } from '../../../ui'
import { BankListPreview } from './BankListPreview'
import { BookmarkIcon } from './icons'
import { matchesSearch, sameQuestion } from './sameQuestion'
import { useSelectedItem } from './selection'
import styles from './BankPage.module.css'

type Topic = components['schemas']['PracticeTopic']
type BankItem = components['schemas']['TeacherBankItemView']
type BankList = components['schemas']['TeacherBankItemList']
type StoreItem = { id: string; title: string; scenario: string; category: Topic['category'] }

// 分類 chip 的順序（學生端 practice.ts 的 category 也是這個順序）
const CATEGORIES = ['life', 'honesty', 'self', 'tech'] as const

/**
 * 題庫商店（題庫 1/3〈題庫商店〉；Figma 1721-10791）：蘇格拉底教室整理好的全部題目（學生「我的對話」那份），
 * 分類＋搜尋＋預覽；「存到個人題庫」存一份副本，「使用這題」開選課視窗。
 */
export function StorePage() {
  const { t } = useT('teacherBank')
  const store = useResource<Topic[]>('/solo/practice/bank')
  const mine = useResource<BankList>('/teacher-bank/items')
  const [query, setQuery] = useState('')
  const [category, setCategory] = useState<string | null>(null)
  // 這次存過的題目：存完當下按鈕就變，不用等個人題庫重新讀
  const [saved, setSaved] = useState<BankItem[]>([])
  const [saving, setSaving] = useState<string | null>(null)
  const [saveError, setSaveError] = useState<{ id: string; error: unknown } | null>(null)

  const all = useMemo<StoreItem[]>(() => (store.data ?? []).map(topic => ({
    id: topic.id, title: topic.title, scenario: topic.body, category: topic.category,
  })), [store.data])
  const shown = useMemo(() => all.filter(item => (category === null || item.category === category) && matchesSearch(item, query)), [all, category, query])
  const [selectedId, select] = useSelectedItem(shown)

  const bankItems = mine.data ? [...mine.data.items, ...saved] : null
  const isSaved = (item: StoreItem) => bankItems?.some(entry => sameQuestion(entry, item)) ?? false

  async function save(item: StoreItem) {
    if (saving) return
    setSaving(item.id)
    setSaveError(null)
    try {
      const result = await typedApi('/teacher-bank/items', 'POST', { body: { title: item.title, scenario: item.scenario } })
      setSaved(previous => [...previous, result.item])
    } catch (error) {
      setSaveError({ id: item.id, error })
    } finally {
      setSaving(null)
    }
  }

  const loading = store.loading && !store.data
  const emptyText = loading ? t('loading') : t('noMatch')

  return <main className={styles.page}>
    <header className={styles.header}>
      <h1 className={styles.title}>{t('store.title')}</h1>
      <p className={styles.lead}>{t('store.lead')}</p>
    </header>
    <div className={styles.toolbar}>
      <span className={styles.searchBox}>
        <SearchIcon />
        <input type="search" className={styles.search} aria-label={t('searchLabel')} placeholder={t('searchPlaceholder')}
          maxLength={200} value={query} onChange={event => setQuery(event.target.value)} />
      </span>
      <ChipGroup label={t('store.categories')}>
        <Chip pressed={category === null} disabled={loading} onClick={() => setCategory(null)}>{t('store.all', { count: all.length })}</Chip>
        {CATEGORIES.map(key => <Chip key={key} pressed={category === key} disabled={loading} onClick={() => setCategory(key)}>
          {t('store.category', { name: t(`practice:category.${key}`), count: all.filter(item => item.category === key).length })}
        </Chip>)}
      </ChipGroup>
    </div>
    {store.error && <div className={styles.loadError}>
      <FormError role="alert">{t('store.loadFailed')}</FormError>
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
      rowDetail={item => t(`practice:category.${item.category}`)}
      tag={item => t(`practice:category.${item.category}`)}
      footnote={t('store.footnote')}
      footerActions={item => {
        const done = isSaved(item)
        return <>
          {saveError?.id === item.id && <FormError role="alert" className={styles.actionError}>{errorMessage(t, saveError.error)}</FormError>}
          <Button variant="outline" className={styles.iconButton} disabled={done || bankItems === null || saving !== null} onClick={() => void save(item)}>
            {done ? t('store.saved') : <><BookmarkIcon />{t('store.save')}</>}
          </Button>
          <Button variant="dark">{t('use')}</Button>
        </>
      }}
    />}
  </main>
}

function SearchIcon() {
  return <svg className={styles.searchIcon} width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
    <circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" />
  </svg>
}
