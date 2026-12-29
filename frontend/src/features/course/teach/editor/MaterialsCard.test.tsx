import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { useState } from 'react'
import { addActivityMaterialLink, ApiError, uploadActivityMaterial, type ActivityMaterial } from '../../../../contract/classroomClient'
import { applyLocale } from '../../../../i18n'
import { MaterialsCard, UNDO_MS } from './MaterialsCard'

jest.mock('../../../../contract/classroomClient', () => {
  const actual = jest.requireActual<typeof import('../../../../contract/classroomClient')>('../../../../contract/classroomClient')
  return { ApiError: actual.ApiError, addActivityMaterialLink: jest.fn(), uploadActivityMaterial: jest.fn() }
})

beforeAll(() => { void applyLocale('zh-Hant') })
beforeEach(() => jest.mocked(addActivityMaterialLink).mockReset())

function material(extra: Partial<ActivityMaterial> = {}): ActivityMaterial {
  return { id: 'm-1', kind: 'pdf', display: 'pdf', title: '第 3 週講義.pdf', source: '', url: null, video_id: null, page_count: 8, visible: true, readable: true, ...extra }
}

type HarnessProps = {
  initial?: ActivityMaterial[]
  readOnly?: boolean
  seen?: (items: ActivityMaterial[]) => void
  removed?: boolean
  copiedFromEnded?: boolean
  onRemoved?: (item: ActivityMaterial) => void
  onRestored?: (item: ActivityMaterial) => void
}

function Harness({ initial = [], readOnly = false, seen, ...rest }: HarnessProps) {
  const [items, setItems] = useState(initial)
  return <MaterialsCard courseId="c-1" items={items} readOnly={readOnly} onChange={next => { setItems(next); seen?.(next) }} {...rest} />
}

test('only a link shown in reader mode carries a note; the rest just show title and source', () => {
  render(<Harness initial={[
    material(),
    material({ id: 'm-2', kind: 'youtube', display: 'youtube', title: 'Justice 第一講', source: 'YouTube · Harvard University' }),
    material({ id: 'm-3', kind: 'link', display: 'reader', title: '第 3 週補充', source: 'course.example.org' }),
    material({ id: 'm-4', kind: 'link', display: 'embed', title: 'Doing vs. Allowing Harm', source: 'plato.stanford.edu' }),
  ]} />)
  const rows = screen.getAllByRole('listitem')
  expect(rows[0]).toHaveTextContent('PDF · 8 頁 · 已上傳')
  expect(rows[0]).not.toHaveTextContent('學生在站上預覽')
  expect(rows[1]).toHaveTextContent('Justice 第一講YouTube · Harvard University')
  expect(rows[1]).not.toHaveTextContent('可直接嵌入')
  expect(rows[2]).toHaveTextContent('網站不允許嵌入，將以閱讀模式顯示')
  expect(rows[3]).toHaveTextContent('Doing vs. Allowing Harmplato.stanford.edu')
  expect(rows[3]).not.toHaveTextContent('可直接嵌入')
  // In the card means for students: nothing to tick, only × to take it out.
  expect(screen.queryByRole('checkbox')).not.toBeInTheDocument()
  expect(screen.queryByText('學生看不到')).not.toBeInTheDocument()
  expect(within(rows[0]).getByRole('button', { name: '移除「第 3 週講義.pdf」' })).toBeInTheDocument()
})

test('one saved as hidden says so, and stays hidden through × and 復原 of it or another', () => {
  const seen = jest.fn()
  render(<Harness seen={seen} initial={[material(), material({ id: 'm-2', title: '解答.pdf', visible: false })]} />)
  const [handout, answers] = screen.getAllByRole('listitem')
  expect(within(handout).queryByText('學生看不到')).not.toBeInTheDocument()
  expect(within(answers).getByText('學生看不到')).toBeInTheDocument()
  expect(screen.queryByRole('checkbox')).not.toBeInTheDocument()

  fireEvent.click(within(handout).getByRole('button', { name: '移除「第 3 週講義.pdf」' }))
  expect(seen).toHaveBeenLastCalledWith([expect.objectContaining({ id: 'm-2', visible: false })])
  fireEvent.click(screen.getByRole('button', { name: '移除「解答.pdf」' }))
  expect(seen).toHaveBeenLastCalledWith([])
  fireEvent.click(screen.getByRole('button', { name: '復原' }))
  expect(seen).toHaveBeenLastCalledWith([expect.objectContaining({ id: 'm-2', visible: false })])
  expect(screen.getByText('學生看不到')).toBeInTheDocument()
})

test('a read-only card also says which one students cannot see', () => {
  render(<Harness readOnly initial={[material({ visible: false })]} />)
  expect(screen.getByText('學生看不到')).toBeInTheDocument()
})

test('a pasted link is read by the server and added to the list', async () => {
  const seen = jest.fn()
  jest.mocked(addActivityMaterialLink).mockResolvedValue(material({ id: 'm-9', kind: 'link', display: 'reader', title: '第 3 週補充', source: 'course.example.org' }))
  render(<Harness seen={seen} />)
  fireEvent.change(screen.getByLabelText('貼上網址'), { target: { value: ' https://course.example.org/week3 ' } })
  fireEvent.click(screen.getByRole('button', { name: '加連結' }))
  expect(await screen.findByText('第 3 週補充')).toBeInTheDocument()
  expect(addActivityMaterialLink).toHaveBeenCalledWith('c-1', 'https://course.example.org/week3')
  expect(screen.getByLabelText('貼上網址')).toHaveValue('')
  expect(seen).toHaveBeenLastCalledWith([expect.objectContaining({ id: 'm-9' })])
})

test('a link the server refuses says why and keeps what was typed', async () => {
  jest.mocked(addActivityMaterialLink).mockRejectedValue(new ApiError(422, 'MATERIAL_LINK_BLOCKED'))
  render(<Harness />)
  fireEvent.change(screen.getByLabelText('貼上網址'), { target: { value: 'http://10.0.0.1/' } })
  fireEvent.click(screen.getByRole('button', { name: '加連結' }))
  expect(await screen.findByRole('alert')).toHaveTextContent('這個網址不能使用，請貼公開網站的網址。')
  expect(screen.getByLabelText('貼上網址')).toHaveValue('http://10.0.0.1/')
})

test('text that is not a link gets the site\'s own reason, not the browser\'s bubble', async () => {
  jest.mocked(addActivityMaterialLink).mockRejectedValue(new ApiError(422, 'MATERIAL_LINK_INVALID'))
  render(<Harness />)
  const box = screen.getByLabelText('貼上網址')
  fireEvent.change(box, { target: { value: '不是網址' } })
  expect(box.closest('form')).toHaveAttribute('novalidate')
  fireEvent.click(screen.getByRole('button', { name: '加連結' }))
  expect(await screen.findByRole('alert')).toHaveTextContent('網址格式不對，請貼 http 或 https 開頭的網址。')
  expect(box).toHaveValue('不是網址')
})

test('a PDF over 20 MB is refused before it is sent', async () => {
  render(<Harness />)
  const big = new File(['x'], 'big.pdf', { type: 'application/pdf' })
  Object.defineProperty(big, 'size', { value: 21 * 1024 * 1024 })
  fireEvent.change(screen.getByTestId('material-file'), { target: { files: [big] } })
  expect(await screen.findByRole('alert')).toHaveTextContent('每個 PDF 最多 20 MB')
  expect(uploadActivityMaterial).not.toHaveBeenCalled()
})

test('an uploaded PDF joins the list; × takes it out', async () => {
  const seen = jest.fn()
  jest.mocked(uploadActivityMaterial).mockResolvedValue(material({ id: 'm-5', title: 'handout.pdf', page_count: 2 }))
  render(<Harness seen={seen} />)
  fireEvent.change(screen.getByTestId('material-file'), { target: { files: [new File(['%PDF-1.4'], 'handout.pdf', { type: 'application/pdf' })] } })
  expect(await screen.findByText('handout.pdf')).toBeInTheDocument()
  expect(seen).toHaveBeenLastCalledWith([expect.objectContaining({ id: 'm-5' })])
  fireEvent.click(screen.getByRole('button', { name: '移除「handout.pdf」' }))
  await waitFor(() => expect(seen).toHaveBeenLastCalledWith([]))
})

test('復原 puts a removed material back where it was, for eight seconds', () => {
  jest.useFakeTimers()
  try {
    const removed = jest.fn()
    const restored = jest.fn()
    render(<Harness onRemoved={removed} onRestored={restored} initial={[
      material(), material({ id: 'm-2', title: '補充.pdf' }), material({ id: 'm-3', title: '延伸.pdf' }),
    ]} />)
    fireEvent.click(screen.getByRole('button', { name: '移除「補充.pdf」' }))
    expect(screen.queryByText('補充.pdf')).toBeNull()
    expect(removed).toHaveBeenCalledWith(expect.objectContaining({ id: 'm-2' }))
    expect(screen.getByRole('status')).toHaveTextContent('已移除「補充.pdf」')
    fireEvent.click(screen.getByRole('button', { name: '復原' }))
    expect(restored).toHaveBeenCalledWith(expect.objectContaining({ id: 'm-2' }))
    expect(screen.getAllByRole('listitem').map(row => row.querySelector('strong')?.textContent))
      .toEqual(['第 3 週講義.pdf', '補充.pdf', '延伸.pdf'])

    fireEvent.click(screen.getByRole('button', { name: '移除「延伸.pdf」' }))
    act(() => { jest.advanceTimersByTime(UNDO_MS - 100) })
    expect(screen.getByRole('button', { name: '復原' })).toBeInTheDocument()
    act(() => { jest.advanceTimersByTime(200) })
    expect(screen.queryByRole('button', { name: '復原' })).toBeNull()
    expect(screen.getAllByRole('listitem')).toHaveLength(2)
  } finally {
    jest.useRealTimers()
  }
})

test('an ended activity says its materials were removed', () => {
  render(<Harness removed initial={[]} />)
  expect(screen.getByRole('note')).toHaveTextContent('活動已結束，老師的資料已在結束時移除。')
  expect(screen.queryByLabelText('貼上網址')).toBeNull()
  expect(screen.queryByText(/還沒有資料/)).toBeNull()
})

test('a copy of an ended activity asks for the materials again', () => {
  render(<Harness copiedFromEnded />)
  expect(screen.getByRole('note')).toHaveTextContent('原活動的資料已在結束時移除，需要的話請重新上傳。')
  expect(screen.getByLabelText('貼上網址')).toBeInTheDocument()
})

test('read-only shows the list without the add or remove controls', () => {
  render(<Harness readOnly initial={[material()]} />)
  expect(screen.queryByLabelText('貼上網址')).toBeNull()
  expect(screen.queryByRole('button', { name: /移除/ })).toBeNull()
})

test('an empty list shows only the add controls, with no empty-state text or note about embedding', () => {
  render(<Harness />)
  expect(screen.queryByText(/還沒有資料/)).toBeNull()
  expect(screen.queryByRole('list')).toBeNull()
  expect(screen.queryByText(/嵌入/)).toBeNull()
  expect(screen.getByLabelText('貼上網址')).not.toHaveAttribute('aria-describedby')
})
