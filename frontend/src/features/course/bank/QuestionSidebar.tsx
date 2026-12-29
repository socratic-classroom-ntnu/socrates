import { useId, useState } from 'react'
import type { components } from '../../../contract/classroomTypes'
import { RereadNotice } from '../../../shared/RereadNotice'
import { Dialog } from '../../../components/Dialog'
import { useT } from '../../../i18n/useT'
import { Button, FormError } from '../../../ui'
import { shownTitle } from '../reading'
import { AiDraftPanel, type AiMaterial } from './AiDraftPanel'
import { BankScenario, type BankListItem } from './BankListPreview'
import { BookIcon, CheckIcon, ChevronRightIcon } from './icons'
import { PickQuestionDialog } from './PickQuestionDialog'
import { broughtIn, isApplied, pyStrip, type QuestionText, sameAsMine } from './sameQuestion'
import { useLocalizedResource } from '../../../shared/useLocalizedResource'
import { useBankTopics } from './useLocalized'
import { tabPanel, Tabs } from './Tabs'
import styles from './QuestionSidebar.module.css'

type Topic = components['schemas']['PracticeTopic']
type BankList = components['schemas']['TeacherBankItemList']
type Tab = 'recommended' | 'ai'
type Card = Omit<BankListItem, 'id'> & { key: string; source: { kind: 'mine' } | { kind: 'store'; category: Topic['category'] } }

/**
 * 「題庫推薦」最上面放幾題老師自己的題目：後端已經照「最近放進題庫」排好（建立、從商店收進、改過、
 * 建立活動時自動存，都會移到最上面），取前幾題就是最近用到的。再多就把商店推薦擠到很下面，
 * 其他的在「查看所有題目」的「我的題目」分頁看。
 */
export const MINE_IN_SIDEBAR = 5

/**
 * 推薦卡：我的題目（最多 MINE_IN_SIDEBAR 題，照後端的順序）在前，商店的推薦題在後；
 * 商店題跟上面列出的某一題相同（sameAsMine）就不再列一次。我的題目讀不到時只列商店推薦。
 */
export function sidebarCards(store: Topic[], mine: BankList['items'] | null): Card[] {
  const own: Card[] = (mine ?? []).slice(0, MINE_IN_SIDEBAR).map(item => ({ ...item, key: `mine-${item.id}`, source: { kind: 'mine' } }))
  const recommended: Card[] = store.filter(topic => topic.recommended)
    .map(topic => ({ key: `store-${topic.id}`, title: topic.title, scenario: topic.body, source: { kind: 'store', category: topic.category } }))
  return [...own, ...recommended.filter(card => !own.some(entry => sameAsMine(entry, card)))]
}

/** 帶入的是畫面上的語言（broughtIn） */
type Question = Parameters<typeof broughtIn>[0]

type Props = {
  /** AI 出題送去哪門課（只有這門課的老師能用） */
  courseId: string
  /** 活動名稱、情境描述兩欄目前的內容 */
  current: QuestionText
  /** 正在存檔、恢復提示開著（或還在讀本機暫存）時不能帶入 */
  blocked: boolean
  /** 把兩欄換成這題（只有這兩欄，不動時間）；from 是題庫或 AI 出題 */
  onApply(question: QuestionText, from: 'bank' | 'ai'): void
  /** AI 出題開始／結束生成 */
  onGeneratingChange?(generating: boolean): void
  /** AI 出題生成成功：用到的 PDF 和連結，帶入「給學生看的資料」 */
  onMaterials?(materials: AiMaterial[]): void
  /** AI 出題按 × 拿掉一份帶進去的 PDF 或連結（新增活動頁從「給學生看的資料」一起拿掉） */
  onMaterialRemoved?(key: string): void
}

const isEmpty = (form: QuestionText) => pyStrip(form.title) === '' && pyStrip(form.scenario) === ''

/**
 * 新增活動頁右側欄（題庫 2/3〈新增活動頁右側欄〉；Figma 1721-10955）：
 * 「題庫推薦」先列老師自己最近的幾題（sidebarCards），再列商店推薦題，底部「查看所有題目」開挑選視窗；「AI 出題」見 AiDraftPanel
 * （換分頁時不卸載，加入的資料和生成結果都留著）。
 * 兩欄已經有自己寫的內容時，「使用這題」先問要不要取代（〈取代確認〉；Figma 1721-11368），
 * 確認視窗疊在挑選視窗上面。「已帶入」和要不要問用同一個 isApplied。
 */
export function QuestionSidebar({ courseId, current, blocked, onApply, onGeneratingChange, onMaterials, onMaterialRemoved }: Props) {
  const { t } = useT('teacherBank')
  const idBase = useId()
  const store = useBankTopics()
  // 讀不到就當沒有，只列商店推薦（不擋住商店的題目，也不另外報錯）
  const mine = useLocalizedResource<BankList>('/teacher-bank/items', { keep: true })
  const [tab, setTab] = useState<Tab>('recommended')
  const [picking, setPicking] = useState(false)
  const [confirm, setConfirm] = useState<{ question: Question; fromPicker: boolean } | null>(null)

  // 兩份都有結果（我的題目失敗也算）才排卡片，免得我的題目晚到、把已經看到的商店題往下推
  const mineSettled = mine.data !== null || mine.error != null
  const cards = store.data !== null && mineSettled ? sidebarCards(store.data, mine.data?.items ?? null) : null

  function apply(question: Question, fromPicker: boolean) {
    setConfirm(null)
    if (fromPicker) setPicking(false)
    onApply(broughtIn(question), 'bank')
  }

  function request(question: Question, fromPicker: boolean) {
    if (blocked || isApplied(current, question)) return
    if (isEmpty(current)) apply(question, fromPicker)
    else setConfirm({ question, fromPicker })
  }

  return <aside className={tab === 'ai' ? `${styles.side} ${styles.tall}` : styles.side} aria-label={t('side.tabsLabel')}>
    <div className={styles.panel}>
      <Tabs<Tab>
        className={styles.tabs}
        tone="primary"
        label={t('side.tabsLabel')}
        idBase={idBase}
        selected={tab}
        onSelect={setTab}
        items={[{ key: 'recommended', label: t('side.recommended'), icon: <BookIcon /> }, { key: 'ai', label: t('side.ai') }]}
      />
      {tab === 'recommended' && <div {...tabPanel(idBase, 'recommended')} className={styles.body}>
        <div className={styles.scroll}>
          {store.error != null && store.data === null && <div className={styles.loadError}>
            <FormError role="alert">{t('loadFailed')}</FormError>
            <Button variant="outline" onClick={() => void store.reload()}>{t('retry')}</Button>
          </div>}
          {store.error == null && cards === null && <p className={styles.status}>{t('loading')}</p>}
          {mine.stale && <RereadNotice error={mine.error} retry={mine.reload} />}
          {cards !== null && <ul className={styles.cards} aria-label={t('side.listLabel')}>
            {cards.map(card => {
              const applied = isApplied(current, card)
              return <li key={card.key} className={`${styles.card}${applied ? ` ${styles.applied}` : ''}`}>
                <h3 id={`${idBase}-${card.key}`} className={styles.cardTitle}>{shownTitle(card)}</h3>
                <BankScenario className={styles.cardBody} item={card} />
                <div className={styles.cardFoot}>
                  {card.source.kind === 'mine'
                    ? <span className={styles.mineTag}>{t('tabs.mine')}</span>
                    : <span className={styles.category}>{t(`practice:category.${card.source.category}`)}</span>}
                  <Button className={`${styles.use}${applied ? ` ${styles.useApplied}` : ''}`} disabled={applied || blocked || (card.source.kind === 'mine' && mine.stale)}
                    aria-describedby={`${idBase}-${card.key}`}
                    onClick={() => request(card, false)}>
                    {applied ? <><CheckIcon />{t('pick.applied')}</> : t('use')}
                  </Button>
                </div>
              </li>
            })}
          </ul>}
        </div>
        <div className={styles.foot}>
          <Button variant="quiet" className={styles.viewAll} onClick={() => setPicking(true)}>
            {t('side.viewAll')}
            <ChevronRightIcon />
          </Button>
        </div>
      </div>}
      <div {...tabPanel(idBase, 'ai')} className={styles.body} hidden={tab !== 'ai'}>
        <AiDraftPanel courseId={courseId} current={current} blocked={blocked} onApply={question => onApply(question, 'ai')} onGeneratingChange={onGeneratingChange} onMaterials={onMaterials} onMaterialRemoved={onMaterialRemoved} />
      </div>
    </div>
    {picking && <PickQuestionDialog current={current} disabled={blocked} onClose={() => setPicking(false)} onUse={question => request(question, true)} />}
    {confirm && <Dialog
      title={t('replace.title', { title: shownTitle(confirm.question) })}
      onClose={() => setConfirm(null)}
      footer={<>
        <Button variant="quiet" data-autofocus onClick={() => setConfirm(null)}>{t('replace.keep')}</Button>
        <Button variant="primary" onClick={() => apply(confirm.question, confirm.fromPicker)}>{t('replace.confirm')}</Button>
      </>}
    ><p className={styles.replaceBody}>{t('replace.body')}</p></Dialog>}
  </aside>
}
