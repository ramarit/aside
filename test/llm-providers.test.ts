import { describe, expect, it } from "vitest";
import { defaultConfig } from "../src/config.js";
import { createLlmClient } from "../src/llm/client.js";

interface CapturedRequest {
  url: string;
  headers: Headers;
  body: Record<string, unknown>;
}

function captureFetch(): { fetchImpl: typeof fetch; calls: CapturedRequest[] } {
  const calls: CapturedRequest[] = [];
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const headers = new Headers(init?.headers);
    calls.push({
      url: String(input),
      headers,
      body: JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>,
    });
    return new Response(
      JSON.stringify({ choices: [{ message: { content: '{"tableDescription":"ok"}' } }] }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    );
  }) as typeof fetch;
  return { fetchImpl, calls };
}

async function clientFor(
  provider: string,
  env: NodeJS.ProcessEnv,
  model = "auto",
): Promise<{ client: Awaited<ReturnType<typeof createLlmClient>>; calls: CapturedRequest[] }> {
  const config = defaultConfig();
  config.llm.provider = provider as typeof config.llm.provider;
  config.llm.model = model;
  const capture = captureFetch();
  const client = await createLlmClient({
    config,
    env,
    fetchImpl: capture.fetchImpl,
  });
  return { client, calls: capture.calls };
}

describe("LLM provider expansion", () => {
  it.each([
    ["openrouter", { OPENROUTER_API_KEY: "or-key" }, "https://openrouter.ai/api/v1/chat/completions", "openrouter/auto"],
    ["opencode", { OPENCODE_API_KEY: "oc-key" }, "https://opencode.ai/inference/openai/v1/chat/completions", "deepseek-v4.1-flash-free"],
    ["qwen", { DASHSCOPE_API_KEY: "qw-key" }, "https://dashscope-intl.aliyuncs.com/compatible-mode/v1/chat/completions", "qwen-plus"],
    ["kimi", { MOONSHOT_API_KEY: "km-key" }, "https://api.moonshot.ai/v1/chat/completions", "kimi-k3.1-pro"],
    ["grok", { XAI_API_KEY: "xai-key" }, "https://api.x.ai/v1/chat/completions", "grok-4.7"],
  ])("routes %s through its OpenAI-compatible endpoint", async (provider, env, url, model) => {
    const { client, calls } = await clientFor(provider, env);
    expect(client).toBeDefined();
    await client!.generate("system", "prompt");
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe(url);
    expect(calls[0]!.body.model).toBe(model);
    expect(calls[0]!.headers.get("authorization")).toMatch(/^Bearer /);
  });

  it("adds OpenRouter attribution headers", async () => {
    const { client, calls } = await clientFor("openrouter", { OPENROUTER_API_KEY: "or-key" });
    await client!.generate("system", "prompt");
    expect(calls[0]!.headers.get("http-referer")).toBe("https://withaside.com");
    expect(calls[0]!.headers.get("x-title")).toBe("Aside");
  });

  it("supports keyless local OpenAI-compatible servers", async () => {
    const { client, calls } = await clientFor("ollama", { OLLAMA_MODEL: "qwen2.5-coder:7b" });
    expect(client).toBeDefined();
    await client!.generate("system", "prompt");
    expect(calls[0]!.url).toBe("http://127.0.0.1:11434/v1/chat/completions");
    expect(calls[0]!.body.model).toBe("qwen2.5-coder:7b");
    expect(calls[0]!.headers.has("authorization")).toBe(false);
  });

  it("supports LM Studio, vLLM, and arbitrary OpenAI-compatible endpoints", async () => {
    const lmStudio = await clientFor("lmstudio", { LMSTUDIO_MODEL: "local-llm" });
    await lmStudio.client!.generate("system", "prompt");
    expect(lmStudio.calls[0]!.url).toBe("http://127.0.0.1:1234/v1/chat/completions");

    const vllm = await clientFor("vllm", { VLLM_BASE_URL: "http://gpu-box:9000/v1", VLLM_MODEL: "served-model" });
    await vllm.client!.generate("system", "prompt");
    expect(vllm.calls[0]!.url).toBe("http://gpu-box:9000/v1/chat/completions");

    const custom = await clientFor("openai-compatible", {
      OPENAI_COMPATIBLE_BASE_URL: "http://llama:8080/v1/",
      OPENAI_COMPATIBLE_MODEL: "llama-local",
    });
    await custom.client!.generate("system", "prompt");
    expect(custom.calls[0]!.url).toBe("http://llama:8080/v1/chat/completions");
    expect(custom.calls[0]!.body.model).toBe("llama-local");
  });

  it("honors model and base URL environment overrides", async () => {
    const { client, calls } = await clientFor("openrouter", {
      OPENROUTER_API_KEY: "or-key",
      OPENROUTER_MODEL: "qwen/qwen3.8-max",
      OPENROUTER_BASE_URL: "https://proxy.example/v1/",
    });
    await client!.generate("system", "prompt");
    expect(calls[0]!.url).toBe("https://proxy.example/v1/chat/completions");
    expect(calls[0]!.body.model).toBe("qwen/qwen3.8-max");
  });

  it("does not auto-select local providers", async () => {
    const { client } = await clientFor("auto", { OLLAMA_MODEL: "llama3.2" });
    expect(client).toBeUndefined();
  });

  it("uses ASIDE_LLM_PROVIDER as an auto-mode override", async () => {
    const { client, calls } = await clientFor("auto", {
      ASIDE_LLM_PROVIDER: "grok",
      XAI_API_KEY: "xai-key",
    });
    await client!.generate("system", "prompt");
    expect(calls[0]!.url).toBe("https://api.x.ai/v1/chat/completions");
  });

  it("allows ASIDE_LLM_PROVIDER to explicitly select a local provider", async () => {
    const { client, calls } = await clientFor("auto", {
      ASIDE_LLM_PROVIDER: "ollama",
      OLLAMA_MODEL: "qwen2.5-coder:7b",
    });
    await client!.generate("system", "prompt");
    expect(calls[0]!.url).toBe("http://127.0.0.1:11434/v1/chat/completions");
  });
});
