import { useMemo, useState } from 'react'
import { Menu } from '../../../components/Menu'
import { useT } from '../../../i18n/useT'
import { Button, ButtonLink, FormError, iconButtonClass } from '../../../ui'
import type { BankItem, MyBank } from './BankPage'
import { BankItemDialog } from './BankItemDialog'
import { BankListPreview } from './BankListPreview'
import { CoursePickerDialog } from './CoursePickerDialog'
import { DeleteBankItemDialog } from './DeleteBankItemDialog'
import { ShelfIcon, SparkleIcon } from './icons'
import { matchesSearch } from './sameQuestion'
import { nextAfterDelete, useSelectedItem } from './selection'
import { TrialAction, trialNote, useTrialRecords } from './Trial'
import styles from './BankPage.module.css'

type Open = { kind: 'use'; item: BankItem } | { kind: 'edit'; item: BankItem } | { kind: 'delete'; item: BankItem } | null

/**
 * 題庫頁的「我的題目」分頁（題庫 1/3〈個人題庫〉；Figma 1706-605）：老師自己建立的題目、從題庫商店收進來的，
 * 和建立活動時自動存的一份，最近放進來的在上面。搜尋＋預覽；⋮ 編輯／刪除只動這一份；「使用這題」開選課視窗。
 * 列表由 BankPage 持有（題庫商店分頁「收進我的題目」也要改它、兩個分頁的題數也從它算）。
 */
export function MinePanel({ bank, query, storeCount, onCreate }: {
  bank: MyBank
  query: string
  /** 題庫商店的題數，空白時的「逛逛題庫商店」用；還沒讀到是 null */
  storeCount: number | null
  onCreate(start: 'form' | 'ai'): void
}) {
  const { t } = useT('teacherBank')
  const records = useTrialRecords()
  const [open, setOpen] = useState<Open>(null)
  const { items } = bank

  const shown = useMemo(() => (items ?? []).filter(item => matchesSearch(item, query)), [items, query])
  const [selectedId, select] = useSelectedItem(shown)

  function edited(item: BankItem, moved: boolean) {
    setOpen(null)
    if (moved) bank.putOnTop(item)
  }

  function deleted(item: BankItem) {
    setOpen(null)
    select(nextAfterDelete(shown, item.id))
    bank.remove(item.id)
  }

  if (bank.error && items === null) {
    return <div className={styles.loadError}>
      <FormError role="alert">{t('loadFailed')}</FormError>
      <Button variant="outline" onClick={() => void bank.reload()}>{t('retry')}</Button>
    </div>
  }

  if (items !== null && items.length === 0) {
    return <section className={styles.emptyCard} aria-labelledby="bank-empty">
      <span className={styles.emptyIcon}><ShelfIcon size={22} /></span>
      <h2 id="bank-empty" className={styles.emptyTitle}>{t('mine.emptyTitle')}</h2>
      <p className={styles.emptyBody}>{t('mine.emptyBody')}</p>
      <div className={styles.emptyActions}>
        <Button variant="dark" onClick={() => onCreate('form')}>{t('mine.create')}</Button>
        <Button variant="outline" className={styles.iconButton} onClick={() => onCreate('ai')}><SparkleIcon />{t('mine.ai')}</Button>
        <ButtonLink variant="quiet" to="/teach/bank/store">
          {storeCount === null ? t('mine.toStore') : t('mine.toStoreCount', { count: storeCount })}
        </ButtonLink>
      </div>
    </section>
  }

  return <>
    <BankListPreview
      className={styles.card}
      label={t('mine.listLabel')}
      items={shown}
      selectedId={selectedId}
      onSelect={select}
      fieldLabel={t('title')}
      emptyText={items === null ? t('loading') : t('noMatch')}
      rowDetail={item => item.scenario.split('\n')[0]}
      sourceTag={{ label: t('tabs.mine'), tone: 'mine' }}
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
    {open?.kind === 'edit' && <BankItemDialog item={open.item} onClose={() => setOpen(null)} onSaved={edited} />}
    {open?.kind === 'use' && <CoursePickerDialog source={{ kind: 'bankItem', id: open.item.id, title: open.item.title }} onClose={() => setOpen(null)} />}
    {open?.kind === 'delete' && <DeleteBankItemDialog title={open.item.title} itemId={open.item.id}
      onCancel={() => setOpen(null)} onDeleted={() => deleted(open.item)} />}
  </>
}
