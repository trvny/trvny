import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import { onRequest } from '../functions/_middleware.js';
import { getDigestPosts, latestFirst } from '../functions/_shared/digests.js';
import { digestApi, parseDigestEnvelope, renderDigestMarkdown, listPublishedIssues, getPublishedIssue } from '../functions/_shared/digest-runtime.js';

const schema = await readFile(new URL('../worker/migrations/0001_coczydziennik.sql', import.meta.url), 'utf8');
const activeDateSchema = await readFile(new URL('../worker/migrations/0002_active_digest_date.sql', import.meta.url), 'utf8');
const payload = {date:'2026-12-06',title:'News',description:'Summary',markdown:'## AI i technologie\n\n[Source](https://example.com)'};

function fixture() {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec(schema);
  sqlite.exec(activeDateSchema);
  const db = { prepare(sql) {
    const stmt = sqlite.prepare(sql);
    let args = [];
    return {
      bind(...values) { args = values; return this; },
      async first() { return stmt.get(...args) || null; },
      async all() { return { results: stmt.all(...args) }; },
      async run() { return { meta: stmt.run(...args) }; },
    };
  }};
  const env = {DIGEST_DB:db,DIGEST_SUBMIT_TOKEN:'guest',DIGEST_PUBLISH_TOKEN:'owner',
    ASSETS:{fetch:async()=>Response.json([{id:'2026-11-02'}])}};
  async function call(path, token, body, method = 'POST') {
    const response = await digestApi({env,request:new Request('https://bartek.lol/api/przeglad/'+path, {
      method,headers:{authorization:'Bearer '+token,'content-type':'application/json'},
      ...(body === undefined ? {} : {body:JSON.stringify(body)}),
    })});
    return { status:response.status, data:await response.json() };
  }
  return {env,call,sqlite};
}

test('envelope validation and safe GFM rendering',()=>{
  const {markdown,...meta}=payload;
  const envelope='coczydziennik-v1\n'+JSON.stringify(meta)+'\n---\n'+markdown;
  assert.deepEqual(parseDigestEnvelope('text/markdown',envelope).value,payload);
  assert.equal(parseDigestEnvelope('text/plain','coczydziennik-v1\nnull\n---\ntext').ok,false);
  assert.equal(parseDigestEnvelope('application/json',JSON.stringify({...payload,date:'2026-02-31'})).ok,false);
  assert.equal(parseDigestEnvelope('application/json',JSON.stringify({...payload,markdown:'   '})).ok,false);
  const html=renderDigestMarkdown('<script>alert(1)</script>\n\n[x](javascript:alert%281%29)\n\n| A | B |\n|---|---|\n| 1 | 2 |');
  assert.doesNotMatch(html,/<script|href="javascript:/i);
  assert.match(html,/<table>/);
  assert.doesNotMatch(renderDigestMarkdown('![Example](https://example.com/image.png)'),/<img/i);
  assert.match(renderDigestMarkdown('[![Cover](https://example.com/cover.png)](https://example.com/article)'), /<a href="https:\/\/example\.com\/article">Cover<\/a>/);
  assert.equal(parseDigestEnvelope('application/json',JSON.stringify({...payload,title:'🌍'.repeat(160)})).ok,true);
});

test('scoped credentials, moderation privacy, idempotency, date uniqueness',async()=>{
  const {env,call,sqlite}=fixture();
  try {
    assert.equal((await call('publish','guest',payload)).status,401);
    assert.equal((await call('submissions','bad',payload)).status,401);
    const draft=await call('submissions','guest',payload);
    assert.equal(draft.status,201);
    assert.equal(draft.data.status,'pending');
    assert.equal((await call('submissions','guest',payload)).data.id,draft.data.id);
    assert.equal((await call('submissions','guest',{...payload,title:'Other'})).status,409);
    assert.deepEqual(await listPublishedIssues(env),[]);
    assert.equal(await getPublishedIssue(env,payload.date),null);
    assert.equal((await call('submissions','guest',undefined,'GET')).status,401);
    const item='submissions/'+draft.data.id;
    assert.equal((await call(item,'owner',undefined,'GET')).data.submission.markdown,payload.markdown);
    assert.equal((await call(item+'/approve','owner')).status,200);
    assert.equal((await call(item+'/reject','owner')).status,409);
    assert.equal((await call('publish','owner',payload)).data.id,draft.data.id);
    assert.equal((await call('publish','owner',{...payload,title:'Different'})).status,409);
    assert.equal((await call('publish','owner',{...payload,date:'2026-11-02'})).status,409);
    const issue=await getPublishedIssue(env,payload.date);
    assert.equal(issue.markdown,payload.markdown);
    const list=await listPublishedIssues(env);
    assert.equal(list.length,1);
    assert.deepEqual(list[0].topics,['ai']);
    assert.equal('markdown' in list[0],false);
    assert.equal((await call('submissions','owner',undefined,'GET')).data.submissions.length,0);
    const direct=await call('publish','owner',{...payload,date:'2026-12-07'});
    assert.equal(direct.status,201);
    assert.equal(direct.data.status,'published');
    const pending=await call('submissions','guest',{...payload,date:'2026-12-08'});
    assert.equal((await call('submissions/'+pending.data.id+'/reject','owner')).status,200);
    assert.equal((await call('submissions/'+pending.data.id+'/approve','owner')).status,409);
    assert.equal((await listPublishedIssues(env)).length,2);
    const next = {...payload,date:'2026-12-09'};
    const reserved = await call('submissions','guest',next);
    assert.equal((await call('publish','owner',next)).data.id,reserved.data.id);
    assert.equal((await call('publish','owner',next)).data.status,'published');
    assert.equal((await call('submissions','guest',{...next,title:'Other'})).status,409);
  } finally { sqlite.close(); }
});

test('static index outage prevents publication and missing owner secret fails closed',async()=>{
  const {env,call,sqlite}=fixture();
  try {
    env.ASSETS.fetch=async()=>new Response(null,{status:503});
    assert.equal((await call('publish','owner',payload)).status,503);
    env.DIGEST_PUBLISH_TOKEN='';
    assert.equal((await call('submissions','guest',payload)).status,503);
  } finally { sqlite.close(); }
});

test('public OpenAPI declares all routes, scopes and a valid envelope', async () => {
  const spec = JSON.parse(await readFile(new URL('../astro/public/przeglad/openapi.json', import.meta.url), 'utf8'));
  assert.equal(spec.openapi, '3.1.0');
  const submit = spec.paths['/api/przeglad/submissions'];
  assert.deepEqual(submit.post.security, [{guestToken:[]},{ownerToken:[]}]);
  assert.deepEqual(submit.get.security, [{ownerToken:[]}]);
  assert.deepEqual(spec.paths['/api/przeglad/publish'].post.security, [{ownerToken:[]}]);
  const envelope = submit.post.requestBody.content['text/markdown'].example;
  assert.equal(parseDigestEnvelope('text/markdown', envelope).ok,true);
  for (const action of ['approve','reject']) {
    assert.deepEqual(spec.paths['/api/przeglad/submissions/{id}/'+action].post.security,[{ownerToken:[]}]);
  }
});

test('published runtime metadata, historic priority and unavailable index', async () => {
  const {env,call,sqlite}=fixture();
  try {
    env.ASSETS.fetch=async()=>Response.json([{id:'2026-11-02',title:'Historic',description:'Original',date:'2026-11-02T00:00:00Z'}]);
    const created=await call('publish','owner',payload);
    assert.equal(created.status,201);
    const request=new Request('https://bartek.lol/przeglad/index.json');
    const response=await onRequest({request,env});
    assert.equal(response.status,200);
    const issues=await response.json();
    assert.deepEqual(issues.map(issue=>issue.id),['2026-12-06','2026-11-02']);
    assert.equal(issues[0].runtime,true);
    assert.equal('markdown' in issues[0],false);
    env.ASSETS.fetch=async()=>Response.json([
      {id:'2026-11-02',title:'Historic',description:'Original',date:'2026-11-02T00:00:00Z'},
      {id:payload.date,title:'Historic overlap',description:'Original',date:payload.date+'T00:00:00Z'}
    ]);
    const overlap=(await getDigestPosts({request,env})).sort(latestFirst);
    assert.equal(overlap[0].title,'Historic overlap');
    assert.equal(overlap.filter(post=>post.slug===payload.date).length,1);
    env.ASSETS.fetch=async()=>Response.json([{id:'2026-11-02',title:'Historic',description:'Original',date:'2026-11-02T00:00:00Z'}]);
    const posts=(await getDigestPosts({request,env})).sort(latestFirst);
    assert.equal(posts[0].slug,payload.date);
    const md=await onRequest({request:new Request('https://bartek.lol/przeglad/2026-12-06/index.md'),env});
    assert.match(await md.text(),/## AI i technologie/);
    env.DIGEST_DB.prepare=()=>{throw new Error('D1 unavailable');};
    assert.equal((await onRequest({request,env})).status,503);
    env.ASSETS.fetch=async()=>new Response('# Historical archive');
    const archive=await onRequest({request:new Request('https://bartek.lol/przeglad/index.md'),env});
    assert.equal(archive.headers.get('cache-control'),'no-store');
    assert.equal(archive.headers.get('x-digest-index'),'partial');
    assert.equal(await archive.text(),'# Historical archive');
    const html=await onRequest({request:new Request('https://bartek.lol/przeglad/'),env,
      next:async()=>new Response('<main>Historical archive</main>',{headers:{'content-type':'text/html'}})});
    assert.equal(html.headers.get('cache-control'),'no-store');
    assert.equal(html.headers.get('x-digest-index'),'partial');
    assert.match(await html.text(),/Historical archive/);
  } finally { sqlite.close(); }
});

test('topics follow rendered headings, not code fences', async () => {
  const {env,call,sqlite}=fixture();
  try {
    const markdown='  ## AI i technologie\n\nNauka i kosmos\n---\n\n```md\n## Muzyka\n```';
    assert.equal((await call('publish','owner',{...payload,markdown})).status,201);
    assert.deepEqual((await listPublishedIssues(env))[0].topics,['ai','science']);
  } finally { sqlite.close(); }
});
