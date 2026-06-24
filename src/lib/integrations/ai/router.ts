import { realPrisma } from '../../prisma'
import { ensureAppSettings, getMergedSettings } from '../../appSettingsMerge'
import { getProviderDecrypted } from '../store'
import { writeIntegrationStatus } from '../status'
import { envAnthropicApiKey, envAnthropicModel, envGeminiApiKey, envOpenaiApiKey } from '../env-fallback'
import type { AiAskParams, AiAskResult } from './types'
import { anthropicProvider } from './anthropic'
import { openaiProvider } from './openai'
import { geminiProvider } from './gemini'

export const DEFAULT_AI_FALLBACK_TEXT =
  'Analysis unavailable — AI provider not configured. Core recommendations remain fully functional.'

const CHAIN: Array<{ key: 'ai.anthropic' | 'ai.openai' | 'ai.gemini'; impl: typeof anthropicProvider; defModel: string }> = [
  { key: 'ai.anthropic', impl: anthropicProvider, defModel: envAnthropicModel() },
  { key: 'ai.openai', impl: openaiProvider, defModel: 'gpt-4o' },
  { key: 'ai.gemini', impl: geminiProvider, defModel: 'gemini-1.5-flash' }
]

/**
 * Single-active model: when `defaultAiProviderKey` is set, only that integration is used (no silent fallback to other AI keys).
 * When unset, try all providers in registry order (legacy / migration).
 */
function providersToTry(defaultKey: string | null | undefined): typeof CHAIN {
  if (!defaultKey) return CHAIN
  const row = CHAIN.filter((c) => c.key === defaultKey)
  return row.length ? row : CHAIN
}

export type AiRouterKeys = {
  anthropicKey?: string
  openaiKey?: string
  geminiKey?: string
}

function resolveApiKey(
  providerKey: 'ai.anthropic' | 'ai.openai' | 'ai.gemini',
  fromStore: string | undefined,
  keys?: AiRouterKeys
): string {
  const stored = (fromStore || '').trim()
  if (stored) return stored
  if (providerKey === 'ai.anthropic') return (keys?.anthropicKey || envAnthropicApiKey()).trim()
  if (providerKey === 'ai.openai') return (keys?.openaiKey || envOpenaiApiKey()).trim()
  return (keys?.geminiKey || envGeminiApiKey()).trim()
}

function fallbackResult(params: AiAskParams): AiAskResult {
  const text = (params.fallbackText?.trim() || DEFAULT_AI_FALLBACK_TEXT)
  return { text, isAiFallback: true }
}

/**
 * Picks enabled providers with keys; logs IntegrationStatus per attempt.
 * Never throws — returns structured fallback when no provider or all calls fail.
 */
export async function aiRouterAsk(params: AiAskParams, keys?: AiRouterKeys): Promise<AiAskResult> {
  await ensureAppSettings(realPrisma)
  const app = await getMergedSettings(realPrisma)
  const ordered = providersToTry(app.defaultAiProviderKey || undefined)
  const prisma = realPrisma

  let hadProvider = false

  for (const { key, impl, defModel } of ordered) {
    const row = await prisma.integrationProvider.findUnique({ where: { key } })
    const dec = row ? await getProviderDecrypted(prisma, key).catch(() => null) : null
    const apiKey = resolveApiKey(key, dec?.secrets?.apiKey, keys)
    if (!apiKey) continue
    if (row && !row.enabled && !keys) continue
    hadProvider = true
    const model = String(dec?.config?.model || defModel)
    const t0 = Date.now()
    try {
      const out = await impl.ask(params, apiKey, model)
      const latencyMs = Date.now() - t0
      await writeIntegrationStatus(prisma, {
        providerKey: key,
        status: 'OK',
        source: 'live-call',
        message: `${impl.name} OK`,
        metadata: { model: out.model, inputTokens: out.inputTokens, outputTokens: out.outputTokens },
        latencyMs
      })
      return { ...out, isAiFallback: false }
    } catch (e: unknown) {
      const latencyMs = Date.now() - t0
      const msg = e instanceof Error ? e.message : String(e)
      await writeIntegrationStatus(prisma, {
        providerKey: key,
        status: 'FAIL',
        source: 'live-call',
        message: msg,
        metadata: { model },
        latencyMs
      })
    }
  }

  if (!hadProvider) {
    await writeIntegrationStatus(prisma, {
      providerKey: 'ai.openai',
      status: 'FAIL',
      source: 'live-call',
      message: 'No enabled AI provider with a valid API key',
      metadata: {},
      latencyMs: 0
    }).catch(() => null)
  }

  return fallbackResult(params)
}
