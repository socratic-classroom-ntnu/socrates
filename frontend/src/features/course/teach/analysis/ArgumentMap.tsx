import { useMemo, useState, type KeyboardEvent, type ReactNode } from 'react'
import { useT } from '../../../../i18n/useT'
import { Button } from '../../../../ui'
import { classNames } from '../../../../ui/classNames'
import { quoteKey, Translated, WordsOf } from '../transcript/translation'
import type { DecisionFactors, Stance } from './types'
import { buildArgumentMap, HEIGHT, LABEL_BASELINE, WIDTH, distinct, type ArgumentEdge, type ArgumentNode, type Corner, type Said, type StanceCount, textWidth, shorten } from './argumentLayout'
import { StanceMark, toneClass } from './StanceMark'
import { factorNamer } from './analysisText'
import styles from './analysis.module.css'

const RANKED = 6
/** 本題清單的理由名稱最長 40 字，圖上只放得下這麼寬；完整名稱在提示、右側清單和細節裡。 */
const NODE_LABEL_MAX = 140
const LABEL_SIZE = 13
/** 展開理由時先列出的學生數，其餘按了才列。 */
const FIRST_PEOPLE = 2
/**
 * 選了什麼：一個因素、一群人（立場；null 是還沒歸立場）、或所有連線，都沒選是 null。
 * open 是右側展開的那一列（因素或組合），跟著選取一起記，十秒更新時不會收起來。
 */
type Selection = { kind: 'factor'; id: string } | { kind: 'stance'; id: string | null; open: string | null } | { kind: 'pairs'; open: string | null } | null
type Group = { stanceId: string | null; label: string; tone: number | null; count: number; classified: number }
type Person = { id: string; quotes: Said[] }

const pairKey = (edge: { a: string; b: string }) => `${edge.a}|${edge.b}`
/** 這群人提到的理由，依人數由多到少。 */
const reasonsOf = (nodes: ArgumentNode[], stanceId: string | null) => nodes
  .flatMap(node => { const count = node.byStance.find(part => part.stanceId === stanceId)?.count ?? 0; return count > 0 ? [{ node, count }] : [] })
  .sort((a, b) => b.count - a.count || a.node.id.localeCompare(b.node.id))

const onActivate = (action: () => void) => (event: KeyboardEvent) => {
  if (event.key !== 'Enter' && event.key !== ' ') return
  event.preventDefault()
  action()
}

/** 圓餅：每一片是一個立場提到這個因素的人數。 */
function Pie({ x, y, r, parts }: { x: number; y: number; r: number; parts: StanceCount[] }) {
  if (parts.length === 1) return <circle cx={x} cy={y} r={r} className={classNames(styles.slice, toneClass(parts[0].tone))} />
  const total = parts.reduce((sum, part) => sum + part.count, 0)
  const point = (angle: number) => `${x + r * Math.sin(angle)} ${y - r * Math.cos(angle)}`
  let angle = 0
  return <>{parts.map(part => {
    const from = angle, span = (part.count / total) * 2 * Math.PI
    angle += span
    return <path key={part.stanceId ?? 'none'} className={classNames(styles.slice, toneClass(part.tone))}
      d={`M${x} ${y}L${point(from)}A${r} ${r} 0 ${span > Math.PI ? 1 : 0} 1 ${point(from + span)}Z`} />
  })}</>
}

/**
 * 全班論點分佈：一個點是一個決策因素，越多人提到越大，落在講它的人的立場那一角。
 * 立場可以點圖例或圖上的角（同一個選取）：右側列出這群人提到的理由，點理由在原地展開學生和原話。
 * 點連線的圖例：右側列出常一起出現的理由。
 */
export function ArgumentMap({ factors, stances, nameOf, summary, onOpenStudent }: {
  factors: DecisionFactors
  stances: Stance[]
  nameOf(enrollmentId: string): string
  summary?: ReactNode
  onOpenStudent(enrollmentId: string): void
}) {
  const { t } = useT('teach')
  // 每十秒重讀一次；內容沒變就不重排，點不會動，也不花時間
  const content = JSON.stringify(factors)
  const { model, name, short } = useMemo(() => {
    const data = JSON.parse(content) as DecisionFactors
    const name = factorNamer(t, data)
    // 通用分類的名字都短，照原樣
    const short = data.taxonomy_source === 'activity' ? (id: string) => shorten(name(id), NODE_LABEL_MAX, LABEL_SIZE) : name
    return { name, short, model: buildArgumentMap(data, stances, {
      factorWidth: id => textWidth(short(id), LABEL_SIZE) + 6,
      corner: (label, count) => t('analysis.arguments.corner', { label, count }),
    }) }
  }, [content, stances, t])
  const [selection, setSelection] = useState<Selection>(null)
  const byId = useMemo(() => new Map(model.nodes.map(node => [node.id, node])), [model])
  const current = selection?.kind === 'factor' ? byId.get(selection.id) ?? null : null
  const pairs = selection?.kind === 'pairs' ? selection : null
  const picked = pairs?.open ? model.edges.find(edge => pairKey(edge) === pairs.open) ?? null : null
  // 立場照老師的順序，還沒歸立場的人排最後，有人才出現
  const groups: Group[] = [...model.corners, ...(model.unplaced.count > 0 ? [{ stanceId: null, label: t('analysis.arguments.unplaced'), tone: null, ...model.unplaced }] : [])]
  const group = selection?.kind === 'stance' ? groups.find(item => item.stanceId === selection.id) ?? null : null
  const linked = current ? model.edges.filter(edge => edge.a === current.id || edge.b === current.id) : []
  // 亮起來的點：選因素＝它和有連線的因素；選一群人＝他們提到的因素；選一個組合＝那兩個因素
  const lit = current ? new Set([current.id, ...linked.flatMap(edge => [edge.a, edge.b])])
    : group ? new Set(reasonsOf(model.nodes, group.stanceId).map(({ node }) => node.id))
    : picked ? new Set([picked.a, picked.b]) : null
  const edgeClass = (edge: ArgumentEdge) => {
    if (pairs) return picked === null ? styles.edgeOn : edge === picked ? styles.edgePicked : undefined
    if (lit === null) return undefined
    return (current ? edge.a === current.id || edge.b === current.id : lit.has(edge.a) && lit.has(edge.b)) ? styles.edgeOn : styles.edgeOff
  }
  const stanceLabel = (id: string | null) => model.corners.find(item => item.stanceId === id)?.label ?? t('analysis.arguments.unplaced')
  const pickFactor = (id: string) => setSelection(now => now?.kind === 'factor' && now.id === id ? null : { kind: 'factor', id })
  const pickStance = (id: string | null) => setSelection(now => now?.kind === 'stance' && now.id === id ? null
    : { kind: 'stance', id, open: reasonsOf(model.nodes, id)[0]?.node.id ?? null })
  const pickPairs = () => setSelection(now => now?.kind === 'pairs' ? null : { kind: 'pairs', open: null })
  const toggle = (id: string) => setSelection(now => now === null || now.kind === 'factor' ? now : { ...now, open: now.open === id ? null : id })
  const clear = () => setSelection(null)

  return <section className={styles.card} aria-labelledby="argument-map-title">
    <header className={styles.cardHead}>
      <div>
        <h2 id="argument-map-title">{t('analysis.arguments.title')}</h2>
        <p>{t('analysis.arguments.caption')}</p>
      </div>
      <span className={styles.count}>{t('analysis.arguments.population', { count: model.confirmed, classified: model.classified })}</span>
    </header>
    {summary}

    <ul className={styles.legend} aria-label={t('analysis.arguments.legend')}>
      {groups.map(item => <li key={item.stanceId ?? 'none'}><button type="button" className={classNames(styles.legendButton, toneClass(item.tone))}
        aria-pressed={group?.stanceId === item.stanceId} onClick={() => pickStance(item.stanceId)}>
        <StanceMark tone={item.tone} />{t('analysis.arguments.corner', { label: item.label, count: item.count })}
      </button></li>)}
      {model.edges.length > 0 && <li><button type="button" className={styles.legendButton} aria-pressed={pairs !== null} onClick={pickPairs}>
        <span className={styles.legendLine} aria-hidden="true" />{t('analysis.arguments.lineKey')}
      </button></li>}
    </ul>
    <div className={styles.mapBody}>
      <div className={styles.plot}>
        {model.nodes.length === 0
          ? <p className={styles.empty}>{t('analysis.arguments.empty')}</p>
          : <svg className={styles.map} viewBox={`0 0 ${WIDTH} ${HEIGHT}`} role="group" aria-label={t('analysis.arguments.svgLabel', { count: model.nodes.length })}>
            {model.corners.length === 3 && <polygon className={styles.area} points={model.corners.map(item => `${item.x},${item.y}`).join(' ')} />}
            <g aria-hidden="true">
              {model.edges.map(edge => {
                const a = byId.get(edge.a)!, b = byId.get(edge.b)!
                return <line key={pairKey(edge)} x1={a.x} y1={a.y} x2={b.x} y2={b.y} strokeWidth={1 + edge.count * 1.4}
                  className={classNames(styles.edge, edgeClass(edge))} />
              })}
            </g>
            {model.corners.map(item => <CornerButton key={item.stanceId} corner={item} selected={group?.stanceId === item.stanceId}
              dim={(current !== null || group !== null) && group?.stanceId !== item.stanceId} onPick={() => pickStance(item.stanceId)} />)}
            {/* 點畫在最後：名字永遠在連線與立場標籤的上面 */}
            {model.nodes.map(node => {
              const selected = node.id === current?.id
              return <g key={node.id} className={classNames(styles.node, lit !== null && !lit.has(node.id) && styles.nodeDim, selected && styles.nodeSelected)}
                role="button" tabIndex={0} aria-pressed={selected}
                aria-label={t('analysis.arguments.nodeLabel', { name: name(node.id), count: node.count, stances: node.byStance.map(part => `${stanceLabel(part.stanceId)} ${part.count}`).join(t('analysis.comma')) })}
                onClick={() => pickFactor(node.id)} onKeyDown={onActivate(() => pickFactor(node.id))}>
                {short(node.id) !== name(node.id) && <title>{name(node.id)}</title>}
                <circle className={styles.halo} cx={node.x} cy={node.y} r={node.r + (selected ? 5 : 2)} />
                <Pie x={node.x} y={node.y} r={node.r} parts={node.byStance} />
                <text className={styles.nodeCount} x={node.x} y={node.y + 4.5}>{node.count}</text>
                <text className={styles.nodeLabel} x={node.x} y={node.y + node.r + LABEL_BASELINE}>{short(node.id)}</text>
              </g>
            })}
          </svg>}
        <p className={styles.notice}>{t(factors.taxonomy_source === 'activity' ? 'analysis.arguments.noticeCounts' : 'analysis.arguments.notice')}</p>
      </div>

      <aside className={styles.side} aria-label={t('analysis.arguments.sideLabel')}>
        {current ? <FactorDetail name={name} node={current} linked={linked} total={model.confirmed} stanceLabel={stanceLabel} nameOf={nameOf} onPick={pickFactor} onClear={clear} onOpenStudent={onOpenStudent} />
          : group && selection?.kind === 'stance' ? <GroupDetail name={name} key={group.stanceId ?? 'none'} group={group} nodes={model.nodes} placed={model.corners.reduce((sum, item) => sum + item.count, 0)}
            open={selection.open} onToggle={toggle} nameOf={nameOf} onClear={clear} onOpenStudent={onOpenStudent} />
          : pairs ? <PairsDetail name={name} edges={model.edges} byId={byId} open={pairs.open} onToggle={toggle} nameOf={nameOf} onClear={clear} onOpenStudent={onOpenStudent} />
          : <>
            <h3>{t('analysis.arguments.pickTitle')}</h3>
            <p className={styles.muted}>{t('analysis.arguments.pickHint')}</p>
            <h4>{t('analysis.arguments.stancesTitle')}</h4>
            <ul className={styles.rows}>
              {model.corners.map(item => <li key={item.stanceId}><button type="button" className={styles.row} onClick={() => pickStance(item.stanceId)}>
                <span className={styles.rowName}><StanceMark tone={item.tone} />{item.label}</span>
                <strong>{t('analysis.people', { count: item.count })}</strong>
                <small>{t('analysis.arguments.coverage', { classified: item.classified, total: item.count })}</small>
              </button></li>)}
            </ul>
            {model.nodes.length > 0 && <>
              <h4>{t('analysis.arguments.rankTitle')}</h4>
              <ol className={styles.rows}>
                {model.nodes.slice(0, RANKED).map(node => <li key={node.id}><button type="button" className={styles.row} onClick={() => pickFactor(node.id)}>
                  <span>{name(node.id)}</span>
                  <strong>{t('analysis.people', { count: node.count })}</strong>
                  <Split parts={node.byStance} />
                </button></li>)}
              </ol>
            </>}
          </>}
      </aside>
    </div>
  </section>
}

/** 立場的角：立場名＋人數，可以點。位置由 argumentLayout 決定，點和名字會避開它。 */
function CornerButton({ corner, selected, dim, onPick }: { corner: Corner; selected: boolean; dim: boolean; onPick(): void }) {
  const { t } = useT('teach')
  const { x, y, width, height } = corner.pill
  return <g className={classNames(styles.corner, toneClass(corner.tone), selected && styles.cornerSelected, dim && styles.cornerDim)}
    role="button" tabIndex={0} aria-pressed={selected} aria-label={t('analysis.arguments.cornerLabel', { label: corner.label })}
    onClick={onPick} onKeyDown={onActivate(onPick)}>
    <title>{corner.label}</title>
    <rect x={x} y={y} width={width} height={height} rx={height / 2} />
    <text x={x + width / 2} y={y + 20}>{corner.text}</text>
  </g>
}

type Name = (factorId: string) => string
type DetailProps = { name: Name; open: string | null; onToggle(id: string): void; nameOf(enrollmentId: string): string; onClear(): void; onOpenStudent(enrollmentId: string): void }

/** 點了一群人：他們提到的理由依人數排序，點理由在原地展開；底部是有標記人數／這群人的總人數。 */
function GroupDetail({ name, group, nodes, placed, open, onToggle, nameOf, onClear, onOpenStudent }: DetailProps & { group: Group; nodes: ArgumentNode[]; placed: number }) {
  const { t } = useT('teach')
  const reasons = reasonsOf(nodes, group.stanceId)
  return <>
    <h3><StanceMark tone={group.tone} />{group.label}</h3>
    <p className={styles.muted}>{group.stanceId === null ? t('analysis.arguments.unplacedHint', { count: group.count })
      : t('analysis.arguments.stanceShare', { count: group.count, pct: Math.round(group.count / Math.max(1, placed) * 100) })}</p>
    <h4>{t('analysis.arguments.reasonsTitle')}</h4>
    {reasons.length === 0 ? <p className={styles.muted}>{t('analysis.arguments.noReasons')}</p> : <ol className={styles.rows}>
      {reasons.map(({ node, count }) => <ExpandRow key={node.id} name={name(node.id)} count={count} share={count / Math.max(1, group.count)} tone={group.tone}
        open={open === node.id} onToggle={() => onToggle(node.id)} nameOf={nameOf} onOpenStudent={onOpenStudent}
        people={node.quotes.filter(quote => quote.stanceId === group.stanceId).map(quote => ({ id: quote.enrollmentId, quotes: quote.quotes }))} />)}
    </ol>}
    <p className={styles.coverage}>
      <strong>{t('analysis.arguments.coverage', { classified: group.classified, total: group.count })}</strong>
      <span>{t('analysis.arguments.coverageHint')}</span>
    </p>
    <Button variant="quiet" className={styles.back} onClick={onClear}>{t('analysis.arguments.clear')}</Button>
  </>
}

/** 點了連線的圖例：同一位學生同時提到的兩個理由，和圖上的線是同一份資料。 */
function PairsDetail({ name, edges, byId, open, onToggle, nameOf, onClear, onOpenStudent }: DetailProps & { edges: ArgumentEdge[]; byId: Map<string, ArgumentNode> }) {
  const { t } = useT('teach')
  const sorted = [...edges].sort((x, y) => y.count - x.count || pairKey(x).localeCompare(pairKey(y)))
  const most = Math.max(1, ...edges.map(edge => edge.count))
  const said = (factor: string, student: string) => byId.get(factor)?.quotes.find(quote => quote.enrollmentId === student)?.quotes ?? []
  return <>
    <h3>{t('analysis.arguments.pairsTitle')}</h3>
    <p className={styles.muted}>{t('analysis.arguments.pairsHint')}</p>
    <ol className={styles.rows}>
      {sorted.map(edge => <ExpandRow key={pairKey(edge)} name={t('analysis.arguments.pair', { a: name(edge.a), b: name(edge.b) })} count={edge.count} share={edge.count / most} tone={null}
        open={open === pairKey(edge)} onToggle={() => onToggle(pairKey(edge))} nameOf={nameOf} onOpenStudent={onOpenStudent}
        people={edge.students.map(id => ({ id, quotes: distinct([...said(edge.a, id), ...said(edge.b, id)]) }))} />)}
    </ol>
    <Button variant="quiet" className={styles.back} onClick={onClear}>{t('analysis.arguments.clear')}</Button>
  </>
}

/** 一列理由（或組合）：人數與長條，點了在下面列出學生和原話。 */
function ExpandRow({ name, count, share, tone, people, open, onToggle, nameOf, onOpenStudent }: {
  name: string; count: number; share: number; tone: number | null; people: Person[]; open: boolean
  onToggle(): void; nameOf(enrollmentId: string): string; onOpenStudent(enrollmentId: string): void
}) {
  const { t } = useT('teach')
  return <li>
    <button type="button" className={classNames(styles.row, open && styles.rowOpen)} aria-expanded={open} onClick={onToggle}>
      <span>{name}</span>
      <strong>{t('analysis.people', { count })}</strong>
      <span className={classNames(styles.bar, toneClass(tone))} aria-hidden="true"><span style={{ width: `${share * 100}%` }} /></span>
    </button>
    {open && <People people={people} tone={tone} nameOf={nameOf} onOpenStudent={onOpenStudent} />}
  </li>
}

function People({ people, tone, nameOf, onOpenStudent }: { people: Person[]; tone: number | null; nameOf(enrollmentId: string): string; onOpenStudent(enrollmentId: string): void }) {
  const { t } = useT('teach')
  const [all, setAll] = useState(false)
  const shown = all ? people : people.slice(0, FIRST_PEOPLE)
  return <div className={styles.people}>
    <ul className={styles.quotes}>
      {shown.map(person => <li key={person.id} className={toneClass(tone)}><WordsOf student={person.id}>
        <button type="button" className={styles.link} onClick={() => onOpenStudent(person.id)}>{nameOf(person.id)}</button>
        {person.quotes.map(said => <span key={said.quote}>{t('analysis.quote', { text: said.quote })}<Translated of={quoteKey(said)} /></span>)}
      </WordsOf></li>)}
    </ul>
    {people.length > shown.length && <button type="button" className={styles.link} onClick={() => setAll(true)}>{t('analysis.arguments.morePeople', { count: people.length - shown.length })}</button>}
  </div>
}

function Split({ parts }: { parts: StanceCount[] }) {
  return <span className={styles.split} aria-hidden="true">{parts.map(part => <span key={part.stanceId ?? 'none'} className={toneClass(part.tone)} style={{ flexGrow: part.count }} />)}</span>
}

function FactorDetail({ name, node, linked, total, stanceLabel, nameOf, onPick, onClear, onOpenStudent }: {
  name: Name; node: ArgumentNode; linked: { a: string; b: string; count: number }[]; total: number
  stanceLabel(id: string | null): string; nameOf(enrollmentId: string): string
  onPick(id: string): void; onClear(): void; onOpenStudent(enrollmentId: string): void
}) {
  const { t } = useT('teach')
  return <>
    <h3>{name(node.id)}</h3>
    <p className={styles.muted}>{t('analysis.arguments.share', { count: node.count, pct: Math.round(node.count / Math.max(1, total) * 100), total })}</p>
    <Split parts={node.byStance} />
    {linked.length > 0 && <div className={styles.together}><span>{t('analysis.arguments.together')}</span>
      {[...linked].sort((x, y) => y.count - x.count).map(edge => {
        const other = edge.a === node.id ? edge.b : edge.a
        return <button key={other} type="button" className={styles.tag} onClick={() => onPick(other)}>{t('analysis.arguments.togetherItem', { name: name(other), count: edge.count })}</button>
      })}</div>}
    {node.byStance.map(part => {
      const people = node.quotes.filter(quote => quote.stanceId === part.stanceId)
      return <div key={part.stanceId ?? 'none'}>
        <h4><StanceMark tone={part.tone} />{t('analysis.arguments.corner', { label: stanceLabel(part.stanceId), count: part.count })}</h4>
        <ul className={styles.quotes}>
          {people.map(person => <li key={person.enrollmentId} className={toneClass(part.tone)}><WordsOf student={person.enrollmentId}>
            <button type="button" className={styles.link} onClick={() => onOpenStudent(person.enrollmentId)}>{nameOf(person.enrollmentId)}</button>
            {person.quotes.map(said => <span key={said.quote}>{t('analysis.quote', { text: said.quote })}<Translated of={quoteKey(said)} /></span>)}
          </WordsOf></li>)}
        </ul>
      </div>
    })}
    <Button variant="quiet" className={styles.back} onClick={onClear}>{t('analysis.arguments.clear')}</Button>
  </>
}
