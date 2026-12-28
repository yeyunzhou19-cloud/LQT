import { createServer } from 'node:http';
import { DatabaseSync } from 'node:sqlite';
import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

const routes = new Map([
  ['/v1/chat/completions', '/chat/completions'],
  ['/v1/messages', '/anthropic/v1/messages']
]);
const models = ['deepseek-v4-pro', 'deepseek-flash'];
const digest = key => createHash('sha256').update(key).digest('hex');
const respond = (res, code, data) => {
  res.writeHead(code, {'content-type':'application/json; charset=utf-8'});
  res.end(JSON.stringify(data));
};

export function gateway({ serviceKey, accounts, secret, database, send = fetch, timeout = 90000 }) {
  if (!secret || !database || !Array.isArray(accounts) || !accounts.length)
    throw Error('Missing server configuration');
  if (typeof serviceKey !== 'string' || !/^[a-f0-9]{64}$/.test(serviceKey) || serviceKey === secret)
    throw Error('Invalid LQT service credential');
  const expected = Buffer.from(serviceKey);
  const keys = new Map();
  const ids = new Set();
  for (const {id, key, daily} of accounts) {
    if (!/^[a-z0-9_-]{1,64}$/i.test(id ?? '') || typeof id !== 'string' ||
        typeof key !== 'string' || !/^[A-Za-z0-9_-]{32,128}$/.test(key) ||
        key === serviceKey || key === secret || ids.has(id) || keys.has(digest(key)) ||
        !Number.isSafeInteger(daily) || daily < 1) throw Error('Invalid gateway account');
    keys.set(digest(key), {id, daily});
    ids.add(id);
  }
  const db = new DatabaseSync(database);
  db.exec(`
    PRAGMA busy_timeout=3000;
    CREATE TABLE IF NOT EXISTS calls (
      request TEXT PRIMARY KEY, owner TEXT, day TEXT, started INTEGER,
      model TEXT, route TEXT, status TEXT
    );
    CREATE INDEX IF NOT EXISTS owner_day ON calls(owner,day);
  `);
  const reserve = db.prepare(`INSERT INTO calls
    SELECT ?,?,?,?,?,?,'pending' WHERE
    (SELECT count(*) FROM calls WHERE owner=? AND day=?) < ?`);
  const finish = db.prepare('UPDATE calls SET status=? WHERE request=?');
  const count = db.prepare('SELECT count(*) AS used FROM calls WHERE owner=? AND day=?');
  const active = new Map();
  let total = 0;
  const server = createServer({requestTimeout:15000, headersTimeout:10000}, async (req,res) => {
    const request = randomUUID();
    res.setHeader('x-request-id',request);
    res.setHeader('cache-control','no-store');
    const fail = (code,message) => {
      if (res.headersSent) return res.destroy();
      res.setHeader('connection','close');
      respond(res,code,{error:{message},request});
    };
    const supplied = req.headersDistinct['x-lqt-service-key'];
    if (supplied?.length !== 1 || !/^[a-f0-9]{64}$/.test(supplied[0]) ||
        !timingSafeEqual(Buffer.from(supplied[0]),expected))
      return fail(403,'internal_only');
    if (req.method === 'GET' && req.url === '/healthz') return respond(res,200,{ok:true});
    const token = req.headers.authorization?.match(/^Bearer ([A-Za-z0-9_-]+)$/i)?.[1];
    const alternate = req.headers['x-api-key'];
    if (req.headers.authorization && alternate) return fail(400,'ambiguous_credentials');
    const account = keys.get(digest(token || alternate || ''));
    if (!account) return fail(401,'unauthorized');
    const {id,daily} = account;
    if (total >= 32 || (active.get(id) || 0) >= 2) return fail(429,'busy');
    total++;
    active.set(id,(active.get(id)||0)+1);
    let reserved = false, status = 'failed';
    const stop = new AbortController();
    res.once('close',()=>{ if (!res.writableFinished) stop.abort(); });
    const timer = setTimeout(()=>stop.abort(),timeout);
    try {
      const day = new Date().toISOString().slice(0,10);
      if (req.method === 'GET' && req.url === '/v1/usage')
        return respond(res,200,{day,daily,used:count.get(id,day).used});
      if (req.method === 'GET' && req.url === '/v1/models')
        return respond(res,200,{object:'list',data:models.map(id=>({id,object:'model',owned_by:'deepseek'}))});
      const path = routes.get(req.url);
      if (!path || req.method !== 'POST') return fail(404,'unknown_route');
      if (req.headers['content-type']?.split(';')[0].trim() !== 'application/json')
        return fail(415,'json_required');
      const chunks = [];
      let size = 0;
      for await (const chunk of req.iterator({destroyOnReturn:false})) {
        size += chunk.length;
        if (size > 524288) return fail(413,'body_limit');
        chunks.push(chunk);
      }
      let body;
      try { body = JSON.parse(Buffer.concat(chunks).toString()); }
      catch { return fail(400,'invalid_json'); }
      if (!models.includes(body?.model)) return fail(400,'unsupported_model');
      const limit = body.max_tokens ?? 2048;
      if (!Array.isArray(body.messages) || !body.messages.length ||
          !Number.isInteger(limit) || limit < 1 || limit > 4096 ||
          (body.stream !== undefined && typeof body.stream !== 'boolean'))
        return fail(400,'invalid_parameters');
      const data = {model:body.model,messages:body.messages,max_tokens:limit};
      for (const field of ['system','tools','tool_choice','stream','temperature','top_p','stop','stop_sequences','response_format','stream_options','thinking']) {
        if (Object.hasOwn(body,field)) data[field] = body[field];
      }
      if (stop.signal.aborted) return fail(408,'request_timeout');
      reserved = reserve.run(request,id,day,Date.now(),body.model,req.url,id,day,daily).changes === 1;
      if (!reserved) return fail(429,'daily_limit');
      const headers = {'content-type':'application/json'};
      if (req.url === '/v1/messages') {
        headers['x-api-key'] = secret;
        headers['anthropic-version'] = '2023-06-01';
      } else headers.authorization = 'Bearer ' + secret;
      const upstream = await send('https://api.deepseek.com'+path,{
        method:'POST',headers,body:JSON.stringify(data),redirect:'error',signal:stop.signal
      });
      const type = upstream.headers.get('content-type')?.split(';')[0].trim();
      if (!upstream.ok || !upstream.body || type !== (data.stream ? 'text/event-stream':'application/json')) {
        await upstream.body?.cancel();
        return fail(upstream.status === 429 ? 429 : 502,'upstream_error');
      }
      res.writeHead(200,{'content-type':type+'; charset=utf-8','x-accel-buffering':'no'});
      await pipeline(Readable.fromWeb(upstream.body),res,{signal:stop.signal});
      status = 'delivered';
    } catch {
      if (!res.destroyed) {
        if (!reserved) fail(503,'gateway_unavailable');
        else if (stop.signal.aborted) fail(504,'timeout');
        else fail(502,'upstream_error');
      }
    } finally {
      clearTimeout(timer);
      active.set(id,active.get(id)-1);
      total--;
      if (reserved) {
        try { finish.run(status,request); }
        catch { console.error('ledger_update_failed',request); }
      }
    }
  });
  server.once('close',()=>db.close());
  return server;
}

if (import.meta.main) {
  process.umask(0o077);
  const env = process.env;
  if (env.LQT_ENABLE_DEEPSEEK !== 'yes') throw Error('DeepSeek disabled');
  let accounts;
  try { accounts = JSON.parse(env.LQT_ACCOUNTS); }
  catch { throw Error('Invalid LQT_ACCOUNTS'); }
  const server = gateway({serviceKey:env.LQT_SERVICE_KEY,accounts,secret:env.DEEPSEEK_API_KEY,database:env.LQT_DB});
  server.listen(8787,'127.0.0.1',()=>console.log('LQT gateway listening on loopback:8787'));
}
