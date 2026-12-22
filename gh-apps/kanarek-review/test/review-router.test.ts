import assert from 'node:assert/strict';
import { testRouting, testVars as wranglerVars } from './routing-fixture.ts';
import test from 'node:test';

import {
  fitProviderAttemptTokenBudget,
  classifyAIHubMixError,
  handleReviewRouterRequest,
  providerCooldownDurationMs,
  retryAfterCooldownMs,
  modelAttemptTimeoutMs,
  billedPaidProvider,
  nearestReasoningEffort,
  reviewFreeProbeTimeoutMs,
  reviewProviderPoolHealth,
  rememberProviderCooldown,
  reviewRouterTaskProfile,
  taskProviderTimeoutMs,
} from '../src/review-router.ts';
import { ReviewProviderCooldownStore } from '../../core/review-cooldown-store.ts';
import { REVIEW_PROVIDER_EXCLUDE_HEADER, REVIEW_PROVIDER_ONLY_HEADER, REVIEW_ROUTER_PAID_ONCE_PATH, REVIEW_BILLED_PROVIDER_HEADER } from '../../core/review-service-protocol.ts';

const base = 'https://kanarek-review.example/review-router/v1';
const endpoint = `${base}/chat/completions`;
const routerToken = 'router-token';

function request(
  token = routerToken,
  body: unknown = { model: 'ignored', stream: true, messages: [{ role: 'user', content: 'x' }] },
): Request {
  return new Request(endpoint, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

const routing = testRouting;
const generalModels = (provider: string): string[] => routing.taskModels[provider]?.general ?? [];
const REVIEW_ROUTER_MODEL_DEFAULTS = {
  KANAREK_REVIEW_OPENROUTER_MODELS: generalModels('openrouter'),
  KANAREK_REVIEW_AIHUBMIX_MODELS: generalModels('aihubmix'),
  KANAREK_REVIEW_ORCAROUTER_MODELS: generalModels('orcarouter'),
  KANAREK_REVIEW_HUGGINGFACE_MODEL: wranglerVars.KANAREK_REVIEW_HUGGINGFACE_MODEL as string,
};
const auth = {
  KANAREK_REVIEW_ROUTER_TOKEN: routerToken,
  KANAREK_REVIEW_ROUTING: { providerOrders: {
    ...routing.providerOrders, general: [...routing.providerOrders.general, 'workers-ai'],
  } },
  KANAREK_REVIEW_PROVIDER_ORDER: routing.providerOrders.general.join(','),
  KANAREK_REVIEW_OPENROUTER_MODELS: generalModels('openrouter').join(','),
  KANAREK_REVIEW_AIHUBMIX_MODELS: generalModels('aihubmix').join(','),
  KANAREK_REVIEW_ORCAROUTER_MODELS: generalModels('orcarouter').join(','),
  KANAREK_REVIEW_VERCEL_MODELS: generalModels('vercel').join(','),
  KANAREK_REVIEW_OLLAMA_MODELS: generalModels('ollama').join(','),
  KANAREK_REVIEW_GROQ_MODEL: wranglerVars.KANAREK_REVIEW_GROQ_MODEL as string,
  KANAREK_REVIEW_HUGGINGFACE_MODEL: wranglerVars.KANAREK_REVIEW_HUGGINGFACE_MODEL as string,
  KANAREK_REVIEW_GEMINI_MODEL: wranglerVars.KANAREK_REVIEW_GEMINI_MODEL as string,
  KANAREK_REVIEW_DEEPSEEK_MODEL: wranglerVars.KANAREK_REVIEW_DEEPSEEK_MODEL as string,
  KANAREK_REVIEW_MISTRAL_MODEL: wranglerVars.KANAREK_REVIEW_MISTRAL_MODEL as string,
  KANAREK_REVIEW_PAID_PROVIDER_ORDER: wranglerVars.KANAREK_REVIEW_PAID_PROVIDER_ORDER as string,
  KANAREK_REVIEW_WORKERS_AI_MODEL: wranglerVars.KANAREK_REVIEW_WORKERS_AI_MODEL as string,
} as const;


function workersAiBinding(
  run: (model: string, input: Record<string, unknown>) => Promise<Record<string, unknown>>,
): Ai {
  return { run } as unknown as Ai;
}

function cooldownState(): DurableObjectState {
  const values = new Map<string, unknown>();
  return {
    storage: {
      get(key: string) {
        return values.get(key);
      },
      put(key: string, value: unknown) {
        values.set(key, value);
      },
      delete(key: string) {
        return values.delete(key);
      },
      deleteAll() {
        values.clear();
      },
      setAlarm() { return undefined; },
      deleteAlarm() { return undefined; },
    },
  } as unknown as DurableObjectState;
}

function cooldownNamespace(): DurableObjectNamespace {
  const stores = new Map<string, ReviewProviderCooldownStore>();
  return {
    idFromName(name: string) {
      return name as unknown as DurableObjectId;
    },
    get(id: DurableObjectId) {
      const key = id as unknown as string;
      let store = stores.get(key);
      if (!store) {
        store = new ReviewProviderCooldownStore(cooldownState());
        stores.set(key, store);
      }
      return {
        fetch(input: RequestInfo | URL, init?: RequestInit) {
          return store.fetch(new Request(input, init));
        },
      } as DurableObjectStub;
    },
  } as unknown as DurableObjectNamespace;
}

test('review router rejects an invalid bearer before provider access', async () => {
  let calls = 0;
  const response = await handleReviewRouterRequest(request('wrong'), {
    ...auth, OPENROUTER_API_KEY: 'openrouter-key',
  }, (() => {
    calls += 1;
    return Promise.resolve(new Response());
  }) as typeof fetch);

  assert.equal(response?.status, 401);
  assert.equal(calls, 0);
});

test('free router skips a successful provider response with no assistant content', async () => {
  const calls: string[] = [];
  const response = await handleReviewRouterRequest(request(routerToken, {
    model: 'kanarek-review-free',
    stream: false,
    messages: [{ role: 'user', content: 'write one short quip' }],
  }), {
    ...auth,
    OPENROUTER_API_KEY: 'openrouter-key',
    ORCAROUTER_API_KEY: 'orca-key',
    KANAREK_REVIEW_ROUTING: { providerOrders: { general: ['openrouter', 'orcarouter'] } },
  }, ((input: RequestInfo | URL) => {
    const url = String(input);
    calls.push(url);
    if (url.includes('openrouter.ai')) {
      return Promise.resolve(Response.json({
        model: 'empty-free-model',
        choices: [{ finish_reason: 'length', message: { role: 'assistant', content: '' } }],
      }));
    }
    return Promise.resolve(Response.json({
      model: 'fallback-free-model',
      choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: 'fallback worked' } }],
    }));
  }) as typeof fetch);

  assert.equal(response?.status, 200);
  assert.equal(response?.headers.get('x-kanarek-review-provider'), 'orcarouter');
  assert.equal(
    calls.length,
    4,
  );
  assert.deepEqual(
    calls.slice(0, -1),
    Array(3)
      .fill('https://openrouter.ai/api/v1/chat/completions'),
  );
  assert.equal(calls[calls.length - 1], 'https://api.orcarouter.ai/v1/chat/completions');
  const payload = (await response?.json()) as {
    choices?: Array<{ message?: { content?: string } }>;
  };
  assert.equal(payload.choices?.[0]?.message?.content, 'fallback worked');
});

test('invalid_response diagnostics flag an error body without leaking its message', async (t) => {
  const warn = t.mock.method(console, 'warn', () => {});
  const response = await handleReviewRouterRequest(request(routerToken, {
    model: 'kanarek-review-free',
    stream: false,
    messages: [{ role: 'user', content: 'write one short quip' }],
  }), {
    ...auth,
    OPENROUTER_API_KEY: 'openrouter-key',
    KANAREK_REVIEW_OPENROUTER_MODELS: 'broken/free',
    KANAREK_REVIEW_ROUTING: { providerOrders: { general: ['openrouter'] } },
  }, (() => Promise.resolve(Response.json({
    error: { code: 502, message: 'SECRET-TEXT' },
  }))) as typeof fetch);

  assert.equal(response?.status, 502);
  const lines = warn.mock.calls.map((call) => String(call.arguments[0]));
  const failure = lines.map((line) => JSON.parse(line) as Record<string, unknown>)
    .find((entry) => entry.kanarekReviewRouter === 'provider_failed');
  assert.ok(failure);
  assert.equal(failure.category, 'invalid_response');
  assert.equal(failure.reason, 'error_body');
  assert.equal(failure.errorCode, '502');
  assert.equal(failure.finishReason, undefined);
  assert.equal(typeof failure.elapsedMs, 'number');
  assert.ok(lines.every((line) => !line.includes('SECRET-TEXT')));
});

test('invalid_response diagnostics report empty content with its finish reason', async (t) => {
  const warn = t.mock.method(console, 'warn', () => {});
  const response = await handleReviewRouterRequest(request(routerToken, {
    model: 'kanarek-review-free',
    stream: false,
    messages: [{ role: 'user', content: 'write one short quip' }],
  }), {
    ...auth,
    OPENROUTER_API_KEY: 'openrouter-key',
    KANAREK_REVIEW_OPENROUTER_MODELS: 'empty/free',
    KANAREK_REVIEW_ROUTING: { providerOrders: { general: ['openrouter'] } },
  }, (() => Promise.resolve(Response.json({
    model: 'empty/free',
    choices: [{ finish_reason: 'length', message: { role: 'assistant', content: '' } }],
  }))) as typeof fetch);

  assert.equal(response?.status, 502);
  const failure = warn.mock.calls
    .map((call) => JSON.parse(String(call.arguments[0])) as Record<string, unknown>)
    .find((entry) => entry.kanarekReviewRouter === 'provider_failed');
  assert.ok(failure);
  assert.equal(failure.category, 'invalid_response');
  assert.equal(failure.reason, 'empty_content');
  assert.equal(failure.finishReason, 'length');
  assert.equal(failure.errorCode, undefined);
  assert.equal(failure.nativeFinishReason, undefined);
});

test('a response body stalled until the attempt timer aborts is classed timeout', async (t) => {
  const warn = t.mock.method(console, 'warn', () => {});
  let calls = 0;
  const response = await handleReviewRouterRequest(request(routerToken, {
    model: 'kanarek-review-free',
    stream: false,
    messages: [{ role: 'user', content: 'write one short quip' }],
  }), {
    ...auth,
    OPENROUTER_API_KEY: 'openrouter-key',
    KANAREK_REVIEW_OPENROUTER_MODELS: 'stall/free',
    KANAREK_REVIEW_ROUTING: { providerOrders: { general: ['openrouter'] } },
    KANAREK_REVIEW_ROUTER_TIMEOUT_MS: '1000',
  }, ((_input: RequestInfo | URL, init?: RequestInit) => {
    calls += 1;
    const signal = init?.signal;
    // Body never produces a chunk; the attempt timer's abort errors the stream,
    // like a real fetch body fails when its signal aborts mid-read.
    const body = new ReadableStream<Uint8Array>({
      start(streamController) {
        signal?.addEventListener('abort', () => {
          streamController.error(new DOMException('The operation was aborted', 'AbortError'));
        });
      },
    });
    return Promise.resolve(new Response(body, {
      status: 200,
      headers: { 'content-type': 'application/json' },
    }));
  }) as typeof fetch);

  assert.equal(response?.status, 502);
  assert.equal(calls, 1);
  const failures = warn.mock.calls
    .map((call) => JSON.parse(String(call.arguments[0])) as Record<string, unknown>)
    .filter((entry) => entry.kanarekReviewRouter === 'provider_failed');
  assert.equal(failures.length, 1);
  assert.equal(failures[0]?.category, 'timeout');
  assert.equal(failures[0]?.reason, 'aborted');
  assert.equal(typeof failures[0]?.elapsedMs, 'number');
});

test('a stalled Vercel response body fails over as timeout without cooling the model', async (t) => {
  const warn = t.mock.method(console, 'warn', () => {});
  // The quip model is a validated completion contract, so the router reads the 200
  // body instead of passing it through untouched.
  assert.equal(reviewRouterTaskProfile('kanarek-quip-free'), 'quip');
  // A slow first model gets a time slice shorter than the whole provider budget.
  const providerBudgetMs = taskProviderTimeoutMs(1_000, 'quip', 'vercel');
  assert.ok(modelAttemptTimeoutMs(providerBudgetMs, 'quip', true, 'vercel') < providerBudgetMs);
  const cooldowns = cooldownNamespace();
  const calls: string[] = [];
  const response = await handleReviewRouterRequest(request(routerToken, {
    model: 'kanarek-quip-free',
    stream: false,
    messages: [{ role: 'user', content: 'one short quip' }],
  }), {
    ...auth,
    AI_GATEWAY_API_KEY: 'vercel-key',
    KANAREK_REVIEW_VERCEL_MODELS: 'stall/free,live/free',
    KANAREK_REVIEW_ROUTER_TIMEOUT_MS: '1000',
    KANAREK_REVIEW_COOLDOWNS: cooldowns,
    KANAREK_REVIEW_ROUTING: { providerOrders: { quip: ['vercel'] } },
  }, ((_input: RequestInfo | URL, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body)) as { model: string };
    calls.push(body.model);
    if (body.model === 'stall/free') {
      const signal = init?.signal;
      // Body never produces a chunk; the attempt timer's abort errors the stream,
      // like a real fetch body fails when its signal aborts mid-read.
      const stream = new ReadableStream<Uint8Array>({
        start(streamController) {
          signal?.addEventListener('abort', () => {
            streamController.error(new DOMException('The operation was aborted', 'AbortError'));
          });
        },
      });
      return Promise.resolve(new Response(stream, {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }));
    }
    return Promise.resolve(Response.json({
      model: body.model,
      choices: [{ message: { role: 'assistant', content: 'quip from the second model' } }],
    }));
  }) as typeof fetch);

  assert.equal(response?.status, 200);
  assert.equal(response?.headers.get('x-kanarek-review-provider'), 'vercel');
  assert.deepEqual(calls, ['stall/free', 'live/free']);
  assert.equal(await cooldownActive(cooldowns, 'vercel#stall/free'), false);
  assert.equal(await cooldownActive(cooldowns, 'vercel'), false);
  const failure = warn.mock.calls
    .map((call) => JSON.parse(String(call.arguments[0])) as Record<string, unknown>)
    .find((entry) => entry.kanarekReviewRouter === 'provider_failed');
  assert.ok(failure);
  assert.equal(failure.category, 'timeout');
  assert.equal(failure.reason, 'aborted');
});

test('an empty Vercel response body still cools the model down', async () => {
  const cooldowns = cooldownNamespace();
  const calls: string[] = [];
  const response = await handleReviewRouterRequest(request(routerToken, {
    model: 'kanarek-quip-free',
    stream: false,
    messages: [{ role: 'user', content: 'one short quip' }],
  }), {
    ...auth,
    AI_GATEWAY_API_KEY: 'vercel-key',
    KANAREK_REVIEW_VERCEL_MODELS: 'empty/free,live/free',
    KANAREK_REVIEW_ROUTER_TIMEOUT_MS: '1000',
    KANAREK_REVIEW_COOLDOWNS: cooldowns,
    KANAREK_REVIEW_ROUTING: { providerOrders: { quip: ['vercel'] } },
  }, ((_input: RequestInfo | URL, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body)) as { model: string };
    calls.push(body.model);
    return Promise.resolve(Response.json({
      model: body.model,
      choices: [{
        finish_reason: 'stop',
        message: { role: 'assistant', content: body.model === 'empty/free' ? '' : 'quip' },
      }],
    }));
  }) as typeof fetch);

  assert.equal(response?.status, 200);
  assert.deepEqual(calls, ['empty/free', 'live/free']);
  assert.equal(await cooldownActive(cooldowns, 'vercel#empty/free'), true);
});

test('strict free-review provider selection never falls through to another gateway', async () => {
  const urls: string[] = [];
  const req = request(routerToken, {
    model: 'kanarek-code-review-free', stream: false,
    messages: [{ role: 'user', content: 'review' }],
  });
  req.headers.set(REVIEW_PROVIDER_ONLY_HEADER, 'orcarouter');
  const response = await handleReviewRouterRequest(req, {
    ...auth, OPENROUTER_API_KEY: 'openrouter-key', ORCAROUTER_API_KEY: 'orca-key',
    KANAREK_REVIEW_ROUTING: {
      providerOrders: { review: ['openrouter', 'orcarouter'] },
      taskModels: { orcarouter: { review: ['locked/free'] } },
    },
  }, ((input: RequestInfo | URL) => {
    urls.push(String(input));
    return Promise.resolve(new Response('forbidden', { status: 403 }));
  }) as typeof fetch);
  assert.equal(response?.status, 502);
  assert.deepEqual(urls, ['https://api.orcarouter.ai/v1/chat/completions']);
});

test('strict provider guard rejects paid aliases, paid IDs and invalid selectors without fetch', async () => {
  const cases = [
    ['kanarek-review-paid', 'orcarouter'],
    ['kanarek-code-review-free', 'unknown-provider'],
    ['kanarek-code-review-free', ''],
    ['kanarek-code-review-free', 'xai'],
    ['kanarek-code-review-free', 'deepseek'],
    ['kanarek-code-review-free', 'gemini-flex'],
  ];
  let calls = 0;
  for (const [model, selector] of cases) {
    const req = request(routerToken, { model, stream: false, messages: [{ role: 'user', content: 'review' }] });
    req.headers.set(REVIEW_PROVIDER_ONLY_HEADER, selector);
    const response = await handleReviewRouterRequest(req, { ...auth, ORCAROUTER_API_KEY: 'key' }, (() => {
      calls += 1;
      throw new Error('must not fetch');
    }) as typeof fetch);
    assert.equal(response?.status, 400);
    assert.equal((await response?.json() as { error: { code: string } }).error.code, 'invalid_provider_selection');
  }
  assert.equal(calls, 0);
});

test('free router preserves an explicit refusal instead of bypassing it', async () => {
  let calls = 0;
  const response = await handleReviewRouterRequest(request(routerToken, {
    model: 'kanarek-review-free',
    stream: false,
    messages: [{ role: 'user', content: 'request' }],
  }), {
    ...auth,
    OPENROUTER_API_KEY: 'openrouter-key',
    ORCAROUTER_API_KEY: 'orca-key',
    KANAREK_REVIEW_ROUTING: { providerOrders: { general: ['openrouter', 'orcarouter'] } },
  }, (() => {
    calls += 1;
    return Promise.resolve(Response.json({
      choices: [{ message: { role: 'assistant', content: null, refusal: 'Cannot comply.' } }],
    }));
  }) as typeof fetch);

  assert.equal(response?.status, 200);
  assert.equal(response?.headers.get('x-kanarek-review-provider'), 'openrouter');
  assert.equal(calls, 1);
});

test('review router excludes the reviewer provider for an independent judge call', async () => {
  const calls: string[] = [];
  const judgeRequest = new Request(endpoint, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${routerToken}`,
      'Content-Type': 'application/json',
      [REVIEW_PROVIDER_EXCLUDE_HEADER]: 'openrouter',
    },
    body: JSON.stringify({
      model: 'kanarek-review-free',
      stream: false,
      messages: [{ role: 'user', content: 'judge' }],
    }),
  });
  const response = await handleReviewRouterRequest(judgeRequest, {
    ...auth,
    OPENROUTER_API_KEY: 'openrouter-key',
    ORCAROUTER_API_KEY: 'orca-key',
  }, ((input: RequestInfo | URL) => {
    calls.push(String(input));
    return Promise.resolve(Response.json({
      model: 'different/free-model',
      choices: [{ message: { role: 'assistant', content: '{}' } }],
    }));
  }) as typeof fetch);

  assert.equal(response?.status, 200);
  assert.equal(response?.headers.get('x-kanarek-review-provider'), 'orcarouter');
  assert.deepEqual(calls, ['https://api.orcarouter.ai/v1/chat/completions']);
});

test('review router fails closed when the judge excludes the only configured provider', async () => {
  let calls = 0;
  const judgeRequest = new Request(endpoint, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${routerToken}`,
      'Content-Type': 'application/json',
      [REVIEW_PROVIDER_EXCLUDE_HEADER]: 'orcarouter',
    },
    body: JSON.stringify({
      model: 'kanarek-review-free',
      stream: false,
      messages: [{ role: 'user', content: 'judge' }],
    }),
  });
  const response = await handleReviewRouterRequest(judgeRequest, {
    ...auth,
    ORCAROUTER_API_KEY: 'orca-key',
  }, (() => {
    calls += 1;
    return Promise.resolve(new Response());
  }) as typeof fetch);

  assert.equal(response?.status, 503);
  assert.equal(calls, 0);
});

test('review router exposes its synthetic OpenAI model', async () => {
  const response = await handleReviewRouterRequest(new Request(`${base}/models`, {
    headers: { Authorization: `Bearer ${routerToken}` },
  }), auth);
  assert.equal(response?.status, 200);
  const payload = (await response?.json()) as { data?: Array<{ id?: string }> };
  assert.deepEqual(payload.data?.map((model) => model.id), [
    'kanarek-review-free',
    'kanarek-quip-free',
    'kanarek-code-review-free',
    'kanarek-judge-free',
    'kanarek-shitpost-free',
    'kanarek-review',
    'kanarek-review-paid',
    'kanarek-work-paid',
  ]);
});

test('review router prefers OpenRouter before the paid review reserves', async () => {
  let call: { url?: string; model?: unknown; authorization?: string | null } = {};
  const env = {
    ...auth, GEMINI_API_KEY: 'gemini-key', OPENROUTER_API_KEY: 'openrouter-key',
  };
  const response = await handleReviewRouterRequest(request(routerToken, {
    model: 'kanarek-review',
    stream: true,
    messages: [{ role: 'user', content: 'review' }],
  }), env, ((input: RequestInfo | URL, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body)) as { model?: unknown };
    call = {
      url: String(input),
      model: body.model,
      authorization: new Headers(init?.headers).get('authorization'),
    };
    return Promise.resolve(Response.json({ choices: [{ message: { role: 'assistant', content: 'ok' } }] }));
  }) as typeof fetch);
  assert.equal(response?.status, 200);
  assert.equal(response?.headers.get('x-kanarek-review-provider'), 'openrouter');
  assert.equal(call.url, 'https://openrouter.ai/api/v1/chat/completions');
  // Review lane leads with its preferred model.
  assert.equal(call.model, generalModels('openrouter')[0]);
  assert.equal(call.authorization, 'Bearer openrouter-key');
});

test('OpenRouter snaps reasoning effort to what the model accepts', async () => {
  const bodies: Array<Record<string, unknown>> = [];
  const response = await handleReviewRouterRequest(request(routerToken, {
    model: 'kanarek-code-review-free',
    stream: false,
    messages: [{ role: 'user', content: 'review carefully' }],
  }), {
    ...auth,
    OPENROUTER_API_KEY: 'openrouter-key',
    KANAREK_REVIEW_OPENROUTER_MODELS: 'z-ai/glm-5.3:free',
    KANAREK_REVIEW_REASONING_EFFORT: 'medium',
  }, ((_input: RequestInfo | URL, init?: RequestInit) => {
    bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
    return Promise.resolve(Response.json({
      model: 'z-ai/glm-5.3:free',
      choices: [{ message: { role: 'assistant', content: 'review complete' } }],
    }));
  }) as typeof fetch);

  assert.equal(response?.status, 200);
  assert.deepEqual(bodies.map((body) => body.reasoning), [{ effort: 'low' }]);
});

test('catalog profiles snap OpenRouter effort and cap Vercel output tokens', async () => {
  const openRouterBodies: Array<Record<string, unknown>> = [];
  const openRouterResponse = await handleReviewRouterRequest(request(routerToken, {
    model: 'kanarek-code-review-free',
    stream: false,
    messages: [{ role: 'user', content: 'review carefully' }],
  }), {
    ...auth,
    OPENROUTER_API_KEY: 'openrouter-key',
    KANAREK_REVIEW_OPENROUTER_MODELS: 'prime-intellect/intellect-4:free',
    KANAREK_REVIEW_REASONING_EFFORT: 'medium',
  }, ((_input: RequestInfo | URL, init?: RequestInit) => {
    openRouterBodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
    return Promise.resolve(Response.json({
      model: 'prime-intellect/intellect-4:free',
      choices: [{ message: { role: 'assistant', content: 'review complete' } }],
    }));
  }) as typeof fetch);

  assert.equal(openRouterResponse?.status, 200);
  assert.equal(openRouterBodies.length, 1);
  const effort = (openRouterBodies[0]?.reasoning as { effort?: string } | undefined)?.effort;
  assert.ok(effort && ['low', 'high', 'max'].includes(effort), `reasoning.effort ${effort} not in catalog list`);

  let vercelBody: Record<string, unknown> = {};
  const vercelResponse = await handleReviewRouterRequest(request(routerToken, {
    model: 'kanarek-code-review-free',
    stream: false,
    max_tokens: 65_536,
    messages: [{ role: 'user', content: 'review carefully' }],
  }), {
    ...auth,
    AI_GATEWAY_API_KEY: 'vercel-key',
    KANAREK_REVIEW_VERCEL_MODELS: 'nvidia/nemotron-3.5-lightning-free',
  }, ((_input: RequestInfo | URL, init?: RequestInit) => {
    vercelBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
    return Promise.resolve(Response.json({
      model: vercelBody.model,
      choices: [{ message: { role: 'assistant', content: 'ok' } }],
    }));
  }) as typeof fetch);

  assert.equal(vercelResponse?.status, 200);
  assert.equal(vercelBody.model, 'nvidia/nemotron-3.5-lightning-free');
  assert.equal(vercelBody.max_tokens, 65_000);
});

test('code review tries OpenRouter models sequentially without a fallback chain', async () => {
  const bodies: Array<Record<string, unknown>> = [];
  const response = await handleReviewRouterRequest(request(routerToken, {
    model: 'kanarek-code-review-free',
    stream: false,
    max_tokens: 36_864,
    messages: [{ role: 'user', content: 'review carefully' }],
  }), {
    ...auth,
    OPENROUTER_API_KEY: 'openrouter-key',
    KANAREK_REVIEW_OPENROUTER_MODELS: 'dead/free,live/free',
  }, ((_input: RequestInfo | URL, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    bodies.push(body);
    if (body.model === 'dead/free') {
      return Promise.resolve(new Response('model not found', { status: 404 }));
    }
    return Promise.resolve(Response.json({
      model: body.model,
      choices: [{ message: { role: 'assistant', content: 'review complete' } }],
    }));
  }) as typeof fetch);

  assert.equal(response?.status, 200);
  assert.equal(response?.headers.get('x-kanarek-review-provider'), 'openrouter');
  assert.deepEqual(bodies.map((body) => body.model), ['dead/free', 'live/free']);
  assert.ok(bodies.every((body) => body.models === undefined), 'each model called separately');
  assert.ok(bodies.every((body) => body.max_tokens === 36_864));
});

test('code review moves to the next OpenRouter model after an empty completion', async () => {
  const bodies: Array<Record<string, unknown>> = [];
  const response = await handleReviewRouterRequest(request(routerToken, {
    model: 'kanarek-code-review-free',
    stream: false,
    max_tokens: 16_384,
    messages: [{ role: 'user', content: 'review carefully' }],
  }), {
    ...auth,
    OPENROUTER_API_KEY: 'openrouter-key',
    KANAREK_REVIEW_OPENROUTER_MODELS: 'empty/free,working/free',
  }, ((_input: RequestInfo | URL, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    bodies.push(body);
    return Promise.resolve(Response.json({
      model: body.model,
      choices: [{ message: { role: 'assistant',
        content: body.model === 'empty/free' ? '' : 'review complete' } }],
    }));
  }) as typeof fetch);

  assert.equal(response?.status, 200);
  assert.deepEqual(bodies.map((body) => body.model), ['empty/free', 'working/free']);
  assert.ok(bodies.every((body) => body.models === undefined));
});
test('provider context fitting shrinks Groq output headroom before a 413 and skips impossible requests', () => {
  const fits = fitProviderAttemptTokenBudget({
    max_tokens: 36_864,
    messages: [{ role: 'user', content: 'x'.repeat(100_000) }],
  }, {
    minimumMaxTokens: 16_384,
    maximumMaxTokens: 65_536,
    maximumContextTokens: 131_072,
  });
  assert.ok(fits);
  assert.ok((fits.max_tokens as number) >= 16_384);
  assert.ok((fits.max_tokens as number) < 36_864);

  const impossible = fitProviderAttemptTokenBudget({
    max_tokens: 36_864,
    messages: [{ role: 'user', content: 'x'.repeat(120_000) }],
  }, {
    minimumMaxTokens: 16_384,
    maximumMaxTokens: 65_536,
    maximumContextTokens: 131_072,
  });
  assert.equal(impossible, null);
});

test('provider context fitting counts tool schemas as Groq prompt context', () => {
  const impossible = fitProviderAttemptTokenBudget({
    max_tokens: 16_384,
    messages: [{ role: 'user', content: 'review carefully' }],
    tools: [{
      type: 'function',
      function: {
        name: 'huge_schema',
        description: 'x'.repeat(120_000),
        parameters: { type: 'object', properties: {} },
      },
    }],
  }, {
    minimumMaxTokens: 16_384,
    maximumMaxTokens: 65_536,
    maximumContextTokens: 131_072,
  });
  assert.equal(impossible, null);
});

test('review router uses direct DeepSeek Flash before Gemini Flex as the first paid reserve', async () => {
  const calls: Array<{
    url: string;
    model: unknown;
    thinking: unknown;
    reasoningEffort: unknown;
    responseFormat: unknown;
    authorization: string | null;
  }> = [];
  const response = await handleReviewRouterRequest(request(routerToken, {
    model: 'kanarek-review',
    stream: false,
    max_tokens: 16_384,
    messages: [{ role: 'user', content: 'review' }],
  }), {
    ...auth,
    DEEPSEEK_API_KEY: 'deepseek-key',
    GEMINI_API_KEY: 'gemini-key',
    KANAREK_REVIEW_GEMINI_SERVICE_TIER: 'flex',
  }, ((input: RequestInfo | URL, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    calls.push({
      url: String(input),
      model: body.model,
      thinking: body.thinking,
      reasoningEffort: body.reasoning_effort,
      responseFormat: body.response_format,
      authorization: new Headers(init?.headers).get('authorization'),
    });
    return Promise.resolve(new Response('{"choices":[{"message":{"role":"assistant","content":"review complete"}}],"model":"deepseek-flash"}', { status: 200 }));
  }) as typeof fetch);

  assert.equal(response?.status, 200);
  assert.equal(response?.headers.get('x-kanarek-review-provider'), 'deepseek');
  assert.equal(calls.length, 1);
  assert.equal(calls[0]?.url, 'https://api.deepseek.com/chat/completions');
  assert.equal(calls[0]?.model, 'deepseek-flash');
  assert.deepEqual(calls[0]?.thinking, { type: 'enabled' });
  assert.equal(calls[0]?.reasoningEffort, 'high');
  assert.deepEqual(calls[0]?.responseFormat, { type: 'json_object' });
  assert.equal(calls[0]?.authorization, 'Bearer deepseek-key');
});

test('paid work contract uses DeepSeek high reasoning without JSON mode', async () => {
  const bodies: Array<Record<string, unknown>> = [];
  const response = await handleReviewRouterRequest(request(routerToken, {
    model: 'kanarek-work-paid',
    stream: false,
    messages: [{ role: 'user', content: 'edit repository' }],
    tools: [{ type: 'function', function: { name: 'read_file', parameters: { type: 'object' } } }],
  }), {
    ...auth,
    DEEPSEEK_API_KEY: 'test-value',
  }, ((_input: RequestInfo | URL, init?: RequestInit) => {
    bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
    return Promise.resolve(new Response(JSON.stringify({
      choices: [{ message: { role: 'assistant', content: 'done' } }],
      model: 'deepseek-flash',
    }), { status: 200, headers: { 'content-type': 'application/json' } }));
  }) as typeof fetch);

  assert.equal(response?.status, 200);
  assert.equal(response?.headers.get('x-kanarek-review-provider'), 'deepseek');
  assert.equal(bodies.length, 1);
  assert.equal(bodies[0]?.model, 'deepseek-flash');
  assert.equal(bodies[0]?.reasoning_effort, 'high');
  assert.equal(bodies[0]?.max_tokens, 131_072);
  assert.equal('response_format' in (bodies[0] ?? {}), false);
  assert.ok(Array.isArray(bodies[0]?.tools));
});

test('paid review contract skips the free pool and gives DeepSeek the heavy reasoning budget', async () => {
  const calls: Array<{ url: string; maxTokens: unknown; reasoningEffort: unknown }> = [];
  const response = await handleReviewRouterRequest(request(routerToken, {
    model: 'kanarek-review-paid',
    stream: false,
    max_tokens: 16_384,
    messages: [{ role: 'user', content: 'expanded paid review' }],
  }), {
    ...auth,
    OPENROUTER_API_KEY: 'openrouter-key',
    DEEPSEEK_API_KEY: 'deepseek-key',
  }, ((input: RequestInfo | URL, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    calls.push({
      url: String(input),
      maxTokens: body.max_tokens,
      reasoningEffort: body.reasoning_effort,
    });
    return Promise.resolve(new Response('{"choices":[{"message":{"role":"assistant","content":"review complete"}}],"model":"deepseek-flash"}', { status: 200 }));
  }) as typeof fetch);

  assert.equal(response?.status, 200);
  assert.equal(response?.headers.get('x-kanarek-review-provider'), 'deepseek');
  assert.deepEqual(calls, [{
    url: 'https://api.deepseek.com/chat/completions',
    maxTokens: 131_072,
    reasoningEffort: 'high',
  }]);
});

test('strict paid path never falls back after an outbound submission', async () => {
  for (const failure of ['network', 'http', 'invalid'] as const) {
    const calls: string[] = [];
    const req = new Request('https://kanarek-review.example' + REVIEW_ROUTER_PAID_ONCE_PATH, {
      method: 'POST', headers: { Authorization: `Bearer ${routerToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: 'kanarek-review-paid', stream: false,
        messages: [{ role: 'user', content: 'review' }] }),
    });
    const response = await handleReviewRouterRequest(req, {
      ...auth, DEEPSEEK_API_KEY: 'deepseek-key', GEMINI_API_KEY: 'gemini-key',
      KANAREK_REVIEW_GEMINI_SERVICE_TIER: 'flex',
    }, (async (input: RequestInfo | URL) => {
      calls.push(String(input));
      if (failure === 'network') throw new Error('connection lost');
      if (failure === 'http') return new Response('balance', { status: 402 });
      return Response.json({ choices: [{ message: { content: ' ' } }] });
    }) as typeof fetch);
    assert.equal(response?.ok, false);
    assert.equal(response?.headers.get(REVIEW_BILLED_PROVIDER_HEADER), 'deepseek');
    assert.deepEqual(calls, ['https://api.deepseek.com/chat/completions']);
  }
});

test('strict paid xAI route never invokes the legacy RPC', async () => {
  const calls: string[] = [];
  const req = new Request('https://kanarek-review.example' + REVIEW_ROUTER_PAID_ONCE_PATH, {
    method: 'POST', headers: { Authorization: `Bearer ${routerToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: 'kanarek-review-paid', stream: false,
      messages: [{ role: 'user', content: 'review' }] }),
  });
  const response = await handleReviewRouterRequest(req, {
    ...auth, KANAREK_REVIEW_XAI_MODEL: 'grok-4.7',
    XAI_REVIEW_RPC: {
      async completeReview() { calls.push('legacy'); return { status: 502, payload: {} }; },
      async completeReviewOnce() { calls.push('once'); return { status: 502, payload: {} }; },
    },
  }, async () => { calls.push('unexpected fetch'); throw new Error('unexpected I/O'); });
  assert.equal(response?.ok, false);
  assert.deepEqual(calls, ['once']);
});

test('strict paid path rejects free aliases before outbound I/O', async () => {
  const req = new Request('https://kanarek-review.example' + REVIEW_ROUTER_PAID_ONCE_PATH, {
    method: 'POST', headers: { Authorization: `Bearer ${routerToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: 'kanarek-code-review-free', stream: false,
      messages: [{ role: 'user', content: 'review' }] }),
  });
  const response = await handleReviewRouterRequest(req, { ...auth, DEEPSEEK_API_KEY: 'key' },
    async () => { throw new Error('unexpected I/O'); });
  assert.equal(response?.status, 400);
});

test('paid review contract falls through from DeepSeek to native Gemini Interactions', async () => {
  const urls: string[] = [];
  const response = await handleReviewRouterRequest(request(routerToken, {
    model: 'kanarek-review-paid',
    stream: false,
    messages: [{ role: 'user', content: 'expanded paid review' }],
  }), {
    ...auth,
    OPENROUTER_API_KEY: 'openrouter-key',
    DEEPSEEK_API_KEY: 'deepseek-key',
    GEMINI_API_KEY: 'gemini-key',
    KANAREK_REVIEW_GEMINI_SERVICE_TIER: 'flex',
  }, ((input: RequestInfo | URL) => {
    const url = String(input);
    urls.push(url);
    if (new URL(url).hostname === 'api.deepseek.com') {
      return Promise.resolve(new Response('insufficient balance', { status: 402 }));
    }
    return Promise.resolve(Response.json({
      id: 'int_review',
      model: 'gemini-3.8-flash',
      status: 'completed',
      steps: [{ type: 'model_output', content: [{ type: 'text', text: 'native worked' }] }],
    }));
  }) as typeof fetch);

  assert.equal(response?.status, 200);
  assert.equal(response?.headers.get('x-kanarek-review-provider'), 'gemini-flex');
  const payload = (await response?.json()) as {
    choices?: Array<{ message?: { content?: string } }>;
  };
  assert.equal(payload.choices?.[0]?.message?.content, 'native worked');
  assert.deepEqual(urls, [
    'https://api.deepseek.com/chat/completions',
    'https://generativelanguage.googleapis.com/v1/interactions',
  ]);
});

test('paid review stops after a billed DeepSeek timeout', async () => {
  const urls: string[] = [];
  const response = await handleReviewRouterRequest(request(routerToken, {
    model: 'kanarek-review-paid',
    stream: false,
    messages: [{ role: 'user', content: 'review JSON' }],
  }), {
    ...auth,
    DEEPSEEK_API_KEY: 'deepseek-key',
    MISTRAL_API_KEY: 'mistral-key',
  }, ((input: RequestInfo | URL) => {
    urls.push(String(input));
    return Promise.reject(new DOMException('timed out', 'AbortError'));
  }) as typeof fetch);

  assert.equal(response?.status, 502);
  assert.equal(response?.headers.get(REVIEW_BILLED_PROVIDER_HEADER), 'deepseek');
  assert.deepEqual(urls, ['https://api.deepseek.com/chat/completions']);
});

test('paid work still fails over after a blank DeepSeek HTTP 200', async () => {
  const hosts: string[] = [];
  const response = await handleReviewRouterRequest(request(routerToken, {
    model: 'kanarek-work-paid',
    stream: false,
    messages: [{ role: 'user', content: 'edit repository' }],
  }), {
    ...auth,
    DEEPSEEK_API_KEY: 'deepseek-key',
    MISTRAL_API_KEY: 'mistral-key',
  }, ((input: RequestInfo | URL) => {
    const { hostname } = new URL(String(input));
    hosts.push(hostname);
    return Promise.resolve(Response.json({
      choices: [{ message: { role: 'assistant', content: hostname === 'api.deepseek.com' ? '' : 'done' } }],
    }));
  }) as typeof fetch);

  assert.equal(response?.status, 200);
  assert.equal(response?.headers.get('x-kanarek-review-provider'), 'mistral');
  assert.deepEqual(hosts, ['api.deepseek.com', 'api.mistral.ai']);
});

test('paid review stops after a blank billed DeepSeek response', async () => {
  const urls: string[] = [];
  const response = await handleReviewRouterRequest(request(routerToken, {
    model: 'kanarek-review-paid',
    stream: false,
    messages: [{ role: 'user', content: 'review JSON' }],
  }), {
    ...auth,
    DEEPSEEK_API_KEY: 'deepseek-key',
    GEMINI_API_KEY: 'gemini-key',
    KANAREK_REVIEW_GEMINI_SERVICE_TIER: 'flex',
  }, ((input: RequestInfo | URL) => {
    urls.push(String(input));
    return Promise.resolve(Response.json({
      model: 'deepseek-flash',
      choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: '   ' } }],
    }));
  }) as typeof fetch);

  assert.equal(response?.status, 502);
  assert.equal(response?.headers.get(REVIEW_BILLED_PROVIDER_HEADER), 'deepseek');
  assert.deepEqual(urls, ['https://api.deepseek.com/chat/completions']);
});

test('paid work accepts an assistant tool call without visible text', async () => {
  const response = await handleReviewRouterRequest(request(routerToken, {
    model: 'kanarek-work-paid',
    stream: false,
    messages: [{ role: 'user', content: 'call a tool' }],
    tools: [{ type: 'function', function: { name: 'inspect', parameters: { type: 'object' } } }],
  }), {
    ...auth,
    DEEPSEEK_API_KEY: 'deepseek-key',
  }, (() => Promise.resolve(Response.json({
    model: 'deepseek-flash',
    choices: [{
      finish_reason: 'tool_calls',
      message: {
        role: 'assistant',
        content: null,
        tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'inspect', arguments: '{}' } }],
      },
    }],
  }))) as typeof fetch);

  assert.equal(response?.status, 200);
  assert.equal(response?.headers.get('x-kanarek-review-provider'), 'deepseek');
  const payload = (await response?.json()) as { choices: Array<{ message: { tool_calls?: unknown[] } }> };
  assert.equal(payload.choices[0]?.message.tool_calls?.length, 1);
});

test('paid work rejects malformed tool calls, even with visible text', async () => {
  for (const content of [null, 'an accompanying summary']) {
    const response = await handleReviewRouterRequest(request(routerToken, {
      model: 'kanarek-work-paid',
      stream: false,
      messages: [{ role: 'user', content: 'call a tool' }],
    }), {
      ...auth,
      DEEPSEEK_API_KEY: 'deepseek-key',
    }, (() => Promise.resolve(Response.json({
      model: 'deepseek-flash',
      choices: [{
        finish_reason: 'tool_calls',
        message: { role: 'assistant', content, tool_calls: [{}] },
      }],
    }))) as typeof fetch);

    assert.equal(response?.status, 502);
  }
});

test('a paid timeout before anything is sent is not reported as billed', async (t) => {
  // Every clock read jumps past the provider budget, so no attempt can start.
  let clock = Date.now();
  t.mock.method(Date, 'now', () => (clock += 10_000_000));
  let fetches = 0;
  const response = await handleReviewRouterRequest(request(routerToken, {
    model: 'kanarek-review-paid',
    stream: false,
    messages: [{ role: 'user', content: 'review JSON' }],
  }), { ...auth, DEEPSEEK_API_KEY: 'deepseek-key' }, (() => {
    fetches += 1;
    return Promise.resolve(new Response(null));
  }) as typeof fetch);

  assert.equal(fetches, 0);
  assert.equal(response?.status, 502);
  assert.match(await (response as Response).text(), /deepseek:timeout/);
  assert.equal(response?.headers.get(REVIEW_BILLED_PROVIDER_HEADER), null);
});

test('Grok cooldown follows the upstream fault, not the billing marker', async () => {
  for (const [rpc, cooled] of [
    [{ status: 429, payload: { error: { code: 'xai_http_429' } }, billed: true as const }, ['http_429']],
    [{ status: 502, payload: { error: { code: 'xai_agent_setup_failed' } } }, []],
    [{ status: 504, payload: { error: { code: 'agent_setup_deadline' } } }, []],
  ] as const) {
    const remembered: string[] = [];
    const cooldowns = {
      idFromName: (name: string) => name,
      get: () => ({
        fetch: async (_url: RequestInfo | URL, init?: RequestInit) => {
          const body = init?.body ? JSON.parse(String(init.body)) as { category?: string } : {};
          if (body.category) remembered.push(body.category);
          return new Response(null, { status: 204 });
        },
      }),
    } as unknown as DurableObjectNamespace;
    await handleReviewRouterRequest(request(routerToken, {
      model: 'kanarek-review-paid',
      stream: false,
      messages: [{ role: 'user', content: 'review JSON' }],
    }), {
      ...auth,
      KANAREK_REVIEW_PAID_PROVIDER_ORDER: 'xai',
      KANAREK_REVIEW_XAI_MODEL: 'grok-4.7',
      XAI_API_KEY: 'xai-key',
      XAI_REVIEW_RPC: { completeReview: async () => rpc },
      KANAREK_REVIEW_COOLDOWNS: cooldowns,
    }, (() => Promise.reject(new Error('no fetch expected'))) as typeof fetch);

    assert.deepEqual(remembered, [...cooled]);
  }
});

test('paid review reserves follow only Grok failures that were not billed', async () => {
  for (const [rpc, expected] of [
    [{ status: 502, payload: { error: { code: 'xai_agent_setup_failed' } } }, 200],
    [{ status: 429, payload: { error: { code: 'xai_http_429' } } }, 200],
    [{ status: 429, payload: { error: { code: 'xai_http_429' } }, billed: true as const }, 502],
    // A billed 400 must not leave through the headerless invalid_request exit.
    [{ status: 400, payload: { error: { code: 'xai_http_400' } }, billed: true as const }, 502],
  ] as const) {
    const hosts: string[] = [];
    const response = await handleReviewRouterRequest(request(routerToken, {
      model: 'kanarek-review-paid',
      stream: false,
      messages: [{ role: 'user', content: 'review JSON' }],
    }), {
      ...auth,
      KANAREK_REVIEW_PAID_PROVIDER_ORDER: 'xai,deepseek',
      KANAREK_REVIEW_XAI_MODEL: 'grok-4.7',
      XAI_API_KEY: 'xai-key',
      DEEPSEEK_API_KEY: 'deepseek-key',
      XAI_REVIEW_RPC: { completeReview: async () => rpc },
    }, ((input: RequestInfo | URL) => {
      hosts.push(new URL(String(input)).hostname);
      return Promise.resolve(Response.json({
        choices: [{ message: { role: 'assistant', content: '{"summary":"ok"}' } }],
      }));
    }) as typeof fetch);

    assert.equal(response?.status, expected);
    assert.deepEqual(hosts, expected === 200 ? ['api.deepseek.com'] : []);
    assert.equal(response?.headers.get(REVIEW_BILLED_PROVIDER_HEADER), expected === 200 ? null : 'xai');
  }
});

test('combined review also stops after a blank billed DeepSeek HTTP 200', async () => {
  const providers: string[] = [];
  const response = await handleReviewRouterRequest(request(routerToken, {
    model: 'kanarek-review',
    stream: false,
    messages: [{ role: 'user', content: 'review code' }],
  }), {
    ...auth,
    DEEPSEEK_API_KEY: 'deepseek-key',
    GEMINI_API_KEY: 'gemini-key',
    KANAREK_REVIEW_GEMINI_SERVICE_TIER: 'flex',
  }, ((input: RequestInfo | URL) => {
    providers.push(new URL(String(input)).hostname);
    return Promise.resolve(Response.json({
      model: 'deepseek-flash',
      choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: '' } }],
    }));
  }) as typeof fetch);

  assert.equal(response?.status, 502);
  assert.equal(response?.headers.get(REVIEW_BILLED_PROVIDER_HEADER), 'deepseek');
  assert.deepEqual(providers, ['api.deepseek.com']);
});

test('DeepSeek balance exhaustion falls through to native Gemini Flex', async () => {
  const urls: string[] = [];
  const response = await handleReviewRouterRequest(request(routerToken, {
    model: 'kanarek-review',
    stream: false,
    messages: [{ role: 'user', content: 'review' }],
  }), {
    ...auth,
    DEEPSEEK_API_KEY: 'deepseek-key',
    GEMINI_API_KEY: 'gemini-key',
    KANAREK_REVIEW_GEMINI_SERVICE_TIER: 'flex',
  }, ((input: RequestInfo | URL) => {
    const url = String(input);
    urls.push(url);
    if (new URL(url).hostname === 'api.deepseek.com') {
      return Promise.resolve(new Response('insufficient balance', { status: 402 }));
    }
    return Promise.resolve(Response.json({
      id: 'int_review',
      model: 'gemini-3.8-flash',
      status: 'completed',
      steps: [{ type: 'model_output', content: [{ type: 'text', text: 'ok' }] }],
    }));
  }) as typeof fetch);

  assert.equal(response?.status, 200);
  assert.equal(response?.headers.get('x-kanarek-review-provider'), 'gemini-flex');
  assert.deepEqual(urls, [
    'https://api.deepseek.com/chat/completions',
    'https://generativelanguage.googleapis.com/v1/interactions',
  ]);
});

test('unbilled Gemini Standard is a free review provider and never a paid fallback', async () => {
  let requestBody: Record<string, unknown> = {};
  let requests = 0;
  const env = { ...auth, GEMINI_API_KEY: 'gemini-free-key' };
  const freeResponse = await handleReviewRouterRequest(request(routerToken, {
    model: 'kanarek-code-review-free',
    stream: false,
    max_tokens: 16_384,
    messages: [{ role: 'user', content: 'review these changes' }],
  }), env, ((_input: RequestInfo | URL, init?: RequestInit) => {
    requests += 1;
    requestBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
    assert.equal(new Headers(init?.headers).get('x-goog-api-key'), 'gemini-free-key');
    return Promise.resolve(Response.json({
      id: 'free_standard',
      model: 'gemini-3.8-flash',
      status: 'completed',
      steps: [{ type: 'model_output', content: [{ type: 'text', text: '{"summary":"ok","findings":[]}' }] }],
    }));
  }) as typeof fetch);
  assert.equal(freeResponse?.status, 200);
  assert.equal(freeResponse?.headers.get('x-kanarek-review-provider'), 'gemini-standard');
  assert.equal(requestBody.model, 'gemini-3.8-flash');
  assert.equal(requestBody.service_tier, undefined);
  assert.equal(requestBody.store, false);
  assert.deepEqual(requestBody.generation_config, { max_output_tokens: 16_384, thinking_level: 'high' });
  assert.equal(requests, 1);

  const health = await reviewProviderPoolHealth(env);
  assert.equal(health.taskOrders.review.includes('gemini-standard'), true);
  assert.equal(health.providers.find(p => p.provider === 'gemini-standard')?.budgetClass, 'free-quota');
  assert.equal(health.providers.some(p => p.provider === 'gemini-flex'), false);
  const typoHealth = await reviewProviderPoolHealth({ ...env, KANAREK_REVIEW_GEMINI_SERVICE_TIER: 'flxe' });
  assert.equal(typoHealth.taskOrders.review.includes('gemini-standard'), true);
  assert.equal(typoHealth.providers.some(p => p.provider === 'gemini-flex'), false);

  const paidResponse = await handleReviewRouterRequest(request(routerToken, {
    model: 'kanarek-review-paid',
    stream: false,
    messages: [{ role: 'user', content: 'review' }],
  }), env, (() => { throw new Error('Gemini free key must not be called in paid phase'); }) as typeof fetch);
  assert.equal(paidResponse?.status, 503);
  assert.equal(requests, 1);
});

test('Gemini Standard free tool turns preserve signed replay steps', async () => {
  const steps = [
    { type: 'thought', signature: 'signed-standard-context' },
    { type: 'function_call', id: 'call_1', name: 'read_file', arguments: { path: 'README.md' } },
  ];
  const env = { ...auth, GEMINI_API_KEY: 'gemini-free-key' };
  const first = await handleReviewRouterRequest(request(routerToken, {
    model: 'kanarek-code-review-free',
    stream: false,
    messages: [{ role: 'user', content: 'Inspect README.md' }],
  }), env, (() => Promise.resolve(Response.json({
    id: 'free_call', model: 'gemini-3.8-flash', status: 'requires_action', steps,
  }))) as typeof fetch);
  const firstPayload = (await first?.json()) as {
    choices?: Array<{ message?: Record<string, unknown> }>;
  };
  const assistant = firstPayload.choices?.[0]?.message;
  assert.ok(assistant);
  assert.deepEqual((assistant.kanarek_provider_state as {
    gemini_interactions?: { steps?: unknown[] };
  }).gemini_interactions?.steps, steps);

  let secondBody: Record<string, unknown> = {};
  const second = await handleReviewRouterRequest(request(routerToken, {
    model: 'kanarek-code-review-free',
    stream: false,
    messages: [
      { role: 'user', content: 'Inspect README.md' },
      assistant,
      { role: 'tool', tool_call_id: 'call_1', name: 'read_file', content: '{"text":"hello"}' },
    ],
  }), env, ((_input: RequestInfo | URL, init?: RequestInit) => {
    secondBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
    return Promise.resolve(Response.json({
      id: 'free_continue', model: 'gemini-3.8-flash', status: 'completed',
      steps: [{ type: 'model_output', content: [{ type: 'text', text: 'done' }] }],
    }));
  }) as typeof fetch);
  assert.equal(second?.status, 200);
  assert.equal(second?.headers.get('x-kanarek-review-provider'), 'gemini-standard');
  const replayed = secondBody.input as Array<Record<string, unknown>>;
  assert.deepEqual(replayed.slice(1, 3), steps);
});

test('Gemini Flex uses the native v1 Interactions contract with high thinking', async () => {
  let call: {
    url?: string;
    body?: Record<string, unknown>;
    authorization?: string | null;
    apiKey?: string | null;
  } = {};
  const response = await handleReviewRouterRequest(request(routerToken, {
    model: 'kanarek-review-paid',
    stream: false,
    max_tokens: 512,
    temperature: 0.3,
    top_p: 0.8,
    top_k: 20,
    thinking_budget: 8192,
    candidate_count: 2,
    messages: [
      { role: 'system', content: 'Return a concise review.' },
      { role: 'user', content: 'review' },
    ],
  }), {
    ...auth, GEMINI_API_KEY: 'gemini-key',
    KANAREK_REVIEW_GEMINI_SERVICE_TIER: 'flex',
  }, ((input: RequestInfo | URL, init?: RequestInit) => {
    const headers = new Headers(init?.headers);
    call = {
      url: String(input),
      body: JSON.parse(String(init?.body)) as Record<string, unknown>,
      authorization: headers.get('authorization'),
      apiKey: headers.get('x-goog-api-key'),
    };
    return Promise.resolve(Response.json({
      id: 'int_native',
      model: 'gemini-3.8-flash',
      status: 'completed',
      steps: [{
        type: 'model_output',
        content: [{ type: 'text', text: '{"findings":[]}' }],
      }],
      usage: {
        total_input_tokens: 20,
        total_output_tokens: 5,
        total_thought_tokens: 8,
        total_tokens: 33,
      },
    }, {
      headers: {
        'content-length': '999',
        'content-encoding': 'gzip',
        'x-goog-request-id': 'google-request-1',
      },
    }));
  }) as typeof fetch);

  assert.equal(response?.status, 200);
  assert.equal(response?.headers.get('x-kanarek-review-provider'), 'gemini-flex');
  assert.equal(response?.headers.get('content-length'), null);
  assert.equal(response?.headers.get('content-encoding'), null);
  assert.equal(response?.headers.get('x-goog-request-id'), 'google-request-1');
  assert.equal(call.url, 'https://generativelanguage.googleapis.com/v1/interactions');
  assert.equal(call.authorization, null);
  assert.equal(call.apiKey, 'gemini-key');

  const body = call.body ?? {};
  assert.equal(body.model, 'gemini-3.8-flash');
  assert.equal(body.service_tier, 'flex');
  assert.equal(body.system_instruction, 'Return a concise review.');
  assert.equal(body.stream, false);
  assert.equal(body.store, false);
  assert.deepEqual(body.input, [
    { type: 'user_input', content: [{ type: 'text', text: 'review' }] },
  ]);
  assert.deepEqual(body.generation_config, {
    max_output_tokens: 16_384,
    thinking_level: 'high',
  });
  for (const deprecated of [
    'temperature', 'top_p', 'top_k', 'thinking_budget', 'candidate_count', 'reasoning_effort',
  ]) {
    assert.equal(deprecated in body, false);
  }

  const payload = (await response?.json()) as {
    model?: string;
    choices?: Array<{ message?: { content?: string } }>;
    usage?: {
      prompt_tokens?: number;
      completion_tokens?: number;
      total_tokens?: number;
      completion_tokens_details?: { reasoning_tokens?: number };
    };
  };
  assert.equal(payload.model, 'gemini-3.8-flash');
  assert.equal(payload.choices?.[0]?.message?.content, '{"findings":[]}');
  assert.deepEqual(payload.usage, {
    prompt_tokens: 20,
    completion_tokens: 5,
    total_tokens: 33,
    completion_tokens_details: { reasoning_tokens: 8 },
  });
});

test('Gemini Interactions bridges OpenAI tool history and function calls for paid work', async () => {
  let body: Record<string, unknown> = {};
  const response = await handleReviewRouterRequest(request(routerToken, {
    model: 'kanarek-work-paid',
    stream: false,
    messages: [
      { role: 'system', content: 'Work on the repository.' },
      { role: 'user', content: 'Read README.' },
      {
        role: 'assistant',
        content: null,
        tool_calls: [{
          id: 'call_1',
          type: 'function',
          function: { name: 'read_file', arguments: '{"path":"README.md"}' },
        }],
      },
      {
        role: 'tool',
        tool_call_id: 'call_1',
        name: 'read_file',
        content: '{"content":"hello"}',
      },
    ],
    tools: [{
      type: 'function',
      function: {
        name: 'read_file',
        description: 'Read a file',
        parameters: {
          type: 'object',
          properties: { path: { type: 'string' } },
          required: ['path'],
        },
      },
    }],
    tool_choice: 'auto',
  }), {
    ...auth,
    GEMINI_API_KEY: 'gemini-key',
    KANAREK_REVIEW_GEMINI_SERVICE_TIER: 'flex',
  }, ((_input: RequestInfo | URL, init?: RequestInit) => {
    body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    return Promise.resolve(Response.json({
      id: 'int_work',
      model: 'gemini-3.8-flash',
      status: 'requires_action',
      steps: [{
        type: 'function_call',
        id: 'call_2',
        name: 'read_file',
        arguments: { path: 'package.json' },
      }],
    }));
  }) as typeof fetch);

  assert.equal(response?.status, 200);
  assert.equal(response?.headers.get('x-kanarek-review-provider'), 'gemini-flex');
  assert.deepEqual(body.tools, [{
    type: 'function',
    name: 'read_file',
    description: 'Read a file',
    parameters: {
      type: 'object',
      properties: { path: { type: 'string' } },
      required: ['path'],
    },
  }]);
  assert.deepEqual(body.generation_config, {
    max_output_tokens: 16_384,
    thinking_level: 'high',
    tool_choice: 'auto',
  });
  assert.deepEqual(body.input, [
    { type: 'user_input', content: [{ type: 'text', text: 'Read README.' }] },
    { type: 'function_call', id: 'call_1', name: 'read_file', arguments: { path: 'README.md' } },
    {
      type: 'function_result',
      call_id: 'call_1',
      name: 'read_file',
      result: [{ type: 'text', text: '{"content":"hello"}' }],
    },
  ]);

  const payload = (await response?.json()) as {
    choices?: Array<{
      finish_reason?: string;
      message?: {
        content?: string | null;
        tool_calls?: Array<{
          id?: string;
          type?: string;
          function?: { name?: string; arguments?: string };
        }>;
      };
    }>;
  };
  const choice = payload.choices?.[0];
  assert.equal(choice?.finish_reason, 'tool_calls');
  assert.equal(choice?.message?.content, null);
  assert.deepEqual(choice?.message?.tool_calls, [{
    id: 'call_2',
    type: 'function',
    function: { name: 'read_file', arguments: '{"path":"package.json"}' },
  }]);
});

test('Gemini stateless tool turns preserve thought signatures exactly', async () => {
  const thought = {
    type: 'thought',
    signature: 'signed-reasoning-context',
    summary: [{ type: 'text', text: 'Need to inspect another file.' }],
  };
  const functionCall = {
    type: 'function_call',
    id: 'call_1',
    name: 'read_file',
    arguments: { path: 'README.md' },
  };
  let firstBody: Record<string, unknown> = {};
  const first = await handleReviewRouterRequest(request(routerToken, {
    model: 'kanarek-work-paid',
    stream: false,
    messages: [
      { role: 'developer', content: 'Work carefully.' },
      { role: 'user', content: 'Inspect the repository.' },
    ],
    tools: [{
      type: 'function',
      function: {
        name: 'read_file',
        parameters: { type: 'object', properties: { path: { type: 'string' } } },
      },
    }],
    tool_choice: {
      type: 'function',
      function: { name: 'read_file' },
    },
  }), {
    ...auth,
    GEMINI_API_KEY: 'gemini-key',
    KANAREK_REVIEW_GEMINI_SERVICE_TIER: 'flex',
  }, ((_input: RequestInfo | URL, init?: RequestInit) => {
    firstBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
    return Promise.resolve(Response.json({
      id: 'int_tool_1',
      model: 'gemini-3.8-flash',
      status: 'requires_action',
      steps: [thought, functionCall],
    }));
  }) as typeof fetch);

  assert.equal(first?.status, 200);
  assert.equal(firstBody.system_instruction, 'Work carefully.');
  assert.deepEqual(
    (firstBody.generation_config as Record<string, unknown>).tool_choice,
    { allowed_tools: { mode: 'any', tools: ['read_file'] } },
  );

  const firstPayload = (await first?.json()) as {
    choices?: Array<{ message?: Record<string, unknown> }>;
  };
  const assistant = firstPayload.choices?.[0]?.message;
  assert.ok(assistant);
  assert.deepEqual(
    (assistant.kanarek_provider_state as {
      gemini_interactions?: { steps?: unknown[] };
    }).gemini_interactions?.steps,
    [thought, functionCall],
  );

  let secondBody: Record<string, unknown> = {};
  const second = await handleReviewRouterRequest(request(routerToken, {
    model: 'kanarek-work-paid',
    stream: false,
    messages: [
      { role: 'developer', content: 'Work carefully.' },
      { role: 'user', content: 'Inspect the repository.' },
      assistant,
      {
        role: 'tool',
        tool_call_id: 'call_1',
        name: 'read_file',
        content: '{"content":"hello"}',
      },
    ],
    tools: [{
      type: 'function',
      function: {
        name: 'read_file',
        parameters: { type: 'object', properties: { path: { type: 'string' } } },
      },
    }],
    tool_choice: 'auto',
  }), {
    ...auth,
    GEMINI_API_KEY: 'gemini-key',
    KANAREK_REVIEW_GEMINI_SERVICE_TIER: 'flex',
  }, ((_input: RequestInfo | URL, init?: RequestInit) => {
    secondBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
    return Promise.resolve(Response.json({
      id: 'int_tool_2',
      model: 'gemini-3.8-flash',
      status: 'completed',
      steps: [{
        type: 'model_output',
        content: [{ type: 'text', text: 'done' }],
      }],
    }));
  }) as typeof fetch);

  assert.equal(second?.status, 200);
  assert.deepEqual(secondBody.input, [
    { type: 'user_input', content: [{ type: 'text', text: 'Inspect the repository.' }] },
    thought,
    functionCall,
    {
      type: 'function_result',
      call_id: 'call_1',
      name: 'read_file',
      result: [{ type: 'text', text: '{"content":"hello"}' }],
    },
  ]);
});

test('Gemini provider state is stripped before another paid provider sees the message', async () => {
  let deepSeekMessages: unknown[] = [];
  const response = await handleReviewRouterRequest(request(routerToken, {
    model: 'kanarek-work-paid',
    stream: false,
    messages: [{
      role: 'assistant',
      content: null,
      tool_calls: [{
        id: 'call_1',
        type: 'function',
        function: { name: 'read_file', arguments: '{"path":"README.md"}' },
      }],
      kanarek_provider_state: {
        gemini_interactions: {
          steps: [{ type: 'thought', signature: 'secret-provider-state' }],
        },
      },
    }],
  }), {
    ...auth,
    DEEPSEEK_API_KEY: 'deepseek-key',
  }, ((_input: RequestInfo | URL, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body)) as { messages?: unknown[] };
    deepSeekMessages = body.messages ?? [];
    return Promise.resolve(Response.json({
      model: 'deepseek-v3.2-speciale',
      choices: [{ message: { role: 'assistant', content: 'ok' } }],
    }));
  }) as typeof fetch);

  assert.equal(response?.status, 200);
  assert.equal(response?.headers.get('x-kanarek-review-provider'), 'deepseek');
  const message = deepSeekMessages[0] as Record<string, unknown>;
  assert.equal('kanarek_provider_state' in message, false);
});

test('Gemini Flex 503 keeps transient semantics and falls through to DeepSeek', async () => {
  const calls: string[] = [];
  const response = await handleReviewRouterRequest(request(routerToken, {
    model: 'kanarek-review-paid',
    stream: false,
    messages: [{ role: 'user', content: 'review' }],
  }), {
    ...auth,
    KANAREK_REVIEW_PAID_PROVIDER_ORDER: 'gemini-flex,deepseek',
    GEMINI_API_KEY: 'gemini-key',
    KANAREK_REVIEW_GEMINI_SERVICE_TIER: 'flex',
    DEEPSEEK_API_KEY: 'deepseek-key',
  }, ((input: RequestInfo | URL) => {
    const url = String(input);
    calls.push(url);
    if (new URL(url).hostname === 'generativelanguage.googleapis.com') {
      return Promise.resolve(new Response('flex capacity unavailable', { status: 503 }));
    }
    return Promise.resolve(Response.json({
      model: 'deepseek-v3.2-speciale',
      choices: [{ message: { role: 'assistant', content: '{"findings":[]}' } }],
    }));
  }) as typeof fetch);

  assert.equal(response?.status, 200);
  assert.equal(response?.headers.get('x-kanarek-review-provider'), 'deepseek');
  assert.deepEqual(calls, [
    'https://generativelanguage.googleapis.com/v1/interactions',
    'https://api.deepseek.com/chat/completions',
  ]);
});

// Mistral Large 4 always reasons: non-streaming messages arrive as content
// chunks (thinking + text), not a plain string.
function mistralChunkedCompletion(thinking: string, text: string): Response {
  return Response.json({
    model: 'mistral-large-4',
    choices: [{
      message: {
        role: 'assistant',
        content: [
          { type: 'thinking', thinking: [{ type: 'text', text: thinking }] },
          { type: 'text', text },
        ],
      },
    }],
  });
}

test('paid review contract falls through from DeepSeek 402 to Mistral as the final paid reserve', async () => {
  const calls: Array<{ url: string; authorization: string | null }> = [];
  const seen: Array<Record<string, unknown>> = [];
  const response = await handleReviewRouterRequest(request(routerToken, {
    model: 'kanarek-review-paid',
    stream: false,
    messages: [{ role: 'user', content: 'review' }],
  }), {
    ...auth,
    KANAREK_REVIEW_PAID_PROVIDER_ORDER: 'deepseek,mistral',
    DEEPSEEK_API_KEY: 'deepseek-key',
    MISTRAL_API_KEY: 'mistral-key',
  }, ((input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, authorization: new Headers(init?.headers).get('authorization') });
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    seen.push(body);
    if (new URL(url).hostname === 'api.deepseek.com') {
      return Promise.resolve(new Response('insufficient balance', { status: 402 }));
    }
    return Promise.resolve(mistralChunkedCompletion('weigh the diff', '{"findings":[]}'));
  }) as typeof fetch);

  assert.equal(response?.status, 200);
  assert.equal(response?.headers.get('x-kanarek-review-provider'), 'mistral');
  assert.deepEqual(calls, [{
    url: 'https://api.deepseek.com/chat/completions',
    authorization: 'Bearer deepseek-key',
  }, {
    url: 'https://api.mistral.ai/v1/chat/completions',
    authorization: 'Bearer mistral-key',
  }]);
  const mistralBody = seen[1];
  assert.equal(mistralBody?.model, 'mistral-large-4');
  assert.equal(mistralBody?.reasoning_effort, 'high');
  assert.equal(mistralBody?.max_tokens, 65_536);
  assert.deepEqual(mistralBody?.response_format, { type: 'json_object' });
  const forwarded = JSON.parse(await (response as Response).text()) as {
    choices: Array<{ message: { content: unknown } }>;
  };
  assert.equal(forwarded.choices[0]?.message.content, '{"findings":[]}');
});

test('paid work contract keeps Mistral tools without JSON mode', async () => {
  const bodies: Array<Record<string, unknown>> = [];
  const response = await handleReviewRouterRequest(request(routerToken, {
    model: 'kanarek-work-paid',
    stream: false,
    messages: [{ role: 'user', content: 'edit repository' }],
    tools: [{ type: 'function', function: { name: 'read_file', parameters: { type: 'object' } } }],
  }), {
    ...auth,
    KANAREK_REVIEW_PAID_PROVIDER_ORDER: 'mistral',
    MISTRAL_API_KEY: 'mistral-key',
  }, ((_input: RequestInfo | URL, init?: RequestInit) => {
    bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
    // Work answers also arrive as reasoning chunks, with the final text last.
    return Promise.resolve(mistralChunkedCompletion('plan the edit', 'done'));
  }) as typeof fetch);

  assert.equal(response?.status, 200);
  assert.equal(response?.headers.get('x-kanarek-review-provider'), 'mistral');
  assert.equal(bodies.length, 1);
  assert.equal(bodies[0]?.model, 'mistral-large-4');
  assert.equal(bodies[0]?.reasoning_effort, 'high');
  assert.equal('response_format' in (bodies[0] ?? {}), false);
  assert.ok(Array.isArray(bodies[0]?.tools));
  const forwarded = JSON.parse(await (response as Response).text()) as {
    choices: Array<{ message: { content: unknown } }>;
  };
  assert.equal(forwarded.choices[0]?.message.content, 'done');
});

test('paid work contract flattens a chunked Mistral answer after tool calls', async () => {
  const bodies: Array<Record<string, unknown>> = [];
  const handleFetch = ((_input: RequestInfo | URL, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    bodies.push(body);
    const hasToolResult = (body.messages as Array<Record<string, unknown>>)
      .some(m => m.role === 'tool');
    if (!hasToolResult) {
      return Promise.resolve(Response.json({
        model: 'mistral-large-4',
        choices: [{
          message: {
            role: 'assistant',
            content: null,
            tool_calls: [{
              id: 'call-1',
              type: 'function',
              function: { name: 'read_file', arguments: '{"path":"README.md"}' },
            }],
          },
        }],
      }));
    }
    return Promise.resolve(mistralChunkedCompletion('wrap up', 'done'));
  }) as typeof fetch;
  const env = {
    ...auth,
    KANAREK_REVIEW_PAID_PROVIDER_ORDER: 'mistral',
    MISTRAL_API_KEY: 'mistral-key',
  };
  const tools = [{ type: 'function', function: { name: 'read_file', parameters: { type: 'object' } } }];
  const first = await handleReviewRouterRequest(request(routerToken, {
    model: 'kanarek-work-paid',
    stream: false,
    messages: [{ role: 'user', content: 'edit repository' }],
    tools,
  }), env, handleFetch);
  assert.equal(first?.status, 200);
  assert.equal(first?.headers.get('x-kanarek-review-provider'), 'mistral');
  const firstBody = JSON.parse(await (first as Response).text()) as {
    choices: Array<{ message: { tool_calls?: unknown } }>;
  };
  assert.ok(Array.isArray(firstBody.choices[0]?.message.tool_calls));
  const second = await handleReviewRouterRequest(request(routerToken, {
    model: 'kanarek-work-paid',
    stream: false,
    messages: [
      { role: 'user', content: 'edit repository' },
      { role: 'assistant', content: '', tool_calls: firstBody.choices[0]?.message.tool_calls },
      { role: 'tool', content: 'file body', tool_call_id: 'call-1' },
    ],
    tools,
  }), env, handleFetch);
  assert.equal(second?.status, 200);
  assert.equal(second?.headers.get('x-kanarek-review-provider'), 'mistral');
  const secondBody = JSON.parse(await (second as Response).text()) as {
    choices: Array<{ message: { content: unknown } }>;
  };
  assert.equal(secondBody.choices[0]?.message.content, 'done');
  assert.equal(bodies.length, 2);
  assert.equal('response_format' in (bodies[1] ?? {}), false);
});

test('Mistral reasoning chunks survive a tool-turn replay and never reach other providers', async () => {
  const chunks = [
    { type: 'thinking', thinking: [{ type: 'text', text: 'read the file first' }] },
    { type: 'text', text: 'reading' },
  ];
  const toolCalls = [{
    id: 'call-1',
    type: 'function',
    function: { name: 'read_file', arguments: '{"path":"README.md"}' },
  }];
  const bodies: Array<{ messages: Array<Record<string, unknown>> }> = [];
  let mistralRejects = false;
  const handleFetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    bodies.push(JSON.parse(String(init?.body)));
    const { hostname } = new URL(String(input));
    if (hostname === 'api.deepseek.com') {
      return Promise.resolve(Response.json({ choices: [{ message: { role: 'assistant', content: 'done' } }] }));
    }
    if (hostname === 'generativelanguage.googleapis.com') {
      return Promise.resolve(Response.json({
        status: 'completed',
        steps: [{ type: 'model_output', content: [{ type: 'text', text: 'done' }] }],
      }));
    }
    if (mistralRejects) return Promise.resolve(new Response('payment required', { status: 402 }));
    if (bodies.length > 1) return Promise.resolve(mistralChunkedCompletion('wrap up', 'done'));
    return Promise.resolve(Response.json({
      model: 'mistral-large-4',
      choices: [{ message: { role: 'assistant', content: chunks, tool_calls: toolCalls } }],
    }));
  }) as typeof fetch;
  const env = {
    ...auth,
    KANAREK_REVIEW_PAID_PROVIDER_ORDER: 'mistral',
    MISTRAL_API_KEY: 'mistral-key',
    DEEPSEEK_API_KEY: 'deepseek-key',
  };
  const tools = [{ type: 'function', function: { name: 'read_file', parameters: { type: 'object' } } }];
  const ask = (messages: unknown[], overrides: Record<string, string> = {}) =>
    handleReviewRouterRequest(request(routerToken, {
      model: 'kanarek-work-paid', stream: false, messages, tools,
    }), { ...env, ...overrides }, handleFetch);
  const user = { role: 'user', content: 'edit repository' };

  const first = await ask([user]);
  const reply = JSON.parse(await (first as Response).text()) as {
    choices: Array<{ message: Record<string, unknown> }>;
  };
  // The dispatcher pushes this object back unchanged.
  const assistant = reply.choices[0]!.message;
  assert.equal(assistant.content, 'reading');
  const history = [user, assistant, { role: 'tool', content: 'file body', tool_call_id: 'call-1' }];

  const second = await ask(history);
  assert.equal(second?.status, 200);
  assert.deepEqual(bodies[1]?.messages[1], { role: 'assistant', content: chunks, tool_calls: toolCalls });

  // Same request: Mistral rejects before generating, the next provider must get a clean history.
  mistralRejects = true;
  const third = await ask(history, { KANAREK_REVIEW_PAID_PROVIDER_ORDER: 'mistral,deepseek' });
  assert.equal(third?.headers.get('x-kanarek-review-provider'), 'deepseek');
  assert.deepEqual(bodies[2]?.messages[1], { role: 'assistant', content: chunks, tool_calls: toolCalls });
  assert.deepEqual(bodies[3]?.messages[1], { role: 'assistant', content: 'reading', tool_calls: toolCalls });

  // Gemini rebuilds the history from content and tool calls, so nothing Mistral-owned may reach it.
  const fourth = await ask(history, {
    KANAREK_REVIEW_PAID_PROVIDER_ORDER: 'gemini-flex',
    KANAREK_REVIEW_GEMINI_SERVICE_TIER: 'flex',
    GEMINI_API_KEY: 'gemini-key',
  });
  assert.equal(fourth?.headers.get('x-kanarek-review-provider'), 'gemini-flex');
  const geminiBody = JSON.stringify(bodies[4]);
  const geminiSteps = (bodies[4] as unknown as { input: Array<Record<string, unknown>> }).input;
  assert.deepEqual(geminiSteps.find(step => step.type === 'function_call'), {
    type: 'function_call', id: 'call-1', name: 'read_file', arguments: { path: 'README.md' },
  });
  assert.ok(geminiBody.includes('reading'));
  for (const leaked of ['kanarek_provider_state', 'mistral_chat', 'read the file first']) {
    assert.equal(geminiBody.includes(leaked), false, leaked);
  }
});

test('Mistral appears in paid pool health as a paid reserve only when configured', async () => {
  const health = await reviewProviderPoolHealth({ ...auth, MISTRAL_API_KEY: 'mistral-key' });
  const mistral = health.providers.find(p => p.provider === 'mistral');
  assert.equal(mistral?.budgetClass, 'paid-reserve');
  assert.equal(mistral?.configured, true);
  const withoutKey = await reviewProviderPoolHealth({ ...auth });
  assert.equal(withoutKey.providers.find(p => p.provider === 'mistral')?.configured, false);
});

test('Gemini spend-cap 403 is classified without exposing the provider body', async () => {
  const response = await handleReviewRouterRequest(request(routerToken, {
    model: 'kanarek-review-paid',
    stream: false,
    messages: [{ role: 'user', content: 'review' }],
  }), {
    ...auth,
    GEMINI_API_KEY: 'gemini-key',
    KANAREK_REVIEW_GEMINI_SERVICE_TIER: 'flex',
  }, (() => Promise.resolve(Response.json({
    error: {
      code: 403,
      message: 'Gemini API requests are blocked because the project spend cap has been reached.',
      status: 'PERMISSION_DENIED',
    },
  }, { status: 403 }))) as typeof fetch);

  assert.equal(response?.status, 429);
  const payload = (await response?.json()) as { error?: { message?: string } };
  assert.match(payload.error?.message ?? '', /gemini-flex:http_403_billing_cap/);
  assert.doesNotMatch(payload.error?.message ?? '', /spend cap has been reached/i);
});


test('paid review contract uses the review task profile while work stays separate', () => {
  assert.equal(reviewRouterTaskProfile('kanarek-review-paid'), 'review');
  assert.equal(reviewRouterTaskProfile('kanarek-work-paid'), 'general');
});

test('task timeout policy is patient only where latency is acceptable', () => {
  assert.equal(taskProviderTimeoutMs(10_000, 'general'), 10_000);
  assert.equal(taskProviderTimeoutMs(10_000, 'quip'), 10_000);
  assert.equal(taskProviderTimeoutMs(10_000, 'review'), 360_000);
  assert.equal(taskProviderTimeoutMs(10_000, 'review', 'aihubmix'), 360_000);
  assert.equal(taskProviderTimeoutMs(10_000, 'review', 'orcarouter'), 360_000);
  assert.equal(taskProviderTimeoutMs(120_000, 'quip'), 90_000);
  assert.equal(taskProviderTimeoutMs(300_000, 'review', 'deepseek'), 300_000);
  assert.equal(taskProviderTimeoutMs(30_000, 'judge'), 180_000);
  assert.equal(taskProviderTimeoutMs(10_000, 'shitpost'), 1_500_000);
  assert.equal(taskProviderTimeoutMs(10_000, 'shitpost', 'aihubmix'), 1_500_000);
  assert.equal(taskProviderTimeoutMs(180_000, 'shitpost', 'openrouter'), 1_500_000);
  assert.equal(taskProviderTimeoutMs(180_000, 'shitpost'), 1_500_000);
});

test('free router contract never spends DeepSeek or Gemini paid reserves', async () => {
  let calls = 0;
  const response = await handleReviewRouterRequest(request(routerToken, {
    model: 'kanarek-review-free',
    stream: false,
    messages: [{ role: 'user', content: 'quip' }],
  }), {
    ...auth, DEEPSEEK_API_KEY: 'deepseek-key', GEMINI_API_KEY: 'gemini-key',
    KANAREK_REVIEW_GEMINI_SERVICE_TIER: 'flex',
  }, (() => {
    calls += 1;
    return Promise.resolve(Response.json({ choices: [{ message: { role: 'assistant', content: 'ok' } }] }));
  }) as typeof fetch);

  assert.equal(response?.status, 503);
  assert.equal(calls, 0);
});

test('review router normalizes Copilot tool follow-ups for free providers', async () => {
  const toolCalls = [{
    id: 'call_1',
    type: 'function',
    function: { name: 'view', arguments: '{"path":"/tmp/pr.diff"}' },
    extra_content: { google: { thought_signature: 'signed-context' } },
  }];
  let messages: unknown[] = [];
  const response = await handleReviewRouterRequest(request(routerToken, {
    model: 'ignored',
    stream: true,
    messages: [
      { role: 'user', content: 'review' },
      { role: 'assistant', content: null, refusal: null, tool_calls: toolCalls },
      { role: 'tool', tool_call_id: 'call_1', content: 'diff' },
    ],
  }), { ...auth, OPENROUTER_API_KEY: 'openrouter-key' }, ((_input: RequestInfo | URL, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body)) as { messages?: unknown[] };
    messages = body.messages ?? [];
    return Promise.resolve(Response.json({ choices: [{ message: { role: 'assistant', content: 'ok' } }] }));
  }) as typeof fetch);
  assert.equal(response?.status, 200);
  const assistant = messages[1] as Record<string, unknown>;
  assert.equal('refusal' in assistant, false);
  assert.deepEqual(assistant.tool_calls, toolCalls);
  assert.deepEqual(messages[2], { role: 'tool', tool_call_id: 'call_1', content: 'diff' });
});

test('code-review profile gives Groq GPT-OSS its configured reasoning effort', async () => {
  let body: Record<string, unknown> = {};
  const response = await handleReviewRouterRequest(request(routerToken, {
    model: 'kanarek-code-review-free',
    stream: false,
    max_tokens: 2_048,
    messages: [{ role: 'user', content: 'review this change' }],
  }), {
    ...auth,
    GROQ_API_KEY: 'groq-key',
  }, ((_input: RequestInfo | URL, init?: RequestInit) => {
    body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    return Promise.resolve(Response.json({
      model: 'openai/gpt-oss-120b',
      choices: [{ message: { role: 'assistant', content: 'ok' } }],
    }));
  }) as typeof fetch);

  assert.equal(response?.status, 200);
  assert.equal(response?.headers.get('x-kanarek-review-provider'), 'groq');
  assert.equal(body.model, 'openai/gpt-oss-120b');
  assert.equal(body.reasoning_effort, 'medium');
  assert.equal(body.max_tokens, 2_048);
});

test('code-review profile allows Groq reasoning effort tuning without code changes', async () => {
  let effort: unknown;
  const response = await handleReviewRouterRequest(request(routerToken, {
    model: 'kanarek-code-review-free',
    stream: false,
    messages: [{ role: 'user', content: 'compact task' }],
  }), {
    ...auth,
    GROQ_API_KEY: 'groq-key',
    KANAREK_REVIEW_GROQ_REASONING_EFFORT: 'low',
  }, ((_input: RequestInfo | URL, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    effort = body.reasoning_effort;
    return Promise.resolve(Response.json({
      model: 'openai/gpt-oss-120b',
      choices: [{ message: { role: 'assistant', content: 'ok' } }],
    }));
  }) as typeof fetch);

  assert.equal(response?.status, 200);
  assert.equal(effort, 'low');
});

test('Groq GPT-OSS 20B shares the context admission profile', async () => {
  const bodies: Array<Record<string, unknown>> = [];
  const response = await handleReviewRouterRequest(request(routerToken, {
    model: 'kanarek-code-review-free',
    stream: false,
    max_tokens: 36_864,
    messages: [{ role: 'user', content: JSON.stringify({
      diff: '### main.ts\n@@ -0,0 +1 @@\n+const x = 1;',
      repository_context: { files: [{ content: 'x'.repeat(100_000) }] },
    }) }],
  }), {
    ...auth,
    GROQ_API_KEY: 'groq-key',
    KANAREK_REVIEW_GROQ_MODEL: 'openai/gpt-oss-20b',
    KANAREK_REVIEW_PROVIDER_ORDER: 'groq',
  }, ((_input: RequestInfo | URL, init?: RequestInit) => {
    bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
    return Promise.resolve(Response.json({
      model: 'openai/gpt-oss-20b',
      choices: [{ message: { role: 'assistant', content: 'ok' } }],
    }));
  }) as typeof fetch);

  assert.equal(response?.status, 200);
  assert.equal(bodies.length, 1);
  assert.ok((bodies[0]?.max_tokens as number) >= 2_048);
  assert.ok((bodies[0]?.max_tokens as number) <= 4_096);
});

test('Groq context limits are applied only to the matching GPT-OSS model', async () => {
  const bodies: Array<Record<string, unknown>> = [];
  const response = await handleReviewRouterRequest(request(routerToken, {
    model: 'kanarek-code-review-free',
    stream: false,
    max_tokens: 36_864,
    messages: [{ role: 'user', content: 'x'.repeat(120_000) }],
  }), {
    ...auth,
    GROQ_API_KEY: 'groq-key',
    KANAREK_REVIEW_GROQ_MODEL: 'llama-3.3-70b-versatile',
    KANAREK_REVIEW_PROVIDER_ORDER: 'groq',
  }, ((_input: RequestInfo | URL, init?: RequestInit) => {
    bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
    return Promise.resolve(Response.json({
      model: 'llama-3.3-70b-versatile',
      choices: [{ message: { role: 'assistant', content: 'ok' } }],
    }));
  }) as typeof fetch);

  assert.equal(response?.status, 200);
  assert.equal(bodies.length, 1);
  assert.equal(bodies[0]?.max_tokens, 36_864);
});

test('legacy free alias leaves Groq reasoning at the provider default', async () => {
  let body: Record<string, unknown> = {};
  const response = await handleReviewRouterRequest(request(routerToken, {
    model: 'kanarek-review-free',
    stream: false,
    messages: [{ role: 'user', content: 'legacy shared call' }],
  }), {
    ...auth,
    GROQ_API_KEY: 'groq-key',
    KANAREK_REVIEW_GROQ_REASONING_EFFORT: 'high',
  }, ((_input: RequestInfo | URL, init?: RequestInit) => {
    body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    return Promise.resolve(Response.json({
      model: body.model,
      choices: [{ message: { role: 'assistant', content: 'ok' } }],
    }));
  }) as typeof fetch);

  assert.equal(response?.status, 200);
  assert.equal('reasoning_effort' in body, false);
});

test('code-review profile bounds invalid Groq reasoning configuration', async () => {
  let effort: unknown;
  const response = await handleReviewRouterRequest(request(routerToken, {
    model: 'kanarek-code-review-free',
    stream: false,
    messages: [{ role: 'user', content: 'review' }],
  }), {
    ...auth,
    GROQ_API_KEY: 'groq-key',
    KANAREK_REVIEW_GROQ_REASONING_EFFORT: 'turbo-mega',
  }, ((_input: RequestInfo | URL, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    effort = body.reasoning_effort;
    return Promise.resolve(Response.json({
      model: body.model,
      choices: [{ message: { role: 'assistant', content: 'ok' } }],
    }));
  }) as typeof fetch);

  assert.equal(response?.status, 200);
  assert.equal(effort, 'medium');
});

test('quip profile lowers Groq reasoning and omits it for unsupported models', async () => {
  const observed: Array<{ effort: unknown; model: unknown }> = [];
  for (const [model, expectedEffort] of [
    ['openai/gpt-oss-120b', 'low'],
    ['llama-3.3-70b-versatile', undefined],
  ] as const) {
    const response = await handleReviewRouterRequest(request(routerToken, {
      model: 'kanarek-quip-free',
      stream: false,
      messages: [{ role: 'user', content: 'one short quip' }],
    }), {
      ...auth,
      GROQ_API_KEY: 'groq-key',
      KANAREK_REVIEW_GROQ_MODEL: model,
    }, ((_input: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      observed.push({ effort: body.reasoning_effort, model: body.model });
      return Promise.resolve(Response.json({
        model,
        choices: [{ message: { role: 'assistant', content: 'ok' } }],
      }));
    }) as typeof fetch);
    assert.equal(response?.status, 200);
    assert.equal(observed.at(-1)?.effort, expectedEffort);
  }
  assert.deepEqual(observed.map(({ model }) => model), [
    'openai/gpt-oss-120b',
    'llama-3.3-70b-versatile',
  ]);
});

test('shitpost profile gives supported Groq models high reasoning with enough headroom', async () => {
  let effort: unknown;
  let maxTokens: unknown;
  const response = await handleReviewRouterRequest(request(routerToken, {
    model: 'kanarek-shitpost-free',
    stream: false,
    max_tokens: 256,
    messages: [{ role: 'user', content: 'take your time and make one good joke' }],
  }), {
    ...auth,
    GROQ_API_KEY: 'groq-key',
  }, ((_input: RequestInfo | URL, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    effort = body.reasoning_effort;
    maxTokens = body.max_tokens;
    return Promise.resolve(Response.json({
      model: body.model,
      choices: [{ message: { role: 'assistant', content: 'ok' } }],
    }));
  }) as typeof fetch);

  assert.equal(response?.status, 200);
  assert.equal(effort, 'high');
  assert.equal(maxTokens, 16_384);
});

test('provider cooldown scope reflects each gateway semantics', () => {
  const env = { ...auth };
  assert.equal(providerCooldownDurationMs('aihubmix', 'timeout', env), null);
  assert.equal(providerCooldownDurationMs('aihubmix', 'http_403', env), null);
  assert.equal(providerCooldownDurationMs('aihubmix', 'http_429_model_busy', env), null);
  assert.equal(providerCooldownDurationMs('aihubmix', 'http_429', env), 60_000);
  assert.equal(providerCooldownDurationMs('aihubmix', 'http_429_daily_quota', env), 1_800_000);
  assert.equal(providerCooldownDurationMs('orcarouter', 'http_403', env), null);
  assert.equal(providerCooldownDurationMs('orcarouter', 'http_429', env), 60_000);
  assert.equal(providerCooldownDurationMs('openrouter', 'http_404', env), null);
  assert.equal(providerCooldownDurationMs('openrouter', 'http_429', env), 60_000);
  assert.equal(providerCooldownDurationMs('ollama', 'http_429', env), 60_000);
  assert.equal(providerCooldownDurationMs('vercel', 'timeout', env), null);
  assert.equal(providerCooldownDurationMs('vercel', 'http_402', env), 1_800_000);
  assert.equal(providerCooldownDurationMs('groq', 'http_429', env), 60_000);
  assert.equal(providerCooldownDurationMs('gemini-standard', 'http_503', env), 30_000);
  assert.equal(providerCooldownDurationMs('huggingface-publicai', 'http_402', env), 1_800_000);
});

test('AIHubMix differentiates upstream capacity, account quota and retirement', () => {
  assert.equal(classifyAIHubMixError(429, '{"error":{"message":"Rate limited by provider"}}'), 'http_429_model_busy');
  assert.equal(classifyAIHubMixError(429, '{"error":{"message":"Reached the limit of the free model quota"}}'), 'http_429');
  assert.equal(classifyAIHubMixError(429, '{"error":{"message":"Daily quota exhausted"}}'), 'http_429_daily_quota');
  assert.equal(classifyAIHubMixError(403, '{"error":{"message":"Insufficient balance. Please recharge your account"}}'), 'http_403_billing_cap');
  assert.equal(classifyAIHubMixError(403, '{"error":{"message":"model not enabled for key"}}'), 'http_403');
  assert.equal(classifyAIHubMixError(404, '{"error":{"code":"model_retired"}}'), 'http_404_model_retired');
});

test('Retry-After uses seconds or HTTP date, bounded by cooldown limits', () => {
  assert.equal(retryAfterCooldownMs('45', 0), 45_000);
  assert.equal(retryAfterCooldownMs('0', 0), 1_000);
  assert.equal(retryAfterCooldownMs('7200', 0), 1_800_000);
  assert.equal(retryAfterCooldownMs('Thu, 01 Jan 1970 00:00:20 GMT', 0), 20_000);
  assert.equal(retryAfterCooldownMs('nonsense', 0), null);
  assert.equal(retryAfterCooldownMs(null, 0), null);
});

test('AIHubMix shared quota honors Retry-After for provider cooldown', async () => {
  const namespace = cooldownNamespace();
  const response = await handleReviewRouterRequest(request(routerToken, {
    model: 'kanarek-code-review-free', messages: [{ role: 'user', content: 'review' }],
  }), { ...auth, AIHUBMIX_API_KEY: 'test-key', KANAREK_REVIEW_COOLDOWNS: namespace,
    KANAREK_REVIEW_AIHUBMIX_MODELS: 'limited-model,other-model' },
  (() => Promise.resolve(Response.json(
    { error: { message: 'free model quota exhausted' } },
    { status: 429, headers: { 'retry-after': '2' } },
  ))) as typeof fetch);
  assert.equal(response?.status, 429);
  const cooldown = await namespace.get(namespace.idFromName('aihubmix'))
    .fetch('https://review-cooldown.internal/active');
  const state = (await cooldown.json()) as { active: boolean; until: number };
  assert.equal(state.active, true);
  assert.ok(state.until - Date.now() > 500);
  assert.ok(state.until - Date.now() <= 2_000);
});

test('AIHubMix retired Qwen free IDs are excluded even from stale configs', async () => {
  const models: string[] = [];
  const response = await handleReviewRouterRequest(request(routerToken, {
    model: 'kanarek-code-review-free',
    messages: [{ role: 'user', content: 'review' }],
  }), { ...auth, AIHUBMIX_API_KEY: 'test-key',
    KANAREK_REVIEW_AIHUBMIX_MODELS: 'qwen3.8-max-free,crouton-alpha-free,qwen3.8-flash-free' },
  ((_input: RequestInfo | URL, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body)) as { model: string };
    models.push(body.model);
    return Promise.resolve(Response.json({ choices: [{ message: { role: 'assistant', content: 'ok' } }] }));
  }) as typeof fetch);
  assert.equal(response?.status, 200);
  assert.deepEqual(models, ['crouton-alpha-free']);
});

test('AIHubMix busy-model 429 uses another ID without cooling whole gateway', async () => {
  const namespace = cooldownNamespace();
  const models: string[] = [];
  const env = { ...auth, AIHUBMIX_API_KEY: 'test-key',
    KANAREK_REVIEW_AIHUBMIX_MODELS: 'busy-model,ready-model',
    KANAREK_REVIEW_COOLDOWNS: namespace };
  const response = await handleReviewRouterRequest(request(routerToken, {
    model: 'kanarek-code-review-free',
    messages: [{ role: 'user', content: 'review' }],
  }), env, ((_input: RequestInfo | URL, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body)) as { model: string };
    models.push(body.model);
    return Promise.resolve(body.model === 'busy-model'
      ? Response.json({ error: { message: 'rate limited by provider' } }, { status: 429 })
      : Response.json({ choices: [{ message: { role: 'assistant', content: 'ok' } }] }));
  }) as typeof fetch);
  assert.equal(response?.status, 200);
  assert.deepEqual(models, ['busy-model', 'ready-model']);
  const providerCooldown = await namespace.get(namespace.idFromName('aihubmix'))
    .fetch('https://review-cooldown.internal/active');
  assert.equal(((await providerCooldown.json()) as { active: boolean }).active, false);
});

test('AIHubMix shared quota 429 does not hammer remaining free models', async () => {
  const models: string[] = [];
  const response = await handleReviewRouterRequest(request(routerToken, {
    model: 'kanarek-code-review-free',
    messages: [{ role: 'user', content: 'review' }],
  }), { ...auth, AIHUBMIX_API_KEY: 'test-key',
    KANAREK_REVIEW_AIHUBMIX_MODELS: 'limited-model,other-model' },
  ((_input: RequestInfo | URL, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body)) as { model: string };
    models.push(body.model);
    return Promise.resolve(Response.json({ error: { message: 'free model quota exhausted' } }, { status: 429 }));
  }) as typeof fetch);
  assert.equal(response?.status, 429);
  assert.deepEqual(models, ['limited-model']);
});

test('AIHubMix shares one model pool but orders it by task', async () => {
  const models: string[] = [];
  const response = await handleReviewRouterRequest(request(routerToken, {
    model: 'kanarek-code-review-free',
    stream: false,
    messages: [{ role: 'user', content: 'review this diff' }],
  }), {
    ...auth,
    AIHUBMIX_API_KEY: 'aihubmix-key',
    KANAREK_REVIEW_ROUTING: { ...auth.KANAREK_REVIEW_ROUTING,
      taskModels: { aihubmix: { review: routing.taskModels.aihubmix.review } } },
  }, ((_input: RequestInfo | URL, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body)) as { model?: string };
    models.push(body.model ?? '');
    if (models.length === 1) return Promise.resolve(new Response('busy', { status: 503 }));
    return Promise.resolve(Response.json({
      model: body.model,
      choices: [{ message: { role: 'assistant', content: 'ok' } }],
    }));
  }) as typeof fetch);

  assert.equal(response?.status, 200);
  assert.deepEqual(models, [
    'coding-glm-5.3-free',
    'coding-kimi-k3-free',
  ]);
});

test('reasoning effort snaps to the nearest accepted level', () => {
  assert.equal(nearestReasoningEffort('high', ['low', 'medium', 'xhigh']), 'medium');
  assert.equal(nearestReasoningEffort('low', ['minimal', 'high']), 'minimal');
  assert.equal(nearestReasoningEffort('medium', ['low', 'high']), 'low');
  assert.equal(nearestReasoningEffort('max', ['low', 'high']), 'high');
  assert.equal(nearestReasoningEffort('turbo', ['low']), undefined);
});

test('AIHubMix applies per-model context, output and reasoning profiles', async () => {
  const bodies: Array<Record<string, unknown>> = [];
  const response = await handleReviewRouterRequest(request(routerToken, {
    model: 'kanarek-review-free',
    stream: false,
    max_tokens: 256,
    thinking_budget: 512,
    reasoning_effort: 'medium',
    // ~150k bytes: over lfm's 131k window, within gemma's 262k.
    messages: [{ role: 'user', content: 'x'.repeat(150_000) }],
  }), {
    ...auth,
    AIHUBMIX_API_KEY: 'aihubmix-key',
    KANAREK_REVIEW_AIHUBMIX_MODELS: 'lfm-2.5-2.6b-free,gemma-4-31b-it-free,coding-kimi-k3-free',
  }, ((_input: RequestInfo | URL, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    bodies.push(body);
    return Promise.resolve(new Response('busy', { status: 503 }));
  }) as typeof fetch);

  assert.notEqual(response?.status, 200);
  // lfm never called: payload over its window.
  assert.deepEqual(bodies.map((body) => body.model), ['gemma-4-31b-it-free', 'coding-kimi-k3-free']);
  // Explicit global model order wins; each model retains its own safety profile.
  assert.equal(bodies[0]?.reasoning_effort, 'minimal');
  assert.equal(bodies[0]?.thinking_budget, undefined);
  assert.equal(bodies[0]?.max_tokens, 256);
  // K3 always thinks at max: floor raised, caller effort dropped.
  assert.equal(bodies[1]?.reasoning_effort, undefined);
  assert.equal(bodies[1]?.max_tokens, 16_384);
  assert.equal(bodies[1]?.thinking_budget, 512);
});

test('AIHubMix Nemotron Super VL gets thinking headroom without unsupported effort', async () => {
  let body: Record<string, unknown> = {};
  const response = await handleReviewRouterRequest(request(routerToken, {
    model: 'kanarek-code-review-free',
    max_tokens: 256,
    reasoning_effort: 'high',
    messages: [{ role: 'user', content: 'review this diff' }],
  }), {
    ...auth,
    AIHUBMIX_API_KEY: 'aihubmix-key',
    KANAREK_REVIEW_AIHUBMIX_MODELS: 'nemotron-3.5-super-vl-free',
  }, (async (input, init) => {
    assert.equal(String(input), 'https://aihubmix.com/v1/chat/completions');
    assert.equal(new Headers(init?.headers).get('authorization'), 'Bearer aihubmix-key');
    body = JSON.parse(String(init?.body));
    return Response.json({ choices: [{ message: { role: 'assistant', content: 'review result' } }] });
  }) as typeof fetch);
  assert.equal(response?.status, 200);
  assert.equal(body.model, 'nemotron-3.5-super-vl-free');
  assert.equal(body.max_tokens, 16_384);
  assert.equal(body.reasoning_effort, undefined);
});

test('OrcaRouter GLM gets low effort for quips and its output ceiling', async () => {
  const bodies: Array<Record<string, unknown>> = [];
  await handleReviewRouterRequest(request(routerToken, {
    model: 'kanarek-quip-free',
    stream: false,
    max_tokens: 200_000,
    messages: [{ role: 'user', content: 'quip' }],
  }), {
    ...auth,
    ORCAROUTER_API_KEY: 'orca-key',
    KANAREK_REVIEW_ORCAROUTER_MODELS: 'z-ai/glm-5.3-flash-free',
  }, ((_input: RequestInfo | URL, init?: RequestInit) => {
    bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
    return Promise.resolve(Response.json({ choices: [{ message: { role: 'assistant', content: 'ok' } }] }));
  }) as typeof fetch);

  assert.equal(bodies[0]?.reasoning_effort, 'low');
  assert.equal(bodies[0]?.max_tokens, 128_000);
});

test('provider health exposes budget classes and task queues', async () => {
  const health = await reviewProviderPoolHealth({
    ...auth,
    AIHUBMIX_API_KEY: 'aihubmix-key',
    AI_GATEWAY_API_KEY: 'vercel-key',
  });
  assert.equal(
    health.providers.find((provider) => provider.provider === 'vercel')?.budgetClass,
    'monthly-free-credit',
  );
  assert.equal(health.strictFreeReviewSelector, true);
  assert.equal(health.taskOrders.review[0], 'openrouter');
  assert.equal(health.taskOrders.quip[0], 'vercel');
  assert.equal(health.taskOrders.shitpost[1], 'openrouter');
  // Full-context AIHubMix precedes Groq, whose TPM limit allows only partial reviews.
  assert.ok(health.taskOrders.review.indexOf('aihubmix') < health.taskOrders.review.indexOf('groq'));
});

test('review router tries pinned OrcaRouter free models first', async () => {
  const calls: Array<{ url: string; model: unknown; models: unknown; authorization: string | null }> = [];
  const fetcher = ((input: RequestInfo | URL, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body)) as { model?: unknown; models?: unknown };
    const headers = new Headers(init?.headers);
    calls.push({
      url: String(input), model: body.model, models: body.models,
      authorization: headers.get('authorization'),
    });
    return Promise.resolve(Response.json({ choices: [{ message: { role: 'assistant', content: 'ok' } }] }));
  }) as typeof fetch;

  const response = await handleReviewRouterRequest(request(), {
    ...auth, ORCAROUTER_API_KEY: 'orca-key',
  }, fetcher);

  assert.equal(response?.status, 200);
  assert.equal(response?.headers.get('x-kanarek-review-provider'), 'orcarouter');
  assert.deepEqual(calls.map(({ url, model, models }) => ({ url, model, models })), [
    { url: 'https://api.orcarouter.ai/v1/chat/completions', model: REVIEW_ROUTER_MODEL_DEFAULTS.KANAREK_REVIEW_ORCAROUTER_MODELS[0], models: undefined },
  ]);
  assert.equal(calls.every((call) => call.authorization === 'Bearer orca-key'), true);
});

test('judge-style fake call falls through after OrcaRouter rejects an oversized payload', async () => {
  const calls: Array<{ url: string; model: unknown; maxTokens: unknown }> = [];
  const response = await handleReviewRouterRequest(request(routerToken, {
    model: 'kanarek-review-free',
    stream: false,
    max_tokens: 1_024,
    messages: [
      { role: 'system', content: 'Judge only the supplied findings.' },
      { role: 'user', content: JSON.stringify({ findings: ['x'.repeat(12_000)] }) },
    ],
  }), {
    ...auth,
    ORCAROUTER_API_KEY: 'orca-key',
    HUGGINGFACE_API_KEY: 'hf-key',
  }, ((input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const body = JSON.parse(String(init?.body)) as { model?: unknown; max_tokens?: unknown };
    calls.push({ url, model: body.model, maxTokens: body.max_tokens });
    if (url.includes('orcarouter.ai')) {
      return Promise.resolve(new Response('payload too large', { status: 413 }));
    }
    return Promise.resolve(Response.json({ choices: [{ message: { role: 'assistant', content: 'ok' } }] }));
  }) as typeof fetch);

  assert.equal(response?.status, 200);
  assert.equal(response?.headers.get('x-kanarek-review-provider'), 'huggingface-publicai');
  assert.deepEqual(calls.map(({ url }) => url), [
    'https://api.orcarouter.ai/v1/chat/completions',
    'https://router.huggingface.co/v1/chat/completions',
  ]);
  assert.equal(calls[0]?.model, REVIEW_ROUTER_MODEL_DEFAULTS.KANAREK_REVIEW_ORCAROUTER_MODELS[0]);
  // Thinking model gets the reasoning floor; others keep the caller budget.
  assert.deepEqual(calls.map(({ maxTokens }) => maxTokens), [16_384, 1_024]);
});

test('OrcaRouter context-window rejection falls through without poisoning later compact calls', async () => {
  const env = {
    ...auth,
    ORCAROUTER_API_KEY: 'orca-key',
    KANAREK_REVIEW_ORCAROUTER_MODELS: 'orcarouter/auto',
    HUGGINGFACE_API_KEY: 'hf-key',
    KANAREK_REVIEW_COOLDOWNS: cooldownNamespace(),
  };
  const firstUrls: string[] = [];
  const first = await handleReviewRouterRequest(request(routerToken, {
    model: 'kanarek-review-free',
    stream: false,
    max_tokens: 1_024,
    messages: [{ role: 'user', content: 'x'.repeat(20_000) }],
  }), env, ((input: RequestInfo | URL) => {
    const url = String(input);
    firstUrls.push(url);
    if (url.includes('orcarouter.ai')) {
      return Promise.resolve(Response.json(
        { error: { message: 'context length exceeded: too many tokens' } },
        { status: 400 },
      ));
    }
    return Promise.resolve(Response.json({ choices: [{ message: { role: 'assistant', content: 'ok' } }] }));
  }) as typeof fetch);

  assert.equal(first?.status, 200);
  assert.deepEqual(firstUrls, [
    'https://api.orcarouter.ai/v1/chat/completions',
    'https://router.huggingface.co/v1/chat/completions',
  ]);

  const secondUrls: string[] = [];
  const second = await handleReviewRouterRequest(request(routerToken, {
    model: 'kanarek-review-free',
    stream: false,
    max_tokens: 512,
    messages: [{ role: 'user', content: 'compact judge request' }],
  }), env, ((input: RequestInfo | URL) => {
    secondUrls.push(String(input));
    return Promise.resolve(Response.json({ choices: [{ message: { role: 'assistant', content: 'ok' } }] }));
  }) as typeof fetch);

  assert.equal(second?.status, 200);
  assert.equal(second?.headers.get('x-kanarek-review-provider'), 'orcarouter');
  assert.deepEqual(secondUrls, ['https://api.orcarouter.ai/v1/chat/completions']);
});

test('OrcaRouter judge quota is cooled down and the fake judge falls through', async () => {
  const env = {
    ...auth,
    ORCAROUTER_API_KEY: 'orca-key',
    KANAREK_REVIEW_ORCAROUTER_MODELS: 'orcarouter/auto',
    HUGGINGFACE_API_KEY: 'hf-key',
    KANAREK_REVIEW_COOLDOWNS: cooldownNamespace(),
  };
  const firstUrls: string[] = [];
  const first = await handleReviewRouterRequest(request(routerToken, {
    model: 'kanarek-review-free',
    stream: false,
    max_tokens: 512,
    messages: [{ role: 'user', content: 'judge these findings' }],
  }), env, ((input: RequestInfo | URL) => {
    const url = String(input);
    firstUrls.push(url);
    if (url.includes('orcarouter.ai')) return Promise.resolve(new Response('quota', { status: 429 }));
    return Promise.resolve(Response.json({ choices: [{ message: { role: 'assistant', content: 'ok' } }] }));
  }) as typeof fetch);

  assert.equal(first?.status, 200);
  assert.deepEqual(firstUrls, [
    'https://api.orcarouter.ai/v1/chat/completions',
    'https://router.huggingface.co/v1/chat/completions',
  ]);

  const retryUrls: string[] = [];
  const retry = await handleReviewRouterRequest(request(routerToken, {
    model: 'kanarek-review-free',
    stream: false,
    max_tokens: 512,
    messages: [{ role: 'user', content: 'judge these findings again' }],
  }), env, ((input: RequestInfo | URL) => {
    retryUrls.push(String(input));
    return Promise.resolve(Response.json({ choices: [{ message: { role: 'assistant', content: 'ok' } }] }));
  }) as typeof fetch);

  assert.equal(retry?.status, 200);
  assert.equal(retry?.headers.get('x-kanarek-review-provider'), 'huggingface-publicai');
  assert.deepEqual(retryUrls, ['https://router.huggingface.co/v1/chat/completions']);
});

test('OrcaRouter auto keeps generic free-router calls provider-only', async () => {
  const messages = [
    { role: 'system', content: 'Write one short quip. No code review.' },
    { role: 'user', content: '{"status":"ready"}' },
  ];
  let upstreamBody: Record<string, unknown> = {};
  const upstreamPayload = {
    id: 'fake-quip',
    model: 'deepseek/deepseek-v4-flash-free',
    choices: [{
      finish_reason: 'stop',
      message: { role: 'assistant', content: 'Fake quip from the shared free router.' },
    }],
  };

  const response = await handleReviewRouterRequest(request(routerToken, {
    model: 'kanarek-review-free',
    stream: false,
    max_tokens: 256,
    messages,
  }), {
    ...auth,
    ORCAROUTER_API_KEY: 'orca-key',
  }, ((_input: RequestInfo | URL, init?: RequestInit) => {
    upstreamBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
    return Promise.resolve(Response.json(upstreamPayload));
  }) as typeof fetch);

  assert.equal(response?.status, 200);
  assert.equal(response?.headers.get('x-kanarek-review-provider'), 'orcarouter');
  assert.equal(upstreamBody.model, REVIEW_ROUTER_MODEL_DEFAULTS.KANAREK_REVIEW_ORCAROUTER_MODELS[0]);
  assert.deepEqual(upstreamBody.messages, messages);
  assert.equal(upstreamBody.max_tokens, 16_384);
  assert.equal(upstreamBody.reasoning_effort, 'low');
  assert.deepEqual(await response?.json(), upstreamPayload);
});

test('OrcaRouter auto passes a fake PR-review payload without owning review semantics', async () => {
  const messages = [
    { role: 'system', content: 'Return the caller-defined review JSON contract.' },
    { role: 'user', content: 'Fake diff: + return unsafe(input)' },
  ];
  let upstreamBody: Record<string, unknown> = {};
  const reviewJson = JSON.stringify({
    summary: '发现一个问题。',
    findings: [{
      severity: 'high',
      path: 'src/demo.ts',
      line: 7,
      title: '输入未经校验',
      body: '普通调用路径会接受未校验输入。',
    }],
  });
  const upstreamPayload = {
    id: 'fake-review',
    model: 'deepseek/deepseek-v4-flash-free',
    choices: [{
      finish_reason: 'stop',
      message: { role: 'assistant', content: reviewJson },
    }],
  };

  const response = await handleReviewRouterRequest(request(routerToken, {
    model: 'kanarek-review',
    stream: false,
    max_tokens: 4_096,
    messages,
  }), {
    ...auth,
    ORCAROUTER_API_KEY: 'orca-key',
  }, ((_input: RequestInfo | URL, init?: RequestInit) => {
    upstreamBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
    return Promise.resolve(Response.json(upstreamPayload));
  }) as typeof fetch);

  assert.equal(response?.status, 200);
  assert.equal(response?.headers.get('x-kanarek-review-provider'), 'orcarouter');
  assert.equal(upstreamBody.model, 'deepseek/deepseek-v4.1-flash-free');
  assert.deepEqual(upstreamBody.messages, messages);
  assert.equal(upstreamBody.max_tokens, 16_384);
  assert.equal(upstreamBody.reasoning_effort, 'high');
  assert.deepEqual(await response?.json(), upstreamPayload);
});

test('review router honors the shared configured OpenRouter model chain', async () => {
  let body: { model?: unknown; models?: unknown } = {};
  const response = await handleReviewRouterRequest(request(), {
    ...auth,
    OPENROUTER_API_KEY: 'openrouter-key',
    KANAREK_OPENROUTER_MODELS: 'first/free, second/free,first/free',
    KANAREK_REVIEW_OPENROUTER_MODELS: undefined,
  }, ((_input: RequestInfo | URL, init?: RequestInit) => {
    body = JSON.parse(String(init?.body)) as { model?: unknown; models?: unknown };
    return Promise.resolve(Response.json({ choices: [{ message: { role: 'assistant', content: 'ok' } }] }));
  }) as typeof fetch);

  assert.equal(response?.status, 200);
  assert.equal(body.model, 'first/free');
  assert.deepEqual(body.models, ['second/free']);
});

test('review cooldown store preserves a fresh extension when a stale alarm arrives', async () => {
  const store = new ReviewProviderCooldownStore(cooldownState());
  const extended = await store.fetch(new Request('https://review-cooldown.internal/extend', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ category: 'http_429', durationMs: 600_000 }),
  }));
  assert.equal(extended.status, 200);

  await store.alarm();

  const active = await store.fetch(new Request('https://review-cooldown.internal/active'));
  const payload = (await active.json()) as { active?: boolean; category?: string };
  assert.equal(payload.active, true);
  assert.equal(payload.category, 'http_429');
});

test('review cooldown store never shortens an existing provider cooldown', async () => {
  const namespace = cooldownNamespace();
  const stub = namespace.get(namespace.idFromName('openrouter'));
  const extend = (category: string, durationMs: number) => stub.fetch(
    'https://review-cooldown.internal/extend',
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ category, durationMs }),
    },
  );

  assert.equal((await extend('http_429', 600_000)).status, 200);
  assert.equal((await extend('http_503', 30_000)).status, 200);
  const active = await stub.fetch('https://review-cooldown.internal/active');
  const payload = (await active.json()) as { active?: boolean; category?: string };
  assert.equal(payload.active, true);
  assert.equal(payload.category, 'http_429');
});

test('review router cools down a quota-limited provider across Copilot retries', async () => {
  const env = {
    ...auth, OPENROUTER_API_KEY: 'openrouter-key', ORCAROUTER_API_KEY: 'orca-key',
    KANAREK_REVIEW_COOLDOWNS: cooldownNamespace(),
    KANAREK_REVIEW_ROUTING: { providerOrders: { general: ['openrouter', 'orcarouter'] } },
  };
  const firstUrls: string[] = [];
  const first = await handleReviewRouterRequest(request(), env, ((input: RequestInfo | URL) => {
    firstUrls.push(String(input));
    if (firstUrls.length <= 1) return Promise.resolve(new Response('quota', { status: 429 }));
    return Promise.resolve(Response.json({ choices: [{ message: { role: 'assistant', content: 'ok' } }] }));
  }) as typeof fetch);
  assert.equal(first?.status, 200);
  assert.deepEqual(firstUrls, [
    'https://openrouter.ai/api/v1/chat/completions',
    'https://api.orcarouter.ai/v1/chat/completions',
  ]);

  const retryUrls: string[] = [];
  const retry = await handleReviewRouterRequest(request(), env, ((input: RequestInfo | URL) => {
    retryUrls.push(String(input));
    return Promise.resolve(Response.json({ choices: [{ message: { role: 'assistant', content: 'ok' } }] }));
  }) as typeof fetch);
  assert.equal(retry?.status, 200);
  assert.deepEqual(retryUrls, ['https://api.orcarouter.ai/v1/chat/completions']);
});

test('review router fails fast while the whole free pool is quota-cooled', async () => {
  const env = {
    ...auth, OPENROUTER_API_KEY: 'openrouter-key', ORCAROUTER_API_KEY: 'orca-key',
    KANAREK_REVIEW_ORCAROUTER_MODELS: 'orcarouter/auto',
    AIHUBMIX_API_KEY: 'aihubmix-key', KANAREK_REVIEW_COOLDOWNS: cooldownNamespace(),
  };
  let calls = 0;
  const exhausted = await handleReviewRouterRequest(request(), env, ((input: RequestInfo | URL) => {
    calls += 1;
    if (new URL(String(input)).hostname === 'aihubmix.com') {
      return Promise.resolve(new Response(
        'data: {"choices":[{"delta":{"content":"to prevent abuse of free resources"}}]}\n\n',
        { status: 200, headers: { 'content-type': 'text/event-stream' } },
      ));
    }
    return Promise.resolve(new Response('quota', { status: 429 }));
  }) as typeof fetch);
  assert.equal(exhausted?.status, 429);
  assert.equal(calls, 3);

  const retry = await handleReviewRouterRequest(request(), env, (() => {
    calls += 1;
    return Promise.resolve(Response.json({ choices: [{ message: { role: 'assistant', content: 'ok' } }] }));
  }) as typeof fetch);
  assert.equal(retry?.status, 429);
  assert.equal(calls, 3);
  const payload = (await retry?.json()) as { error?: { message?: string } };
  assert.match(payload.error?.message ?? '', /cooldown_http_429/);
  assert.match(payload.error?.message ?? '', /cooldown_soft_quota/);

  const health = await reviewProviderPoolHealth(env);
  assert.equal(health.configured, 3);
  assert.equal(health.available, 0);
  assert.equal(health.ready, false);
  assert.equal(
    health.providers.filter((provider) => provider.configured).every((provider) => provider.cooldown),
    true,
  );
});

test('free probe timeout defaults to 10s and stays below the normal router ceiling', () => {
  assert.equal(reviewFreeProbeTimeoutMs(undefined), 10_000);
  assert.equal(reviewFreeProbeTimeoutMs('5000'), 5_000);
  assert.equal(reviewFreeProbeTimeoutMs('30000'), 30_000);
  assert.equal(reviewFreeProbeTimeoutMs('999'), 10_000);
  assert.equal(reviewFreeProbeTimeoutMs('30001'), 30_000);
  assert.equal(reviewFreeProbeTimeoutMs('120000', 120_000), 120_000);
  assert.equal(reviewFreeProbeTimeoutMs('120001', 120_000), 10_000);
  assert.equal(reviewFreeProbeTimeoutMs('wat'), 10_000);
  assert.equal(reviewFreeProbeTimeoutMs(undefined, 1_000), 1_000);
  assert.equal(reviewFreeProbeTimeoutMs('5000', 2_000), 2_000);
});

test('review router prefers HTTP free providers before guarded Workers AI', async () => {
  let aiCalls = 0;
  const AI = workersAiBinding(async (model) => {
    aiCalls += 1;
    return {
      id: 'cf-review',
      object: 'chat.completion',
      created: 1,
      model,
      choices: [],
    };
  });
  let httpCalls = 0;
  const response = await handleReviewRouterRequest(request(), {
    ...auth,
    AI,
    KANAREK_REVIEW_COOLDOWNS: cooldownNamespace(),
    OPENROUTER_API_KEY: 'openrouter-key',
  }, (() => {
    httpCalls += 1;
    return Promise.resolve(Response.json({ choices: [{ message: { role: 'assistant', content: 'ok' } }] }));
  }) as typeof fetch);

  assert.equal(response?.status, 200);
  assert.equal(response?.headers.get('x-kanarek-review-provider'), 'openrouter');
  assert.equal(httpCalls, 1);
  assert.equal(aiCalls, 0);
});

test('review router falls back to guarded Workers AI after HTTP free providers fail', async () => {
  let aiModel = '';
  let aiInput: Record<string, unknown> = {};
  const AI = workersAiBinding(async (model, input) => {
    aiModel = model;
    aiInput = input;
    return {
      id: 'cf-review',
      object: 'chat.completion',
      created: 1,
      model,
      choices: [],
    };
  });
  let httpCalls = 0;
  const response = await handleReviewRouterRequest(request(), {
    ...auth,
    AI,
    KANAREK_REVIEW_COOLDOWNS: cooldownNamespace(),
    OPENROUTER_API_KEY: 'openrouter-key',
  }, (() => {
    httpCalls += 1;
    return Promise.resolve(new Response('quota', { status: 429 }));
  }) as typeof fetch);

  assert.equal(response?.status, 200);
  assert.equal(response?.headers.get('x-kanarek-review-provider'), 'workers-ai');
  assert.equal(httpCalls, 1);
  assert.equal(aiModel, '@cf/zai-org/glm-4.7-flash');
  assert.equal(aiInput.stream, false);
  assert.equal('model' in aiInput, false);
});

test('review router bounds a stalled Workers AI binding', async () => {
  const AI = workersAiBinding(() => new Promise(() => {}));
  const startedAt = Date.now();
  const response = await handleReviewRouterRequest(request(), {
    ...auth,
    AI,
    KANAREK_REVIEW_ROUTER_TIMEOUT_MS: '1000',
    KANAREK_REVIEW_COOLDOWNS: cooldownNamespace(),
  });

  assert.equal(response?.status, 502);
  assert.ok(Date.now() - startedAt < 2_000);
  const payload = (await response?.json()) as { error?: { message?: string } };
  assert.match(payload.error?.message ?? '', /workers-ai:timeout/);
});

test('review provider health includes the Workers AI binding', async () => {
  const AI = workersAiBinding(async () => ({}));
  const health = await reviewProviderPoolHealth({ ...auth, AI, KANAREK_REVIEW_COOLDOWNS: cooldownNamespace() });
  assert.equal(health.configured, 1);
  assert.equal(health.available, 1);
  assert.equal(health.ready, true);
  assert.deepEqual(
    health.providers.find((provider) => provider.provider === 'workers-ai'),
    { available: true, budgetClass: 'daily-neurons', configured: true, provider: 'workers-ai' },
  );
});


test('review router settles successful Workers AI reservations to reported usage', async () => {
  const namespace = cooldownNamespace();
  const response = await handleReviewRouterRequest(request(), {
    ...auth,
    AI: workersAiBinding(async (model) => ({
      id: 'cf-review',
      object: 'chat.completion',
      created: 1,
      model,
      choices: [],
      usage: { prompt_tokens: 100, completion_tokens: 50, total_tokens: 150 },
    })),
    KANAREK_REVIEW_COOLDOWNS: namespace,
  });

  assert.equal(response?.status, 200);
  assert.equal(response?.headers.get('x-kanarek-review-provider'), 'workers-ai');
  const day = new Date().toISOString().slice(0, 10);
  const stub = namespace.get(namespace.idFromName('workers-ai'));
  const budget = await stub.fetch(
    `https://review-cooldown.internal/neuron-budget?day=${day}&limit=10000`,
  );
  const payload = (await budget.json()) as { reserved?: number; remaining?: number };
  assert.equal(payload.reserved, 3);
  assert.equal(payload.remaining, 9_997);
});

test('Workers AI neuron settlement is idempotent', async () => {
  const namespace = cooldownNamespace();
  const stub = namespace.get(namespace.idFromName('workers-ai'));
  const day = '2026-09-08';
  const reservationId = 'settlement-idempotency';
  const reserved = await stub.fetch('https://review-cooldown.internal/reserve-neurons', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ day, neurons: 100, limit: 10_000, reservationId }),
  });
  assert.equal(reserved.status, 200);

  const settle = () => stub.fetch('https://review-cooldown.internal/settle-neurons', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ day, reservationId, actualNeurons: 7 }),
  });
  const first = await settle();
  const second = await settle();
  assert.equal(first.status, 200);
  assert.equal(second.status, 200);
  assert.equal(((await second.json()) as { missing?: boolean }).missing, true);

  const budget = await stub.fetch(
    `https://review-cooldown.internal/neuron-budget?day=${day}&limit=10000`,
  );
  const payload = (await budget.json()) as { reserved?: number };
  assert.equal(payload.reserved, 7);
});

test('review provider state uses the full Workers AI free daily allocation', async () => {
  const namespace = cooldownNamespace();
  const stub = namespace.get(namespace.idFromName('workers-ai'));
  let reservation = 0;
  const reserve = (neurons: number) => stub.fetch('https://review-cooldown.internal/reserve-neurons', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      day: '2026-09-07',
      neurons,
      limit: 10_000,
      reservationId: `allocation-${++reservation}`,
    }),
  });

  assert.equal((await reserve(6_000)).status, 200);
  const rejected = await reserve(5_000);
  assert.equal(rejected.status, 429);
  const payload = (await rejected.json()) as { allowed?: boolean; reserved?: number };
  assert.equal(payload.allowed, false);
  assert.equal(payload.reserved, 6_000);
  assert.equal((await reserve(4_000)).status, 200);
});

test('review router falls through provider authentication errors', async () => {
  const urls: string[] = [];
  const response = await handleReviewRouterRequest(request(), {
    ...auth, OPENROUTER_API_KEY: 'bad-openrouter-key', ORCAROUTER_API_KEY: 'orca-key',
  }, ((input: RequestInfo | URL) => {
    urls.push(String(input));
    if (urls.length === 1) return Promise.resolve(new Response('forbidden', { status: 403 }));
    return Promise.resolve(Response.json({ choices: [{ message: { role: 'assistant', content: 'ok' } }] }));
  }) as typeof fetch);

  assert.equal(response?.status, 200);
  assert.equal(response?.headers.get('x-kanarek-review-provider'), 'orcarouter');
  assert.equal(urls.length, 2);
});

test('review router retries OpenRouter primary-only after a fallback-chain 400', async () => {
  const bodies: Array<{ model?: unknown; models?: unknown }> = [];
  const response = await handleReviewRouterRequest(request(), {
    ...auth, OPENROUTER_API_KEY: 'openrouter-key',
  }, ((_input: RequestInfo | URL, init?: RequestInit) => {
    bodies.push(JSON.parse(String(init?.body)) as { model?: unknown; models?: unknown });
    if (bodies.length === 1) return Promise.resolve(new Response('models list invalid', { status: 400 }));
    return Promise.resolve(Response.json({ choices: [{ message: { role: 'assistant', content: 'ok' } }] }));
  }) as typeof fetch);

  assert.equal(response?.status, 200);
  assert.equal(response?.headers.get('x-kanarek-review-provider'), 'openrouter');
  assert.equal(bodies.length, 2);
  assert.ok(Array.isArray(bodies[0].models));
  assert.equal('models' in bodies[1], false);
});

test('review router reaches an explicit OpenRouter fallback after a dead primary model', async () => {
  const bodies: Array<{ model?: unknown; models?: unknown }> = [];
  const response = await handleReviewRouterRequest(request(), {
    ...auth,
    OPENROUTER_API_KEY: 'openrouter-key',
    KANAREK_REVIEW_OPENROUTER_MODELS: 'dead/free,live/free',
  }, ((_input: RequestInfo | URL, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body)) as { model?: unknown; models?: unknown };
    bodies.push(body);
    if (bodies.length === 1) {
      return Promise.resolve(new Response('fallback list rejected', { status: 400 }));
    }
    if (bodies.length === 2) {
      return Promise.resolve(new Response('model not found', { status: 404 }));
    }
    return Promise.resolve(Response.json({
      model: body.model,
      choices: [{ message: { role: 'assistant', content: 'ok' } }],
    }));
  }) as typeof fetch);

  assert.equal(response?.status, 200);
  assert.equal(response?.headers.get('x-kanarek-review-provider'), 'openrouter');
  assert.deepEqual(bodies.map((body) => body.model), ['dead/free', 'dead/free', 'live/free']);
  assert.deepEqual(bodies[0]?.models, ['live/free']);
  assert.equal(bodies[1]?.models, undefined);
  assert.equal(bodies[2]?.models, undefined);
});

test('OpenRouter quips use the quip lane with low reasoning and model limits', async () => {
  const bodies: Array<Record<string, unknown>> = [];
  const response = await handleReviewRouterRequest(request(routerToken, {
    model: 'kanarek-quip-free',
    stream: false,
    max_tokens: 256,
    messages: [{ role: 'user', content: 'quip' }],
  }), {
    ...auth,
    OPENROUTER_API_KEY: 'openrouter-key',
    KANAREK_REVIEW_ROUTING: { ...auth.KANAREK_REVIEW_ROUTING,
      taskModels: { openrouter: { quip: routing.taskModels.openrouter.quip } } },
  }, ((_input: RequestInfo | URL, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    bodies.push(body);
    if (bodies.length === 1) return Promise.resolve(new Response('models list invalid', { status: 400 }));
    return Promise.resolve(Response.json({ choices: [{ message: { role: 'assistant', content: 'ok' } }] }));
  }) as typeof fetch);

  assert.equal(response?.status, 200);
  assert.equal(bodies[0]?.model, routing.taskModels.openrouter.quip[0]);
  assert.deepEqual(bodies[0]?.models, routing.taskModels.openrouter.quip.slice(1));
  assert.deepEqual(bodies[1]?.reasoning, { effort: 'low' });
  assert.equal(bodies[1]?.max_tokens, 16_384);
});

test('code-review OpenRouter fallback preserves high reasoning', async () => {
  const bodies: Array<Record<string, unknown>> = [];
  const response = await handleReviewRouterRequest(request(routerToken, {
    model: 'kanarek-code-review-free',
    stream: false,
    max_tokens: 36_864,
    messages: [{ role: 'user', content: 'review carefully' }],
  }), {
    ...auth,
    OPENROUTER_API_KEY: 'openrouter-key',
    KANAREK_REVIEW_OPENROUTER_MODELS: 'dead/free,recursive/flint-v1.1:free',
  }, ((_input: RequestInfo | URL, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    bodies.push(body);
    if (body.model === 'dead/free') {
      return Promise.resolve(new Response('model not found', { status: 404 }));
    }
    return Promise.resolve(Response.json({
      model: body.model,
      choices: [{ message: { role: 'assistant', content: 'ok' } }],
    }));
  }) as typeof fetch);

  assert.equal(response?.status, 200);
  assert.deepEqual(bodies.map((body) => body.model), [
    'dead/free', 'recursive/flint-v1.1:free',
  ]);
  assert.deepEqual(bodies[1]?.reasoning, { effort: 'high' });
  assert.equal(bodies[1]?.max_tokens, 36_864);
  assert.ok(bodies.every((body) => body.models === undefined));
});
test('review router does not fan out model retries for a request-wide OpenRouter 400', async () => {
  const bodies: Array<{ model?: unknown; models?: unknown }> = [];
  const response = await handleReviewRouterRequest(request(), {
    ...auth,
    OPENROUTER_API_KEY: 'openrouter-key',
    OLLAMA_API_KEY: 'ollama-key',
  }, ((input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    if (url.hostname === 'openrouter.ai') {
      const body = JSON.parse(String(init?.body)) as { model?: unknown; models?: unknown };
      bodies.push(body);
      return Promise.resolve(new Response('invalid message payload', { status: 400 }));
    }
    return Promise.resolve(Response.json({ choices: [{ message: { role: 'assistant', content: 'ok' } }] }));
  }) as typeof fetch);

  assert.equal(response?.status, 200);
  assert.equal(response?.headers.get('x-kanarek-review-provider'), 'ollama');
  assert.equal(bodies.length, 2);
  assert.ok(Array.isArray(bodies[0]?.models));
  assert.equal(bodies[1]?.models, undefined);
});

test('review router stops model fanout after a primary unsupported-parameter error', async () => {
  const bodies: Array<{ model?: unknown; models?: unknown }> = [];
  const response = await handleReviewRouterRequest(request(), {
    ...auth,
    OPENROUTER_API_KEY: 'openrouter-key',
    OLLAMA_API_KEY: 'ollama-key',
  }, ((input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    if (url.hostname === 'openrouter.ai') {
      const body = JSON.parse(String(init?.body)) as { model?: unknown; models?: unknown };
      bodies.push(body);
      if (bodies.length === 1) {
        return Promise.resolve(new Response('models list invalid', { status: 400 }));
      }
      return Promise.resolve(new Response('unsupported parameter response_format', { status: 400 }));
    }
    return Promise.resolve(Response.json({
      choices: [{ message: { role: 'assistant', content: 'ok' } }],
    }));
  }) as typeof fetch);

  assert.equal(response?.status, 200);
  assert.equal(response?.headers.get('x-kanarek-review-provider'), 'ollama');
  assert.equal(bodies.length, 2);
  assert.ok(Array.isArray(bodies[0]?.models));
  assert.equal(bodies[1]?.models, undefined);
});

test('review router falls through after the OpenRouter chain and individual models fail', async () => {
  let calls = 0;
  const response = await handleReviewRouterRequest(request(), {
    ...auth, OPENROUTER_API_KEY: 'openrouter-key', OLLAMA_API_KEY: 'ollama-key',
  }, ((input: RequestInfo | URL) => {
    calls += 1;
    if (new URL(String(input)).hostname === 'openrouter.ai') {
      return Promise.resolve(new Response('model not found', { status: 400 }));
    }
    return Promise.resolve(Response.json({ choices: [{ message: { role: 'assistant', content: 'ok' } }] }));
  }) as typeof fetch);

  assert.equal(response?.status, 200);
  assert.equal(response?.headers.get('x-kanarek-review-provider'), 'ollama');
  assert.equal(calls, 4);
});

test('review router obeys exact configured provider order without additions', async () => {
  const urls: string[] = [];
  const env = {
    ...auth,
    OPENROUTER_API_KEY: 'openrouter-key',
    ORCAROUTER_API_KEY: 'orca-key',
    AIHUBMIX_API_KEY: 'aihubmix-key',
    KANAREK_REVIEW_PROVIDER_ORDER: 'orcarouter,openrouter,orcarouter,unknown',
    KANAREK_REVIEW_ROUTING: undefined,
  };
  const response = await handleReviewRouterRequest(request(), env, ((input: RequestInfo | URL) => {
    urls.push(String(input));
    return Promise.resolve(Response.json({ choices: [{ message: { role: 'assistant', content: 'ok' } }] }));
  }) as typeof fetch);

  assert.equal(response?.status, 200);
  assert.equal(response?.headers.get('x-kanarek-review-provider'), 'orcarouter');
  assert.deepEqual(urls, ['https://api.orcarouter.ai/v1/chat/completions']);

  const health = await reviewProviderPoolHealth(env);
  assert.deepEqual(health.freeOrder, ['orcarouter', 'openrouter']);
});

test('review router reaches OrcaRouter as the last resort after AIHubMix fails', async () => {
  const urls: string[] = [];
  const response = await handleReviewRouterRequest(request(), {
    ...auth, AIHUBMIX_API_KEY: 'aihubmix-key', ORCAROUTER_API_KEY: 'orca-key',
  }, ((input: RequestInfo | URL) => {
    const url = String(input);
    urls.push(url);
    if (url === 'https://aihubmix.com/v1/chat/completions') {
      return Promise.resolve(new Response('busy', { status: 503 }));
    }
    return Promise.resolve(Response.json({ choices: [{ message: { role: 'assistant', content: 'ok' } }] }));
  }) as typeof fetch);

  assert.equal(response?.status, 200);
  assert.equal(response?.headers.get('x-kanarek-review-provider'), 'orcarouter');
  assert.equal(
    urls.filter((url) => url === 'https://aihubmix.com/v1/chat/completions').length,
    3,
  );
  assert.equal(urls.at(-1), 'https://api.orcarouter.ai/v1/chat/completions');
});


test('AIHubMix shares one probe deadline across model fallbacks', async () => {
  const urls: string[] = [];
  const startedAt = Date.now();
  const response = await handleReviewRouterRequest(request(), {
    ...auth,
    AIHUBMIX_API_KEY: 'aihubmix-key',
    ORCAROUTER_API_KEY: 'orca-key',
    KANAREK_REVIEW_FREE_PROBE_TIMEOUT_MS: '1000',
  }, ((input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    urls.push(url);
    if (url === 'https://aihubmix.com/v1/chat/completions') {
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          reject(new DOMException('timed out', 'AbortError'));
        }, { once: true });
      });
    }
    return Promise.resolve(Response.json({
      choices: [{ message: { role: 'assistant', content: 'fallback ok' } }],
    }));
  }) as typeof fetch);

  assert.equal(response?.status, 200);
  assert.equal(response?.headers.get('x-kanarek-review-provider'), 'orcarouter');
  assert.equal(
    urls.filter((url) => url === 'https://aihubmix.com/v1/chat/completions').length,
    1,
  );
  assert.equal(urls.at(-1), 'https://api.orcarouter.ai/v1/chat/completions');
  assert.ok(Date.now() - startedAt < 2_000);
});

test('review router tries Ollama models before Groq', async () => {
  const calls: Array<{ url: string; model: unknown }> = [];
  const response = await handleReviewRouterRequest(request(), {
    ...auth,
    OLLAMA_API_KEY: 'ollama-key',
    GROQ_API_KEY: 'groq-key',
  }, ((input: RequestInfo | URL, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body)) as { model?: unknown };
    calls.push({ url: String(input), model: body.model });
    if (String(input).startsWith('https://ollama.com/')) {
      return Promise.resolve(new Response('model unavailable', { status: 404 }));
    }
    return Promise.resolve(Response.json({ choices: [{ message: { role: 'assistant', content: 'ok' } }] }));
  }) as typeof fetch);

  assert.equal(response?.status, 200);
  assert.equal(response?.headers.get('x-kanarek-review-provider'), 'groq');
  assert.deepEqual(calls, [
    { url: 'https://ollama.com/v1/chat/completions', model: 'gpt-oss:120b' },
    { url: 'https://ollama.com/v1/chat/completions', model: 'gpt-oss:20b' },
    { url: 'https://api.groq.com/openai/v1/chat/completions', model: 'openai/gpt-oss-120b' },
  ]);
});

test('explicit review order tries Vercel Hy3 before Groq', async () => {
  const calls: Array<{
    url: string;
    model: unknown;
    maxTokens: unknown;
    reasoning: unknown;
    temperature: unknown;
    topP: unknown;
    authorization: string | null;
  }> = [];
  const response = await handleReviewRouterRequest(request(routerToken, {
    model: 'kanarek-code-review-free',
    stream: false,
    messages: [{ role: 'user', content: 'review' }],
  }), {
    ...auth,
    GROQ_API_KEY: 'groq-key',
    AI_GATEWAY_API_KEY: 'vercel-key',
    KANAREK_REVIEW_VERCEL_MODELS: 'tencent/hy3',
    KANAREK_REVIEW_ROUTING: { providerOrders: { review: ['vercel', 'groq'] } },
  }, ((input: RequestInfo | URL, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    calls.push({
      url: String(input),
      model: body.model,
      maxTokens: body.max_tokens,
      reasoning: body.reasoning,
      temperature: body.temperature,
      topP: body.top_p,
      authorization: new Headers(init?.headers).get('authorization'),
    });
    if (String(input).startsWith('https://ai-gateway.vercel.sh/')) {
      return Promise.resolve(new Response('quota', { status: 429 }));
    }
    return Promise.resolve(Response.json({ choices: [{ message: { role: 'assistant', content: 'ok' } }] }));
  }) as typeof fetch);

  assert.equal(response?.status, 200);
  // Groq stays the fallback when Hy3 is out of quota.
  assert.equal(response?.headers.get('x-kanarek-review-provider'), 'groq');
  assert.deepEqual(calls, [
    {
      url: 'https://ai-gateway.vercel.sh/v1/chat/completions',
      model: 'tencent/hy3',
      maxTokens: 16_384,
      reasoning: { effort: 'high' },
      temperature: 0.9,
      topP: 1.0,
      authorization: 'Bearer vercel-key',
    },
    {
      url: 'https://api.groq.com/openai/v1/chat/completions',
      model: 'openai/gpt-oss-120b',
      maxTokens: 4_096,
      reasoning: undefined,
      temperature: undefined,
      topP: undefined,
      authorization: 'Bearer groq-key',
    },
  ]);
});

test('Vercel reasoning-capable fallbacks get high reasoning and the shared floor', async () => {
  for (const model of [
    'meta/muse-ember',
    'meituan/longcat-2.5',
    'inclusionai/ling-3.1-flash-1019',
    'minimax/minimax-m3.1-flash',
    'inception/mercury-3',
    'nvidia/nemotron-3.5-super-vl',
    'inclusionai/ling-3.1-flash',
    'xiaomi/mimo-v2.6-flash',
    'tencent/hy4-flash',
    'paperinstruments/ultramarine-1-flash',
    'thinkingmachines/inkling-2-small',
    'alibaba/qwen3.8-omni-flash',
    'inclusionai/ling-3.1-flash-free',
    'poolside/laguna-s-2.1-free',
  ]) {
    let body: Record<string, unknown> = {};
    const response = await handleReviewRouterRequest(request(routerToken, {
      model: 'kanarek-code-review-free',
      stream: false,
      max_tokens: 512,
      messages: [{ role: 'user', content: 'review carefully' }],
    }), {
      ...auth,
      AI_GATEWAY_API_KEY: 'vercel-key',
      KANAREK_REVIEW_VERCEL_MODELS: model,
    }, ((_input: RequestInfo | URL, init?: RequestInit) => {
      body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      return Promise.resolve(Response.json({
        model: body.model,
        choices: [{ message: { role: 'assistant', content: 'ok' } }],
      }));
    }) as typeof fetch);

    assert.equal(response?.status, 200, model);
    assert.equal(body.model, model);
    assert.deepEqual(body.reasoning, { effort: 'high' });
    assert.equal(body.max_tokens, 16_384);
    assert.equal('temperature' in body, false);
    assert.equal('top_p' in body, false);
  }
});

test('Vercel skips undersized context before dispatch without poisoning compact requests', async () => {
  const calls: string[] = [];
  const env = {
    ...auth,
    AI_GATEWAY_API_KEY: 'vercel-key',
    KANAREK_REVIEW_VERCEL_MODELS: 'recursive/flint-v1.1,meta/muse-ember',
    KANAREK_REVIEW_COOLDOWNS: cooldownNamespace(),
  };
  const fetcher = ((_input: RequestInfo | URL, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body)) as { model: string };
    calls.push(body.model);
    return Promise.resolve(Response.json({
      choices: [{ message: { role: 'assistant', content: 'ok' } }],
    }));
  }) as typeof fetch;
  const body = {
    model: 'kanarek-code-review-free', stream: false, max_tokens: 65_536,
    messages: [{ role: 'user', content: 'x'.repeat(300_000) }],
  };
  assert.equal((await handleReviewRouterRequest(request(routerToken, body), env, fetcher))?.status, 200);
  assert.equal((await handleReviewRouterRequest(request(routerToken, {
    ...body, messages: [{ role: 'user', content: 'small review' }],
  }), env, fetcher))?.status, 200);
  assert.deepEqual(calls, ['meta/muse-ember', 'recursive/flint-v1.1']);
});

test('Vercel moves past a model the team policy rejects', async () => {
  const rejections = [
    Response.json({
      error: 'No providers available that disallow prompt training for model: a/one.',
      type: 'no_providers_available',
    }, { status: 400 }),
    new Response('forbidden', { status: 403 }),
  ];
  for (const rejection of rejections) {
    const calls: string[] = [];
    const response = await handleReviewRouterRequest(request(routerToken, {
      model: 'kanarek-code-review-free', stream: false,
      messages: [{ role: 'user', content: 'review' }],
    }), {
      ...auth,
      AI_GATEWAY_API_KEY: 'vercel-key',
      KANAREK_REVIEW_VERCEL_MODELS: 'a/one,b/two',
      KANAREK_REVIEW_COOLDOWNS: cooldownNamespace(),
    }, ((_input: RequestInfo | URL, init?: RequestInit) => {
      const { model } = JSON.parse(String(init?.body)) as { model: string };
      calls.push(model);
      return Promise.resolve(model === 'a/one'
        ? rejection
        : Response.json({ choices: [{ message: { role: 'assistant', content: 'ok' } }] }));
    }) as typeof fetch);

    assert.equal(response?.status, 200);
    assert.deepEqual(calls, ['a/one', 'b/two']);
  }
});

test('Vercel 402 stops model sweep and cools the whole gateway', async () => {
  const calls: string[] = [];
  const env = {
    ...auth,
    AI_GATEWAY_API_KEY: 'vercel-key',
    KANAREK_REVIEW_VERCEL_MODELS: 'recursive/flint-v1.1,meta/muse-ember',
    GROQ_API_KEY: 'groq-key',
    KANAREK_REVIEW_ROUTING: { providerOrders: { review: ['vercel', 'groq'] } },
    KANAREK_REVIEW_COOLDOWNS: cooldownNamespace(),
  };
  const fetcher = ((input: RequestInfo | URL, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body)) as { model: string };
    calls.push(body.model);
    if (String(input).includes('vercel.sh')) {
      return Promise.resolve(Response.json({
        error: { type: 'quota_for_entity_exceeded', message: 'Project budget exceeded' },
      }, { status: 402 }));
    }
    return Promise.resolve(Response.json({
      choices: [{ message: { role: 'assistant', content: 'ok' } }],
    }));
  }) as typeof fetch;
  const body = {
    model: 'kanarek-code-review-free', stream: false,
    messages: [{ role: 'user', content: 'review' }],
  };
  assert.equal((await handleReviewRouterRequest(request(routerToken, body), env, fetcher))?.status, 200);
  assert.equal((await handleReviewRouterRequest(request(routerToken, body), env, fetcher))?.status, 200);
  assert.deepEqual(calls, ['recursive/flint-v1.1', 'openai/gpt-oss-120b', 'openai/gpt-oss-120b']);
});

test('Vercel caps HY4 Flash at its documented decimal output limit', async () => {
  let body: Record<string, unknown> = {};
  const response = await handleReviewRouterRequest(request(routerToken, {
    model: 'kanarek-code-review-free',
    stream: false,
    max_tokens: 65_536,
    messages: [{ role: 'user', content: 'review carefully' }],
  }), {
    ...auth,
    AI_GATEWAY_API_KEY: 'vercel-key',
    KANAREK_REVIEW_VERCEL_MODELS: 'tencent/hy4-flash',
  }, ((_input: RequestInfo | URL, init?: RequestInit) => {
    body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    return Promise.resolve(Response.json({
      model: body.model,
      choices: [{ message: { role: 'assistant', content: 'ok' } }],
    }));
  }) as typeof fetch);
  assert.equal(response?.status, 200);
  assert.equal(body.max_tokens, 64_000);
});

test('Vercel caps non-reasoning Qwen Coder at its 8K output limit', async () => {
  let body: Record<string, unknown> = {};
  const response = await handleReviewRouterRequest(request(routerToken, {
    model: 'kanarek-code-review-free',
    stream: false,
    max_tokens: 16_384,
    messages: [{ role: 'user', content: 'review carefully' }],
  }), {
    ...auth,
    AI_GATEWAY_API_KEY: 'vercel-key',
    KANAREK_REVIEW_VERCEL_MODELS: 'alibaba/qwen3-coder-30b-a3b',
  }, ((_input: RequestInfo | URL, init?: RequestInit) => {
    body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    return Promise.resolve(Response.json({
      model: body.model,
      choices: [{ message: { role: 'assistant', content: 'ok' } }],
    }));
  }) as typeof fetch);

  assert.equal(response?.status, 200);
  assert.equal(body.model, 'alibaba/qwen3-coder-30b-a3b');
  assert.equal(body.max_tokens, 8_192);
  assert.equal('reasoning' in body, false);
});

test('Vercel falls back from Hy3 to Qwen without leaking Hy3-only settings', async () => {
  const calls: Array<Record<string, unknown>> = [];
  const response = await handleReviewRouterRequest(request(routerToken, {
    model: 'kanarek-code-review-free',
    stream: false,
    max_tokens: 256,
    messages: [{ role: 'user', content: 'short quip' }],
  }), {
    ...auth,
    AI_GATEWAY_API_KEY: 'vercel-key',
    KANAREK_REVIEW_VERCEL_MODELS: 'tencent/hy3,alibaba/qwen3-coder-30b-a3b',
  }, ((_input: RequestInfo | URL, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    calls.push(body);
    if (body.model === 'tencent/hy3') {
      return Promise.resolve(new Response('temporarily unavailable', { status: 503 }));
    }
    return Promise.resolve(Response.json({
      model: body.model,
      choices: [{ message: { role: 'assistant', content: 'qwen fallback' } }],
    }));
  }) as typeof fetch);

  assert.equal(response?.status, 200);
  assert.equal(response?.headers.get('x-kanarek-review-provider'), 'vercel');
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[0], {
    model: 'tencent/hy3',
    stream: false,
    max_tokens: 16_384,
    messages: [{ role: 'user', content: 'short quip' }],
    reasoning: { effort: 'high' },
    temperature: 0.9,
    top_p: 1.0,
  });
  assert.deepEqual(calls[1], {
    model: 'alibaba/qwen3-coder-30b-a3b',
    stream: false,
    max_tokens: 256,
    messages: [{ role: 'user', content: 'short quip' }],
  });
});

test('Vercel falls back from an unusable Hy3 HTTP 200 response to Qwen', async () => {
  const calls: string[] = [];
  const response = await handleReviewRouterRequest(request(routerToken, {
    model: 'kanarek-code-review-free',
    stream: false,
    max_tokens: 2_048,
    messages: [{ role: 'user', content: 'reason carefully' }],
  }), {
    ...auth,
    AI_GATEWAY_API_KEY: 'vercel-key',
    KANAREK_REVIEW_VERCEL_MODELS: 'tencent/hy3,alibaba/qwen3-coder-30b-a3b',
  }, ((_input: RequestInfo | URL, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body)) as { model?: string };
    calls.push(body.model ?? '');
    if (body.model === 'tencent/hy3') {
      return Promise.resolve(Response.json({
        model: body.model,
        choices: [{
          finish_reason: 'length',
          message: { role: 'assistant', content: '', reasoning: 'used the whole budget thinking' },
        }],
      }));
    }
    return Promise.resolve(Response.json({
      model: body.model,
      choices: [{ message: { role: 'assistant', content: 'qwen final answer' } }],
    }));
  }) as typeof fetch);

  assert.equal(response?.status, 200);
  assert.equal(response?.headers.get('x-kanarek-review-provider'), 'vercel');
  assert.deepEqual(calls, ['tencent/hy3', 'alibaba/qwen3-coder-30b-a3b']);
});

test('Vercel retries only model-specific HTTP 400 failures', async () => {
  const retryCalls: string[] = [];
  const retryResponse = await handleReviewRouterRequest(request(routerToken, {
    model: 'kanarek-code-review-free',
    stream: false,
    messages: [{ role: 'user', content: 'request' }],
  }), {
    ...auth,
    AI_GATEWAY_API_KEY: 'vercel-key',
    KANAREK_REVIEW_VERCEL_MODELS: 'tencent/hy3,alibaba/qwen3-coder-30b-a3b',
  }, ((_input: RequestInfo | URL, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body)) as { model?: string };
    retryCalls.push(body.model ?? '');
    if (body.model === 'tencent/hy3') {
      return Promise.resolve(new Response(
        '{"error":{"message":"Unsupported parameter reasoning"}}',
        { status: 400 },
      ));
    }
    return Promise.resolve(Response.json({
      model: body.model,
      choices: [{ message: { role: 'assistant', content: 'fallback' } }],
    }));
  }) as typeof fetch);

  assert.equal(retryResponse?.status, 200);
  assert.deepEqual(retryCalls, ['tencent/hy3', 'alibaba/qwen3-coder-30b-a3b']);

  const invalidCalls: string[] = [];
  const invalidResponse = await handleReviewRouterRequest(request(routerToken, {
    model: 'kanarek-review-free',
    stream: false,
    messages: [{ role: 'user', content: 'request' }],
  }), {
    ...auth,
    AI_GATEWAY_API_KEY: 'vercel-key',
  }, ((_input: RequestInfo | URL, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body)) as { model?: string };
    invalidCalls.push(body.model ?? '');
    return Promise.resolve(new Response(
      '{"error":{"message":"message is required"}}',
      { status: 400 },
    ));
  }) as typeof fetch);

  assert.equal(invalidResponse?.status, 400);
  assert.deepEqual(invalidCalls, ['tencent/hy3']);
});

test('Vercel falls back to Qwen after a Hy3 network failure', async () => {
  const calls: string[] = [];
  const response = await handleReviewRouterRequest(request(routerToken, {
    model: 'kanarek-code-review-free',
    stream: false,
    max_tokens: 512,
    messages: [{ role: 'user', content: 'request' }],
  }), {
    ...auth,
    AI_GATEWAY_API_KEY: 'vercel-key',
    KANAREK_REVIEW_VERCEL_MODELS: 'tencent/hy3,alibaba/qwen3-coder-30b-a3b',
  }, ((_input: RequestInfo | URL, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body)) as { model?: string };
    calls.push(body.model ?? '');
    if (body.model === 'tencent/hy3') {
      return Promise.reject(new Error('network down'));
    }
    return Promise.resolve(Response.json({
      model: body.model,
      choices: [{ message: { role: 'assistant', content: 'qwen recovered' } }],
    }));
  }) as typeof fetch);

  assert.equal(response?.status, 200);
  assert.equal(response?.headers.get('x-kanarek-review-provider'), 'vercel');
  assert.deepEqual(calls, ['tencent/hy3', 'alibaba/qwen3-coder-30b-a3b']);
});

test('Vercel timeout exhausts the shared provider deadline instead of resetting for fallback models', async () => {
  const calls: string[] = [];
  const response = await handleReviewRouterRequest(request(routerToken, {
    model: 'kanarek-review-free',
    stream: false,
    max_tokens: 512,
    messages: [{ role: 'user', content: 'request' }],
  }), {
    ...auth,
    AI_GATEWAY_API_KEY: 'vercel-key',
    KANAREK_REVIEW_ROUTER_TIMEOUT_MS: '1000',
  }, ((_input: RequestInfo | URL, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body)) as { model?: string };
    calls.push(body.model ?? '');
    return new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => {
        reject(new DOMException('timed out', 'AbortError'));
      }, { once: true });
    });
  }) as typeof fetch);

  assert.equal(response?.status, 502);
  assert.deepEqual(calls, ['tencent/hy3']);
});

test('Hy3 preserves the larger of both OpenAI token ceiling fields', async () => {
  let body: Record<string, unknown> = {};
  const response = await handleReviewRouterRequest(request(routerToken, {
    model: 'kanarek-code-review-free',
    stream: false,
    max_tokens: 2_048,
    max_completion_tokens: 16_384,
    messages: [{ role: 'user', content: 'request' }],
  }), {
    ...auth,
    AI_GATEWAY_API_KEY: 'vercel-key',
  }, ((_input: RequestInfo | URL, init?: RequestInit) => {
    body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    return Promise.resolve(Response.json({
      model: body.model,
      choices: [{ message: { role: 'assistant', content: 'ok' } }],
    }));
  }) as typeof fetch);

  assert.equal(response?.status, 200);
  assert.equal(body.model, 'tencent/hy3');
  assert.equal(body.max_tokens, 16_384);
  assert.equal('max_completion_tokens' in body, false);
});

test('review provider health includes Vercel AI Gateway', async () => {
  const health = await reviewProviderPoolHealth({
    ...auth, AI_GATEWAY_API_KEY: 'vercel-key',
  });
  assert.equal(health.configured, 1);
  assert.equal(health.available, 1);
  assert.equal(health.ready, true);
  assert.deepEqual(
    health.providers.find((provider) => provider.provider === 'vercel'),
    { available: true, budgetClass: 'monthly-free-credit', configured: true, provider: 'vercel' },
  );
});

test('review router uses Hugging Face PublicAI as the final HTTP reserve', async () => {
  const calls: Array<{ url: string; model: unknown; authorization: string | null }> = [];
  const response = await handleReviewRouterRequest(request(), {
    ...auth,
    ORCAROUTER_API_KEY: 'orca-key',
    KANAREK_REVIEW_ORCAROUTER_MODELS: 'orcarouter/auto',
    HUGGINGFACE_API_KEY: 'hf-key',
  }, ((input: RequestInfo | URL, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body)) as { model?: unknown };
    calls.push({
      url: String(input),
      model: body.model,
      authorization: new Headers(init?.headers).get('authorization'),
    });
    if (String(input).startsWith('https://api.orcarouter.ai/')) {
      return Promise.resolve(new Response('quota', { status: 429 }));
    }
    return Promise.resolve(Response.json({ choices: [{ message: { role: 'assistant', content: 'ok' } }] }));
  }) as typeof fetch);

  assert.equal(response?.status, 200);
  assert.equal(response?.headers.get('x-kanarek-review-provider'), 'huggingface-publicai');
  assert.deepEqual(calls.slice(-1), [{
    url: 'https://router.huggingface.co/v1/chat/completions',
    model: REVIEW_ROUTER_MODEL_DEFAULTS.KANAREK_REVIEW_HUGGINGFACE_MODEL,
    authorization: 'Bearer hf-key',
  }]);
  assert.equal(calls.filter((call) => call.url.startsWith('https://api.orcarouter.ai/')).length, 1);
});

test('review provider health includes Hugging Face PublicAI', async () => {
  const health = await reviewProviderPoolHealth({
    ...auth, HUGGINGFACE_API_KEY: 'hf-key',
  });
  assert.equal(health.configured, 1);
  assert.equal(health.available, 1);
  assert.equal(health.ready, true);
  assert.deepEqual(
    health.providers.find((provider) => provider.provider === 'huggingface-publicai'),
    { available: true, budgetClass: 'free-quota', configured: true, provider: 'huggingface-publicai' },
  );
});

test('review router treats AIHubMix HTTP 200 quota text as exhausted', async () => {
  const response = await handleReviewRouterRequest(request(), {
    ...auth, AIHUBMIX_API_KEY: 'aihubmix-key',
  }, (() => Promise.resolve(new Response(
    'data: {"choices":[{"delta":{"content":"Sorry, to prevent abuse of free resources."}}]}\n\n',
    { status: 200, headers: { 'content-type': 'text/event-stream' } },
  ))) as typeof fetch);

  assert.equal(response?.status, 429);
});

test('review router preserves a normal AIHubMix stream after previewing it', async () => {
  const stream = 'data: {"choices":[{"delta":{"content":"正常。"}}]}\n\n';
  const response = await handleReviewRouterRequest(request(), {
    ...auth, AIHUBMIX_API_KEY: 'aihubmix-key',
  }, (() => Promise.resolve(new Response(stream, {
    status: 200, headers: { 'content-type': 'text/event-stream' },
  }))) as typeof fetch);

  assert.equal(response?.headers.get('x-kanarek-review-provider'), 'aihubmix');
  assert.equal(await response?.text(), stream);
});

test('review router recognizes CRLF SSE boundaries without buffering the stream', async () => {
  const encoder = new TextEncoder();
  let controller: ReadableStreamDefaultController<Uint8Array> | undefined;
  const body = new ReadableStream<Uint8Array>({
    start(value) {
      controller = value;
      value.enqueue(encoder.encode('data: {"choices":[]}\r\n\r\n'));
    },
  });
  const startedAt = Date.now();
  const response = await handleReviewRouterRequest(request(), {
    ...auth, AIHUBMIX_API_KEY: 'aihubmix-key', KANAREK_REVIEW_ROUTER_TIMEOUT_MS: '1000',
  }, (() => Promise.resolve(new Response(body, {
    status: 200, headers: { 'content-type': 'text/event-stream' },
  }))) as typeof fetch);

  assert.ok(Date.now() - startedAt < 500);
  assert.equal(response?.headers.get('x-kanarek-review-provider'), 'aihubmix');
  controller?.close();
  await response?.body?.cancel();
});

test('review router bounds a stalled AIHubMix preview', async () => {
  const { readable: stalled } = new TransformStream<Uint8Array, Uint8Array>();
  const startedAt = Date.now();
  const response = await handleReviewRouterRequest(request(), {
    ...auth, AIHUBMIX_API_KEY: 'aihubmix-key', KANAREK_REVIEW_ROUTER_TIMEOUT_MS: '1000',
  }, (() => Promise.resolve(new Response(stalled, { status: 200 }))) as typeof fetch);

  const elapsedMs = Date.now() - startedAt;
  assert.ok(elapsedMs >= 900 && elapsedMs < 2000);
  assert.equal(response?.status, 502);
});

test('router falls through inactive providers even on unexpected client HTTP statuses', async () => {
  for (const status of [405, 410, 415, 418]) {
    const calls: string[] = [];
    const response = await handleReviewRouterRequest(request(routerToken, {
      model: 'kanarek-review-free',
      stream: false,
      messages: [{ role: 'user', content: 'review code' }],
    }), {
      ...auth,
      OPENROUTER_API_KEY: 'openrouter-key',
      ORCAROUTER_API_KEY: 'orca-key',
      KANAREK_REVIEW_ROUTING: { providerOrders: { general: ['openrouter', 'orcarouter'] } },
    }, ((input: RequestInfo | URL) => {
      const url = String(input);
      calls.push(url);
      return Promise.resolve(url.includes('openrouter.ai')
        ? new Response('inactive', { status })
        : Response.json({ choices: [{ message: { role: 'assistant', content: 'fallback ok' } }] }));
    }) as typeof fetch);
    assert.equal(response?.status, 200, `status ${status}`);
    assert.equal(response?.headers.get('x-kanarek-review-provider'), 'orcarouter');
    assert.deepEqual(calls, [
      'https://openrouter.ai/api/v1/chat/completions',
      'https://api.orcarouter.ai/v1/chat/completions',
    ]);
  }
});

test('unavailable providers enter cooldown while healthy fallbacks still answer', async () => {
  const cooldowns = cooldownNamespace();
  const calls: string[] = [];
  const env = {
    ...auth,
    OPENROUTER_API_KEY: 'openrouter-key',
    ORCAROUTER_API_KEY: 'orca-key',
    KANAREK_REVIEW_COOLDOWNS: cooldowns,
    KANAREK_REVIEW_ROUTING: { providerOrders: { general: ['openrouter', 'orcarouter'] } },
  };
  const fetcher = ((input: RequestInfo | URL) => {
    const url = String(input);
    calls.push(url);
    return Promise.resolve(url.includes('openrouter.ai')
      ? new Response('disabled', { status: 405 })
      : Response.json({ choices: [{ message: { role: 'assistant', content: 'ready' } }] }));
  }) as typeof fetch;
  const body = { model: 'kanarek-review-free', stream: false, messages: [{ role: 'user', content: 'x' }] };
  assert.equal((await handleReviewRouterRequest(request(routerToken, body), env, fetcher))?.status, 200);
  assert.equal((await handleReviewRouterRequest(request(routerToken, body), env, fetcher))?.status, 200);
  assert.deepEqual(calls, [
    'https://openrouter.ai/api/v1/chat/completions',
    'https://api.orcarouter.ai/v1/chat/completions',
    'https://api.orcarouter.ai/v1/chat/completions',
  ]);
});

test('request-specific HTTP 422 does not disable a provider for unrelated calls', async () => {
  const cooldowns = cooldownNamespace();
  let openRouterCalls = 0;
  const env = { ...auth, OPENROUTER_API_KEY: 'openrouter-key', ORCAROUTER_API_KEY: 'orca-key',
    KANAREK_REVIEW_COOLDOWNS: cooldowns,
    KANAREK_REVIEW_ROUTING: { providerOrders: { general: ['openrouter', 'orcarouter'] } } };
  const fetcher = ((input: RequestInfo | URL) => {
    if (String(input).includes('openrouter.ai')) {
      openRouterCalls += 1;
      return Promise.resolve(new Response('unsupported request shape', { status: 422 }));
    }
    return Promise.resolve(Response.json({ choices: [{ message: { role: 'assistant', content: 'ok' } }] }));
  }) as typeof fetch;
  const body = { model: 'kanarek-review-free', stream: false, messages: [{ role: 'user', content: 'x' }] };
  assert.equal((await handleReviewRouterRequest(request(routerToken, body), env, fetcher))?.status, 200);
  assert.equal((await handleReviewRouterRequest(request(routerToken, body), env, fetcher))?.status, 200);
  assert.equal(openRouterCalls, 2);
});

test('exhausted inactive providers report aggregate failure, not a premature configuration error', async () => {
  const response = await handleReviewRouterRequest(request(routerToken, {
    model: 'kanarek-review-free', stream: false, messages: [{ role: 'user', content: 'review' }],
  }), { ...auth, OPENROUTER_API_KEY: 'openrouter-key', ORCAROUTER_API_KEY: 'orca-key' },
  (() => Promise.resolve(new Response('inactive', { status: 405 }))) as typeof fetch);
  assert.equal(response?.status, 502);
  const payload = (await response?.json()) as { error?: { code?: string; message?: string } };
  assert.equal(payload.error?.code, 'review_router_exhausted');
  assert.match(payload.error?.message ?? '', /openrouter:http_405/);
  assert.match(payload.error?.message ?? '', /orcarouter:http_405/);
});

test('review router returns an upstream 400 as an invalid client request', async () => {
  let calls = 0;
  const response = await handleReviewRouterRequest(request(), {
    ...auth, OPENROUTER_API_KEY: 'openrouter-key', ORCAROUTER_API_KEY: 'orca-key',
  }, (() => {
    calls += 1;
    return Promise.resolve(new Response('bad request details', { status: 400 }));
  }) as typeof fetch);

  assert.equal(response?.status, 400);
  assert.equal(calls, 3);
  const payload = (await response?.json()) as { error?: { code?: string } };
  assert.equal(payload.error?.code, 'invalid_request');
});

test('review router treats an unreadable upstream 400 as provider failure', async () => {
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.error(new Error('upstream body read failed'));
    },
  });
  const response = await handleReviewRouterRequest(request(), {
    ...auth, ORCAROUTER_API_KEY: 'orca-key',
  }, (() => Promise.resolve(new Response(body, { status: 400 }))) as typeof fetch);

  assert.equal(response?.status, 502);
  const payload = (await response?.json()) as { error?: { message?: string; code?: string } };
  assert.equal(payload.error?.code, 'review_router_exhausted');
  assert.equal(payload.error?.message, 'Review providers unavailable (orcarouter:http_400_unreadable)');
});

test('review router reports bounded provider diagnostics without upstream bodies', async () => {
  let calls = 0;
  const response = await handleReviewRouterRequest(request(), {
    ...auth, OPENROUTER_API_KEY: 'openrouter-key',
    ORCAROUTER_API_KEY: 'orca-key', AIHUBMIX_API_KEY: 'aihubmix-key',
  }, ((input: RequestInfo | URL) => {
    calls += 1;
    const hostname = new URL(String(input)).hostname;
    if (hostname === 'openrouter.ai') {
      return Promise.resolve(new Response(`SECRET-UPSTREAM-BODY-${calls}`, { status: 429 }));
    }
    if (hostname === 'api.orcarouter.ai') {
      return Promise.resolve(new Response(`SECRET-UPSTREAM-BODY-${calls}`, { status: 503 }));
    }
    return Promise.resolve(new Response(
      'data: {"choices":[{"delta":{"content":"accounts that have not been recharged can only try 10 times"}}]}\n\n',
      { status: 200, headers: { 'content-type': 'text/event-stream' } },
    ));
  }) as typeof fetch);

  assert.equal(response?.status, 502);
  const payload = (await response?.json()) as { error?: { message?: string; code?: string } };
  assert.equal(payload.error?.code, 'review_router_exhausted');
  assert.equal(
    payload.error?.message,
    'Review providers unavailable (aihubmix:soft_quota, orcarouter:http_503, openrouter:http_429)',
  );
  assert.equal(JSON.stringify(payload).includes('SECRET-UPSTREAM-BODY'), false);
  assert.equal(JSON.stringify(payload).includes('accounts that have not been recharged'), false);
});

test('review router classifies a bad parameter without exposing the upstream body', async () => {
  const response = await handleReviewRouterRequest(request(), {
    ...auth, ORCAROUTER_API_KEY: 'orca-key',
  }, (() => Promise.resolve(new Response(
    '{"error":{"message":"Unknown field stream_options SECRET-UPSTREAM-BODY"}}',
    { status: 400 },
  ))) as typeof fetch);

  assert.equal(response?.status, 400);
  const payload = (await response?.json()) as { error?: { message?: string } };
  assert.equal(payload.error?.message, 'Invalid review request (orcarouter:http_400_unsupported_parameter)');
  assert.equal(JSON.stringify(payload).includes('SECRET-UPSTREAM-BODY'), false);
});

test('review router rejects provider credentials as router bearer', async () => {
  const response = await handleReviewRouterRequest(request('openrouter-key'), {
    KANAREK_REVIEW_ROUTER_TOKEN: routerToken, OPENROUTER_API_KEY: 'openrouter-key',
  });
  assert.equal(response?.status, 401);
});


test('review router accepts common false values for the Workers AI switch', async () => {
  const AI = workersAiBinding(async () => ({}));
  for (const value of ['false', '0', 'no', 'off', 'OFF']) {
    const health = await reviewProviderPoolHealth({
      ...auth,
      AI,
      KANAREK_REVIEW_COOLDOWNS: cooldownNamespace(),
      KANAREK_REVIEW_WORKERS_AI_ENABLED: value,
    });
    assert.equal(health.configured, 0, value);
    assert.equal(health.ready, false, value);
  }
});

test('review provider health reports an exhausted Workers AI daily budget as unavailable', async () => {
  const namespace = cooldownNamespace();
  const stub = namespace.get(namespace.idFromName('workers-ai'));
  const day = new Date().toISOString().slice(0, 10);
  const reserved = await stub.fetch('https://review-cooldown.internal/reserve-neurons', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      day, neurons: 100, limit: 100, reservationId: 'health-exhaustion',
    }),
  });
  assert.equal(reserved.status, 200);

  const health = await reviewProviderPoolHealth({
    ...auth,
    AI: workersAiBinding(async () => ({})),
    KANAREK_REVIEW_COOLDOWNS: namespace,
    KANAREK_REVIEW_WORKERS_AI_DAILY_NEURONS: '100',
  });
  assert.equal(health.configured, 1);
  assert.equal(health.available, 0);
  assert.equal(health.ready, false);
});

test('review router classifies a failed Workers AI budget reservation as transient', async () => {
  const cooldownCategories: string[] = [];
  const namespace = {
    idFromName(name: string) {
      return name as unknown as DurableObjectId;
    },
    get() {
      return {
        fetch(input: RequestInfo | URL, init?: RequestInit) {
          const pathname = new URL(String(input)).pathname;
          if (pathname === '/active') return Promise.resolve(Response.json({ active: false }));
          if (pathname === '/reserve-neurons') return Promise.resolve(new Response('down', { status: 500 }));
          if (pathname === '/extend') {
            const body = JSON.parse(String(init?.body)) as { category?: string };
            if (body.category) cooldownCategories.push(body.category);
            return Promise.resolve(Response.json({ ok: true, category: body.category, until: Date.now() + 30_000 }));
          }
          return Promise.resolve(new Response('not found', { status: 404 }));
        },
      } as DurableObjectStub;
    },
  } as unknown as DurableObjectNamespace;

  const response = await handleReviewRouterRequest(request(), {
    ...auth,
    AI: workersAiBinding(async () => ({ choices: [] })),
    KANAREK_REVIEW_COOLDOWNS: namespace,
  });

  assert.equal(response?.status, 502);
  assert.deepEqual(cooldownCategories, ['network']);
});

test('review router skips every provider in a comma-separated exclusion sweep', async () => {
  const calls: string[] = [];
  const response = await handleReviewRouterRequest(new Request(endpoint, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${routerToken}`,
      'Content-Type': 'application/json',
      [REVIEW_PROVIDER_EXCLUDE_HEADER]: 'openrouter, ORCAROUTER,unknown',
    },
    body: JSON.stringify({
      model: 'kanarek-review-free',
      stream: false,
      messages: [{ role: 'user', content: 'review' }],
    }),
  }), {
    ...auth,
    OPENROUTER_API_KEY: 'openrouter-key',
    ORCAROUTER_API_KEY: 'orca-key',
    GROQ_API_KEY: 'groq-key',
  }, ((input: RequestInfo | URL) => {
    calls.push(String(input));
    return Promise.resolve(Response.json({
      model: 'groq/model',
      choices: [{ message: { role: 'assistant', content: '{}' } }],
    }));
  }) as typeof fetch);

  assert.equal(response?.status, 200);
  assert.equal(response?.headers.get('x-kanarek-review-provider'), 'groq');
  assert.equal(calls.length, 1);
  assert.match(calls[0] ?? '', /groq/);
});

test('cooldown store doubles repeat failures, caps them and forgets on success or age', async () => {
  const realNow = Date.now;
  let now = 1_000_000;
  Date.now = () => now;
  try {
    const store = new ReviewProviderCooldownStore(cooldownState());
    const call = (path: string, body?: unknown) => store.fetch(new Request(`https://review-cooldown.internal${path}`, {
      method: body === undefined && path === '/active' ? 'GET' : 'POST',
      headers: { 'content-type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }));
    const extend = async (durationMs = 60_000) => {
      const payload = (await (await call('/extend', { category: 'timeout', durationMs })).json()) as { until: number };
      return payload.until - now;
    };
    assert.equal(await extend(), 60_000);
    assert.equal(await extend(), 60_000, 'failures during an active cooldown are one strike');
    now += 61_000;
    assert.equal(((await (await call('/active')).json()) as { active: boolean }).active, false);
    assert.equal(await extend(), 120_000);
    now += 121_000;
    assert.equal(await extend(), 240_000);
    for (let index = 0; index < 12; index += 1) {
      now += 7 * 60 * 60_000;
      await extend();
    }
    assert.equal(await extend(), 6 * 60 * 60_000, 'escalation is capped');
    await call('/clear', {});
    assert.equal(await extend(), 60_000, 'success resets strikes');
    now += 61_000;
    assert.equal(await extend(), 120_000);
    now += 13 * 60 * 60_000;
    assert.equal(await extend(), 60_000, 'strikes age out');
  } finally {
    Date.now = realNow;
  }
});

test('a model that failed is skipped next time while its provider keeps serving', async () => {
  const cooldowns = cooldownNamespace();
  const models: unknown[] = [];
  const env = {
    ...auth,
    OPENROUTER_API_KEY: 'openrouter-key',
    KANAREK_REVIEW_OPENROUTER_MODELS: 'empty/free,live/free',
    KANAREK_REVIEW_COOLDOWNS: cooldowns,
  };
  const fetcher = ((_input: RequestInfo | URL, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body)) as { model?: unknown; models?: unknown };
    if (body.models) return Promise.resolve(new Response('fallback list rejected', { status: 400 }));
    models.push(body.model);
    return Promise.resolve(body.model === 'empty/free'
      ? Response.json({ choices: [{ message: { role: 'assistant', content: '' } }] })
      : Response.json({ choices: [{ message: { role: 'assistant', content: 'ok' } }] }));
  }) as typeof fetch;
  const body = { model: 'kanarek-review-free', stream: false, messages: [{ role: 'user', content: 'x' }] };
  assert.equal((await handleReviewRouterRequest(request(routerToken, body), env, fetcher))?.status, 200);
  assert.equal((await handleReviewRouterRequest(request(routerToken, body), env, fetcher))?.status, 200);
  assert.deepEqual(models, ['empty/free', 'live/free', 'live/free']);
  const provider = await cooldowns.get(cooldowns.idFromName('openrouter')).fetch('https://review-cooldown.internal/active');
  assert.equal(((await provider.json()) as { active: boolean }).active, false, 'provider itself never cooled down');
});

test('task model deadline reserves one more attempt', () => {
  assert.equal(modelAttemptTimeoutMs(60_000, 'review', true, 'aihubmix'), 60_000);
  assert.equal(modelAttemptTimeoutMs(360_000, 'review', true, 'aihubmix'), 300_000);
  assert.equal(modelAttemptTimeoutMs(360_000, 'review', true, 'openrouter'), 300_000);
  assert.equal(modelAttemptTimeoutMs(360_000, 'review', false, 'openrouter'), 360_000);
  assert.equal(modelAttemptTimeoutMs(1_500_000, 'shitpost', true, 'openrouter'), 1_500_000);
  assert.equal(modelAttemptTimeoutMs(1_500_000, 'shitpost', true, 'aihubmix'), 600_000);
  assert.equal(modelAttemptTimeoutMs(120_000, 'shitpost', true, 'aihubmix'), 105_000);
  assert.equal(modelAttemptTimeoutMs(10_000, 'quip', true, 'aihubmix'), 7_500);
  assert.equal(modelAttemptTimeoutMs(60_000, 'general', true, 'aihubmix'), 60_000);
  assert.equal(modelAttemptTimeoutMs(60_000, 'review', false, 'aihubmix'), 60_000);
  assert.equal(modelAttemptTimeoutMs(1_000, 'quip', true, 'openrouter'), 1_000);
  assert.equal(modelAttemptTimeoutMs(60_000, 'judge', true, 'openrouter'), 60_000);
});

test('OrcaRouter tries another model after a transport error', async () => {
  const models: string[] = [];
  const response = await handleReviewRouterRequest(request(routerToken, {
    model: 'kanarek-code-review-free',
    stream: false, messages: [{ role: 'user', content: 'review' }],
  }), { ...auth, ORCAROUTER_API_KEY: 'orca-key',
    KANAREK_REVIEW_ORCAROUTER_MODELS: 'broken-free,working-free' },
  ((_input: RequestInfo | URL, init?: RequestInit) => {
    const { model } = JSON.parse(String(init?.body)) as { model: string };
    models.push(model);
    return model === 'broken-free'
      ? Promise.reject(new Error('transport reset'))
      : Promise.resolve(Response.json({ choices: [{ message: { role: 'assistant', content: 'ok' } }] }));
  }) as typeof fetch);
  assert.equal(response?.status, 200);
  assert.equal(response?.headers.get('x-kanarek-review-provider'), 'orcarouter');
  assert.deepEqual(models, ['broken-free', 'working-free']);
});

test('local timeout reservation does not cool down a responsive model', async () => {
  const cooldowns = cooldownNamespace();
  const calls: string[] = [];
  const response = await handleReviewRouterRequest(request(routerToken, {
    model: 'kanarek-quip-free',
    stream: false, messages: [{ role: 'user', content: 'one short quip' }],
  }), {
    ...auth, ORCAROUTER_API_KEY: 'orca-key',
    KANAREK_REVIEW_ORCAROUTER_MODELS: 'slow-free,fast-free',
    KANAREK_REVIEW_FREE_PROBE_TIMEOUT_MS: '1000',
    KANAREK_REVIEW_COOLDOWNS: cooldowns,
  }, ((_input: RequestInfo | URL, init?: RequestInit) => {
    const { model } = JSON.parse(String(init?.body)) as { model: string };
    calls.push(model);
    if (model === 'slow-free') {
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          reject(new DOMException('local budget elapsed', 'AbortError'));
        }, { once: true });
      });
    }
    return Promise.resolve(Response.json({
      choices: [{ message: { role: 'assistant', content: 'ok' } }],
    }));
  }) as typeof fetch);
  assert.equal(response?.status, 200);
  assert.deepEqual(calls, ['slow-free', 'fast-free']);
  const cooldown = await cooldowns.get(cooldowns.idFromName('orcarouter#slow-free'))
    .fetch('https://review-cooldown.internal/active');
  assert.equal(((await cooldown.json()) as { active: boolean }).active, false);
});

test('AIHubMix moves past a model forbidden for its key', async () => {
  const models: unknown[] = [];
  const response = await handleReviewRouterRequest(request(), {
    ...auth, AIHUBMIX_API_KEY: 'aihubmix-key', KANAREK_REVIEW_AIHUBMIX_MODELS: 'locked-free,open-free',
  }, ((_input: RequestInfo | URL, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body)) as { model?: unknown };
    models.push(body.model);
    return Promise.resolve(body.model === 'locked-free'
      ? new Response('forbidden', { status: 403 })
      : Response.json({ choices: [{ message: { role: 'assistant', content: 'ok' } }] }));
  }) as typeof fetch);
  assert.equal(response?.status, 200);
  assert.deepEqual(models, ['locked-free', 'open-free']);
});

test('out-of-credit providers start at the longest base cooldown', async () => {
  const cooldowns = cooldownNamespace();
  const realNow = Date.now;
  const now = 5_000_000;
  Date.now = () => now;
  try {
    await handleReviewRouterRequest(request(routerToken, {
      model: 'kanarek-review-free', stream: false, messages: [{ role: 'user', content: 'x' }],
    }), { ...auth, ORCAROUTER_API_KEY: 'orca-key', KANAREK_REVIEW_COOLDOWNS: cooldowns },
    (() => Promise.resolve(new Response('payment required', { status: 402 }))) as typeof fetch);
    const active = await cooldowns.get(cooldowns.idFromName('orcarouter')).fetch('https://review-cooldown.internal/active');
    const payload = (await active.json()) as { active: boolean; until: number };
    assert.equal(payload.active, true);
    assert.equal(payload.until - now, 30 * 60_000);
  } finally {
    Date.now = realNow;
  }
});

test('a request-shape 400 never puts the model in cooldown', async () => {
  const cooldowns = cooldownNamespace();
  const models: unknown[] = [];
  const env = {
    ...auth,
    OLLAMA_API_KEY: 'ollama-key',
    KANAREK_REVIEW_OLLAMA_MODELS: 'big-model,small-model',
    KANAREK_REVIEW_COOLDOWNS: cooldowns,
  };
  let calls = 0;
  const fetcher = ((_input: RequestInfo | URL, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body)) as { model?: unknown };
    models.push(body.model);
    calls += 1;
    return Promise.resolve(calls === 1
      ? new Response(JSON.stringify({ error: { message: 'context length exceeded' } }), { status: 400 })
      : Response.json({ choices: [{ message: { role: 'assistant', content: 'ok' } }] }));
  }) as typeof fetch;
  const body = { model: 'kanarek-review-free', stream: false, messages: [{ role: 'user', content: 'x' }] };
  assert.equal((await handleReviewRouterRequest(request(routerToken, body), env, fetcher))?.status, 200);
  assert.equal((await handleReviewRouterRequest(request(routerToken, body), env, fetcher))?.status, 200);
  assert.deepEqual(models, ['big-model', 'small-model', 'big-model']);
});

test('a fallback chain never resends a cooled-down model', async () => {
  const cooldowns = cooldownNamespace();
  const sent: Array<{ model?: unknown; models?: unknown }> = [];
  const env = {
    ...auth,
    OPENROUTER_API_KEY: 'openrouter-key',
    KANAREK_REVIEW_OPENROUTER_MODELS: 'dead/free,live/free',
    KANAREK_REVIEW_COOLDOWNS: cooldowns,
  };
  const fetcher = ((_input: RequestInfo | URL, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body)) as { model?: unknown; models?: unknown };
    sent.push({ model: body.model, models: body.models });
    if (body.models) return Promise.resolve(new Response('fallback list rejected', { status: 400 }));
    return Promise.resolve(body.model === 'dead/free'
      ? new Response('model not found', { status: 404 })
      : Response.json({ choices: [{ message: { role: 'assistant', content: 'ok' } }] }));
  }) as typeof fetch;
  const body = { model: 'kanarek-review-free', stream: false, messages: [{ role: 'user', content: 'x' }] };
  assert.equal((await handleReviewRouterRequest(request(routerToken, body), env, fetcher))?.status, 200);
  sent.length = 0;
  assert.equal((await handleReviewRouterRequest(request(routerToken, body), env, fetcher))?.status, 200);
  assert.ok(sent.every((entry) => entry.model !== 'dead/free'), JSON.stringify(sent));
  assert.deepEqual(sent.map((entry) => entry.model), ['live/free']);
});

test('a chain whose fallbacks are all cooling is skipped, not sent as a duplicate primary', async () => {
  const cooldowns = cooldownNamespace();
  const sent: Array<{ model?: unknown; models?: unknown }> = [];
  const env = {
    ...auth,
    OPENROUTER_API_KEY: 'openrouter-key',
    KANAREK_REVIEW_OPENROUTER_MODELS: 'primary/free,dead/free',
    KANAREK_REVIEW_COOLDOWNS: cooldowns,
  };
  await cooldowns.get(cooldowns.idFromName('openrouter#dead/free')).fetch('https://review-cooldown.internal/extend', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ category: 'http_404', durationMs: 600_000 }),
  });
  const response = await handleReviewRouterRequest(request(routerToken, {
    model: 'kanarek-review-free', stream: false, messages: [{ role: 'user', content: 'x' }],
  }), env, ((_input: RequestInfo | URL, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body)) as { model?: unknown; models?: unknown };
    sent.push({ model: body.model, models: body.models });
    return Promise.resolve(new Response('model not found', { status: 404 }));
  }) as typeof fetch);
  assert.notEqual(response?.status, 200);
  assert.deepEqual(sent, [{ model: 'primary/free', models: undefined }], 'primary sent once');
});

test('OrcaRouter moves past a forbidden or empty pinned model', async () => {
  const models: unknown[] = [];
  const response = await handleReviewRouterRequest(request(routerToken, {
    model: 'kanarek-review-free', stream: false, messages: [{ role: 'user', content: 'x' }],
  }), {
    ...auth, ORCAROUTER_API_KEY: 'orca-key', KANAREK_REVIEW_ORCAROUTER_MODELS: 'locked/free,empty/free,live/free',
  }, ((_input: RequestInfo | URL, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body)) as { model?: unknown };
    models.push(body.model);
    if (body.model === 'locked/free') return Promise.resolve(new Response('forbidden', { status: 403 }));
    if (body.model === 'empty/free') {
      return Promise.resolve(Response.json({ choices: [{ message: { role: 'assistant', content: '' } }] }));
    }
    return Promise.resolve(Response.json({ choices: [{ message: { role: 'assistant', content: 'ok' } }] }));
  }) as typeof fetch);
  assert.equal(response?.status, 200);
  assert.equal(response?.headers.get('x-kanarek-review-provider'), 'orcarouter');
  assert.deepEqual(models, ['locked/free', 'empty/free', 'live/free']);
});

test('per-task Wrangler overrides beat built-in provider and model preferences', async () => {
  const models: string[] = [];
  const response = await handleReviewRouterRequest(request(routerToken, {
    model: 'kanarek-review',
    messages: [{ role: 'user', content: 'review' }],
  }), {
    ...auth,
    ORCAROUTER_API_KEY: 'orcarouter-key',
    OPENROUTER_API_KEY: 'openrouter-key',
    KANAREK_REVIEW_ROUTING: {
      providerOrders: { review: ['orcarouter', 'openrouter'] },
      taskModels: { orcarouter: { review: [
        'deepseek/deepseek-v4.1-flash-free', 'tencent/hy4-preview-free',
      ] } },
    },
    KANAREK_REVIEW_ORCAROUTER_MODELS: 'tencent/hy4-preview-free,deepseek/deepseek-v4.1-flash-free',
  }, ((_input: RequestInfo | URL, init?: RequestInit) => {
    models.push((JSON.parse(String(init?.body)) as { model: string }).model);
    return Promise.resolve(Response.json({ choices: [{ message: { role: 'assistant', content: 'ok' } }] }));
  }) as typeof fetch);
  assert.equal(response?.status, 200);
  assert.equal(response?.headers.get('x-kanarek-review-provider'), 'orcarouter');
  assert.equal(models[0], 'deepseek/deepseek-v4.1-flash-free');
});

test('configured general priorities apply when task overrides are missing', async () => {
  let chosenModel = '';
  const response = await handleReviewRouterRequest(request(routerToken, {
    model: 'kanarek-review',
    messages: [{ role: 'user', content: 'review' }],
  }), {
    ...auth,
    OPENROUTER_API_KEY: 'openrouter-key',
    ORCAROUTER_API_KEY: 'orca-key',
    KANAREK_REVIEW_PROVIDER_ORDER: 'orcarouter,openrouter',
    KANAREK_REVIEW_ROUTING: undefined,
    KANAREK_REVIEW_ORCAROUTER_MODELS: 'tencent/hy4-preview-free,deepseek/deepseek-v4.1-flash-free',
  }, ((_input: RequestInfo | URL, init?: RequestInit) => {
    chosenModel = String((JSON.parse(String(init?.body)) as { model?: string }).model);
    return Promise.resolve(Response.json({ choices: [{ message: { role: 'assistant', content: 'ok' } }] }));
  }) as typeof fetch);
  assert.equal(response?.status, 200);
  assert.equal(response?.headers.get('x-kanarek-review-provider'), 'orcarouter');
  assert.equal(chosenModel, 'tencent/hy4-preview-free');
});
test('task models precede deduplicated general models without appending legacy models', async () => {
  const models: string[] = [];
  const response = await handleReviewRouterRequest(request(routerToken, {
    model: 'kanarek-code-review-free',
    stream: false,
    messages: [{ role: 'user', content: 'review' }],
  }), {
    ...auth,
    OPENROUTER_API_KEY: 'openrouter-key',
    KANAREK_REVIEW_OPENROUTER_MODELS: 'legacy/free',
    KANAREK_REVIEW_ROUTING: {
      providerOrders: { review: ['openrouter'] },
      taskModels: { openrouter: { general: ['review-a/free', 'general/free', 'fourth/free'],
        review: ['review-a/free', 'review-b/free'] } },
    },
  }, ((_input: RequestInfo | URL, init?: RequestInit) => {
    models.push((JSON.parse(String(init?.body)) as { model: string }).model);
    return Promise.resolve(new Response('missing', { status: 404 }));
  }) as typeof fetch);
  assert.equal(response?.status, 502);
  assert.deepEqual(models, ['review-a/free', 'review-b/free', 'general/free']);
});

test('free request cap counts outbound calls, not cooled models, and advances to the next gateway', async () => {
  const cooldowns = cooldownNamespace();
  const models: string[] = [];
  const env = {
    ...auth,
    OPENROUTER_API_KEY: 'openrouter-key',
    ORCAROUTER_API_KEY: 'orca-key',
    KANAREK_REVIEW_COOLDOWNS: cooldowns,
    KANAREK_REVIEW_ROUTING: {
      providerOrders: { review: ['openrouter', 'orcarouter'] },
      taskModels: {
        openrouter: { review: ['cooled/free', 'a/free', 'b/free', 'c/free', 'd/free'] },
        orcarouter: { review: ['healthy/free'] },
      },
    },
  };
  await rememberProviderCooldown('openrouter#cooled/free', 'http_404', env, 60_000);
  const response = await handleReviewRouterRequest(request(routerToken, {
    model: 'kanarek-code-review-free', stream: false,
    messages: [{ role: 'user', content: 'review' }],
  }), env, ((_input: RequestInfo | URL, init?: RequestInit) => {
    const { model } = JSON.parse(String(init?.body)) as { model: string };
    models.push(model);
    return Promise.resolve(model === 'healthy/free'
      ? Response.json({ choices: [{ message: { role: 'assistant', content: 'ok' } }] })
      : new Response('missing', { status: 404 }));
  }) as typeof fetch);
  assert.equal(response?.status, 200);
  assert.deepEqual(models, ['a/free', 'b/free', 'c/free', 'healthy/free']);
  assert.equal(await cooldownActive(cooldowns, 'openrouter'), false);
});

test('an explicit empty task model list disables that gateway pool', async () => {
  const response = await handleReviewRouterRequest(request(routerToken, {
    model: 'kanarek-code-review-free', stream: false,
    messages: [{ role: 'user', content: 'review' }],
  }), {
    ...auth,
    OPENROUTER_API_KEY: 'openrouter-key',
    KANAREK_REVIEW_ROUTING: {
      providerOrders: { review: ['openrouter'] },
      taskModels: { openrouter: { review: [], general: ['general/free'] } },
    },
  }, (() => { throw new Error('disabled pool must not be called'); }) as typeof fetch);
  assert.equal(response?.status, 503);
});

test('missing task route inherits the explicit general provider and model queues', async () => {
  const models: string[] = [];
  const response = await handleReviewRouterRequest(request(routerToken, {
    model: 'kanarek-code-review-free',
    stream: false,
    messages: [{ role: 'user', content: 'review' }],
  }), {
    ...auth,
    OPENROUTER_API_KEY: 'openrouter-key',
    ORCAROUTER_API_KEY: 'orcarouter-key',
    KANAREK_REVIEW_ROUTING: {
      providerOrders: { general: ['openrouter'] },
      taskModels: { openrouter: { general: ['general-only/free'] } },
    },
  }, ((_input: RequestInfo | URL, init?: RequestInit) => {
    models.push((JSON.parse(String(init?.body)) as { model: string }).model);
    return Promise.resolve(Response.json({
      choices: [{ message: { role: 'assistant', content: 'ok' } }],
    }));
  }) as typeof fetch);
  assert.equal(response?.status, 200);
  assert.equal(response?.headers.get('x-kanarek-review-provider'), 'openrouter');
  assert.deepEqual(models, ['general-only/free']);
});

test('single-model 404 enters model cooldown without disabling unrelated provider models', async () => {
  const models: string[] = [];
  const env = {
    ...auth,
    OPENROUTER_API_KEY: 'openrouter-key',
    KANAREK_REVIEW_COOLDOWNS: cooldownNamespace(),
    KANAREK_REVIEW_ROUTING: {
      providerOrders: { review: ['openrouter'] },
      taskModels: { openrouter: { review: ['retired/free'] } },
    },
  };
  const fetcher = ((_input: RequestInfo | URL, init?: RequestInit) => {
    models.push((JSON.parse(String(init?.body)) as { model: string }).model);
    return Promise.resolve(new Response('missing', { status: 404 }));
  }) as typeof fetch;
  const call = () => handleReviewRouterRequest(request(routerToken, {
    model: 'kanarek-code-review-free',
    stream: false,
    messages: [{ role: 'user', content: 'review' }],
  }), env, fetcher);
  assert.equal((await call())?.status, 502);
  assert.equal((await call())?.status, 502);
  assert.deepEqual(models, ['retired/free']);
});

test('terminal OrcaRouter 403 cools the model instead of the gateway', async () => {
  const cooldowns = cooldownNamespace();
  const models: string[] = [];
  const env = {
    ...auth,
    ORCAROUTER_API_KEY: 'orca-key',
    KANAREK_REVIEW_COOLDOWNS: cooldowns,
    KANAREK_REVIEW_ROUTING: {
      providerOrders: { review: ['orcarouter'] },
      taskModels: { orcarouter: { review: ['locked/free'] } },
    },
  };
  const fetcher = ((_input: RequestInfo | URL, init?: RequestInit) => {
    models.push((JSON.parse(String(init?.body)) as { model: string }).model);
    return Promise.resolve(new Response('forbidden', { status: 403 }));
  }) as typeof fetch;
  const call = () => handleReviewRouterRequest(request(routerToken, {
    model: 'kanarek-code-review-free', stream: false, messages: [{ role: 'user', content: 'review' }],
  }), env, fetcher);
  assert.equal((await call())?.status, 502);
  assert.equal((await call())?.status, 502);
  assert.deepEqual(models, ['locked/free']);
  assert.equal(await cooldownActive(cooldowns, 'orcarouter'), false);
  assert.equal(await cooldownActive(cooldowns, 'orcarouter#locked/free'), true);
});

async function cooldownActive(namespace: DurableObjectNamespace, key: string): Promise<boolean> {
  const response = await namespace.get(namespace.idFromName(key)).fetch('https://review-cooldown.internal/active');
  return (await response.json() as { active: boolean }).active;
}

test('OpenRouter upstream 429 falls through without cooling the gateway', async () => {
  const cooldowns = cooldownNamespace();
  const models: string[] = [];
  const env = {
    ...auth,
    OPENROUTER_API_KEY: 'openrouter-key',
    KANAREK_REVIEW_COOLDOWNS: cooldowns,
    KANAREK_REVIEW_ROUTING: {
      providerOrders: { review: ['openrouter'] },
      taskModels: { openrouter: { review: ['busy/free', 'live/free'] } },
    },
  };
  const fetcher = ((_input: RequestInfo | URL, init?: RequestInit) => {
    const { model } = JSON.parse(String(init?.body)) as { model: string };
    models.push(model);
    return Promise.resolve(model === 'busy/free'
      ? Response.json({ error: { metadata: { limit_source: 'upstream_provider_shared_pool' } } }, {
          status: 429, headers: { 'x-ratelimit-limit': '50' },
        })
      : Response.json({ choices: [{ message: { role: 'assistant', content: 'ok' } }] }));
  }) as typeof fetch;
  const call = () => handleReviewRouterRequest(request(routerToken, {
    model: 'kanarek-code-review-free', stream: false, messages: [{ role: 'user', content: 'review' }],
  }), env, fetcher);
  assert.equal((await call())?.status, 200);
  assert.equal(await cooldownActive(cooldowns, 'openrouter'), false);
  assert.equal(await cooldownActive(cooldowns, 'openrouter#busy/free'), true);
  assert.equal((await call())?.status, 200);
  assert.deepEqual(models, ['busy/free', 'live/free', 'live/free']);
});

test('terminal OpenRouter upstream limits remain model-scoped across tasks', async () => {
  const cooldowns = cooldownNamespace();
  const models: string[] = [];
  const env = {
    ...auth,
    OPENROUTER_API_KEY: 'openrouter-key',
    KANAREK_REVIEW_COOLDOWNS: cooldowns,
    KANAREK_REVIEW_ROUTING: {
      providerOrders: { review: ['openrouter'], quip: ['openrouter'] },
      taskModels: { openrouter: { review: ['busy-a/free', 'busy-b/free'], quip: ['busy-c/free'] } },
    },
  };
  const fetcher = ((_input: RequestInfo | URL, init?: RequestInit) => {
    const { model } = JSON.parse(String(init?.body)) as { model: string };
    models.push(model);
    return Promise.resolve(model.startsWith('busy-')
      ? Response.json({ error: { message: 'Model temporarily rate-limited upstream' } }, { status: 429 })
      : Response.json({ choices: [{ message: { role: 'assistant', content: 'ok' } }] }));
  }) as typeof fetch;
  const call = (model: string) => handleReviewRouterRequest(request(routerToken, {
    model, stream: false, messages: [{ role: 'user', content: 'review' }],
  }), env, fetcher);
  assert.equal((await call('kanarek-quip-free'))?.status, 502);
  assert.equal(await cooldownActive(cooldowns, 'openrouter'), false);
  assert.equal(await cooldownActive(cooldowns, 'openrouter#busy-c/free'), true);
  assert.equal((await call('kanarek-code-review-free'))?.status, 502);
  assert.equal(await cooldownActive(cooldowns, 'openrouter'), false);
  for (const model of ['busy-a/free', 'busy-b/free']) {
    assert.equal(await cooldownActive(cooldowns, 'openrouter#' + model), true);
  }
  env.KANAREK_REVIEW_ROUTING.taskModels.openrouter.review.push('live/free');
  assert.equal((await call('kanarek-code-review-free'))?.status, 200);
  assert.deepEqual(models, ['busy-c/free', 'busy-a/free', 'busy-b/free', 'live/free']);
});

test('OpenRouter account quota stops the model sweep', async () => {
  const cooldowns = cooldownNamespace();
  let calls = 0;
  const env = {
    ...auth,
    OPENROUTER_API_KEY: 'openrouter-key',
    KANAREK_REVIEW_COOLDOWNS: cooldowns,
    KANAREK_REVIEW_ROUTING: {
      providerOrders: { review: ['openrouter'] },
      taskModels: { openrouter: { review: ['first/free', 'second/free'] } },
    },
  };
  const fetcher = (() => {
    calls++;
    return Promise.resolve(Response.json({
      error: { metadata: { limit_source: 'openrouter_free_daily' } },
    }, { status: 429 }));
  }) as typeof fetch;
  const call = () => handleReviewRouterRequest(request(routerToken, {
    model: 'kanarek-code-review-free', stream: false,
    messages: [{ role: 'user', content: 'review' }],
  }), env, fetcher);
  assert.equal((await call())?.status, 429);
  assert.equal(await cooldownActive(cooldowns, 'openrouter'), true);
  assert.equal(await cooldownActive(cooldowns, 'openrouter#first/free'), false);
  assert.equal((await call())?.status, 429);
  assert.equal(calls, 1);
});

test('Workers AI runs at its configured position ahead of HTTP providers', async () => {
  let httpCalls = 0;
  let aiCalls = 0;
  const response = await handleReviewRouterRequest(request(routerToken, {
    model: 'kanarek-review-free',
    stream: false,
    messages: [{ role: 'user', content: 'review' }],
  }), {
    ...auth,
    AI: workersAiBinding(async (model) => {
      aiCalls += 1;
      return { model, choices: [] };
    }),
    KANAREK_REVIEW_COOLDOWNS: cooldownNamespace(),
    OPENROUTER_API_KEY: 'openrouter-key',
    KANAREK_REVIEW_ROUTING: {
      providerOrders: { general: ['workers-ai', 'openrouter'] },
    },
  }, (() => {
    httpCalls += 1;
    return Promise.resolve(Response.json({ choices: [{ message: { role: 'assistant', content: 'ok' } }] }));
  }) as typeof fetch);
  assert.equal(response?.status, 200);
  assert.equal(response?.headers.get('x-kanarek-review-provider'), 'workers-ai');
  assert.equal(aiCalls, 1);
  assert.equal(httpCalls, 0);
});

test('Workers AI configured only for review is visible to pool health', async () => {
  const health = await reviewProviderPoolHealth({
    ...auth,
    AI: workersAiBinding(async () => ({})),
    KANAREK_REVIEW_COOLDOWNS: cooldownNamespace(),
    KANAREK_REVIEW_ROUTING: {
      providerOrders: { general: [], review: ['workers-ai'] },
    },
  });
  assert.equal(health.configured, 1);
  assert.equal(health.available, 1);
  assert.deepEqual(health.taskOrders.review, ['workers-ai']);
  assert.deepEqual(health.taskOrders.general, []);
});

test('Workers AI without a configured model cannot run', async () => {
  let runs = 0;
  const response = await handleReviewRouterRequest(request(), {
    ...auth,
    AI: workersAiBinding(async () => {
      runs += 1;
      return {};
    }),
    KANAREK_REVIEW_WORKERS_AI_MODEL: '',
    KANAREK_REVIEW_COOLDOWNS: cooldownNamespace(),
    KANAREK_REVIEW_ROUTING: { providerOrders: { general: ['workers-ai'] } },
  });
  assert.equal(response?.status, 503);
  assert.equal(runs, 0);
});

test('exhausted paid response names a provider that likely billed', () => {
  assert.equal(billedPaidProvider(['xai:invalid_response', 'deepseek:http_503']), 'xai');
  assert.equal(billedPaidProvider(['xai:http_429', 'deepseek:timeout']), 'deepseek');
  assert.equal(billedPaidProvider(['xai:http_429', 'deepseek:network']), null);
  assert.equal(billedPaidProvider(['vercel:invalid_response']), null);
});
