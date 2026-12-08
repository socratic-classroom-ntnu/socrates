// 教師題庫（題庫商店、個人題庫；題庫 1/3）。舊的多人課程題庫在 bank.ts，不要混用
export default {
  title: 'Question title',
  scenario: 'Scenario',
  loading: 'Loading',
  noMatch: 'No matching questions',
  retry: 'Retry',
  searchLabel: 'Search questions',
  searchPlaceholder: 'Search titles or scenarios',
  use: 'Use this question',
  store: {
    title: 'Question store',
    lead: 'Discussion questions curated by Socrates Classroom. Pick one for your course; you can still edit its name and scenario afterwards.',
    categories: 'Categories',
    all: 'All {{count}}',
    category: '{{name}} {{count}}',
    listLabel: 'Questions in the store',
    loadFailed: 'Could not load the questions. Please try again later.',
    footnote: 'Socrates starts from this scenario to write each student their first situation.',
    save: 'Save to my bank',
    saved: '✓ Saved to my bank',
  },
}
