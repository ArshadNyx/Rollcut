import { afterEach, describe, expect, it, vi } from 'vitest';
import { rankByWords } from '../src/plan/observe.js';
import { briefWords } from '../src/plan/planner.js';
import { MAX_OUTPUT_TOKENS, chatCompletion } from '../src/plan/openai-compatible.js';

const origin = 'https://demo.example.com';
const landing = {
  url: `${origin}/admin`,
  elements: [
    {
      selector: 'a[href="/admin/user/profile"]',
      name: 'Profile',
      role: 'link',
      tag: 'a',
      navigates: true,
      at: [0, 0] as [number, number],
    },
    {
      selector: 'a[href="/admin/lists"]',
      name: 'Lists',
      role: 'link',
      tag: 'a',
      navigates: true,
      at: [0, 0] as [number, number],
    },
    {
      selector: 'a[href="/admin/mail"]',
      name: 'Campaigns',
      role: 'link',
      tag: 'a',
      navigates: true,
      at: [0, 0] as [number, number],
    },
  ],
};
const links = [
  '/admin/user/profile',
  '/admin/settings',
  '/admin/lists',
  '/admin/mail',
  '/admin/subscribers',
].map((p) => origin + p);

describe('briefWords', () => {
  it('keeps the feature words, without filler or plurals', () => {
    const words = briefWords([
      { name: 'Campaigns', where: 'the campaigns page' },
      { name: 'Subscribers', where: 'further down the subscribers page' },
    ]);
    expect(words).toEqual(['campaign', 'subscriber']);
  });

  it('is empty without features', () => {
    expect(briefWords([])).toEqual([]);
  });
});

describe('rankByWords', () => {
  it('gives every brief word its page before any word gets a second', () => {
    const many = [
      '/admin/lists',
      '/admin/lists/forms',
      '/admin/subscribers',
      '/admin/subscribers/import',
      '/admin/user/profile',
      '/admin/campaigns',
      '/admin/campaigns/new',
    ].map((p) => origin + p);
    const ranked = rankByWords(many, ['campaign', 'list', 'subscriber'], landing);
    expect(ranked.slice(0, 3)).toEqual([
      `${origin}/admin/campaigns`,
      `${origin}/admin/lists`,
      `${origin}/admin/subscribers`,
    ]);
    expect(ranked.at(-1)).toBe(`${origin}/admin/user/profile`);
  });

  it('matches a link by its text when the path does not say it', () => {
    const ranked = rankByWords(links, ['campaign'], landing);
    expect(ranked[0]).toBe(`${origin}/admin/mail`);
  });

  it('keeps the page order without words', () => {
    expect(rankByWords(links, [], landing)).toEqual(links);
  });
});

describe('chatCompletion', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('caps the answer, in the field the provider expects', async () => {
    const bodies: Record<string, unknown>[] = [];
    vi.stubGlobal('fetch', async (_url: string, init: { body: string }) => {
      bodies.push(JSON.parse(init.body));
      return new Response(JSON.stringify({ choices: [{ message: { content: '{"steps":[]}' } }] }), {
        status: 200,
      });
    });
    const base = {
      label: 'X',
      endpoint: 'https://llm.example/v1/chat/completions',
      model: 'm',
      apiKey: 'k',
      keyHint: '',
      structured: 'json_object' as const,
    };
    const request = { system: 's', user: 'u', schema: {}, maxSteps: 8 };
    await chatCompletion(base, request);
    await chatCompletion({ ...base, tokenField: 'max_completion_tokens' }, request);
    expect(bodies[0]).toMatchObject({ max_tokens: MAX_OUTPUT_TOKENS });
    expect(bodies[1]).toMatchObject({ max_completion_tokens: MAX_OUTPUT_TOKENS });
    expect(bodies[1]).not.toHaveProperty('max_tokens');
  });
});
