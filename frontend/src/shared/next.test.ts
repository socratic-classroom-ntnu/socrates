import { deepLink, joinTarget, safeNext } from './next'

// 登入後回到原網址：路徑、查詢字串、錨點都要留著（教師書籤、活動 QR 都靠這個）
test('deep links keep path, query and hash', () => {
  expect(deepLink('/teacher/home', '?view=bank', '#teacher-content')).toBe('/teacher/home?view=bank#teacher-content')
  expect(deepLink('/activities/a-1/join', '?from=qr', '#confirm')).toBe('/activities/a-1/join?from=qr#confirm')
  expect(deepLink('/teacher/courses/c1')).toBe('/teacher/courses/c1')
  expect(deepLink('/teacher/courses/c-1', '', '#lessons')).toBe('/teacher/courses/c-1#lessons')
  expect(deepLink('/teacher/home', '?')).toBe('/teacher/home')
  // 舊規則是「非教師頁登入後一律回首頁」；活動 QR 上線後，所有深連結都要回到原網址
  expect(deepLink('/classrooms/r-1', '?mode=student')).toBe('/classrooms/r-1?mode=student')
})

// 一次性的 verify_token、reset_token 不能跟著留下，否則重新整理又回到驗證／重設畫面
test('deep links drop one-time tokens but keep other queries', () => {
  expect(deepLink('/teacher/home', '?view=bank&verify_token=x&reset_token=y')).toBe('/teacher/home?view=bank')
  expect(deepLink('/', '?verify_token=x')).toBe('/')
})

test('next accepts only same-site paths', () => {
  expect(safeNext('/teacher/home?view=bank#teacher-content')).toBe('/teacher/home?view=bank#teacher-content')
  expect(safeNext(null)).toBe('/')
  expect(safeNext('')).toBe('/')
  expect(safeNext('https://evil.example')).toBe('/')
  expect(safeNext('//evil.example/path')).toBe('/')
  expect(safeNext('/\\evil.example')).toBe('/')
  expect(safeNext('javascript:alert(1)')).toBe('/')
  expect(safeNext('teacher/home')).toBe('/')
  expect(safeNext('/%ZZ')).toBe('/')
  expect(safeNext('/\uFFFD')).toBe('/')
})

// 瀏覽器解析網址時會拿掉 Tab 和換行：/<Tab>/host 變成 //host，登入後路由接不住，整頁空白
test.each(['/\t/evil.example', '/\n/evil.example', '/\r/evil.example', '\t//evil.example', '/learn\n/courses', '/\u0000'])('next with a control character goes home: %j', next => {
  expect(safeNext(next)).toBe('/')
})

test('next never sends the user back to the login or verify screens', () => {
  expect(safeNext('/login?next=/x')).toBe('/')
  expect(safeNext('/verify?token=t')).toBe('/')
})

// 登入頁靠這個判斷要不要換成 J0（掃描後登入）的版面
test('join targets come from invite and activity QR links only', () => {
  expect(joinTarget('/join?code=AB12')).toEqual({ kind: 'course', code: 'AB12' })
  expect(joinTarget('/activities/a-1/join?from=qr#x')).toEqual({ kind: 'activity', activityId: 'a-1' })
  expect(joinTarget('/learn/courses/c-1')).toBeNull()
  expect(joinTarget('/join')).toBeNull()
  expect(joinTarget('/join?code=')).toBeNull()
  expect(joinTarget('/activities/a-1')).toBeNull()
})
