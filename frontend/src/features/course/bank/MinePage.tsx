import { useMemo, useState } from 'react'
import type { components } from '../../../contract/classroomTypes'
import { useResource } from '../../../contract/useResource'
import { Menu } from '../../../components/Menu'
import { useT } from '../../../i18n/useT'
import { Button, ButtonLink, FormError, iconButtonClass } from '../../../ui'
import { BankItemDialog } from './BankItemDialog'
import { BankListPreview } from './BankListPreview'
import { CoursePickerDialog } from './CoursePickerDialog'
import { DeleteBankItemDialog } from './DeleteBankItemDialog'
import { ShelfIcon } from './icons'
import { matchesSearch } from './sameQuestion'
import { nextAfterDelete, useSelectedItem } from './selection'
import { SearchBox } from './SearchBox'
import { TrialAction, trialNote, useTrialRecords } from './Trial'
import styles from './BankPage.module.css'

type BankItem = components['schemas']['TeacherBankItemView']
type BankList = components['schemas']['TeacherBankItemList']

type Open = { kind: 'create' } | { kind: 'use'; item: BankItem } | { kind: 'edit'; item: BankItem } | { kind: 'delete'; item: BankItem } | null

/**
 * 個人題庫（題庫 1/3〈個人題庫〉；Figma 1706-605）：老師自己建立的題目和建立活動時自動存的一份，
 * 最近放進題庫的在上面。搜尋＋預覽；建立、⋮ 編輯／刪除只動題庫裡這一份；「使用這題」開選課視窗。
 */
export function MinePage() {
  const { t } = useT('teacherBank')
  const mine = useResource<BankList>('/teacher-bank/items')
  const records = useTrialRecords()
  // 建立／編輯／刪除之後直接改畫面上的列表（後端的順序規則：放進題庫的移到最上面），不用重新讀
  const [local, setLocal] = useState<BankItem[] | null>(null)
  const items = local ?? mine.data?.items ?? null
  const [query, setQuery] = useState('')
  const [open, setOpen] = useState<Open>(null)

  const shown = useMemo(() => (items ?? []).filter(item => matchesSearch(item, query)), [items, query])
  const [selectedId, select] = useSelectedItem(shown)

  function putOnTop(item: BankItem) {
    setLocal([item, ...(items ?? []).filter(entry => entry.id !== item.id)])
  }

  function created(item: BankItem) {
    setOpen(null)
    setQuery('')
    putOnTop(item)
    select(item.id)
  }

  function edited(item: BankItem, moved: boolean) {
    setOpen(null)
    if (moved) putOnTop(item)
  }

  function deleted(item: BankItem) {
    setOpen(null)
    select(nextAfterDelete(shown, item.id))
    setLocal((items ?? []).filter(entry => entry.id !== item.id))
  }

  const empty = items !== null && items.length === 0
  const createButton = <Button variant="dark" disabled={items === null} onClick={() => setOpen({ kind: 'create' })}>{t('mine.create')}</Button>

  return <main data-tour="teacher-bank-main" className={styles.page}>
    <header className={styles.headerRow}>
      <div className={styles.header}>
        <h1 className={styles.title}>{t('mine.title')}</h1>
        <p className={styles.lead}>{t('mine.lead')}</p>
      </div>
      {!empty && createButton}
    </header>
    {mine.error && items === null && <div className={styles.loadError}>
      <FormError role="alert">{t('loadFailed')}</FormError>
      <Button variant="outline" onClick={() => void mine.reload()}>{t('retry')}</Button>
    </div>}
    {empty && <section className={styles.emptyCard} aria-labelledby="bank-empty">
      <span className={styles.emptyIcon}><ShelfIcon size={22} /></span>
      <h2 id="bank-empty" className={styles.emptyTitle}>{t('mine.emptyTitle')}</h2>
      <p className={styles.emptyBody}>{t('mine.emptyBody')}</p>
      <div className={styles.emptyActions}>
        {createButton}
        <ButtonLink variant="outline" to="/teach/bank/store">{t('mine.toStore')}</ButtonLink>
      </div>
    </section>}
    {!empty && !(mine.error && items === null) && <>
      <div className={styles.toolbar}>
        <SearchBox value={query} onChange={setQuery} />
      </div>
      <BankListPreview
        className={styles.card}
        label={t('mine.listLabel')}
        items={shown}
        selectedId={selectedId}
        onSelect={select}
        fieldLabel={t('title')}
        emptyText={items === null ? t('loading') : t('noMatch')}
        rowDetail={item => item.scenario.split('\n')[0]}
        headerActions={item => <>
          <TrialAction source={{ kind: 'bankItem', id: item.id }} />
          <Menu
            label={t('mine.more', { title: item.title })}
            trigger={<span aria-hidden="true">⋮</span>}
            align="end"
            triggerClassName={iconButtonClass('quiet')}
            items={[
              { key: 'edit', label: t('mine.edit'), onSelect: () => setOpen({ kind: 'edit', item }) },
              { key: 'delete', label: t('mine.delete'), danger: true, onSelect: () => setOpen({ kind: 'delete', item }) },
            ]}
          />
        </>}
        note={item => trialNote(records.data, item)}
        footnote={t('mine.footnote')}
        footerActions={item => <Button variant="dark" onClick={() => setOpen({ kind: 'use', item })}>{t('use')}</Button>}
      />
    </>}
    {open?.kind === 'create' && <BankItemDialog onClose={() => setOpen(null)} onSaved={created} />}
    {open?.kind === 'edit' && <BankItemDialog item={open.item} onClose={() => setOpen(null)} onSaved={edited} />}
    {open?.kind === 'use' && <CoursePickerDialog source={{ kind: 'bankItem', id: open.item.id, title: open.item.title }} onClose={() => setOpen(null)} />}
    {open?.kind === 'delete' && <DeleteBankItemDialog title={open.item.title} itemId={open.item.id}
      onCancel={() => setOpen(null)} onDeleted={() => deleted(open.item)} />}
  </main>
}
