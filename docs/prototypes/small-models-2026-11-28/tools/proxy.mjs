// Loopback-only recording proxy in front of Ollama. Changes nothing in the repo.
// node proxy.mjs <port> <gpu|cpu4> <logfile>
// cpu4 injects num_gpu:0,num_thread:4 (same profile as the bench). Logs counters only, plus prompt-prefix overlap.
import http from 'node:http';
import { appendFileSync } from 'node:fs';
const [port, profile, log] = process.argv.slice(2);
let last = '';
http.createServer((req, res) => {
  const chunks = [];
  req.on('data', (c) => chunks.push(c));
  req.on('end', async () => {
    let body = Buffer.concat(chunks).toString();
    let j = null, shared = 0, chars = 0;
    if (req.url === '/api/chat' && body) {
      j = JSON.parse(body);
      if (profile === 'cpu4') j.options = { ...(j.options ?? {}), num_gpu: 0, num_thread: 4 };
      j.keep_alive = '10m'; if (/^lfm3/.test(j.model) && j.think === undefined) j.think = false;
      body = JSON.stringify(j);
      const p = JSON.stringify(j.tools ?? '') + (j.messages ?? []).map((m) => m.content).join('\n');
      chars = p.length;
      while (shared < Math.min(p.length, last.length) && p[shared] === last[shared]) shared++;
      last = p;
    }
    const t0 = performance.now();
    try {
      const r = await fetch('http://127.0.0.1:11434' + req.url, { method: req.method, headers: { 'content-type': 'application/json' }, body: req.method === 'GET' ? undefined : body, signal: AbortSignal.timeout(1_800_000) });
      const text = await r.text();
      if (j) {
        let o = {}; try { o = JSON.parse(text); } catch { /* not JSON: logged without counters */ }
        appendFileSync(log, JSON.stringify({ at: Date.now(), model: j.model, profile, status: r.status, ms: performance.now() - t0, chars, sharedPrefixChars: shared, tools: j.tools?.length ?? 0, schema: !!j.format, prompt_tokens: o.prompt_eval_count, cached_tokens: o.prompt_eval_cached_count, prompt_ms: (o.prompt_eval_duration ?? 0) / 1e6, gen_tokens: o.eval_count, gen_ms: (o.eval_duration ?? 0) / 1e6, load_ms: (o.load_duration ?? 0) / 1e6, done_reason: o.done_reason, error: o.error }) + '\n');
      }
      res.writeHead(r.status, { 'content-type': 'application/json' }); res.end(text);
    } catch (e) {
      if (j) appendFileSync(log, JSON.stringify({ at: Date.now(), model: j.model, profile, status: 0, ms: performance.now() - t0, error: String(e) }) + '\n');
      res.writeHead(502); res.end(JSON.stringify({ error: String(e) }));
    }
  });
}).listen(Number(port), '127.0.0.1', () => console.log('proxy', port, profile));
