import { AiProviderKind } from '../../generated/prisma/client';

// Provider endpoints and model IDs checked against official documentation; Gemini availability verified with a live key on 2026-12-11.
// Defaults are suggestions; users can override the model per provider. Verify against the provider's model list.
export interface BuiltinProviderCatalogEntry {
  kind: Exclude<AiProviderKind, 'CUSTOM_OPENAI_COMPATIBLE'>;
  label: string;
  baseUrl: string;
  defaultModel: string;
  suggestedModels: string[];
  requiresBaseUrl: false;
}

export const AI_CATALOG: BuiltinProviderCatalogEntry[] = [
  {
    kind: AiProviderKind.OPENAI,
    label: 'OpenAI',
    baseUrl: 'https://api.openai.com/v1',
    defaultModel: 'gpt-6.2-sol',
    suggestedModels: ['gpt-6.2-astra', 'gpt-6-luna'],
    requiresBaseUrl: false,
  },
  {
    kind: AiProviderKind.ANTHROPIC,
    label: 'Anthropic Claude',
    baseUrl: 'https://api.anthropic.com',
    defaultModel: 'claude-sonnet-5',
    suggestedModels: ['claude-opus-5', 'claude-haiku-4-5-20251001'],
    requiresBaseUrl: false,
  },
  {
    kind: AiProviderKind.GOOGLE_GEMINI,
    label: 'Google Gemini',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    defaultModel: 'gemini-3.5-flash',
    suggestedModels: ['gemini-3.7-flash', 'gemini-3.5-flash-lite'],
    requiresBaseUrl: false,
  },
  {
    kind: AiProviderKind.GROQ,
    label: 'Groq',
    baseUrl: 'https://api.groq.com/openai/v1',
    defaultModel: 'openai/gpt-oss-120b',
    suggestedModels: ['openai/gpt-oss-20b', 'llama-3.3-70b-versatile'],
    requiresBaseUrl: false,
  },
  {
    kind: AiProviderKind.MISTRAL,
    label: 'Mistral',
    baseUrl: 'https://api.mistral.ai/v1',
    defaultModel: 'mistral-small-latest',
    suggestedModels: ['mistral-medium-latest', 'mistral-large-latest'],
    requiresBaseUrl: false,
  },
  {
    kind: AiProviderKind.CEREBRAS,
    label: 'Cerebras',
    baseUrl: 'https://api.cerebras.ai/v1',
    defaultModel: 'qwen-3.8-27b',
    suggestedModels: ['gpt-oss-120b', 'gemma-4-31b'],
    requiresBaseUrl: false,
  },
];

export const CUSTOM_PROVIDER_CATALOG = {
  kind: AiProviderKind.CUSTOM_OPENAI_COMPATIBLE,
  label: 'Custom OpenAI-compatible',
  defaultModel: '',
  suggestedModels: [],
  requiresBaseUrl: true,
} as const;

export const PROVIDER_CATALOG = [...AI_CATALOG, CUSTOM_PROVIDER_CATALOG];

export function builtinProvider(kind: AiProviderKind): BuiltinProviderCatalogEntry | undefined {
  return AI_CATALOG.find((entry) => entry.kind === kind);
}
