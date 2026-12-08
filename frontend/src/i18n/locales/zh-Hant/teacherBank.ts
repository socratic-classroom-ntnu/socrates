// 教師題庫（題庫商店、個人題庫；題庫 1/3）。舊的多人課程題庫在 bank.ts，不要混用
export default {
  title: '題目名稱',
  scenario: '情境描述',
  loading: '載入中',
  noMatch: '找不到符合的題目',
  retry: '重試',
  searchLabel: '搜尋題目',
  searchPlaceholder: '搜尋題目名稱或內容',
  use: '使用這題',
  store: {
    title: '題庫商店',
    lead: '蘇格拉底教室整理好的討論題目。挑一題放進你的課程，放進去之後名稱和情境描述都還能再改。',
    categories: '分類',
    all: '全部 {{count}}',
    category: '{{name}} {{count}}',
    listLabel: '題庫商店的題目',
    loadFailed: '題目載入失敗，請稍後再試。',
    footnote: '蘇格拉底會以這段描述為起點，替每位學生寫出第一個情境。',
    save: '存到個人題庫',
    saved: '✓ 已存到個人題庫',
  },
}
