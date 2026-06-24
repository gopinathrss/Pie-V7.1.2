export type AiAskParams = {
  system: string
  user: string
  max_tokens?: number
  temperature?: number
  /** Returned when AI is unavailable or the call fails. */
  fallbackText?: string
}

export type AiAskResult = {
  text: string
  isAiFallback?: boolean
  model?: string
  provider?: 'openai' | 'anthropic' | 'gemini'
  inputTokens?: number
  outputTokens?: number
}

export interface AIProvider {
  readonly name: 'openai' | 'anthropic' | 'gemini'
  ask(params: AiAskParams, apiKey: string, model: string): Promise<AiAskResult>
}
