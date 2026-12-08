import { isObject, type JsonObject } from './http-response.ts';
import { InvalidToolArgumentsError, type McpSurface } from './mcp-skills.ts';

export interface ReadApp {
  name: string;
  uri: string;
  title: string;
  description: string;
  readTools: string[];
  html: string;
}

const mimeType = 'text/html;profile=mcp-app';
const cache = { resultType: 'complete', ttlMs: 300_000, cacheScope: 'private' };

export function withMcpApp(surface: McpSurface, app: ReadApp): McpSurface {
  const skills = surface.skills;
  if (!skills || surface.hasTool(app.name) || app.readTools.some(name => !surface.hasTool(name))) {
    throw new Error('Invalid app surface');
  }
  const launcher = {
    name: app.name, title: app.title, description: app.description,
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    _meta: {
      ui: { resourceUri: app.uri, visibility: ['app'] },
      'openai/ui': { entrypoints: [{ type: 'global' }, { type: 'thread' }] },
    },
  };
  return {
    ...surface,
    tools: () => [...surface.tools().map(tool => {
      if (typeof tool.name !== 'string') return tool;
      const meta = isObject(tool._meta) ? tool._meta : {};
      const ui = isObject(meta.ui) ? meta.ui : {};
      return { ...tool, _meta: { ...meta, ui: { ...ui, visibility: app.readTools.includes(tool.name) ? ['model', 'app'] : ['model'] } } };
    }), launcher],
    hasTool: name => name === app.name || surface.hasTool(name),
    async callTool(name, raw) {
      if (name !== app.name) return await surface.callTool(name, raw);
      const args = raw === undefined ? {} : raw;
      if (!isObject(args) || Object.keys(args).length) throw new InvalidToolArgumentsError('arguments');
      return { content: [], structuredContent: {}, isError: false };
    },
    skills: {
      rpc(method, params): JsonObject | null {
        if (method === 'resources/read' && isObject(params) && params.uri === app.uri) {
          return { result: { ...cache, contents: [{ uri: app.uri, mimeType, text: app.html,
            _meta: {
              ui: { prefersBorder: false, csp: { connectDomains: [], resourceDomains: [] } },
              'openai/ui': { availableDisplayModes: ['inline', 'fullscreen'], preferredDisplayMode: 'fullscreen' },
            },
          }] } };
        }
        const reply = skills.rpc(method, params);
        if (method === 'resources/list' && reply && isObject(reply.result) && Array.isArray(reply.result.resources)) {
          return { result: { ...reply.result, resources: [...reply.result.resources,
            { uri: app.uri, name: app.name, title: app.title, mimeType }] } };
        }
        return reply;
      },
    },
  };
}

interface DashboardConfig {
  title: string;
  kind: 'status' | 'repository';
  projects?: readonly string[];
}

export function readDashboard(config: DashboardConfig): string {
  const data = JSON.stringify(config).replace(/</g, '\\u003c');
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>
  :root{color-scheme:light dark;font:14px system-ui}body{margin:0;padding:16px;color:CanvasText;background:Canvas}
  h1{font-size:20px;margin:0 0 12px}form{display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin-bottom:12px}
  button,input,select{font:inherit;padding:8px;border:1px solid GrayText;border-radius:8px;background:Canvas;color:CanvasText}button:disabled{opacity:.5}
  #cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:8px}.card{padding:12px;border:1px solid GrayText;border-radius:10px;overflow-wrap:anywhere}
  .card strong{display:block;margin-bottom:6px}pre{white-space:pre-wrap;overflow-wrap:anywhere;max-height:55vh;overflow:auto}#notice{min-height:1.5em}
  </style></head><body><h1 id="title"></h1><form id="form"><label id="scopeLabel"></label>
  <label id="detailLabel" hidden><input type="checkbox" id="detail"> Diagnostics</label>
  <button id="load" disabled>Load</button><button type="button" id="attach" disabled>Attach to chat</button></form>
  <p id="notice" role="status">Connecting…</p><div id="cards"></div><pre id="result"></pre><script>
  const config=${data};
  const el=id=>document.getElementById(id);
  const scope=document.createElement(config.kind==='status'?'select':'input');
  scope.id='scope';el('title').textContent=config.title;
  el('scopeLabel').textContent=config.kind==='status'?'Project ':'Repository ';
  el('scopeLabel').append(scope);
  if(config.kind==='status'){
    for(const name of ['All',...config.projects]){const opt=document.createElement('option');opt.value=name==='All'?'':name;opt.textContent=name;scope.append(opt)}
    el('detailLabel').hidden=false;
  }else{scope.placeholder='owner/repo';scope.maxLength=128;scope.required=true}
  let seq=0, attached=null;
  const pending=new Map();
  function request(method,params){return new Promise((resolve,reject)=>{
    const id=++seq,timer=setTimeout(()=>{pending.delete(id);reject(Error('Host timeout'))},45000);
    pending.set(id,{resolve,reject,timer});parent.postMessage({jsonrpc:'2.0',id,method,params},'*');
  })}
  addEventListener('message',event=>{
    if(event.source!==parent)return;const msg=event.data;
    if(!msg||msg.jsonrpc!=='2.0'||!pending.has(msg.id))return;
    const p=pending.get(msg.id);pending.delete(msg.id);clearTimeout(p.timer);
    if(msg.error)p.reject(Error(msg.error.message||'Host error'));else p.resolve(msg.result);
  });
  async function load(){
    attached=null;scope.disabled=true;el('detail').disabled=true;el('attach').disabled=true;el('load').disabled=true;el('notice').textContent='Loading…';el('cards').replaceChildren();el('result').textContent='';
    const status=config.kind==='status',value=scope.value.trim().replace(/^(trvny|travnie)(?=\\/)/i,owner=>owner.toLowerCase());
    try{
      if(!status&&!/^(trvny|travnie)\\/[A-Za-z0-9._-]+$/i.test(value))throw Error('Use a scoped owner/repo');
      const args=status?{...(value?{project:value}:{}),detail:el('detail').checked}:{repository:value};
      const response=await request('tools/call',{name:status?'status':'getRepositoryContext',arguments:args});
      if(!response||response.isError)throw Error('Tool failed');
      const result=response.structuredContent??response.content;
      if(status&&result&&result.projects){
        for(const [name,project] of Object.entries(result.projects)){
          const card=document.createElement('div'),heading=document.createElement('strong'),body=document.createElement('div');
          card.className='card';heading.textContent=name+' · '+String(project.verdict??'unknown');body.textContent=String(project.headline??'');
          card.append(heading,body);el('cards').append(card);
        }
        attached='Service status: '+JSON.stringify({checkedAt:result.checkedAt,overall:result.overall,projects:Object.fromEntries(Object.entries(result.projects).map(([name,p])=>[name,{verdict:p.verdict,headline:p.headline}]))}).slice(0,4000);
      }else if(!status){attached='Selected Gremlin repository: '+value;}
      el('result').textContent=JSON.stringify(result??null,null,2).slice(0,24000);
      el('notice').textContent='Loaded';el('attach').disabled=!attached;
    }catch(error){el('notice').textContent=String(error)}finally{scope.disabled=false;el('detail').disabled=false;el('load').disabled=false}
  }
  el('form').addEventListener('submit',event=>{event.preventDefault();void load()});
  function clearSelection(){attached=null;el('attach').disabled=true;el('cards').replaceChildren();el('result').textContent=''}
  scope.addEventListener('input',clearSelection);el('detail').addEventListener('change',clearSelection);
  el('attach').onclick=async()=>{if(!attached)return;el('attach').disabled=true;scope.disabled=true;el('detail').disabled=true;el('load').disabled=true;try{
    await request('ui/update-model-context',{content:[{type:'text',text:attached,_meta:{'openai/title':config.title,'openai/group':{title:config.title}}}]});
    el('notice').textContent='Attached to chat';
  }catch(error){el('notice').textContent=String(error)}finally{scope.disabled=false;el('detail').disabled=false;el('load').disabled=false;el('attach').disabled=!attached}};
  request('ui/initialize',{protocolVersion:'2026-01-26',appInfo:{name:config.title,version:'1.0.0'},appCapabilities:{}}).then(()=>{
    parent.postMessage({jsonrpc:'2.0',method:'ui/notifications/initialized',params:{}},'*');el('notice').textContent='Ready';el('load').disabled=false;
  }).catch(error=>{el('notice').textContent=String(error)});
  </script></body></html>`;
}
