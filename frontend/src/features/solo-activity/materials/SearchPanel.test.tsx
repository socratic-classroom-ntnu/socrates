import { createRef, useState } from 'react'
import { render, screen, fireEvent } from '@testing-library/react'
import { applyLocale } from '../../../i18n'
import { SearchPanel } from './SearchPanel'
import type { SoloSearchState } from './useSoloSearch'

beforeAll(() => { void applyLocale('zh-Hant') })

function show(used: number, problem: SoloSearchState['problem'] = null) {
  const search: SoloSearchState = {
    list: { limit: 20, used, available: true, ended: false, items: [] }, current: null, pending: null, page: null, openFound: jest.fn(), closePage: jest.fn(),
    problem, last: null, available: true, run: jest.fn(), cancel: jest.fn(), show: jest.fn(),
  }
  function Page() {
    const [query, setQuery] = useState('')
    return <SearchPanel search={search} inputRef={createRef<HTMLInputElement>()} query={query} setQuery={setQuery}
      onOpenMaterial={jest.fn()} onShowMaterials={jest.fn()} onTalk={jest.fn()} />
  }
  const result = render(<Page />)
  return { ...result, search }
}

test('search stays usable without displaying quota or remaining searches', () => {
  const { container, search } = show(19)
  expect(container).not.toHaveTextContent(/19|20|次|剩餘|還能查/)
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: '新聞' } })
  fireEvent.click(screen.getByRole('button', { name: /^查$/ }))
  expect(search.run).toHaveBeenCalledWith({ kind: 'free', query: '新聞' })
})

test.each([null, 'limit'] as const)('exhaustion is honest and has no number (%s)', problem => {
  const { container } = show(20, problem)
  expect(screen.getByText('目前無法繼續查詢')).toBeInTheDocument()
  expect(screen.getByRole('searchbox')).toBeDisabled()
  expect(container).not.toHaveTextContent(/20|次|網路不穩|沒有回應/)
})

test('unsupported providers explain the actual capability limitation', () => {
  show(0, 'unavailable')
  expect(screen.getByRole('alert')).toHaveTextContent('AI 連線不支援網路搜尋')
})
