import type {
  AiCompletionRequest,
  AiCompletionResult,
  AiProviderConfig,
  CapabilityCheckResult,
  ConnectionCheckResult,
} from './types';

function resolveBaseUrl(config: AiProviderConfig): string {
  if (config.baseUrl) {
    return config.baseUrl.replace(/\/+$/, '');
  }
  switch (config.provider) {
    case 'openai':
      return 'https://api.openai.com/v1';
    case 'anthropic':
      return 'https://api.anthropic.com/v1';
    case 'gemini':
      return 'https://generativelanguage.googleapis.com/v1beta';
    case 'openai_compatible':
      throw new Error('baseUrl is required for openai_compatible provider');
  }
}

function sanitizeProviderError(statusCode: number, apiKey: string, rawBody: string): string {
  const scrubbed = rawBody.split(apiKey).join('[REDACTED]');
  return `Provider HTTP ${statusCode}: ${scrubbed.slice(0, 240)}`;
}

export async function testAiProviderConnection(
  config: Omit<AiProviderConfig, 'modelIdentifier'>,
): Promise<ConnectionCheckResult> {
  const timeoutMs = config.timeoutMs ?? 10000;
  try {
    const baseUrl = resolveBaseUrl({ ...config, modelIdentifier: 'probe' });
    let url = `${baseUrl}/models`;
    const headers: Record<string, string> = {};

    if (config.provider === 'anthropic') {
      headers['x-api-key'] = config.apiKey;
      headers['anthropic-version'] = '2023-06-01';
    } else if (config.provider === 'gemini') {
      url = `${baseUrl}/models?key=${encodeURIComponent(config.apiKey)}`;
    } else {
      headers.Authorization = `Bearer ${config.apiKey}`;
    }

    const res = await fetch(url, {
      method: 'GET',
      headers,
      signal: AbortSignal.timeout(timeoutMs),
    });

    if (res.ok) {
      return { ok: true, status: 'valid', safeMessage: 'Provider connection verified.' };
    }
    if (res.status === 401 || res.status === 403) {
      return { ok: false, status: 'invalid_key', safeMessage: 'API key rejected by provider.' };
    }
    if (res.status === 429) {
      return { ok: false, status: 'rate_limited', safeMessage: 'Provider rate limit reached.' };
    }
    return {
      ok: false,
      status: 'unsupported',
      safeMessage: sanitizeProviderError(res.status, config.apiKey, await res.text()),
    };
  } catch (err) {
    return {
      ok: false,
      status: 'unreachable',
      safeMessage: err instanceof Error ? err.message : 'Network error reaching provider.',
    };
  }
}

export async function invokeAiCompletion(
  config: AiProviderConfig,
  request: AiCompletionRequest,
): Promise<AiCompletionResult> {
  const timeoutMs = config.timeoutMs ?? 60000;
  const baseUrl = resolveBaseUrl(config);

  if (config.provider === 'openai' || config.provider === 'openai_compatible') {
    const responseFormat = request.jsonSchema
      ? {
          type: 'json_schema',
          json_schema: { name: 'qa_output', strict: true, schema: request.jsonSchema },
        }
      : undefined;

    const body = {
      model: config.modelIdentifier,
      temperature: request.temperature ?? 0.1,
      max_tokens: request.maxTokens ?? 4096,
      ...(responseFormat ? { response_format: responseFormat } : {}),
      messages: request.messages.map((m) =>
        m.imageBase64
          ? {
              role: m.role,
              content: [
                { type: 'text', text: m.content },
                {
                  type: 'image_url',
                  image_url: {
                    url: `data:${m.imageMimeType ?? 'image/png'};base64,${m.imageBase64}`,
                  },
                },
              ],
            }
          : { role: m.role, content: m.content },
      ),
    };

    const res = await fetch(`${baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${config.apiKey}`,
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });

    if (!res.ok) {
      throw new Error(sanitizeProviderError(res.status, config.apiKey, await res.text()));
    }

    const json = (await res.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
      usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number };
    };

    return {
      text: json.choices?.[0]?.message?.content ?? '',
      provider: config.provider,
      modelIdentifier: config.modelIdentifier,
      usage: json.usage
        ? {
            promptTokens: json.usage.prompt_tokens,
            completionTokens: json.usage.completion_tokens,
            totalTokens: json.usage.total_tokens,
          }
        : undefined,
    };
  }

  if (config.provider === 'anthropic') {
    const systemPrompt = request.messages
      .filter((m) => m.role === 'system')
      .map((m) => m.content)
      .join('\n\n');
    const nonSystem = request.messages.filter((m) => m.role !== 'system');

    const res = await fetch(`${baseUrl}/messages`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': config.apiKey,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify({
        model: config.modelIdentifier,
        max_tokens: request.maxTokens ?? 4096,
        temperature: request.temperature ?? 0.1,
        ...(systemPrompt ? { system: systemPrompt } : {}),
        messages: nonSystem.map((m) => ({
          role: m.role,
          content: m.imageBase64
            ? [
                {
                  type: 'image',
                  source: {
                    type: 'base64',
                    media_type: m.imageMimeType ?? 'image/png',
                    data: m.imageBase64,
                  },
                },
                { type: 'text', text: m.content },
              ]
            : m.content,
        })),
      }),
      signal: AbortSignal.timeout(timeoutMs),
    });

    if (!res.ok) {
      throw new Error(sanitizeProviderError(res.status, config.apiKey, await res.text()));
    }

    const json = (await res.json()) as {
      content?: Array<{ type: string; text?: string }>;
      usage?: { input_tokens?: number; output_tokens?: number };
    };

    return {
      text: json.content?.find((c) => c.type === 'text')?.text ?? '',
      provider: config.provider,
      modelIdentifier: config.modelIdentifier,
      usage: json.usage
        ? {
            promptTokens: json.usage.input_tokens,
            completionTokens: json.usage.output_tokens,
          }
        : undefined,
    };
  }

  // Gemini REST API
  const geminiRes = await fetch(
    `${baseUrl}/models/${encodeURIComponent(config.modelIdentifier)}:generateContent?key=${encodeURIComponent(config.apiKey)}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: request.messages.map((m) => ({
          role: m.role === 'assistant' ? 'model' : 'user',
          parts: [
            { text: m.content },
            ...(m.imageBase64
              ? [
                  {
                    inline_data: {
                      mime_type: m.imageMimeType ?? 'image/png',
                      data: m.imageBase64,
                    },
                  },
                ]
              : []),
          ],
        })),
        generationConfig: {
          temperature: request.temperature ?? 0.1,
          maxOutputTokens: request.maxTokens ?? 4096,
          ...(request.jsonSchema ? { responseMimeType: 'application/json' } : {}),
        },
      }),
      signal: AbortSignal.timeout(timeoutMs),
    },
  );

  if (!geminiRes.ok) {
    throw new Error(sanitizeProviderError(geminiRes.status, config.apiKey, await geminiRes.text()));
  }

  const geminiJson = (await geminiRes.json()) as {
    candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
  };

  return {
    text: geminiJson.candidates?.[0]?.content?.parts?.[0]?.text ?? '',
    provider: config.provider,
    modelIdentifier: config.modelIdentifier,
  };
}

export async function checkModelCapabilities(
  config: AiProviderConfig,
): Promise<CapabilityCheckResult> {
  const notes: string[] = [];
  let text = false;
  let structuredOutput = false;

  try {
    await invokeAiCompletion(config, {
      messages: [{ role: 'user', content: 'Reply with {"ok":true}' }],
      maxTokens: 32,
      temperature: 0,
    });
    text = true;
  } catch (err) {
    notes.push(`Text probe failed: ${err instanceof Error ? err.message : 'unknown'}`);
  }

  if (text) {
    try {
      const res = await invokeAiCompletion(config, {
        messages: [{ role: 'user', content: 'Return JSON {"ok": true}' }],
        maxTokens: 64,
        temperature: 0,
        jsonSchema: {
          type: 'object',
          additionalProperties: false,
          required: ['ok'],
          properties: { ok: { type: 'boolean' } },
        },
      });
      JSON.parse(res.text);
      structuredOutput = true;
    } catch {
      notes.push('Structured JSON probe was not cleanly satisfied.');
    }
  }

  return {
    text,
    vision: false,
    structuredOutput,
    notes: [...notes, 'Vision capability requires explicit image probe when enabling visual mode.'],
  };
}

