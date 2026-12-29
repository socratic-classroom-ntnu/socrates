import fs from 'node:fs'
import path from 'node:path'
import login from '../i18n/locales/en/login'
import { NAMESPACES } from '../i18n/namespaces'

const SRC = path.resolve(__dirname, '..')
const resolve = (from: string, spec: string) => {
  const base = path.resolve(path.dirname(from), spec)
  return [base + '.ts', base + '.tsx', path.join(base, 'index.ts')].find(file => fs.existsSync(file))
}
// errors.ts 只有對話頁和教材的錯誤碼用到這兩個
// index.ts 的 'teach' 只是拿來看其餘那份載了沒
const ALLOWED = ['i18n/errors.ts solo', 'i18n/errors.ts materials', 'i18n/index.ts teach']

// 第一包（main.tsx 靜態 import 得到的檔）用到的文字，都要在登入頁的那份語言檔裡，不然會露出 key
test('everything in the first bundle only uses the login namespaces', () => {
  const seen = new Set<string>()
  const missing: string[] = []
  const used = new RegExp(`(?:useT\\(|['\`])(${NAMESPACES.join('|')})(?:['\`]\\)|:[A-Za-z])`, 'g')
  const walk = (file: string) => {
    if (seen.has(file) || file.includes('i18n/locales')) return
    seen.add(file)
    const source = fs.readFileSync(file, 'utf8')
    for (const [, ns] of source.matchAll(used)) {
      const where = `${path.relative(SRC, file)} ${ns}`
      if (!(ns in login) && !ALLOWED.includes(where)) missing.push(where)
    }
    for (const [, typeOnly, spec] of source.matchAll(/^\s*(?:import|export)\s+(type\s+)?(?:[^'";]*?\sfrom\s+)?['"](\.[^'"]+)['"]/gm)) {
      const next = !typeOnly && resolve(file, spec)
      if (next) walk(next)
    }
  }
  walk(path.join(SRC, 'main.tsx'))
  expect(seen.size).toBeGreaterThan(20)
  expect(missing).toEqual([])
})
