import type { AiProviderType } from '@qa-platform/shared-types';

export interface AiProviderConfig {
  provider: AiProviderType;
  apiKey: string;
  baseUrl?: string | null;
  modelIdentifier: string;
  timeoutMs?: number;
}

export interface AiCompletionMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
  imageBase64?: string;
  imageMimeType?: 'image/png' | 'image/jpeg';
}

export interface AiCompletionRequest {
  messages: AiCompletionMessage[];
  temperature?: number;
  maxTokens?: number;
  jsonSchema?: Record<string, unknown>;
}

export interface AiUsageMetadata {
  promptTokens?: number;
  completionTokens?: number;
  totalTokens?: number;
}

export interface AiCompletionResult {
  text: string;
  provider: AiProviderType;
  modelIdentifier: string;
  usage?: AiUsageMetadata;
}

export interface ConnectionCheckResult {
  ok: boolean;
  status: 'valid' | 'invalid_key' | 'rate_limited' | 'unreachable' | 'unsupported';
  safeMessage: string;
}

export interface CapabilityCheckResult {
  text: boolean;
  vision: boolean;
  structuredOutput: boolean;
  notes: string[];
}

