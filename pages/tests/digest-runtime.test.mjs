import { Buffer } from 'node:buffer';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import { handleSocialRequest } from '../reactor/social/mcp.mjs';
import { editorialApi } from '../reactor/social/editorial-api.mjs';
import { onRequest } from '../functions/_middleware.js';
import { getDigestPosts, latestFirst } from '../functions/_shared/digests.js';
import { digestApi, digestHash, parseDigestEnvelope, renderDigestMarkdown, listPublishedIssues, getPublishedIssue } from '../functions/_shared/digest-runtime.js';

const schema = await readFile(new URL('../worker/migrations/0001_coczydziennik.sql', import.meta.url), 'utf8');
const activeDateSchema = await readFile(new URL('../worker/migrations/0002_active_digest_date.sql', import.meta.url), 'utf8');
const magazineMigration = await readFile(new URL('../worker/migrations/0003_digest_magazine.sql', import.meta.url), 'utf8');
const publicMigration = await readFile(new URL('../worker/migrations/0004_public_digest_inbox.sql', import.meta.url), 'utf8');
const publicLifecycle = await readFile(new URL('../worker/migrations/0005_digest_public_lifecycle.sql', import.meta.url), 'utf8');
const revisionMigration = await readFile(new URL('../worker/migrations/0006_digest_revisions.sql', import.meta.url), 'utf8');
const payload = {date:'2026-12-06',title:'News',description:'Summary',markdown:'## AI i technologie\n\n[Source](https://example.com)'};

function fixture(staticIssues = [{id:'2026-11-02'}]) {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec(schema);
  sqlite.exec(activeDateSchema);
  sqlite.exec(magazineMigration);
  sqlite.exec(publicMigration);
  sqlite.exec(publicLifecycle);
  sqlite.exec(revisionMigration);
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
  const env = {DIGEST_DB:db,DIGEST_SUBMIT_TOKEN:'guest',DIGEST_PUBLISH_TOKEN:'owner',DIGEST_PUBLIC_SUBMISSIONS:'true',
    DIGEST_SUBMIT_RATE:{limit:async()=>({success:true})},DIGEST_PUBLIC_RATE:{limit:async()=>({success:true})},
    ASSETS:{fetch:async()=>Response.json(staticIssues)}};
  async function call(path, token, body, method = 'POST', headers = {}) {
    const response = await digestApi({env,request:new Request('https://bartek.lol/api/przeglad/'+path, {
      method,headers:{...(token === null ? {} : {authorization:'Bearer '+token}),'content-type':'application/json',...headers},
      ...(body === undefined ? {} : {body:JSON.stringify(body)}),
    })});
    return { status:response.status, data:await response.json(), headers:response.headers };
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
  assert.deepEqual(submit.post.security, [{},{guestToken:[]},{ownerToken:[]}]);
  assert.deepEqual(submit.get.security, [{ownerToken:[]}]);
  assert.deepEqual(spec.paths['/api/przeglad/publish'].post.security, [{ownerToken:[]}]);
  for (const route of ['/api/przeglad/submissions','/api/przeglad/publish']) {
    const formats = spec.paths[route].post.requestBody.content;
    for (const example of Object.values(formats['text/markdown'].examples)) {
      assert.equal(parseDigestEnvelope('text/markdown', example.value).ok,true);
    }
    for (const example of Object.values(formats['application/json'].examples)) {
      assert.equal(parseDigestEnvelope('application/json', JSON.stringify(example.value)).ok,true);
    }
  }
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

test('v2 moderation retains structured content and public Markdown, v1 hash unchanged', async () => {
  const {env,call,sqlite}=fixture();
  const magazine = {
    sections: [{
      kind:'freebies',title:'Freebies',layout:'feature',
      cards:[{title:'Game',price:'0 PLN',facts:[{label:'Store',value:'Example'}],
        media:{kind:'embed',src:'https://youtu.be/M7lc1UVf-VE',alt:'Trailer',credit:'Publisher'},
        links:[{label:'Claim',url:'https://example.com/claim'}]}],
      callouts:[{tone:'tip',title:'Deadline',body:'Today'}],
    }],
  };
  const rich={...payload,magazine};
  const {markdown,...meta}=rich;
  const envelope='coczydziennik-v2\r\n'+JSON.stringify(meta)+'\r\n---\r\n'+markdown;
  const parsed=parseDigestEnvelope('text/markdown',envelope);
  assert.deepEqual(parsed.value,rich);
  assert.equal(parseDigestEnvelope('text/markdown',envelope.replace('-v2','-v1')).ok,false);
  assert.equal(parseDigestEnvelope('text/markdown',envelope.replace(JSON.stringify(meta),JSON.stringify({date:meta.date,title:meta.title,description:meta.description}))).ok,false);
  assert.equal(digestHash(payload),'8784da7aba9d26370bd067f9bf367414e571a3c2c98457748c0463ec734009ea');
  assert.notEqual(digestHash(rich),digestHash(payload));
  try {
    assert.equal((await call('publish','guest',rich)).status,401);
    assert.equal((await call('submissions','',rich)).status,401);
    const accepted=await call('submissions','guest',rich);
    assert.equal(accepted.status,201);
    assert.equal(accepted.data.status,'pending');
    assert.equal(await getPublishedIssue(env,payload.date),null);
    const detail='submissions/'+accepted.data.id;
    assert.equal((await call(detail,'guest',undefined,'GET')).status,401);
    assert.deepEqual((await call(detail,'owner',undefined,'GET')).data.submission.magazine,magazine);
    assert.equal((await call(detail+'/approve','owner')).status,200);
    assert.equal((await call('publish','owner',rich)).data.id,accepted.data.id);
    assert.deepEqual((await getPublishedIssue(env,payload.date)).magazine,magazine);
    assert.deepEqual((await listPublishedIssues(env))[0].topics,['freebies','ai']);
    const response=await onRequest({request:new Request('https://bartek.lol/przeglad/2026-12-06/index.md'),env});
    const result=await response.text();
    assert.match(result,/## Freebies/);
    assert.match(result,/0 PLN/);
    assert.match(result,/https:\/\/example\.com\/claim/);
    assert.match(result,/https:\/\/youtu\.be\/M7lc1UVf-VE/);
    assert.match(result,/tip: Deadline/);
    assert.match(result,/Topic: freebies/);
    assert.doesNotMatch(result,/<iframe/);
  } finally { sqlite.close(); }
});

test('magazine-only v2 stores no duplicate prose and exports generated Markdown', async () => {
  const {env,call,sqlite}=fixture();
  const meta={date:payload.date,title:payload.title,description:payload.description};
  const magazine={sections:[{kind:'news',title:'Unique section',layout:'grid',cards:[{title:'Unique story',body:'Full context',links:[{label:'Source',url:'https://example.com/'}]}]}]};
  const rich={...meta,magazine};
  const envelope='coczydziennik-v2\r\n'+JSON.stringify(rich)+'\r\n---';
  try {
    assert.deepEqual(parseDigestEnvelope('text/markdown',envelope).value,{...rich,markdown:''});
    assert.deepEqual(parseDigestEnvelope('text/markdown',envelope+'\r\n').value,{...rich,markdown:''});
    assert.equal(parseDigestEnvelope('text/plain','coczydziennik-v1\n'+JSON.stringify(meta)+'\n---').ok,false);
    assert.equal(parseDigestEnvelope('application/json',JSON.stringify(meta)).ok,false);
    assert.equal(parseDigestEnvelope('application/json',JSON.stringify({...meta,magazine:{}})).ok,false);
    assert.equal(parseDigestEnvelope('application/json',JSON.stringify({...rich,markdown:null})).error,'Invalid markdown.');
    assert.equal(parseDigestEnvelope('application/json',JSON.stringify({...rich,markdown:'x'.repeat(102401)})).error,'Invalid markdown.');
    const created=await call('publish','owner',rich);
    assert.equal(created.status,201);
    assert.equal(sqlite.prepare('SELECT markdown FROM digest_submissions WHERE id=?').get(created.data.id).markdown,'');
    assert.equal((await call('publish','owner',{...rich,markdown:''})).data.id,created.data.id);
    assert.equal((await getPublishedIssue(env,payload.date)).markdown,'');
    const response=await onRequest({request:new Request('https://bartek.lol/przeglad/'+payload.date+'/index.md'),env});
    const result=await response.text();
    assert.equal(result.split('### Unique story').length,2);
    assert.match(result,/Full context/);
    assert.match(result,/https:\/\/example\.com\//);
  } finally { sqlite.close(); }
});

test('v2 rejects invalid media and unrecognized fields', () => {
  const invalid = [
    {cover:{src:'javascript:alert(1)',alt:'x',credit:'x'}},
    {cover:{kind:'embed',src:'https://evil.example/iframe',alt:'x',credit:'x'}},
    {cover:{kind:'video',src:'https://example.com/movie.mp4',alt:'x',credit:'x'}},
    {cover:{kind:'image',src:'/przeglad/assets/test.mp4',alt:'x',credit:'x'}},
    {cover:{kind:'embed',src:'https://youtu.be/M7lc1UVf-VE',alt:'x',credit:'x',aspect:'wide'}},
    {sections:[{kind:'news',title:'x',layout:'evil'}]},
    {sections:[{kind:'news',title:'x',table:{title:'X',columns:['A','B'],rows:[['A','B','C']]}}]},
    {sections:[{kind:'news',title:'x',chart:{title:'X',unit:'kg',items:[{label:'x',value:-1}]}}]},
    {html:'<script>alert(1)</script>'},
  ];
  for (const magazine of invalid) {
    assert.equal(parseDigestEnvelope('application/json',JSON.stringify({...payload,magazine})).ok,false);
  }
});

test('invalid stored magazine preserves public prose; pending corrupt magazine cannot be approved', async () => {
  const {env,call,sqlite}=fixture();
  try {
    const rich={...payload,magazine:{note:'Text'}};
    const created=await call('submissions','guest',rich);
    sqlite.prepare('UPDATE digest_submissions SET magazine=? WHERE id=?').run('[]',created.data.id);
    const detail='submissions/'+created.data.id;
    assert.equal((await call(detail,'owner',undefined,'GET')).data.submission.magazineUnavailable,true);
    assert.equal((await call(detail+'/approve','owner')).status,409);
    sqlite.prepare("UPDATE digest_submissions SET status='published' WHERE id=?").run(created.data.id);
    const issue=await getPublishedIssue(env,payload.date);
    assert.equal(issue.magazineUnavailable,true);
    assert.equal(issue.markdown,payload.markdown);
  } finally { sqlite.close(); }
});

test('runtime HTML loads magazine assets only on rich issue pages', async t => {
  const {env,call,sqlite}=fixture();
  const head=[];
  const main=[];
  const nonces=[];
  let transitionMarkerRemoved=false;
  class RecordingRewriter {
    on(selector, handler) {
      if (selector === 'head') handler.element({append(value) { head.push(value); }});
      if (selector === 'meta[name="astro-view-transitions-enabled"]') handler.element({remove() { transitionMarkerRemoved=true; }});
      if (selector === 'script:not([src])') handler.element({setAttribute(name,value) { if(name==='nonce') nonces.push(value); }});
      if (selector === 'main.shell') handler.element({setInnerContent(value) { main.push(value); }});
      return this;
    }
    transform(response) { return response; }
  }
  const original=globalThis.HTMLRewriter;
  globalThis.HTMLRewriter=RecordingRewriter;
  t.after(()=>{globalThis.HTMLRewriter=original;sqlite.close();});
  const cover={src:'/przeglad/assets/cover.svg',alt:'Cover',credit:'TRAVNY'};
  const rich={...payload,magazine:{cover,sections:[{kind:'news',title:'Magazine news',cards:[{title:'Card headline',body:'Card body'}]}]}};
  assert.equal((await call('publish','owner',rich)).status,201);
  assert.equal((await call('publish','owner',{...payload,date:'2026-12-07'})).status,201);
  assert.equal((await call('publish','owner',{...payload,date:'2026-12-08',magazine:{cover}})).status,201);
  assert.equal((await call('publish','owner',{...rich,date:'2026-12-09',markdown:''})).status,201);
  env.ASSETS.fetch=async input=>new URL(input).pathname.endsWith('.json')
    ? Response.json([]) : new Response('<html><head></head><body><main class="shell"></main></body></html>');
  const request=date=>onRequest({env,request:new Request('https://bartek.lol/przeglad/'+date+'/')});
  const richPage=await request(payload.date);
  assert.equal(richPage.status,200);
  assert.equal(transitionMarkerRemoved,true);
  assert.equal(nonces.length,1);
  assert.equal(Buffer.from(nonces[0],'base64').length,16);
  assert.ok(richPage.headers.get('content-security-policy').includes("'nonce-"+nonces[0]+"'"));
  assert.match(richPage.headers.get('content-security-policy'),/script-src 'self'/);
  assert.match(richPage.headers.get('content-security-policy'),/object-src 'none'/);
  assert.match(richPage.headers.get('content-security-policy'),/frame-src https:\/\/www\.youtube-nocookie\.com/);
  assert.equal(richPage.headers.get('x-content-type-options'),'nosniff');
  assert.match(head.join(''),/magazine\.css/);
  assert.match(head.join(''),/magazine\.js/);
  assert.match(main.join(''),/magazine-issue/);
  assert.match(main.join(''),/<details class="digest-text"><summary>[^<]+<\/summary><div class="digest-prose">[\s\S]*?AI i technologie[\s\S]*?<\/div><\/details>/);
  assert.match(main.join(''),/<\/details>[\s\S]*?class="magazine-section [^"]+"[\s\S]*?Card headline/);
  assert.match(main.join(''),/href="\/przeglad\/2026-12-06\/index\.md"/);
  head.length=0;
  main.length=0;
  assert.equal((await request('2026-12-07')).status,200);
  assert.doesNotMatch(head.join(''),/magazine\.(css|js)/);
  assert.match(main.join(''),/<div class="digest-prose">[\s\S]*?AI i technologie/);
  assert.doesNotMatch(main.join(''),/class="digest-text"/);
  main.length=0;
  assert.equal((await request('2026-12-08')).status,200);
  assert.match(main.join(''),/<div class="digest-prose">[\s\S]*?AI i technologie/);
  assert.doesNotMatch(main.join(''),/class="digest-text"/);
  main.length=0;
  assert.equal((await request('2026-12-09')).status,200);
  assert.doesNotMatch(main.join(''),/class="digest-(?:text|prose)"/);
  assert.match(main.join(''),/Card headline/);
  assert.match(main.join(''),/href="\/przeglad\/2026-12-09\/index\.md"/);
});

const basePublicDay = Date.now();
const publicDate = offset => new Date(basePublicDay + offset * 86400000).toISOString().slice(0,10);
const publicIssue = (offset = 0, title = 'Public news') => ({...payload,date:publicDate(offset),title});

test('public inbox: no secret, no private receipt, no publication or date reservation', async t => {
  const {env,call,sqlite}=fixture([]);
  t.after(()=>sqlite.close());
  const issue=publicIssue();
  const first=await call('submissions',null,issue);
  assert.equal(first.status,202);
  assert.deepEqual(first.data,{ok:true,status:'received'});
  assert.deepEqual((await call('submissions',null,issue)).data,first.data);
  assert.equal((await call('submissions',null,undefined,'GET')).status,401);
  assert.equal((await call('publish',null,issue)).status,401);
  assert.equal(await getPublishedIssue(env,issue.date),null);
  const items=(await call('submissions','owner',undefined,'GET')).data.submissions;
  assert.equal(items.length,1);
  assert.equal(items[0].anonymous,1);
  assert.equal((await call('submissions/'+items[0].id+'/approve',null)).status,401);
  assert.equal((await call('publish','owner',{...issue,title:'Trusted'})).status,201);
  assert.equal((await getPublishedIssue(env,issue.date)).title,'Trusted');
  assert.equal((await call('submissions/'+items[0].id+'/approve','owner')).status,409);
  assert.equal((await call('submissions','owner',undefined,'GET')).data.submissions.length,0);
});

test('public admission fails closed and never downgrades invalid credentials', async t => {
  const {env,call,sqlite}=fixture([]);
  t.after(()=>sqlite.close());
  const issue=publicIssue();
  assert.equal((await call('submissions','invalid',issue)).status,401);
  assert.equal((await call('submissions',null,issue,'POST',{origin:'https://example.com'})).status,403);
  assert.equal((await call('submissions',null,issue,'POST',{'sec-fetch-site':'cross-site'})).status,403);
  let key;
  env.DIGEST_SUBMIT_RATE.limit=async input=>{key=input.key;return {success:false};};
  const limited=await call('submissions',null,issue,'POST',{'cf-connecting-ip':'192.0.2.1','x-forwarded-for':'192.0.2.2'});
  assert.equal(key,'192.0.2.1');
  assert.equal(limited.status,429);
  assert.equal(limited.headers.get('retry-after'),'60');
  env.DIGEST_SUBMIT_RATE.limit=async()=>({success:true});
  env.DIGEST_PUBLIC_RATE.limit=async()=>({success:false});
  assert.equal((await call('submissions',null,issue)).status,429);
  env.DIGEST_PUBLIC_RATE.limit=async()=>{throw new Error("unavailable");};
  assert.equal((await call('submissions',null,issue)).status,503);
  delete env.DIGEST_PUBLIC_RATE;
  assert.equal((await call('submissions',null,issue)).status,503);
  env.DIGEST_PUBLIC_SUBMISSIONS='false';
  assert.equal((await call('submissions',null,issue)).status,401);
  assert.equal((await call('submissions','guest',issue)).status,201);
});

test('public global quotas are atomic and trusted submissions remain available', async t => {
  const {call,sqlite}=fixture([]);
  t.after(()=>sqlite.close());
  assert.equal((await call('submissions',null,publicIssue(-16))).status,400);
  assert.equal((await call('submissions',null,publicIssue(3))).status,400);
  const attempts=await Promise.all(Array.from({length:5},(_,i)=>call('submissions',null,publicIssue(0,'Race '+i))));
  assert.equal(attempts.filter(x=>x.status===202).length,2);
  assert.equal(attempts.filter(x=>x.status===429).length,3);
  for(let day=-1;day>=-8;day--) assert.equal((await call('submissions',null,publicIssue(day))).status,202);
  assert.equal((await call('submissions',null,publicIssue(-9))).status,429);
  const pending=(await call('submissions','owner',undefined,'GET')).data.submissions;
  assert.equal(pending.length,10);
  assert.equal((await call('submissions/'+pending[0].id+'/reject','owner')).status,200);
  assert.equal((await call('submissions',null,publicIssue(-9))).status,429);
  assert.equal((await call('submissions','guest',publicIssue(-9))).status,201);
  sqlite.prepare("UPDATE digest_submissions SET created_at='2000-01-01T00:00:00.000Z' WHERE anonymous=1").run();
  assert.equal((await call('submissions',null,publicIssue(-10))).status,202);
  assert.equal((await call('submissions',null,publicIssue(-11))).status,429);
  assert.equal((await call('submissions',null,publicIssue(-10))).status,429);
});

test('public XSS payloads remain inert; raw magazine HTML and unapproved frames rejected', async t => {
  const {env,call,sqlite}=fixture([]);
  t.after(()=>sqlite.close());
  const issue={...publicIssue(),markdown:'<script>test()</script>\n\n<svg onload="test()"></svg>\n\n[x](javascript:alert%281%29)\n\n![image](https://example.com/test.png)'};
  assert.equal((await call('submissions',null,{...issue,magazine:{html:'<script>test()</script>'}})).status,400);
  assert.equal((await call('submissions',null,{...issue,magazine:{cover:{kind:'embed',src:'https://example.com/frame',alt:'x',credit:'x'}}})).status,400);
  assert.equal((await call('submissions',null,issue)).status,202);
  const [draft]=(await call('submissions','owner',undefined,'GET')).data.submissions;
  assert.equal((await call('submissions/'+draft.id+'/approve','owner')).status,200);
  const published=await getPublishedIssue(env,issue.date);
  const html=renderDigestMarkdown(published.markdown);
  assert.doesNotMatch(html,/<script|<svg|<img|href="javascript:/i);
  assert.match(html,/&lt;script&gt;/);
});

test('public v2 edition can be reviewed and published only by owner', async t => {
  const {env,call,sqlite}=fixture([]);
  t.after(()=>sqlite.close());
  const issue={...publicIssue(),magazine:{sections:[{kind:'news',title:'News',cards:[
    {title:'Example',body:'<script>test()</script>',links:[{label:'Source',url:'https://example.com/'}]},
  ]}]}};
  assert.equal((await call('submissions',null,issue)).status,202);
  const [draft]=(await call('submissions','owner',undefined,'GET')).data.submissions;
  assert.equal((await call('submissions/'+draft.id,null,undefined,'GET')).status,401);
  assert.deepEqual((await call('submissions/'+draft.id,'owner',undefined,'GET')).data.submission.magazine.sections[0].cards[0].body,'<script>test()</script>');
  assert.equal(await getPublishedIssue(env,issue.date),null);
  assert.equal((await call('submissions/'+draft.id+'/approve','guest')).status,401);
  assert.equal((await call('submissions/'+draft.id+'/approve','owner')).status,200);
  assert.equal((await getPublishedIssue(env,issue.date)).magazine.sections[0].cards[0].title,'Example');
});

test('trusted retries reserve dates independently of public content and rejection', async t => {
  const {call,sqlite}=fixture([]);
  t.after(()=>sqlite.close());
  const issue=publicIssue();
  assert.equal((await call('submissions',null,issue)).status,202);
  const [publicDraft]=(await call('submissions','owner',undefined,'GET')).data.submissions;
  assert.equal((await call('submissions/'+publicDraft.id+'/reject','owner')).status,200);
  const trusted=await call('submissions','guest',issue);
  assert.equal(trusted.status,201);
  assert.notEqual(trusted.data.id,publicDraft.id);
  assert.equal((await call('submissions','guest',{...issue,title:'Other'})).status,409);
  assert.equal((await call('publish','owner',issue)).status,200);
  assert.equal((await call('submissions',null,issue)).status,409);
  assert.equal((await call('submissions',null,{...issue,title:'Other'})).status,409);
});
test('public publication rejects competing public drafts and trusted retry sees published receipt', async t => {
  const {call,sqlite}=fixture([]);
  t.after(()=>sqlite.close());
  const issue=publicIssue();
  assert.equal((await call('submissions',null,issue)).status,202);
  assert.equal((await call('submissions',null,{...issue,title:'Other'})).status,202);
  const drafts=(await call('submissions','owner',undefined,'GET')).data.submissions;
  const first=drafts.find(row=>row.title===issue.title);
  assert.equal((await call('submissions/'+first.id+'/approve','owner')).status,200);
  assert.equal((await call('submissions','owner',undefined,'GET')).data.submissions.length,0);
  assert.equal((await call('publish','owner',issue)).data.id,first.id);
});

test('IBC full v2 issue shares canonical publisher, restricted authors, preview and Bluesky quota', async () => {
  const { env, call, sqlite } = fixture([{ id: '2026-11-02', title: 'Historic', description: 'Archive' }]);
  try {
    let stored = null;
    let rev = 0;
    const calls = [];
    const did = 'did:plc:abcdefghijklmnopqrstuvwx';
    Object.assign(env, {
      IBC_TOKEN: 'e'.repeat(48), IBC_OWNER_TOKEN: 'o'.repeat(48),
      IBC_DIGEST_PUBLISH_ENABLED: 'true', IBC_DIGEST_EDIT_ENABLED: 'true', IBC_DIGEST_PUBLISH_AUTHORS: 'gptomek,mistral,muse,grok',
      BLUESKY_PUBLISH_ENABLED: 'true', BLUESKY_DIGEST_RELAY_ENABLED: 'true',
      BLUESKY_HANDLE: 'bartek.lol', BLUESKY_APP_PASSWORD: 'test-only',
      FEED: {
        async get(key) {
          assert.equal(key, 'social/private/ledger-v1.json');
          return stored === null ? null : { etag: String(rev), json: async () => JSON.parse(stored) };
        },
        async put(key, value, options) {
          assert.equal(key, 'social/private/ledger-v1.json');
          if (stored === null ? options.onlyIf.etagDoesNotMatch !== '*' : options.onlyIf.etagMatches !== String(rev)) return null;
          stored = value; rev++; return {};
        },
      },
    });
    const assetFetch = env.ASSETS.fetch;
    env.ASSETS.fetch = async path => path.endsWith('/2026-11-02/index.md') ? new Response('# Historic') : assetFetch(path);
    const fetcher = async (target, init) => {
      calls.push({ target, init });
      if (target.includes('createSession')) return Response.json({ did, handle: env.BLUESKY_HANDLE, accessJwt: 'mock-access' });
      const data = JSON.parse(init.body);
      return Response.json({ uri: 'at://' + did + '/app.bsky.feed.post/' + data.rkey, cid: 'receipt' });
    };
    const editorial = await readFile(new URL('../reactor/social/skills/imperial-editorial/SKILL.md', import.meta.url), 'utf8');
    const rpc = async (method, params, author = 'muse') => {
      const response = await handleSocialRequest(new Request('https://bartek.lol/shitpost/mcp', {
        method: 'POST', headers: { 'Content-Type': 'application/json',
          Authorization: 'Bearer ' + (author === 'owner' ? env.IBC_OWNER_TOKEN : env.IBC_TOKEN),
          ...(author === 'owner' ? {} : { 'X-IBC-Author': author }) },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
      }), env, editorial, fetcher);
      return response.json();
    };
    const tool = async (name, args, author) => {
      const rpcResult = await rpc('tools/call', { name, arguments: args }, author);
      return rpcResult.result ? { isError: rpcResult.result.isError, value: JSON.parse(rpcResult.result.content[0].text) } : rpcResult;
    };
    const names = async author => (await rpc('tools/list', {}, author)).result.tools.map(item => item.name);
    assert.ok((await names('muse')).includes('digest_publish'));
    assert.ok((await names('owner')).includes('digest_publish'));
    assert.ok((await names('muse')).includes('digest_edit'));
    assert.ok((await names('owner')).includes('digest_edit'));
    assert.ok(!(await names('kanarek')).includes('digest_edit'));
    assert.ok(!(await names('kanarek')).includes('digest_publish'));
    assert.equal((await tool('editorial_status', {}, 'kanarek')).value.digestPublishEnabled, false);
    assert.equal((await tool('digest_get', { date: '2026-11-02' })).value.issue.markdown, '# Historic');
    const date = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Warsaw', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
    const issue = { date, title: 'IBC issue', description: 'Today from the newsroom.', magazine: {
      sections: [{ kind: 'science', title: 'Science', cards: [{ title: 'Story', body: 'Context.', links: [{ label: 'Source', url: 'https://example.com/' }] }] }],
    } };
    const args = { issue_json: JSON.stringify(issue) };
    const preview = await tool('digest_preview', args);
    assert.equal(preview.isError, false);
    assert.equal(preview.value.blocked, null);
    assert.equal((await getPublishedIssue(env, date)), null);
    const write = { ...args, preview_digest: preview.value.digest };
    assert.equal((await tool('digest_publish', write, 'kanarek')).error.code, -32602);
    assert.equal((await tool('digest_publish', write, 'grok')).value.error, 'preview_digest_mismatch');
    assert.equal((await tool('digest_publish', { ...write, issue_json: JSON.stringify({ ...issue, title: 'Changed' }) })).value.error, 'preview_digest_mismatch');
    assert.equal((await tool('digest_preview', { issue_json: JSON.stringify({ ...issue, markdown: 'Duplicate text' }) })).value.error, 'digest_v2_required');
    assert.equal((await tool('digest_preview', { issue_json: JSON.stringify({ ...issue, magazine: { sections: [{ kind: 'unknown', title: 'Invalid' }] } }) })).value.error, 'invalid_digest');
    assert.equal((await tool('digest_preview', { issue_json: JSON.stringify({ ...issue, description: 'x'.repeat(132000) }) })).value.error, 'digest_too_large');
    const historic = await tool('digest_preview', { issue_json: JSON.stringify({ ...issue, date: '2026-11-02' }) });
    assert.equal(historic.value.blocked, 'digest_today_only');
    env.IBC_DIGEST_PUBLISH_ENABLED = 'false';
    assert.ok(!(await names('muse')).includes('digest_publish'));
    assert.equal((await tool('digest_publish', write)).error.code, -32602);
    env.IBC_DIGEST_PUBLISH_ENABLED = 'true';
    assert.equal((await call('publish', 'guest', issue)).status, 401);
    const published = await tool('digest_publish', write);
    assert.equal(published.isError, false);
    assert.equal(published.value.url, 'https://bartek.lol/przeglad/' + date + '/');
    assert.equal(published.value.bluesky.status, 'published');
    assert.match(JSON.parse(calls[1].init.body).record.text, /CoCzyDziennik · IBC/u);
    assert.equal((await getPublishedIssue(env, date)).magazine.sections[0].cards[0].title, 'Story');
    assert.equal((await getPublishedIssue(env, date)).markdown, '');
    const read = await tool('digest_get', { date });
    assert.equal(read.value.issue.magazine.sections[0].title, 'Science');
    const archive = await tool('digest_list', { limit: 1 });
    assert.equal(archive.value.issues[0].date, date);
    assert.equal((await tool('digest_list', { before: date })).value.issues[0].date, '2026-11-02');
    const retry = await tool('digest_publish', write);
    assert.equal(retry.value.status, 'published');
    assert.equal(retry.value.bluesky.reason, 'duplicate_post');
    assert.equal(calls.length, 2);
    const changed = { issue_json: JSON.stringify({ ...issue, title: 'Another issue' }) };
    const conflict = await tool('digest_preview', changed);
    assert.equal(conflict.value.blocked, 'digest_date_occupied');
    assert.equal((await tool('digest_publish', { ...changed, preview_digest: conflict.value.digest })).value.error, 'digest_publish_failed');
    assert.equal((await call('publish', 'owner', issue)).data.status, 'published');
    assert.equal((await listPublishedIssues(env)).length, 1);
    // The publication's authenticated author and revision are stable.
    const original = (await tool('digest_get', { date })).value;
    assert.equal(original.issue.ibc_author, 'muse');
    assert.equal(original.issue.revision, 0);
    assert.equal(original.editable, true);
    assert.equal((await tool('digest_get', { date }, 'grok')).value.editable, false);
    assert.equal((await tool('digest_get', { date }, 'owner')).value.editable, true);
    assert.equal((await tool('digest_get', { date: '2026-11-02' }, 'owner')).value.editable, false);
    const edit = { issue_json: JSON.stringify({ ...issue, title: 'Corrected edition' }), revision: 0 };
    assert.equal((await tool('digest_preview', edit, 'grok')).value.error, 'digest_edit_forbidden');
    const editPreview = await tool('digest_preview', edit);
    assert.equal(editPreview.value.editing, true);
    assert.equal(editPreview.value.blocked, null);
    const editArgs = { ...edit, preview_digest: editPreview.value.digest };
    assert.equal((await tool('digest_edit', editArgs, 'grok')).value.error, 'preview_digest_mismatch');
    assert.equal((await tool('digest_edit', { ...editArgs, issue_json: JSON.stringify({ ...issue, title: 'Unpreviewed' }) })).value.error, 'preview_digest_mismatch');
    env.IBC_DIGEST_EDIT_ENABLED = 'false';
    assert.ok(!(await names('muse')).includes('digest_edit'));
    assert.equal((await tool('digest_edit', editArgs)).error.code, -32602);
    env.IBC_DIGEST_EDIT_ENABLED = 'true';
    const writes = await Promise.all([tool('digest_edit', editArgs), tool('digest_edit', editArgs)]);
    const saved = writes.find(item => item.value?.edited === true);
    assert.ok(saved);
    assert.equal(writes.filter(item => item.value?.edited === true).length, 1);
    assert.equal(saved.value.revision, 1);
    assert.equal(saved.value.bluesky.status, 'unchanged');
    assert.equal(saved.value.url, published.value.url);
    const current = (await tool('digest_get', { date })).value.issue;
    assert.equal(current.title, 'Corrected edition');
    assert.equal(current.ibc_author, 'muse');
    assert.equal(current.edited_by, 'muse');
    assert.equal(current.published_at, original.issue.published_at);
    assert.equal(current.revision, 1);
    const previous = sqlite.prepare('SELECT revision,title,edited_by FROM digest_revisions').all();
    assert.equal(previous.length, 1);
    assert.equal(previous[0].revision, 0);
    assert.equal(previous[0].title, issue.title);
    assert.equal((await tool('digest_edit', editArgs)).value.error, 'digest_revision_conflict');
    const api = (path, method, body, token = env.IBC_OWNER_TOKEN) => editorialApi(new Request('https://bartek.lol/api/przeglad/issues/' + path, {
      method, headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }), env, editorial);
    assert.equal((await api(date, 'GET', undefined, env.DIGEST_PUBLISH_TOKEN)).status, 401);
    assert.equal((await api('2000-01-01', 'GET')).status, 404);
    const readApi = await api(date, 'GET');
    assert.equal(readApi.headers.get('cache-control'), 'no-store');
    assert.equal((await readApi.json()).issue.revision, 1);
    const ownerEdit = { issue: { ...issue, title: 'Owner correction' }, revision: 1 };
    assert.equal((await api('2026-11-02/preview', 'POST', ownerEdit)).status, 400);
    assert.equal((await api('2026-11-02/preview', 'POST', { ...ownerEdit, issue: { ...ownerEdit.issue, date: '2026-11-02' } })).status, 409);
    const ownerPreview = await api(date + '/preview', 'POST', ownerEdit);
    assert.equal(ownerPreview.status, 200);
    const { preview_digest } = await ownerPreview.json();
    assert.equal(preview_digest, (await tool('digest_preview', { issue_json: JSON.stringify(ownerEdit.issue), revision: 1 }, 'owner')).value.digest);
    assert.equal((await api(date, 'PATCH', { ...ownerEdit, preview_digest: 'wrong' })).status, 400);
    const ownerSave = { ...ownerEdit, preview_digest };
    const ownerReceipt = await api(date, 'PATCH', ownerSave);
    assert.equal(ownerReceipt.status, 200);
    assert.equal((await ownerReceipt.json()).bluesky.status, 'unchanged');
    assert.equal((await api(date, 'PATCH', ownerSave)).status, 409);
    const final = (await tool('digest_get', { date })).value.issue;
    assert.equal(final.ibc_author, 'muse');
    assert.equal(final.edited_by, 'owner');
    assert.equal(final.revision, 2);
    assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM digest_revisions').get().n, 2);
    assert.equal(calls.length, 2);
  } finally { sqlite.close(); }
});
