import { fireEvent, render, screen, within } from '@testing-library/react'
import { useState } from 'react'
import { MemoryRouter } from 'react-router-dom'
import { Where } from '../../../testing/pageHarness'
import { BankListPreview, type BankListItem } from './BankListPreview'
import { nextAfterDelete, useSelectedItem } from './selection'

const items: BankListItem[] = [
  { id: 'a', title: '電車難題', scenario: '第一行\n第二行' },
  { id: 'b', title: '說謊救朋友', scenario: '朋友躲在你家' },
  { id: 'c', title: '忒修斯之船', scenario: '船的木板一塊塊換掉' },
]

/** A page in miniature: the URL holds the selection, a search box filters, a delete button removes the selected item. */
function Page({ initial = items }: { initial?: BankListItem[] }) {
  const [list, setList] = useState(initial)
  const [query, setQuery] = useState('')
  const shown = list.filter(item => item.title.includes(query))
  const [selected, select] = useSelectedItem(shown)
  return <>
    <input aria-label="search" value={query} onChange={event => setQuery(event.target.value)} />
    <BankListPreview
      label="題目"
      items={shown}
      selectedId={selected}
      onSelect={select}
      fieldLabel="題目名稱"
      emptyText="找不到符合的題目"
      rowDetail={item => item.scenario.split('\n')[0]}
      footnote="說明文字"
      headerActions={item => <button type="button">⋮ {item.title}</button>}
      footerActions={item => <button type="button" onClick={() => {
        select(nextAfterDelete(shown, item.id))
        setList(current => current.filter(other => other.id !== item.id))
      }}>delete</button>}
    />
  </>
}

const renderPage = (url = '/teach/bank/mine', initial?: BankListItem[]) => render(<MemoryRouter initialEntries={[url]}>
  <Page initial={initial} />
  <Where />
</MemoryRouter>)

const previewTitle = () => screen.getByRole('heading', { level: 2 }).textContent
const where = () => screen.getByTestId('where').textContent
const row = (title: string) => within(screen.getByRole('list', { name: '題目' })).getByRole('button', { name: new RegExp(title) })

describe('BankListPreview', () => {
  it('selects the first item when the URL names none, and previews it in full', () => {
    renderPage()
    expect(previewTitle()).toBe('電車難題')
    expect(row('電車難題')).toHaveAttribute('aria-current', 'true')
    expect(screen.getByText('題目名稱')).toBeInTheDocument()
    expect(screen.getByText(/第二行/)).toBeInTheDocument()
    expect(screen.getByText('說明文字')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '⋮ 電車難題' })).toBeInTheDocument()
  })

  it('shows the scenario first line under each row title', () => {
    renderPage()
    expect(row('電車難題')).toHaveTextContent('第一行')
    expect(row('電車難題')).not.toHaveTextContent('第二行')
  })

  it('selects the item the URL names, and puts a click into the URL', () => {
    renderPage('/teach/bank/mine?item=b')
    expect(previewTitle()).toBe('說謊救朋友')
    fireEvent.click(row('忒修斯之船'))
    expect(previewTitle()).toBe('忒修斯之船')
    expect(where()).toBe('/teach/bank/mine?item=c')
  })

  it('falls back to the first item when the URL names one that is gone', () => {
    renderPage('/teach/bank/mine?item=zzz')
    expect(previewTitle()).toBe('電車難題')
    expect(where()).toBe('/teach/bank/mine?item=a')
  })

  it('moves to the first result when a search hides the selected item, and stays there after the search is cleared', () => {
    renderPage('/teach/bank/mine?item=a')
    fireEvent.change(screen.getByLabelText('search'), { target: { value: '船' } })
    expect(previewTitle()).toBe('忒修斯之船')
    fireEvent.change(screen.getByLabelText('search'), { target: { value: '' } })
    expect(previewTitle()).toBe('忒修斯之船')
  })

  it('selects the next item after deleting the selected one, or the previous one when it was last', () => {
    renderPage('/teach/bank/mine?item=b')
    fireEvent.click(screen.getByRole('button', { name: 'delete' }))
    expect(previewTitle()).toBe('忒修斯之船')
    fireEvent.click(screen.getByRole('button', { name: 'delete' }))
    expect(previewTitle()).toBe('電車難題')
  })

  it('shows the empty text and no preview when the list is empty', () => {
    renderPage('/teach/bank/mine', [])
    expect(screen.getByText('找不到符合的題目')).toBeInTheDocument()
    expect(screen.queryByRole('heading', { level: 2 })).not.toBeInTheDocument()
  })

  it('keeps the URL item while a search shows nothing', () => {
    renderPage('/teach/bank/mine?item=b')
    fireEvent.change(screen.getByLabelText('search'), { target: { value: '石虎' } })
    expect(screen.getByText('找不到符合的題目')).toBeInTheDocument()
    expect(where()).toBe('/teach/bank/mine?item=b')
  })
})

describe('nextAfterDelete', () => {
  it('picks the next item, the previous one for the last, and null when nothing is left', () => {
    expect(nextAfterDelete(items, 'a')).toBe('b')
    expect(nextAfterDelete(items, 'c')).toBe('b')
    expect(nextAfterDelete([items[0]], 'a')).toBeNull()
  })
})
