import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync,rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gateway } from './gateway.mjs';

const key = 'a'.repeat(40);
const second = 'b'.repeat(40);
const accounts = [{id:'u1',key,daily:1},{id:'u2',key:second,daily:2}];
const body = {model:'deepseek-v4-pro',messages:[{role:'user',content:'hello'}]};
const config = {accounts,secret:'fixture',database:':memory:'};
async function start(t, opts={}) {
  const calls = [];
  const server = gateway({...config,send:async(url,options)=>{
    calls.push({url,...options});
    return JSON.parse(options.body).stream ?
      new Response('data: ok\n\n',{headers:{'content-type':'text/event-stream'}}) :
      Response.json({choices:[{message:{content:'ok'}}]});
  },...opts});
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const close = async()=>{
    if (!server.listening) return;
    server.close();
    await once(server,'close');
  };
  t.after(close);
  const root = 'http://127.0.0.1:'+server.address().port;
  const get = (path,k=key)=>fetch(root+path,{headers:{authorization:'Bearer '+k}});
  const post = (data=body,path='/v1/chat/completions',headers={authorization:'Bearer '+key})=>
    fetch(root+path,{method:'POST',headers:{'content-type':'application/json',...headers},
      body:typeof data === 'string'?data:JSON.stringify(data)});
  return {calls,get,post,close};
}
test('fail closed without credentials',()=>{
  assert.throws(()=>gateway({...config,secret:''}));
  assert.throws(()=>gateway({...config,accounts:[accounts[0],accounts[0]]}));
});
test('invalid requests never reach provider',async t=>{
  const {post,get,calls}=await start(t);
  assert.equal((await get('/healthz','x')).status,200);
  assert.equal((await get('/v1/models','x')).status,401);
  assert.equal((await post(body,'/v1/messages',{})).status,401);
  assert.equal((await post(body,'/v1/messages',{authorization:'Bearer '+key,'x-api-key':second})).status,400);
  assert.equal((await post('{')).status,400);
  assert.equal((await post('a'.repeat(524289))).status,413);
  assert.equal((await post({...body,model:'unlisted'})).status,400);
  assert.equal((await post({...body,max_tokens:4097})).status,400);
  assert.equal((await post(body,'/v1/chat/completions?host=x')).status,404);
  assert.equal(calls.length,0);
});
test('chat forwards tools but drops client routing and cookies',async t=>{
  const {post,calls}=await start(t);
  const tools=[{type:'function',function:{name:'check'}}];
  const r=await post({...body,tools,base_url:'https://invalid.test'},undefined,
    {authorization:'Bearer '+key,cookie:'private'});
  assert.equal((await r.json()).choices[0].message.content,'ok');
  assert.equal(calls[0].url,'https://api.deepseek.com/chat/completions');
  assert.equal(calls[0].headers.authorization,'Bearer fixture');
  assert.equal(calls[0].headers.cookie,undefined);
  assert.equal(calls[0].redirect,'error');
  assert.deepEqual(JSON.parse(calls[0].body),{...body,tools,max_tokens:2048});
});
test('messages supports SSE and server-managed credentials',async t=>{
  const {post,calls}=await start(t);
  const r=await post({...body,stream:true},'/v1/messages',{'x-api-key':key});
  assert.equal(await r.text(),'data: ok\n\n');
  assert.equal(calls[0].url,'https://api.deepseek.com/anthropic/v1/messages');
  assert.equal(calls[0].headers['x-api-key'],'fixture');
});
test('concurrent limits persist across restart and isolate users',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'lqt-'));
  const database=join(dir,'usage.db');
  try {
    const a=await start(t,{database});
    const results=await Promise.all([a.post(),a.post()]);
    assert.deepEqual(results.map(r=>r.status).sort(),[200,429]);
    await a.close();
    const b=await start(t,{database});
    assert.equal((await b.post()).status,429);
    assert.equal((await (await b.get('/v1/usage')).json()).used,1);
    assert.equal((await (await b.get('/v1/usage',second)).json()).used,0);
    await b.close();
  } finally {rmSync(dir,{recursive:true,force:true});}
});
test('upstream errors are redacted',async t=>{
  const {post}=await start(t,{send:async()=>new Response('fixture',{status:403})});
  const r=await post();
  assert.equal(r.status,502);
  assert.doesNotMatch(await r.text(),/fixture/);
});
test('timeout and concurrency ceiling',async t=>{
  const {post}=await start(t,{timeout:150,send:(_,opts)=>new Promise((_,reject)=>
    opts.signal.addEventListener('abort',()=>reject(Error('timeout'))))});
  const responses=await Promise.all(Array.from({length:3},()=>post(body,'/v1/messages',{'x-api-key':second})));
  assert.deepEqual(responses.map(r=>r.status).sort(),[429,504,504]);
});
