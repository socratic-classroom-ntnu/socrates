/** OpenAI's GPT-Live models: their own voice list and billed by connection time. Same rule as the backend's `is_live_model`. */
export function isLiveVoiceModel(adapter: string, model: string): boolean {
  const id = model.trim()
  return adapter === 'openai' && id.startsWith('gpt-live') && !id.includes('transcribe')
}

type VoiceLists = { voices: Record<string, string[]>; default_voices: Record<string, string> }

/** The voices this model speaks in, and `voiceName` if it is one of them, else the model's default. */
export function voiceChoices(view: VoiceLists, adapter: string, model: string, voiceName: string) {
  const key = isLiveVoiceModel(adapter, model) ? 'openai_live' : adapter
  const names = view.voices[key] ?? []
  return { names, voiceName: names.includes(voiceName) ? voiceName : view.default_voices[key] ?? '' }
}
