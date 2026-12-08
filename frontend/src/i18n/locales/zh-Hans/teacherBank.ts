// 教師題庫（題庫商店、個人題庫；題庫 1/3）。舊的多人課程題庫在 bank.ts，不要混用
export default {
  title: '题目名称',
  scenario: '情境描述',
  loading: '加载中',
  noMatch: '找不到符合的题目',
  retry: '重试',
  searchLabel: '搜索题目',
  searchPlaceholder: '搜索题目名称或内容',
  use: '使用这题',
  store: {
    title: '题库商店',
    lead: '苏格拉底教室整理好的讨论题目。挑一题放进你的课程，放进去之后名称和情境描述都还能再改。',
    categories: '分类',
    all: '全部 {{count}}',
    category: '{{name}} {{count}}',
    listLabel: '题库商店的题目',
    loadFailed: '题目加载失败，请稍后再试。',
    footnote: '苏格拉底会以这段描述为起点，替每位学生写出第一个情境。',
    save: '存到个人题库',
    saved: '✓ 已存到个人题库',
  },
}
