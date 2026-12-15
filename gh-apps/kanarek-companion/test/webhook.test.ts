import assert from 'node:assert/strict';
import test from 'node:test';
import { createHmac } from 'node:crypto';
import { hash } from '../src/companion/quip.ts';
import { GptomekWebhookJob } from '../src/gptomek/gptomek-webhook.ts';

import worker, {
  COMMENT_WINDOW_MS,
  REVIEW_THREAD_WINDOW_MS,
  CommentProbeLock,
  companionTargets,
  isCompanionEvent,
  readLimitedBody,
  repositoryAllowed,
  shouldCoalesceTarget,
  verifyWebhookSignature,
} from '../src/index.ts';

const env = {
  COMPANION_LOCK: {} as DurableObjectNamespace,
  GITHUB_APP_ID: '4472094',
  GITHUB_APP_SLUG: 'kanarek-companion',
  GITHUB_PRIVATE_KEY: 'configured-private-key',
  GITHUB_WEBHOOK_SECRET: 'test-secret',
  KANAREK_REPOSITORIES: 'trvny/trvny',
  KANAREK_QUIP_KV: {
    get: async () => null,
    put: async () => undefined,
  } as unknown as KVNamespace,
};

const testMetadata = {
  delivery: 'delivery-123',
  event: 'pull_request',
  action: 'opened',
  repository: 'trvny/trvny',
  installationId: 123,
};

test('allows owner repository wildcards without matching lookalike owners', () => {
  const wildcardEnv = { KANAREK_REPOSITORIES: 'trvny/*,travnie/*' };
  assert.equal(repositoryAllowed(wildcardEnv, 'trvny/trvny'), true);
  assert.equal(repositoryAllowed(wildcardEnv, 'trvny/feedseek'), true);
  assert.equal(repositoryAllowed(wildcardEnv, 'travnie/.github'), true);
  assert.equal(repositoryAllowed(wildcardEnv, 'travnie/Autka'), true);
  assert.equal(repositoryAllowed(wildcardEnv, 'trvny-evil/feedseek'), false);
  assert.equal(repositoryAllowed(wildcardEnv, 'travnie-evil/Autka'), false);
});

const controlEdit = {
  number: 176,
  pull_request: {
    body: '<!-- gptomek-command:dGVzdA -->',
    state: 'closed',
    user: { login: 'trvny' },
  },
};

test('validates the GitHub HMAC-SHA256 test vector', async () => {
  const payload = new TextEncoder().encode('Hello, World!').buffer;
  const signature =
    'sha256=757107ea0eb2509fc211221cce984b8a37570b6d7586c22c46f4379c8b043e17';

  assert.equal(
    await verifyWebhookSignature("It's a Secret to Everybody", signature, payload),
    true,
  );
  assert.equal(
    await verifyWebhookSignature(
      "It's a Secret to Everybody",
      signature,
      new TextEncoder().encode('tampered').buffer,
    ),
    false,
  );
});

test('stops reading when the body exceeds the limit', async () => {
  const oversized = new Request('https://example.test/webhooks/github', {
    method: 'POST',
    body: '12345',
  });
  assert.equal(await readLimitedBody(oversized, 4), null);

  const accepted = new Request('https://example.test/webhooks/github', {
    method: 'POST',
    body: '12345',
  });
  const body = await readLimitedBody(accepted, 5);
  assert.equal(new TextDecoder().decode(body ?? new ArrayBuffer(0)), '12345');
});

test('supports HEAD health probes', async () => {
  const response = await worker.fetch(
    new Request('https://example.test/health', { method: 'HEAD' }),
    env,
  );
  assert.equal(response.status, 200);
  assert.equal(await response.text(), '');
});

test('reports runtime readiness and optional integrations', async () => {
  const response = await worker.fetch(new Request('https://example.test/health'), env);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {
    ok: true,
    service: 'kanarek-companion',
    appId: '4472094',
    appSlug: 'kanarek-companion',
    webhookConfigured: true,
    privateKeyConfigured: true,
    installationAuthConfigured: true,
    companionLockConfigured: true,
    quipBankConfigured: true,
    aiConfigured: false,
  });
});

test('requires bearer auth before waking the GPTomek issue mailbox', async () => {
  const unauthorized = await worker.fetch(
    new Request('https://example.test/gptomek/wake', { method: 'POST' }),
    { ...env, GPTOMEK_WAKE_TOKEN: 'wake-secret' },
  );
  assert.equal(unauthorized.status, 401);

  let target: unknown;
  const authorized = await worker.fetch(
    new Request('https://example.test/gptomek/wake', {
      method: 'POST',
      headers: { authorization: 'Bearer wake-secret' },
    }),
    {
      ...env,
      GPTOMEK_INSTALLATION_ID: '152126523',
      GPTOMEK_WAKE_TOKEN: 'wake-secret',
      COMPANION_LOCK: {
        idFromName: (name: string) => name,
        get: () => ({
          fetch: async (_url: string, init?: RequestInit) => {
            target = JSON.parse(String(init?.body ?? '{}'));
            return Response.json({
              ok: true,
              result: {
                changed: true,
                commentId: null,
                quipSource: 'preset',
                state: 'gptomek-control',
              },
            });
          },
        }),
      } as unknown as DurableObjectNamespace,
    },
  );
  assert.equal(authorized.status, 200);
  assert.equal((await authorized.json() as { handled: boolean }).handled, true);
  assert.equal((target as { pullRequestNumber?: number }).pullRequestNumber, 203);
});

test('normalizes GPTomek wake transport failures to 502', async () => {
  const response = await worker.fetch(
    new Request('https://example.test/gptomek/wake', {
      method: 'POST',
      headers: { authorization: 'Bearer wake-secret' },
    }),
    {
      ...env,
      GPTOMEK_INSTALLATION_ID: '152126523',
      GPTOMEK_WAKE_TOKEN: 'wake-secret',
      COMPANION_LOCK: {
        idFromName: (name: string) => name,
        get: () => ({ fetch: async () => { throw new Error('transport down'); } }),
      } as unknown as DurableObjectNamespace,
    },
  );
  assert.equal(response.status, 502);
  assert.deepEqual(await response.json(), { ok: false, error: 'gptomek_wake_failed' });
});

test('health honors per-provider disable switches', async () => {
  const disabled = await worker.fetch(new Request('https://example.test/health'), {
    ...env,
    OPENAI_API_KEY: 'test',
    KANAREK_OPENAI_ENABLED: 'false',
  });
  assert.equal((await disabled.json() as { aiConfigured: boolean }).aiConfigured, false);

  const enabled = await worker.fetch(new Request('https://example.test/health'), {
    ...env,
    OPENAI_API_KEY: 'test',
    KANAREK_OPENAI_ENABLED: 'true',
  });
  assert.equal((await enabled.json() as { aiConfigured: boolean }).aiConfigured, true);
});

test('reports not ready without the webhook secret', async () => {
  const response = await worker.fetch(new Request('https://example.test/health'), {
    ...env,
    GITHUB_WEBHOOK_SECRET: '',
  });
  assert.equal(response.status, 503);
});

test('routes the PR and review events used by the companion', async () => {
  assert.equal(isCompanionEvent(testMetadata), true);
  assert.equal(
    isCompanionEvent(
      { ...testMetadata, action: 'labeled' },
      { label: { name: 'no-goblin' } },
    ),
    true,
  );
  assert.equal(
    isCompanionEvent(
      { ...testMetadata, action: 'unlabeled' },
      { label: { name: 'NO-GOBLIN' } },
    ),
    true,
  );
  assert.equal(
    isCompanionEvent(
      { ...testMetadata, action: 'labeled' },
      { label: { name: 'bug' } },
    ),
    false,
  );
  assert.equal(isCompanionEvent({ ...testMetadata, action: 'assigned' }), false);
  assert.deepEqual(
    await companionTargets(testMetadata, { number: 156 }, env),
    [
      {
        delivery: 'delivery-123',
        installationId: 123,
        pullRequestNumber: 156,
        repository: 'trvny/trvny',
        sourceEvent: 'pull_request',
      },
    ],
  );
  assert.deepEqual(
    await companionTargets(
      { ...testMetadata, repository: 'someone/else' },
      { number: 156 },
      env,
    ),
    [],
  );
});

test('routes resolved and reopened review threads directly to the affected PR', async () => {
  const event = 'pull_request_review_thread';
  const payload = { pull_request: { number: 289 }, thread: { id: 1 } };
  for (const action of ['resolved', 'unresolved']) {
    const metadata = { ...testMetadata, event, action };
    assert.equal(isCompanionEvent(metadata, payload), true);
    const targets = await companionTargets(metadata, payload, env);
    assert.deepEqual(targets, [{
      delivery: 'delivery-123',
      installationId: 123,
      pullRequestNumber: 289,
      repository: 'trvny/trvny',
      sourceEvent: event,
    }]);
    assert.equal(shouldCoalesceTarget(targets[0]), true);
    assert.deepEqual(await companionTargets(metadata, {}, env), []);
  }
  assert.equal(isCompanionEvent({ ...testMetadata, event, action: 'edited' }, payload), false);
});

test('review-thread bursts share an expedited, non-sliding companion alarm', async () => {
  const values = new Map<string, unknown>();
  let alarm: number | null = null;
  let alarmWrites = 0;
  const storage = {
    get: async (key: string) => values.get(key),
    put: async (entries: Record<string, unknown> | string, value?: unknown) => {
      if (typeof entries === 'string') values.set(entries, value);
      else for (const [key, entry] of Object.entries(entries)) values.set(key, entry);
    },
    delete: async (keys: string[]) => { for (const key of keys) values.delete(key); },
    getAlarm: async () => alarm,
    setAlarm: async (at: number) => { alarm = at; alarmWrites += 1; },
    deleteAlarm: async () => { alarm = null; },
  };
  let refreshes = 0;
  class TestLock extends CommentProbeLock {
    protected override async refresh() {
      refreshes += 1;
      return { changed: true, commentId: 1, quipSource: 'preset' as const, state: 'test' };
    }
  }
  const lock = new TestLock({ storage } as unknown as DurableObjectState, env);
  const send = async (delivery: string, sourceEvent: string) => {
    const response = await lock.fetch(new Request('https://internal/refresh', {
      method: 'POST',
      body: JSON.stringify({
        delivery, sourceEvent, installationId: 123,
        repository: 'trvny/trvny', pullRequestNumber: 289,
      }),
    }));
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { ok: true, duplicate: false, queued: true });
  };

  const start = Date.now();
  await send('ci', 'check_run');
  assert.ok(alarm! >= start + 600_000);
  assert.ok(alarm! <= Date.now() + 600_000);
  assert.equal(REVIEW_THREAD_WINDOW_MS, 15_000);
  const threadStart = Date.now();
  await send('thread-0', 'pull_request_review_thread');
  const expedited = alarm;
  assert.ok(expedited! >= threadStart + 15_000);
  assert.ok(expedited! <= Date.now() + 15_000);
  await Promise.all(Array.from({ length: 30 }, (_, i) =>
    send('thread-' + (i + 1), 'pull_request_review_thread')));
  await send('ci-later', 'check_run');
  assert.equal(alarm, expedited);
  assert.equal(alarmWrites, 2);
  assert.equal((values.get('pending-deliveries') as string[]).length, 33);
  assert.equal(refreshes, 0);
  alarm = null;
  await lock.alarm();
  assert.equal(refreshes, 1);
  assert.equal(values.has('pending-target'), false);
  assert.equal(values.has('pending-deliveries'), false);
  assert.equal((values.get('processed-deliveries') as string[]).length, 33);
  await lock.alarm();
  assert.equal(refreshes, 1);
});

test('evidence continuations keep deliveries pending across alarm restarts', async () => {
  const values = new Map<string, unknown>();
  let alarm: number | null = null;
  let refreshes = 0;
  const partitionModes: boolean[] = [];
  const storage = {
    get: async (key: string) => values.get(key),
    put: async (entries: Record<string, unknown> | string, value?: unknown) => {
      if (typeof entries === 'string') values.set(entries, value);
      else for (const [key, entry] of Object.entries(entries)) values.set(key, entry);
    },
    delete: async (keys: string[] | string) => { for (const key of typeof keys === 'string' ? [keys] : keys) values.delete(key); },
    getAlarm: async () => alarm,
    setAlarm: async (at: number) => { alarm = at; },
    deleteAlarm: async () => { alarm = null; },
  };
  class TestLock extends CommentProbeLock {
    protected override async refresh(_target: unknown, partitioned = false) {
      partitionModes.push(partitioned);
      refreshes += 1;
      return refreshes < 3
        ? { changed: false, commentId: null, quipSource: 'preset' as const, state: refreshes === 1 ? 'file-evidence-pending' : 'evidence-pending' }
        : { changed: true, commentId: 1, quipSource: 'preset' as const, state: 'ready' };
    }
  }
  const lock = () => new TestLock({ storage } as unknown as DurableObjectState, env);
  const send = async (delivery: string, sourceEvent: string) => lock().fetch(new Request('https://internal/refresh', {
    method: 'POST',
    body: JSON.stringify({ delivery, sourceEvent, installationId: 123, repository: 'trvny/trvny', pullRequestNumber: 289 }),
  }));
  await send('ci', 'check_run');
  const started = Date.now();
  const first = await send('review', 'review_job');
  assert.equal(first.status, 200);
  assert.equal((await first.json() as { queued: boolean }).queued, true);
  assert.equal(refreshes, 1);
  assert.equal(values.has('processed-deliveries'), false);
  assert.deepEqual(values.get('pending-deliveries'), ['review', 'ci']);
  assert.notEqual(alarm, null);
  assert.ok(alarm! >= started + 5_000 && alarm! <= Date.now() + 5_000);
  await send('thread', 'pull_request_review_thread');
  alarm = null;
  await lock().alarm();
  assert.equal(refreshes, 2);
  assert.equal(values.has('processed-deliveries'), false);
  assert.deepEqual(values.get('pending-deliveries'), ['thread', 'review', 'ci']);
  assert.notEqual(alarm, null);
  alarm = null;
  await lock().alarm();
  assert.equal(refreshes, 3);
  assert.deepEqual(partitionModes, [false, false, true]);
  assert.equal(values.has('companion-partition-evidence'), false);
  assert.equal(values.has('pending-target'), false);
  assert.equal(values.has('pending-deliveries'), false);
  assert.deepEqual(values.get('processed-deliveries'), ['thread', 'review', 'ci']);
});

test('standalone review refresh failure retains a wake and retry target', async () => {
  const values = new Map<string, unknown>();
  let alarm: number | null = null;
  let refreshes = 0;
  const storage = {
    get: async (key: string) => values.get(key),
    put: async (entries: Record<string, unknown> | string, value?: unknown) => {
      if (typeof entries === 'string') values.set(entries, value);
      else for (const [key, entry] of Object.entries(entries)) values.set(key, entry);
    },
    delete: async (keys: string[] | string) => { for (const key of typeof keys === 'string' ? [keys] : keys) values.delete(key); },
    getAlarm: async () => alarm,
    setAlarm: async (at: number) => { alarm = at; },
    deleteAlarm: async () => { alarm = null; },
  };
  class TestLock extends CommentProbeLock {
    protected override async refresh() {
      refreshes += 1;
      if (refreshes === 1) throw new Error('HTTP 502');
      return { changed: false, commentId: null, quipSource: 'preset' as const, state: 'file-evidence-pending' };
    }
  }
  const lock = () => new TestLock({ storage } as unknown as DurableObjectState, env);
  const send = (delivery: string) => lock().fetch(new Request('https://internal/refresh', {
    method: 'POST',
    body: JSON.stringify({ delivery, sourceEvent: 'review_job', installationId: 123, repository: 'trvny/trvny', pullRequestNumber: 289 }),
  }));
  const started = Date.now();
  const response = await send('review');
  assert.equal(response.status, 502);
  assert.notEqual(alarm, null);
  assert.ok(alarm! >= started + 30_000 && alarm! <= Date.now() + 30_000);
  assert.deepEqual(values.get('pending-deliveries'), ['review']);
  assert.equal(values.has('processed-deliveries'), false);
  // A branch that keeps changing cannot extend the attempt cap.
  for (let i = 0; i < 13; i += 1) {
    alarm = null;
    await lock().alarm();
  }
  assert.equal(refreshes, 13);
  assert.equal(alarm, null);
  assert.equal(values.has('pending-target'), false);
  assert.equal(values.has('companion-file-scan-attempts'), false);
  assert.equal(values.has('companion-file-scan-v1'), false);
  assert.deepEqual(values.get('processed-deliveries'), ['review']);
  assert.equal(values.has('companion-refresh-attempts'), false);
});

test('ordinary refresh retries have their own bounded counter and new deliveries recover', async () => {
  const values = new Map<string, unknown>();
  let alarm: number | null = null;
  let refreshes = 0;
  let failing = true;
  let failCompletion = false;
  let failedBatch = false;
  let pairedDeletes = 0;
  const storage = {
    get: async (key: string) => values.get(key),
    put: async (entries: Record<string, unknown> | string, value?: unknown) => {
      // Model a failed implicit storage commit. The paired delete must
      // join this batch before either write is awaited.
      if (failCompletion && entries === 'processed-deliveries') {
        failedBatch = true;
        // Close the implicit batch at the next microtask boundary.
        queueMicrotask(() => { failedBatch = false; });
        throw new Error('terminal storage commit failed');
      }
      if (typeof entries === 'string') values.set(entries, value);
      else for (const [key, entry] of Object.entries(entries)) values.set(key, entry);
    },
    delete: async (keys: string[] | string) => {
      if (failedBatch) {
        pairedDeletes += 1;
        throw new Error('terminal storage commit failed');
      }
      for (const key of typeof keys === 'string' ? [keys] : keys) values.delete(key);
    },
    getAlarm: async () => alarm,
    setAlarm: async (at: number) => { alarm = at; },
    deleteAlarm: async () => { alarm = null; },
  };
  class TestLock extends CommentProbeLock {
    protected override async refresh() {
      refreshes += 1;
      if (failing) throw new Error('HTTP 502');
      return { changed: true, commentId: 1, quipSource: 'preset' as const, state: 'ready' };
    }
  }
  const lock = () => new TestLock({ storage } as unknown as DurableObjectState, env);
  const send = (delivery: string) => lock().fetch(new Request('https://internal/refresh', {
    method: 'POST',
    body: JSON.stringify({ delivery, sourceEvent: 'check_run', installationId: 123, repository: 'trvny/trvny', pullRequestNumber: 289 }),
  }));
  await send('ci');
  for (let i = 0; i < 6; i += 1) {
    alarm = null;
    await lock().alarm();
    assert.notEqual(alarm, null);
    assert.equal(values.has('companion-file-scan-attempts'), false);
    assert.equal(values.get('companion-refresh-attempts'), i + 1);
    assert.equal(values.has('processed-deliveries'), false);
  }
  failCompletion = true;
  alarm = null;
  await lock().alarm();
  assert.equal(refreshes, 6);
  assert.notEqual(alarm, null);
  assert.equal(values.get('companion-refresh-attempts'), 6);
  assert.deepEqual(values.get('companion-attempted-deliveries'), [await hash('ci')]);
  assert.equal(values.has('processed-deliveries'), false);
  assert.equal(pairedDeletes, 1, 'terminal delete must join the failing put before an await');
  failCompletion = false;
  alarm = null;
  await lock().alarm();
  assert.equal(refreshes, 6);
  assert.equal(alarm, null);
  assert.equal(values.has('pending-target'), false);
  assert.equal(values.has('companion-refresh-attempts'), false);
  failing = false;
  await send('next-ci');
  alarm = null;
  await lock().alarm();
  assert.equal(refreshes, 7);
  assert.equal(alarm, null);
  assert.deepEqual(values.get('processed-deliveries'), ['next-ci', 'ci']);
});

test('new delivery after retry exhaustion gets a fresh attempt before cleanup', async () => {
  const values = new Map<string, unknown>();
  let alarm: number | null = null;
  let refreshes = 0;
  let failing = true;
  const storage = {
    get: async (key: string) => values.get(key),
    put: async (entries: Record<string, unknown> | string, value?: unknown) => {
      if (typeof entries === 'string') values.set(entries, value);
      else for (const [key, entry] of Object.entries(entries)) values.set(key, entry);
    },
    delete: async (keys: string[] | string) => { for (const key of typeof keys === 'string' ? [keys] : keys) values.delete(key); },
    getAlarm: async () => alarm,
    setAlarm: async (at: number) => { alarm = at; },
    deleteAlarm: async () => { alarm = null; },
  };
  class TestLock extends CommentProbeLock {
    protected override async refresh() {
      refreshes += 1;
      if (failing) throw new Error('HTTP 502');
      return { changed: true, commentId: 1, quipSource: 'preset' as const, state: 'ready' };
    }
  }
  const lock = () => new TestLock({ storage } as unknown as DurableObjectState, env);
  const send = (delivery: string, sourceEvent = 'check_run') => lock().fetch(new Request('https://internal/refresh', {
    method: 'POST',
    body: JSON.stringify({ delivery, sourceEvent, installationId: 123, repository: 'trvny/trvny', pullRequestNumber: 289 }),
  }));
  await send('ci');
  for (let i = 0; i < 6; i += 1) {
    alarm = null;
    await lock().alarm();
  }
  assert.equal(refreshes, 6);
  assert.deepEqual(values.get('companion-attempted-deliveries'), [await hash('ci')]);
  failing = false;
  await send('new-ci');
  alarm = null;
  await lock().alarm();
  assert.equal(refreshes, 7);
  assert.equal(alarm, null);
  assert.equal(values.has('companion-attempted-deliveries'), false);
  assert.deepEqual(values.get('processed-deliveries'), ['new-ci', 'ci']);

  // Immediate successful review completion must cancel its recovery wake.
  const response = await send('review-complete', 'review_job');
  assert.equal(response.status, 200);
  assert.equal(refreshes, 8);
  assert.equal(alarm, null);
  assert.equal(values.has('pending-target'), false);

  // An ID evicted from the 64-item pending queue is still attempted.
  failing = true;
  await send('old-ci');
  alarm = null;
  await lock().alarm();
  for (let i = 0; i < 64; i += 1) await send('burst-' + i);
  assert.equal((values.get('pending-deliveries') as string[]).includes('old-ci'), false);
  for (let i = 0; i < 5; i += 1) {
    alarm = null;
    await lock().alarm();
  }
  assert.equal(refreshes, 14);
  assert.ok((values.get('companion-attempted-deliveries') as string[]).includes(await hash('old-ci')));
  await send('old-ci');
  alarm = null;
  await lock().alarm();
  assert.equal(refreshes, 14);
  assert.equal(alarm, null);
  assert.equal(values.has('companion-attempted-deliveries'), false);

  // A full history cannot prove that an absent fingerprint is new.
  await send('saturated');
  values.set('companion-refresh-attempts', 6);
  values.set('companion-attempted-deliveries', Array.from({ length: 4_096 }, (_, i) => i.toString(16).padStart(16, '0')));
  alarm = null;
  await lock().alarm();
  assert.equal(refreshes, 14);
  assert.equal(values.has('companion-attempted-deliveries'), false);
  assert.equal(alarm, null);
});

test('coalesces normal companion activity into ten-minute refresh windows', () => {
  const target = {
    delivery: 'delivery-123',
    installationId: 123,
    pullRequestNumber: 156,
    repository: 'trvny/trvny',
    sourceEvent: 'check_run',
  };
  assert.equal(COMMENT_WINDOW_MS, 10 * 60 * 1_000);
  for (const sourceEvent of [
    'check_run',
    'check_suite',
    'status',
    'workflow_run',
    'pull_request',
    'pull_request_review',
  ]) {
    assert.equal(shouldCoalesceTarget({ ...target, sourceEvent }), true);
  }
  assert.equal(
    shouldCoalesceTarget({ ...target, sourceEvent: 'issues' }),
    false,
  );
  assert.equal(
    shouldCoalesceTarget({ ...target, sourceEvent: 'review_job' }),
    false,
  );
  assert.equal(
    shouldCoalesceTarget({
      ...target,
      pullRequestNumber: 176,
      sourceEvent: 'pull_request',
    }),
    false,
  );
  assert.equal(shouldCoalesceTarget({
    ...target,
    pullRequestNumber: 176,
    sourceEvent: 'pull_request_review_thread',
  }), true);
});

test('routes only marked edits of the GPTomek control mailbox', async () => {
  const edited = { ...testMetadata, action: 'edited' };
  assert.equal(isCompanionEvent(edited, controlEdit), true);
  assert.equal(
    isCompanionEvent(edited, {
      ...controlEdit,
      number: 177,
    }),
    false,
  );
  assert.equal(
    isCompanionEvent(edited, {
      ...controlEdit,
      pull_request: { ...controlEdit.pull_request, body: 'idle' },
    }),
    false,
  );
  assert.equal(
    isCompanionEvent(edited, {
      ...controlEdit,
      pull_request: {
        ...controlEdit.pull_request,
        user: { login: 'someone' },
      },
    }),
    false,
  );
  assert.deepEqual(
    await companionTargets(edited, controlEdit, env),
    [
      {
        delivery: 'delivery-123',
        installationId: 123,
        pullRequestNumber: 176,
        repository: 'trvny/trvny',
        sourceEvent: 'pull_request',
      },
    ],
  );
});


test('direct ingress verifies separate HMAC, scopes created commands and defaults to standby', async () => {
  const now = new Date().toISOString();
  const payload = {
    action: 'created', repository: { full_name: 'trvny/trvny' },
    installation: { id: 123 }, sender: { login: 'trvny' },
    issue: { number: 203, state: 'open', user: { login: 'trvny' } },
    comment: { id: 777, user: { login: 'trvny' }, created_at: now, updated_at: now,
      body: '\x60\x60\x60gptomek\n{}\n\x60\x60\x60' },
  };
  const queued: unknown[] = [];
  const config = {
    ...env, GPTOMEK_WEBHOOK_SECRET: 'separate-secret', GPTOMEK_INSTALLATION_ID: '123',
    GPTOMEK_WEBHOOK_JOBS: {
      idFromName: (name: string) => name,
      get: () => ({ fetch: async (_url: string, init: RequestInit) => {
        queued.push(JSON.parse(String(init.body)));
        return Response.json({ ok: true });
      } }),
    } as unknown as DurableObjectNamespace,
  };
  const send = (value: unknown, event = 'issue_comment', secret = 'separate-secret', primary = true) => {
    const body = JSON.stringify(value);
    const signature = createHmac('sha256', secret).update(body).digest('hex');
    return worker.fetch(new Request('https://example.test/webhooks/gptomek', {
      method: 'POST', body, headers: { 'x-github-event': event, 'x-hub-signature-256': 'sha256=' + signature },
    }), { ...config, GPTOMEK_WEBHOOK_PRIMARY: primary ? 'true' : undefined });
  };
  assert.equal((await send(payload, 'issue_comment', 'test-secret')).status, 401);
  assert.equal((await send({}, 'ping', 'separate-secret', false)).status, 200);
  assert.equal((await send(payload, 'issue_comment', 'separate-secret', false)).status, 202);
  for (const value of [
    { ...payload, action: 'edited' }, { ...payload, installation: { id: 456 } },
    { ...payload, issue: { ...payload.issue, number: 204 } },
    { ...payload, sender: { login: 'other' } },
    { ...payload, comment: { ...payload.comment, body: 'ordinary comment' } },
    { ...payload, comment: { ...payload.comment, updated_at: '2000-01-01T00:00:00Z' } },
  ]) assert.equal((await send(value)).status, 202);
  assert.equal(queued.length, 0);
  assert.deepEqual(await (await send(payload)).json(), { accepted: true, queued: true, duplicate: false });
  assert.equal(queued.length, 1);
  assert.deepEqual(queued[0], { commentId: 777, installationId: 123,
    bodySha256: (await import('node:crypto')).createHash('sha256').update(payload.comment.body).digest('hex') });
});

test('webhook job persists before ACK, retries transport and separates acknowledged cleanup', async () => {
  const data = new Map<string, unknown>();
  let alarm: number | null = null;
  const storage = {
    get: async (key: string) => data.get(key),
    put: async (key: string, value: unknown) => { data.set(key, value); },
    delete: async (key: string) => data.delete(key),
    setAlarm: async (at: number) => { alarm = at; },
  };
  const calls: Array<{ cleanupComment: boolean; expectedCommentBodySha256: string }> = [];
  const config = {
    ...env,
    COMPANION_LOCK: {
      idFromName: (name: string) => name,
      get: () => ({ fetch: async (_url: string, init: RequestInit) => {
        const target = JSON.parse(String(init.body));
        calls.push(target);
        assert.ok((data.get('job') as { attempts: number }).attempts > 0);
        if (calls.length === 1) return Response.json({ ok: false }, { status: 502 });
        return Response.json({ ok: true, result: {
          state: 'gptomek-comment-ok', commentCleanup: target.cleanupComment ? 'deleted' : null,
        } });
      } }),
    } as unknown as DurableObjectNamespace,
  };
  const make = () => new GptomekWebhookJob({ storage } as unknown as DurableObjectState, config);
  const request = () => new Request('https://internal/enqueue', {
    method: 'POST', body: JSON.stringify({ commentId: 777, installationId: 123, bodySha256: 'a'.repeat(64) }),
  });
  assert.equal((await make().fetch(request())).status, 200);
  assert.notEqual(alarm, null);
  assert.equal(calls.length, 0);
  assert.deepEqual(await (await make().fetch(request())).json(), { ok: true, duplicate: true });
  assert.equal((await make().fetch(new Request('https://internal/enqueue', {
    method: 'POST', body: JSON.stringify({ commentId: 777, installationId: 123, bodySha256: 'b'.repeat(64) }),
  }))).status, 409);
  await make().alarm();
  assert.equal((data.get('job') as { phase: string }).phase, 'execute');
  await make().alarm();
  assert.equal((data.get('job') as { phase: string }).phase, 'cleanup');
  await make().alarm();
  assert.equal((data.get('job') as { phase: string }).phase, 'done');
  assert.deepEqual(calls.map(c => c.cleanupComment), [false, false, true]);
  assert.ok(calls.every(c => c.expectedCommentBodySha256 === 'a'.repeat(64)));
  // Simulate restart after the last charged attempt, before result persistence.
  data.set('job', { ...(data.get('job') as object), phase: 'execute', attempts: 7 });
  await make().alarm();
  assert.equal((data.get('job') as { phase: string }).phase, 'stopped');
  assert.equal(calls.length, 3);
});
