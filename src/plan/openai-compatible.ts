import type { ProposeRequest } from './provider.js';

/**
 * How a provider can be asked for JSON. `json_schema` constrains decoding to
 * the schema; `json_object` only promises valid JSON, so the schema has to go
 * in the prompt and be checked afterwards.
 */
export type StructuredMode = 'json_schema' | 'json_object';

export interface OpenAiCompatibleConfig {
  /** Shown in errors, e.g. "xAI" or "Groq". */
  label: string;
  endpoint: string;
  model: string;
  apiKey: string | undefined;
  /** How to get a key, shown when there isn't one. */
  keyHint: string;
  /**
   * Only claim `json_schema` where the provider documents it. One that ignores
   * the field returns unvalidated JSON while looking like it complied.
   */
  structured: StructuredMode;
  /** OpenAI's reasoning models take max_completion_tokens; everyone else max_tokens. */
  tokenField?: 'max_tokens' | 'max_completion_tokens';
}

/**
 * The most a plan may take, as on the Anthropic path. Without a cap, providers
 * that bill by reservation (OpenRouter) hold credit for the model's whole
 * output window, 65-131k tokens, and refuse when the balance is lower.
 */
export const MAX_OUTPUT_TOKENS = 16000;

interface ChatCompletion {
  choices?: { message?: { content?: string }; finish_reason?: string }[];
  error?: { message?: string };
}

/**
 * One POST to an OpenAI-shaped `/chat/completions`, shared by every provider
 * that speaks that dialect. Uses `fetch` rather than an SDK: keeping this
 * behind PlanProvider is pointless if each backend drags in a dependency an
 * install may never call.
 */
export async function chatCompletion(
  config: OpenAiCompatibleConfig,
  request: ProposeRequest,
): Promise<unknown> {
  if (!config.apiKey) {
    throw new Error(`No ${config.label} credentials found. ${config.keyHint}`);
  }

  // Without constrained decoding the model has to be told the shape, and the
  // result is checked against the schema downstream either way.
  const system =
    config.structured === 'json_schema'
      ? request.system
      : `${request.system}\n\nReply with JSON only, matching this JSON Schema exactly:\n${JSON.stringify(
          request.schema,
        )}`;

  let response: Response;
  try {
    response = await fetch(config.endpoint, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${config.apiKey}`,
      },
      body: JSON.stringify({
        model: config.model,
        messages: [
          { role: 'system', content: system },
          { role: 'user', content: request.user },
        ],
        [config.tokenField ?? 'max_tokens']: MAX_OUTPUT_TOKENS,
        response_format:
          config.structured === 'json_schema'
            ? {
                type: 'json_schema',
                json_schema: { name: 'rollcut_plan', schema: request.schema, strict: true },
              }
            : { type: 'json_object' },
      }),
    });
  } catch (e) {
    throw new Error(`Could not reach the ${config.label} API at ${config.endpoint}.`, { cause: e });
  }

  if (!response.ok) {
    const body = await response.text().catch(() => '');
    // Providers disagree on the status for a bad key — xAI answers 400, not
    // 401 — so the body has to be consulted or the user is sent to debug the
    // wrong thing.
    if (response.status === 401 || response.status === 403 || /api[ _-]?key/i.test(body)) {
      throw new Error(
        `${config.label} rejected the API key (HTTP ${response.status}). ${config.keyHint}`,
      );
    }
    // Checked before the model branch: a rate-limit body mentions the model
    // too, and telling someone to change models when they need to wait sends
    // them to fix the wrong thing.
    if (response.status === 429 || /rate.?limit|too many requests|quota/i.test(body)) {
      const retry = response.headers.get('retry-after');
      throw new Error(
        `${config.label} is rate limiting this key${retry ? ` — retry in ${retry}s` : ''}. ` +
          'Wait and run it again, or set ROLLCUT_PLAN_MODEL to a model with more headroom.',
      );
    }
    if (/model/i.test(body)) {
      throw new Error(
        `${config.label} rejected the model \`${config.model}\` (HTTP ${response.status}). ` +
          `Set ROLLCUT_PLAN_MODEL to one your account can use. ${body.slice(0, 200)}`,
      );
    }
    throw new Error(`${config.label} returned HTTP ${response.status}. ${body.slice(0, 300)}`);
  }

  const data = (await response.json()) as ChatCompletion;
  if (data.error?.message) throw new Error(`${config.label} error: ${data.error.message}`);

  const content = data.choices?.[0]?.message?.content;
  if (!content?.trim()) {
    throw new Error(
      `${config.label} returned no plan (finish_reason: ${data.choices?.[0]?.finish_reason ?? 'unknown'}).`,
    );
  }

  try {
    return JSON.parse(content);
  } catch (e) {
    throw new Error(`${config.label} returned a plan that was not valid JSON.`, { cause: e });
  }
}
