import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { useState } from 'react'
import { addActivityMaterialLink, ApiError, uploadActivityMaterial, type ActivityMaterial } from '../../../../contract/classroomClient'
import { applyLocale } from '../../../../i18n'
import { MaterialsCard } from './MaterialsCard'

jest.mock('../../../../contract/classroomClient', () => {
  const actual = jest.requireActual<typeof import('../../../../contract/classroomClient')>('../../../../contract/classroomClient')
  return { ApiError: actual.ApiError, addActivityMaterialLink: jest.fn(), uploadActivityMaterial: jest.fn() }
})

beforeAll(() => { void applyLocale('zh-Hant') })
beforeEach(() => jest.mocked(addActivityMaterialLink).mockReset())

function material(extra: Partial<ActivityMaterial> = {}): ActivityMaterial {
  return { id: 'm-1', kind: 'pdf', display: 'pdf', title: '第 3 週講義.pdf', source: '', url: null, video_id: null, page_count: 8, visible: true, readable: true, ...extra }
}

function Harness({ initial = [], readOnly = false, seen }: { initial?: ActivityMaterial[]; readOnly?: boolean; seen?: (items: ActivityMaterial[]) => void }) {
  const [items, setItems] = useState(initial)
  return <MaterialsCard courseId="c-1" items={items} readOnly={readOnly} onChange={next => { setItems(next); seen?.(next) }} />
}

test('each material says how students will see it', () => {
  render(<Harness initial={[
    material(),
    material({ id: 'm-2', kind: 'youtube', display: 'youtube', title: 'Justice 第一講', source: 'YouTube · Harvard University' }),
    material({ id: 'm-3', kind: 'link', display: 'reader', title: '第 3 週補充', source: 'course.example.org' }),
    material({ id: 'm-4', kind: 'link', display: 'embed', title: 'Doing vs. Allowing Harm', source: 'plato.stanford.edu' }),
  ]} />)
  const rows = screen.getAllByRole('listitem')
  expect(rows[0]).toHaveTextContent('PDF · 8 頁 · 已上傳')
  expect(rows[0]).toHaveTextContent('學生在站上預覽')
  expect(rows[1]).toHaveTextContent('可直接嵌入（YouTube 播放器）')
  expect(rows[2]).toHaveTextContent('網站不允許嵌入，將以閱讀模式顯示')
  expect(rows[3]).toHaveTextContent('可直接嵌入')
  for (const row of rows) expect(within(row).getByRole('checkbox', { name: '給學生看' })).toBeChecked()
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

test('a PDF over 20 MB is refused before it is sent', async () => {
  render(<Harness />)
  const big = new File(['x'], 'big.pdf', { type: 'application/pdf' })
  Object.defineProperty(big, 'size', { value: 21 * 1024 * 1024 })
  fireEvent.change(screen.getByTestId('material-file'), { target: { files: [big] } })
  expect(await screen.findByRole('alert')).toHaveTextContent('每個 PDF 最多 20 MB')
  expect(uploadActivityMaterial).not.toHaveBeenCalled()
})

test('an uploaded PDF joins the list; unticking hides it from students, the bin removes it', async () => {
  const seen = jest.fn()
  jest.mocked(uploadActivityMaterial).mockResolvedValue(material({ id: 'm-5', title: 'handout.pdf', page_count: 2 }))
  render(<Harness seen={seen} />)
  fireEvent.change(screen.getByTestId('material-file'), { target: { files: [new File(['%PDF-1.4'], 'handout.pdf', { type: 'application/pdf' })] } })
  expect(await screen.findByText('handout.pdf')).toBeInTheDocument()
  fireEvent.click(screen.getByRole('checkbox', { name: '給學生看' }))
  expect(seen).toHaveBeenLastCalledWith([expect.objectContaining({ id: 'm-5', visible: false })])
  fireEvent.click(screen.getByRole('button', { name: '刪除「handout.pdf」' }))
  await waitFor(() => expect(seen).toHaveBeenLastCalledWith([]))
})

test('read-only shows the list without the add controls', () => {
  render(<Harness readOnly initial={[material()]} />)
  expect(screen.queryByLabelText('貼上網址')).toBeNull()
  expect(screen.queryByRole('button', { name: /刪除/ })).toBeNull()
  expect(screen.getByRole('checkbox', { name: '給學生看' })).toBeDisabled()
})
