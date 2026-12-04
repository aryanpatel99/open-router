import type { ModelConfigMap } from "@repo/types";

// Generated from packages/config/src/openrouter-registry.json.
// cost: USD per 1M tokens (used only to rank routes for the "cheap" strategy).
// metrics: rough routing heuristics, 0..1. Every model also routes through
// OpenRouter last, as a fallback when the native provider fails or has no key.
// registry_slug is set when <provider prefix><provider_model> is not the registry id.
export const modelProvider: ModelConfigMap = {
  "gemini-3.8-flash": {
    max_tokens: 1048576,
    streaming: true,
    providers: [
      {
        provider: "google",
        provider_model: "gemini-3.8-flash",
        cost: { input: 0.825, output: 4.125 },
        metrics: { latency: 0.8, throughput: 0.85, reliability: 0.97 },
        priority: 1,
      },
      {
        provider: "openrouter",
        provider_model: "google/gemini-3.8-flash",
        cost: { input: 0.825, output: 4.125 },
        metrics: { latency: 0.75, throughput: 0.8, reliability: 0.97 },
        priority: 2,
      },
    ],
  },

  "gemini-3.5-flash": {
    max_tokens: 1048576,
    streaming: true,
    providers: [
      {
        provider: "google",
        provider_model: "gemini-3.5-flash",
        cost: { input: 1.5, output: 9.0 },
        metrics: { latency: 0.8, throughput: 0.85, reliability: 0.97 },
        priority: 1,
      },
      {
        provider: "openrouter",
        provider_model: "google/gemini-3.5-flash",
        cost: { input: 1.5, output: 9.0 },
        metrics: { latency: 0.75, throughput: 0.8, reliability: 0.97 },
        priority: 2,
      },
    ],
  },

  "gemini-3.5-flash-lite": {
    max_tokens: 1048576,
    streaming: true,
    providers: [
      {
        provider: "google",
        provider_model: "gemini-3.5-flash-lite",
        cost: { input: 0.3, output: 2.5 },
        metrics: { latency: 0.8, throughput: 0.85, reliability: 0.97 },
        priority: 1,
      },
      {
        provider: "openrouter",
        provider_model: "google/gemini-3.5-flash-lite",
        cost: { input: 0.3, output: 2.5 },
        metrics: { latency: 0.75, throughput: 0.8, reliability: 0.97 },
        priority: 2,
      },
    ],
  },

  "gemini-3.1-pro-preview": {
    max_tokens: 1048576,
    streaming: true,
    providers: [
      {
        provider: "google",
        provider_model: "gemini-3.1-pro-preview",
        cost: { input: 2.0, output: 12.0 },
        metrics: { latency: 0.8, throughput: 0.85, reliability: 0.97 },
        priority: 1,
      },
      {
        provider: "openrouter",
        provider_model: "google/gemini-3.1-pro-preview",
        cost: { input: 2.0, output: 12.0 },
        metrics: { latency: 0.75, throughput: 0.8, reliability: 0.97 },
        priority: 2,
      },
    ],
  },

  "gpt-oss-120b": {
    max_tokens: 131072,
    streaming: true,
    providers: [
      {
        provider: "groq",
        provider_model: "openai/gpt-oss-120b",
        cost: { input: 0.03, output: 0.187 },
        metrics: { latency: 0.98, throughput: 0.99, reliability: 0.95 },
        priority: 1,
      },
      {
        provider: "openrouter",
        provider_model: "openai/gpt-oss-120b",
        cost: { input: 0.03, output: 0.187 },
        metrics: { latency: 0.75, throughput: 0.8, reliability: 0.97 },
        priority: 2,
      },
    ],
  },

  "gpt-oss-20b": {
    max_tokens: 131072,
    streaming: true,
    providers: [
      {
        provider: "groq",
        provider_model: "openai/gpt-oss-20b",
        cost: { input: 0.17, output: 0.36 },
        metrics: { latency: 0.98, throughput: 0.99, reliability: 0.95 },
        priority: 1,
      },
      {
        provider: "openrouter",
        provider_model: "openai/gpt-oss-20b",
        cost: { input: 0.17, output: 0.36 },
        metrics: { latency: 0.75, throughput: 0.8, reliability: 0.97 },
        priority: 2,
      },
    ],
  },

  "qwen3.8-27b": {
    max_tokens: 1024000,
    streaming: true,
    providers: [
      {
        provider: "groq",
        provider_model: "qwen/qwen3.8-27b",
        cost: { input: 0.06, output: 1.96 },
        metrics: { latency: 0.98, throughput: 0.99, reliability: 0.95 },
        priority: 1,
      },
      {
        provider: "openrouter",
        provider_model: "qwen/qwen3.8-27b",
        cost: { input: 0.06, output: 1.96 },
        metrics: { latency: 0.75, throughput: 0.8, reliability: 0.97 },
        priority: 2,
      },
    ],
  },

  "gpt-6.2-sol": {
    max_tokens: 1050000,
    streaming: true,
    providers: [
      {
        provider: "openrouter",
        provider_model: "openai/gpt-6.2-sol",
        cost: { input: 2.0, output: 10.0 },
        metrics: { latency: 0.75, throughput: 0.8, reliability: 0.97 },
        priority: 1,
      },
    ],
  },

  "gpt-6-luna": {
    max_tokens: 1050000,
    streaming: true,
    providers: [
      {
        provider: "openrouter",
        provider_model: "openai/gpt-6-luna",
        cost: { input: 0.1, output: 0.5 },
        metrics: { latency: 0.75, throughput: 0.8, reliability: 0.97 },
        priority: 1,
      },
    ],
  },

  "claude-sonnet-5.5": {
    max_tokens: 1000000,
    streaming: true,
    providers: [
      {
        provider: "openrouter",
        provider_model: "anthropic/claude-sonnet-5.5",
        cost: { input: 2.0, output: 10.0 },
        metrics: { latency: 0.75, throughput: 0.8, reliability: 0.97 },
        priority: 1,
      },
    ],
  },

  "claude-haiku-5.5": {
    max_tokens: 1000000,
    streaming: true,
    providers: [
      {
        provider: "openrouter",
        provider_model: "anthropic/claude-haiku-5.5",
        cost: { input: 0.1, output: 0.5 },
        metrics: { latency: 0.75, throughput: 0.8, reliability: 0.97 },
        priority: 1,
      },
    ],
  },

  "grok-4.7": {
    max_tokens: 500000,
    streaming: true,
    providers: [
      {
        provider: "openrouter",
        provider_model: "x-ai/grok-4.7",
        cost: { input: 2.0, output: 6.0 },
        metrics: { latency: 0.75, throughput: 0.8, reliability: 0.97 },
        priority: 1,
      },
    ],
  },

  "deepseek-v4-flash": {
    max_tokens: 1048576,
    streaming: true,
    providers: [
      {
        provider: "openrouter",
        provider_model: "deepseek/deepseek-v4-flash",
        cost: { input: 0.09, output: 0.18 },
        metrics: { latency: 0.75, throughput: 0.8, reliability: 0.97 },
        priority: 1,
      },
    ],
  },

  "mistral-medium-3.5": {
    max_tokens: 262144,
    streaming: true,
    providers: [
      {
        provider: "openrouter",
        provider_model: "mistralai/mistral-medium-3-5",
        cost: { input: 1.5, output: 7.5 },
        metrics: { latency: 0.75, throughput: 0.8, reliability: 0.97 },
        priority: 1,
      },
    ],
  },

  "llama-3.3-70b": {
    max_tokens: 131072,
    streaming: true,
    providers: [
      {
        provider: "openrouter",
        provider_model: "meta-llama/llama-3.3-70b-instruct",
        cost: { input: 0.59, output: 0.79 },
        metrics: { latency: 0.75, throughput: 0.8, reliability: 0.97 },
        priority: 1,
      },
    ],
  },

  "kimi-k3": {
    max_tokens: 1048576,
    streaming: true,
    providers: [
      {
        provider: "openrouter",
        provider_model: "moonshotai/kimi-k3",
        cost: { input: 0.192, output: 16.0 },
        metrics: { latency: 0.75, throughput: 0.8, reliability: 0.97 },
        priority: 1,
      },
    ],
  },
};
