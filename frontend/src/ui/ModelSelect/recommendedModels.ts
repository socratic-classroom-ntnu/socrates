/** 選單最上面的「推薦模型」：要增減或換順序只改這裡。id 不含供應商，版本用「-」；說明文字在 common 的 modelSelect.notes。 */
export const RECOMMENDED_MODELS = [
  { id: 'claude-sonnet-5-6', note: 'balanced' },
  { id: 'claude-sonnet-5-5', note: 'balanced' },
  { id: 'claude-haiku-5-5', note: 'fastest' },
  { id: 'claude-opus-5-6', note: 'strongest' },
  { id: 'gemini-4-hydrogen', note: 'google' },
] as const

/** anthropic/claude-sonnet-5.6（OpenRouter）和 claude-sonnet-5-6（直連）是同一個模型；結尾的發布日期不算。 */
function plainId(id: string): string {
  return id.toLowerCase().replace(/^.*\//, '').replace(/\./g, '-').replace(/-\d{8}$/, '')
}

/** 只列這個服務的清單裡真的有的，選的也是清單上的 id。 */
export function recommendedIn<Model extends { id: string }>(models: Model[]) {
  return RECOMMENDED_MODELS.flatMap(({ id, note }) => {
    const model = models.find(item => plainId(item.id) === id)
    return model ? [{ model, note }] : []
  })
}
