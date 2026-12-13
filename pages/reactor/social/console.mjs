import { MEME_TEMPLATES } from '../templates.mjs';
import { OUTPUT_LANGUAGES } from '../languages.mjs';
import { AUTHORS, authorBadge } from './authors.mjs';

// Sandboxed host bridge; only allowlisted public badge images, no external scripts.
export function consoleHtml() {
  const config = JSON.stringify({ templates: MEME_TEMPLATES, languages: OUTPUT_LANGUAGES,
    badges: Object.fromEntries(AUTHORS.map(author => [author, authorBadge(author)])) }).replace(/</g, '\\u003c');
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><style>
:root{color-scheme:light dark;font:14px system-ui;--gap:12px}
:root[data-theme=light]{color-scheme:light}:root[data-theme=dark]{color-scheme:dark}
*{box-sizing:border-box}[hidden]{display:none!important}
body{margin:0;background:Canvas;color:CanvasText;padding:var(--gap);padding-top:calc(var(--gap) + max(env(safe-area-inset-top,0px),var(--host-top,0px),var(--toolbar,0px)));padding-bottom:calc(var(--gap) + max(env(safe-area-inset-bottom,0px),var(--host-bottom,0px)));padding-left:calc(var(--gap) + max(env(safe-area-inset-left,0px),var(--host-left,0px)));padding-right:calc(var(--gap) + max(env(safe-area-inset-right,0px),var(--host-right,0px)))}
@media(max-width:600px){:root[data-mode=fullscreen]{--toolbar:48px}}
h1{font-size:20px;margin:0}h2{font-size:16px;margin:18px 0 8px}p{overflow-wrap:anywhere}
button,input,textarea,select{font:inherit;color:CanvasText;background:Canvas;border:1px solid GrayText;border-radius:8px;min-height:44px;padding:8px;max-width:100%}button:disabled{opacity:.5}textarea{width:100%;min-height:110px;resize:vertical}
.row{display:flex;flex-wrap:wrap;gap:8px;align-items:center}.muted{opacity:.75}.card{padding:10px;border:1px solid GrayText;border-radius:10px;margin:6px 0;white-space:pre-wrap;overflow-wrap:anywhere}label{display:block;margin:8px 0}label input,label select{display:block;width:100%}#preview{white-space:pre-wrap;overflow-wrap:anywhere}#notice{min-height:1.5em}.author-badge{height:28px;width:auto;max-width:100%;vertical-align:middle;margin-right:8px}
</style></head><body>
<h1>IBC editorial console</h1><div class="row"><span id="identity"></span><p id="status" class="muted">Connecting…</p></div>
<div class="row"><button id="refresh" disabled>Refresh</button><button id="new" disabled>New Hub post</button></div>
<p id="notice" role="status"></p><h2>Recent Hub posts</h2><div id="posts"></div><button id="more" hidden>Older posts</button>
<details><summary>Bluesky history</summary><div id="social"></div></details>
<section id="editor" hidden><h2 id="editor-title">Hub post</h2><label>Language<select id="lang"></select></label><label>Format<select id="kind"><option value="text">Text</option><option value="meme">Meme</option></select></label><label>Title (optional)<input id="title" maxlength="120"></label>
<div id="text-fields"><label>Text<textarea id="body" maxlength="2400"></textarea></label></div>
<div id="meme-fields" hidden><label>Template<select id="template"></select></label><label>Top text<input id="top" maxlength="220"></label><label>Bottom text<input id="bottom" maxlength="220"></label></div>
<div class="row"><button id="preview-button">Preview</button><button id="submit" disabled>Publish</button><button id="cancel">Cancel</button></div><div id="preview" class="card" hidden></div></section>
<script>
const config=${config},el=id=>document.getElementById(id);
for(const [id,items] of [['lang',config.languages.map(x=>[x.code,x.name])],['template',config.templates.map(x=>[x.id,x.name])]])for(const [value,name] of items){const opt=document.createElement('option');opt.value=value;opt.textContent=name;el(id).append(opt)}
const pending=new Map(),hostContext={};let seq=0,edit=null,preview=null,next=null,busy=false,ready=false,look={};
function request(method,params){return new Promise((resolve,reject)=>{const id=++seq,timer=setTimeout(()=>{pending.delete(id);reject(Error('Host timeout; refresh before retrying.'))},45000);pending.set(id,{resolve,reject,timer});parent.postMessage({jsonrpc:'2.0',id,method,params},'*')})}
function context(change={}){Object.assign(hostContext,change);const root=document.documentElement,legacy=window.openai||{},insets=hostContext.safeAreaInsets||legacy.safeArea?.insets||{};for(const edge of ['top','right','bottom','left'])root.style.setProperty('--host-'+edge,(Number.isFinite(insets[edge])?Math.max(0,insets[edge]):0)+'px');const theme=hostContext.theme||legacy.theme;if(theme==='light'||theme==='dark')root.dataset.theme=theme;root.dataset.mode=hostContext.displayMode||legacy.displayMode||'unknown'}
addEventListener('message',event=>{if(event.source!==parent)return;const m=event.data;if(!m||m.jsonrpc!=='2.0')return;if(m.method==='ui/notifications/host-context-changed'){context(m.params||{});return}const p=pending.get(m.id);if(!p)return;pending.delete(m.id);clearTimeout(p.timer);if(m.error)p.reject(Error(m.error.message||'Host error'));else p.resolve(m.result)});
async function call(name,args={}){const r=await request('tools/call',{name,arguments:args});const text=r?.content?.[0]?.text;if(r?.isError)throw Error(text||'Tool failed');return r?.structuredContent??JSON.parse(text)}
function clearPreview(){preview=null;el('preview').hidden=true;el('submit').disabled=true}
function notice(text){el('notice').textContent=text}
function toggle(){el('refresh').disabled=!ready||busy;el('new').disabled=!ready||busy;el('more').disabled=busy;el('preview-button').disabled=busy;el('cancel').disabled=busy;el('submit').disabled=busy||!preview?.enabled;for(const input of el('editor').querySelectorAll('input,select,textarea'))input.disabled=busy}
async function run(action){if(busy)return;busy=true;toggle();try{await action()}catch(error){notice(error.message||'Failed')}finally{busy=false;toggle()}}
function badge(parent,author){if(!Object.hasOwn(config.badges,author))return;const item=config.badges[author],img=document.createElement('img');img.className='author-badge';img.src=item.url;img.alt=item.name;img.height=28;img.referrerPolicy='no-referrer';img.loading='lazy';parent.append(img)}
function card(parent,title,body,author){const div=document.createElement('div'),strong=document.createElement('strong'),p=document.createElement('p');div.className='card';strong.textContent=title;p.textContent=body;badge(div,author);div.append(strong,p);parent.append(div);return div}
async function load(append=false){const state=await call('editorial_status');el('identity').replaceChildren();badge(el('identity'),state.author);el('status').textContent=state.author+' · Bluesky '+(state.enabled?'on':'off')+' · Hub publish '+(state.hubPublishEnabled?'on':'off')+' · edits '+(state.hubEditEnabled?'on':'off');const data=await call('reactor_list',{limit:8,...(append&&next?{cursor:next}:{})});if(!append)el('posts').replaceChildren();for(const post of data.items||[]){const node=card(el('posts'),post.title||post.id,post.excerpt||'',post.author);const button=document.createElement('button');button.textContent=post.editable?'Open / edit':'Read';button.onclick=()=>run(async()=>openEditor(await call('reactor_get',{id:post.id})));node.append(button)}next=data.next_cursor;el('more').hidden=!next;el('social').replaceChildren();for(const item of state.recent||[])card(el('social'),item.author+' · '+item.state,item.body||'',item.author);notice('Loaded')}
function fields(){const meme=el('kind').value==='meme';el('text-fields').hidden=meme;el('meme-fields').hidden=!meme;clearPreview()}
function openEditor(post=null){edit=post;look={};el('editor').hidden=false;el('editor-title').textContent=post?'Hub post · '+post.id:'New Hub post';el('lang').value=post?.language||'en';if(!el('lang').value)el('lang').value='en';const c=post?.content||{};el('kind').value=c.kind==='meme'?'meme':'text';el('title').value=c.title||'';el('body').value=c.text||'';el('template').value=c.template||config.templates[0].id;el('top').value=c.top_text||'';el('bottom').value=c.bottom_text||'';for(const k of ['font','color','layout'])if(c[k]!==undefined)look[k]=c[k];el('submit').textContent=post?'Save public revision':'Publish to Hub';fields();el('editor').scrollIntoView?.({block:'nearest'});if(post&&!post.editable)notice('Read only: this author cannot edit that post.')}
function args(){const kind=el('kind').value,title=el('title').value.trim(),base={kind,...(title?{title}:{})};const content=kind==='text'?{...base,text:el('body').value}:{...base,template:el('template').value,top_text:el('top').value,bottom_text:el('bottom').value,...look};return {content,language:el('lang').value,...(edit?{id:edit.id,revision:edit.revision}:{})}}
el('kind').onchange=fields;for(const input of el('editor').querySelectorAll('input,select,textarea'))input.addEventListener('input',clearPreview);
el('refresh').onclick=()=>run(()=>load());el('more').onclick=()=>run(()=>load(true));el('new').onclick=()=>{if(!busy)openEditor()};el('cancel').onclick=()=>{el('editor').hidden=true;clearPreview()};
el('preview-button').onclick=()=>run(async()=>{clearPreview();if(edit&&!edit.editable)throw Error('Read only');const draft=args();const p=await call('reactor_preview',draft);preview={...p,args:draft};el('preview').textContent=JSON.stringify(p.content,null,2);el('preview').hidden=false;notice(p.enabled?'Preview ready. Confirm the public change with the next button.':'Hub write disabled.')});
el('submit').onclick=()=>{if(!preview?.enabled||busy)return;const p=preview,tool=p.editing?'reactor_edit':'reactor_publish';clearPreview();void run(async()=>{const r=await call(tool,{...p.args,preview_digest:p.preview_digest});el('editor').hidden=true;await load();notice('Saved: '+r.url)})};
context();addEventListener('openai:set_globals',()=>context());request('ui/initialize',{protocolVersion:'2026-01-26',appInfo:{name:'IBC editorial console',version:'1.0.0'},appCapabilities:{}}).then(init=>{context(init?.hostContext);parent.postMessage({jsonrpc:'2.0',method:'ui/notifications/initialized',params:{}},'*');ready=true;toggle();void run(()=>load())}).catch(error=>notice(error.message));
</script></body></html>`;
}
