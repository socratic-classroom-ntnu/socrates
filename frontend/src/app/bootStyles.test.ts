import { orderStylesheets } from './bootStyles'

const hrefs = () => [...document.querySelectorAll('link[rel="stylesheet"]')].map(link => link.getAttribute('href'))

afterEach(() => { document.head.innerHTML = ''; document.body.innerHTML = '' })

test('the main stylesheet ends up ahead of the styles of pages loaded later', async () => {
  document.body.innerHTML = '<div id="root"></div><link rel="stylesheet" href="/assets/index.css">'
  let ready = false
  const done = orderStylesheets().then(() => { ready = true })
  await Promise.resolve()
  // 搬過去的那份載完之前，原本的留著、畫面也還不換
  expect(ready).toBe(false)
  expect(document.body.querySelector('link')).not.toBeNull()
  document.head.querySelector('link').dispatchEvent(new Event('load'))
  await done
  const page = document.createElement('link')
  page.rel = 'stylesheet'
  page.href = '/assets/page.css'
  document.head.appendChild(page)
  expect(hrefs()).toEqual(['/assets/index.css', '/assets/page.css'])
  expect(document.body.querySelector('link')).toBeNull()
})
