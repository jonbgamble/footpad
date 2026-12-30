import stringify from 'json-stringify-pretty-compact';
import { createServer, IncomingMessage, ServerResponse } from 'node:http';
import pc from 'picocolors';

import { env, errorMark, warnMark } from './env.ts';

export async function startConsole() {
  if (!env.remoteLog || !env.watch) return;
  createServer((req: IncomingMessage, res: ServerResponse) => {
    const fwdFor = req.headers['x-forwarded-for'];
    const ip = (Array.isArray(fwdFor) ? fwdFor[0] : fwdFor) ?? 'web';
    if (req.method === 'OPTIONS') {
      return res
        .writeHead(200, '', {
          'Access-Control-Allow-Origin': '*',
          'Access-Control-Allow-Methods': 'POST',
          'Access-Control-Allow-Private-Network': 'true',
        })
        .end();
    }
    if (req.method !== 'POST') return res.writeHead(404).end();
    let body = '';

    req.on('data', chunk => (body += chunk.toString()));
    return req.on('end', () => {
      try {
        const [levelAndVal] = Object.entries<string>(JSON.parse(body));
        const level = levelAndVal[0];
        let val = levelAndVal[1];
        const mark = level === 'error' ? `${errorMark} ` : level === 'warn' ? `${warnMark} ` : '';

        if (!Array.isArray(val)) throw new Error('Incorrect value');
        else if (val.length <= 1) val = val[0] ?? '';
        else if (val.every(x => typeof x !== 'object')) val = val.join(' ');

        if (typeof val !== 'string') val = stringify(val, { indent: 2, maxLength: 80 });

        env.log(`${mark}${pc.gray(val)}`, ip);
        return res
          .writeHead(200, { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'POST' })
          .end();
      } catch {
        return res.writeHead(400).end();
      }
    });
  }).listen(8666);
}
