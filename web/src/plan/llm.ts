// Description -> shooting plan via the Claude API (structured output validated against the zod schema,
// plus semantic checks; one retry on failure). The browser talks to the local server, which adds
// the API key; the key never reaches the page.
import Anthropic from '@anthropic-ai/sdk';
import { betaZodOutputFormat } from '@anthropic-ai/sdk/helpers/beta/zod';
import { PlanSchema, ShootingPlan, sanitizePlan, validatePlan } from './schema';
import { SYSTEM_PROMPT } from './prompt';

export const DEFAULT_MODEL = 'claude-opus-5-5';
export const MODELS = [
  { id: 'claude-opus-5-5', label: 'Claude Opus 5.5 (по умолчанию)' },
  { id: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5' },
  { id: 'claude-haiku-5-5', label: 'Claude Haiku 5.5' },
];

export class PlanError extends Error {
  constructor(
    message: string,
    public kind: 'auth' | 'rate' | 'network' | 'refusal' | 'invalid' | 'other',
  ) {
    super(message);
  }
}

function client() {
  return new Anthropic({
    apiKey: 'set-by-local-server',
    baseURL: new URL('api/anthropic', document.baseURI).href,
    dangerouslyAllowBrowser: true,
    maxRetries: 2,
    timeout: 300_000,
  });
}

export interface PlanResult {
  plan: ShootingPlan;
  attempts: number;
  model: string;
  notes: string[];
}

async function ask(model: string, userText: string): Promise<{ plan: ShootingPlan | null; raw: string; problem: string | null }> {
  const res = await client().beta.messages.parse({
    model,
    max_tokens: 16000,
    betas: ['server-side-fallback-2026-07-01'],
    fallbacks: 'default',
    output_config: { effort: 'medium', format: betaZodOutputFormat(PlanSchema) },
    system: SYSTEM_PROMPT,
    messages: [{ role: 'user', content: userText }],
  });
  if (res.stop_reason === 'refusal') {
    const why = res.stop_details?.explanation;
    throw new PlanError('Claude отказался составлять план' + (why ? ': ' + why : '.'), 'refusal');
  }
  const raw = res.content.map((b) => (b.type === 'text' ? b.text : '')).join('');
  if (res.stop_reason === 'max_tokens') return { plan: null, raw, problem: 'ответ обрезан по max_tokens' };
  const plan = res.parsed_output as ShootingPlan | null;
  if (!plan) return { plan: null, raw, problem: 'ответ не соответствует JSON-схеме' };
  return { plan, raw, problem: null };
}

export async function requestPlan(description: string, model = DEFAULT_MODEL): Promise<PlanResult> {
  const userText = `Описание движения от пользователя:\n«${description.trim()}»\n\nСоставь план съёмки.`;
  const notes: string[] = [];
  let last: { plan: ShootingPlan | null; raw: string; problem: string | null } | null = null;
  for (let attempt = 1; attempt <= 2; attempt++) {
    let text = userText;
    if (attempt === 2 && last) {
      text +=
        `\n\nПредыдущий ответ не прошёл проверку (${last.problem}). Вот он:\n${last.raw.slice(0, 6000)}\n\nИсправь ошибки и верни полный план заново.`;
    }
    try {
      last = await ask(model, text);
    } catch (e) {
      throw toPlanError(e);
    }
    if (last.plan) {
      const issues = validatePlan(last.plan);
      if (!issues.length) return { plan: last.plan, attempts: attempt, model, notes };
      last.problem = issues.map((i) => `${i.path}: ${i.message}`).join('; ');
    }
  }
  // second attempt failed too: use a sanitised version if the structure is there
  if (last?.plan) {
    notes.push('План поправлен автоматически: ' + last.problem);
    return { plan: sanitizePlan(last.plan), attempts: 2, model, notes };
  }
  throw new PlanError('Claude дважды вернул план не по схеме (' + (last?.problem ?? 'нет ответа') + '). Попробуйте переформулировать описание.', 'invalid');
}

function toPlanError(e: unknown): PlanError {
  if (e instanceof PlanError) return e;
  if (e instanceof Anthropic.AuthenticationError) return new PlanError('Ключ Claude API не задан или не принят. Откройте настройки и проверьте ключ.', 'auth');
  if (e instanceof Anthropic.PermissionDeniedError) return new PlanError('У ключа нет доступа к выбранной модели. Смените модель в настройках.', 'auth');
  if (e instanceof Anthropic.RateLimitError) return new PlanError('Превышен лимит запросов к Claude API. Подождите минуту и попробуйте снова.', 'rate');
  if (e instanceof Anthropic.BadRequestError) return new PlanError('Claude API отклонил запрос: ' + e.message, 'other');
  if (e instanceof Anthropic.APIConnectionError) return new PlanError('Нет связи с Claude API. Проверьте интернет.', 'network');
  if (e instanceof Anthropic.APIError) return new PlanError(`Ошибка Claude API ${e.status ?? ''}: ${e.message}`, 'other');
  return new PlanError(e instanceof Error ? e.message : String(e), 'other');
}
