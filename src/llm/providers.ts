export const LLM_PROVIDER_IDS = [
  "gemini",
  "anthropic",
  "openai",
  "openrouter",
  "opencode",
  "qwen",
  "kimi",
  "grok",
  "ollama",
  "lmstudio",
  "vllm",
  "openai-compatible",
] as const;

export type LlmProviderId = (typeof LLM_PROVIDER_IDS)[number];
export type LlmApi = "gemini" | "anthropic" | "openai-compatible";

export interface LlmProviderDefinition {
  id: LlmProviderId;
  label: string;
  api: LlmApi;
  keyEnv: string[];
  baseUrl?: string;
  baseUrlEnv?: string[];
  modelEnv?: string[];
  defaultModel: string;
  requiresKey: boolean;
  /** Local providers are only used when explicitly configured. */
  autoDetect: boolean;
  headers?: Record<string, string>;
}

export const LLM_PROVIDERS: Record<LlmProviderId, LlmProviderDefinition> = {
  gemini: {
    id: "gemini",
    label: "Google Gemini",
    api: "gemini",
    keyEnv: ["GEMINI_API_KEY"],
    defaultModel: "gemini-2.5-flash",
    requiresKey: true,
    autoDetect: true,
  },
  anthropic: {
    id: "anthropic",
    label: "Anthropic Claude",
    api: "anthropic",
    keyEnv: ["ANTHROPIC_API_KEY"],
    defaultModel: "claude-haiku-4-5",
    requiresKey: true,
    autoDetect: true,
    headers: { "anthropic-version": "2023-06-01" },
  },
  openai: {
    id: "openai",
    label: "OpenAI",
    api: "openai-compatible",
    keyEnv: ["OPENAI_API_KEY"],
    baseUrl: "https://api.openai.com/v1",
    baseUrlEnv: ["OPENAI_BASE_URL"],
    modelEnv: ["OPENAI_MODEL"],
    defaultModel: "gpt-4o-mini",
    requiresKey: true,
    autoDetect: true,
  },
  openrouter: {
    id: "openrouter",
    label: "OpenRouter",
    api: "openai-compatible",
    keyEnv: ["OPENROUTER_API_KEY"],
    baseUrl: "https://openrouter.ai/api/v1",
    baseUrlEnv: ["OPENROUTER_BASE_URL"],
    modelEnv: ["OPENROUTER_MODEL"],
    defaultModel: "openrouter/auto",
    requiresKey: true,
    autoDetect: true,
    headers: {
      "HTTP-Referer": "https://withaside.com",
      "X-Title": "Aside",
    },
  },
  opencode: {
    id: "opencode",
    label: "OpenCode Zen/Console",
    api: "openai-compatible",
    keyEnv: ["OPENCODE_API_KEY"],
    baseUrl: "https://opencode.ai/inference/openai/v1",
    baseUrlEnv: ["OPENCODE_BASE_URL"],
    modelEnv: ["OPENCODE_MODEL"],
    defaultModel: "deepseek-v4.1-flash-free",
    requiresKey: true,
    autoDetect: true,
  },
  qwen: {
    id: "qwen",
    label: "Qwen / DashScope",
    api: "openai-compatible",
    keyEnv: ["DASHSCOPE_API_KEY", "QWEN_API_KEY"],
    baseUrl: "https://dashscope-intl.aliyuncs.com/compatible-mode/v1",
    baseUrlEnv: ["DASHSCOPE_BASE_URL", "QWEN_BASE_URL"],
    modelEnv: ["QWEN_MODEL", "DASHSCOPE_MODEL"],
    defaultModel: "qwen-plus",
    requiresKey: true,
    autoDetect: true,
  },
  kimi: {
    id: "kimi",
    label: "Kimi / Moonshot",
    api: "openai-compatible",
    keyEnv: ["MOONSHOT_API_KEY", "KIMI_API_KEY"],
    baseUrl: "https://api.moonshot.ai/v1",
    baseUrlEnv: ["MOONSHOT_BASE_URL", "KIMI_BASE_URL"],
    modelEnv: ["KIMI_MODEL", "MOONSHOT_MODEL"],
    defaultModel: "kimi-k3.1-pro",
    requiresKey: true,
    autoDetect: true,
  },
  grok: {
    id: "grok",
    label: "xAI Grok",
    api: "openai-compatible",
    keyEnv: ["XAI_API_KEY", "GROK_API_KEY"],
    baseUrl: "https://api.x.ai/v1",
    baseUrlEnv: ["XAI_BASE_URL", "GROK_BASE_URL"],
    modelEnv: ["GROK_MODEL", "XAI_MODEL"],
    defaultModel: "grok-4.7",
    requiresKey: true,
    autoDetect: true,
  },
  ollama: {
    id: "ollama",
    label: "Ollama (local)",
    api: "openai-compatible",
    keyEnv: [],
    baseUrl: "http://127.0.0.1:11434/v1",
    baseUrlEnv: ["OLLAMA_BASE_URL"],
    modelEnv: ["OLLAMA_MODEL"],
    defaultModel: "llama3.2",
    requiresKey: false,
    autoDetect: false,
  },
  lmstudio: {
    id: "lmstudio",
    label: "LM Studio (local)",
    api: "openai-compatible",
    keyEnv: [],
    baseUrl: "http://127.0.0.1:1234/v1",
    baseUrlEnv: ["LMSTUDIO_BASE_URL"],
    modelEnv: ["LMSTUDIO_MODEL"],
    defaultModel: "local-model",
    requiresKey: false,
    autoDetect: false,
  },
  vllm: {
    id: "vllm",
    label: "vLLM (local)",
    api: "openai-compatible",
    keyEnv: [],
    baseUrl: "http://127.0.0.1:8000/v1",
    baseUrlEnv: ["VLLM_BASE_URL"],
    modelEnv: ["VLLM_MODEL"],
    defaultModel: "local-model",
    requiresKey: false,
    autoDetect: false,
  },
  "openai-compatible": {
    id: "openai-compatible",
    label: "OpenAI-compatible endpoint",
    api: "openai-compatible",
    keyEnv: ["OPENAI_COMPATIBLE_API_KEY"],
    baseUrlEnv: ["OPENAI_COMPATIBLE_BASE_URL"],
    modelEnv: ["OPENAI_COMPATIBLE_MODEL"],
    defaultModel: "local-model",
    requiresKey: false,
    autoDetect: false,
  },
};

/** Auto-selection order. Local providers are never selected implicitly. */
export const LLM_AUTO_ORDER: LlmProviderId[] = [
  "gemini",
  "anthropic",
  "openai",
  "opencode",
  "qwen",
  "kimi",
  "grok",
  "openrouter",
];

export interface ResolvedLlmProvider {
  definition: LlmProviderDefinition;
  key?: string;
  baseUrl?: string;
  model: string;
}

export function resolveLlmProvider(
  requested: "auto" | LlmProviderId,
  model: string,
  env: NodeJS.ProcessEnv,
): ResolvedLlmProvider | undefined {
  const envProvider = env.ASIDE_LLM_PROVIDER as LlmProviderId | undefined;
  const explicitProvider =
    requested !== "auto"
      ? requested
      : envProvider && LLM_PROVIDER_IDS.includes(envProvider)
        ? envProvider
        : undefined;
  const candidates = explicitProvider ? [explicitProvider] : LLM_AUTO_ORDER;

  for (const id of candidates) {
    const definition = LLM_PROVIDERS[id];
    if (!definition) continue;
    const key = firstEnv(definition.keyEnv, env);
    const baseUrl = resolveBaseUrl(definition, env);
    if (definition.requiresKey && !key) continue;
    if (definition.api === "openai-compatible" && !baseUrl) continue;
    if (!explicitProvider && !definition.autoDetect) continue;

    return {
      definition,
      key,
      baseUrl,
      model:
        model !== "auto"
          ? model
          : firstEnv(definition.modelEnv ?? [], env) ?? definition.defaultModel,
    };
  }

  return undefined;
}

function resolveBaseUrl(
  definition: LlmProviderDefinition,
  env: NodeJS.ProcessEnv,
): string | undefined {
  const configured = firstEnv(definition.baseUrlEnv ?? [], env);
  if (configured) return stripTrailingSlashes(configured);
  if (definition.id === "ollama" && env.OLLAMA_HOST) {
    const host = stripTrailingSlashes(
      env.OLLAMA_HOST.startsWith("http")
        ? env.OLLAMA_HOST
        : `http://${env.OLLAMA_HOST}`,
    );
    return host.endsWith("/v1") ? host : `${host}/v1`;
  }
  return definition.baseUrl ? stripTrailingSlashes(definition.baseUrl) : undefined;
}

function stripTrailingSlashes(value: string): string {
  let end = value.length;
  while (end > 0 && value.charCodeAt(end - 1) === 47) end -= 1;
  return value.slice(0, end);
}

function firstEnv(keys: string[], env: NodeJS.ProcessEnv): string | undefined {
  for (const key of keys) {
    const value = env[key];
    if (value && value.trim().length > 0) return value;
  }
  return undefined;
}
