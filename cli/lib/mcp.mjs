import {createInterface} from 'node:readline';
import {fileURLToPath} from 'node:url';
import {once} from 'node:events';
import {CliError} from './errors.mjs';
import {tools, callTool} from './plugin-tools.mjs';

export function pluginConfig(agent) {
  // GUI hosts need absolute paths, including on Windows where npm creates .cmd shims.
  const command = process.execPath;
  const args = [fileURLToPath(new URL('../bin/sanzo.mjs', import.meta.url)), 'mcp'];
  if (agent === 'codex') return ['[mcp_servers.sanzo]', 'command = ' + JSON.stringify(command), 'args = ' + JSON.stringify(args)].join('\n');
  if (agent === 'vscode') return JSON.stringify({servers:{sanzo:{type:'stdio', command, args}}}, null, 2);
  if (['claude','cursor','generic'].includes(agent)) return JSON.stringify({mcpServers:{sanzo:{command, args}}}, null, 2);
  throw new CliError('请选择 codex、claude、cursor、vscode 或 generic。');
}

const legacy = ['2025-11-25','2025-06-18','2025-03-26','2024-11-05'];
const modern = '2026-07-28';
const versionKey = 'io.modelcontextprotocol/protocolVersion';
const error = (id, code, message, data) => ({jsonrpc:'2.0', id, error:{code, message, data}});

async function dispatch(line, context) {
  let message;
  try { message = JSON.parse(line); } catch { return error(null, -32700, 'Parse error'); }
  if (message?.jsonrpc !== '2.0' || typeof message.method !== 'string') return error(null, -32600, 'Invalid request');
  const {id, method, params = {}} = message;
  // Notifications must never trigger a tool or produce stdout.
  if (id === undefined) return;
  if (typeof id !== 'string' && !Number.isSafeInteger(id)) return error(null, -32600, 'Invalid request');
  if (!params || typeof params !== 'object' || Array.isArray(params)) return error(id, -32602, 'Invalid params');
  const requested = params._meta?.[versionKey];
  const serverInfo = {name:'sanzo-music', version:context.version};
  const capabilities = {tools:{}};
  const supportedVersions = [modern, ...legacy];
  if (requested && !supportedVersions.includes(requested)) return error(id, -32022, 'Unsupported protocol version', {supported:supportedVersions, requested});
  const reply = result => ({jsonrpc:'2.0', id, result:requested === modern ? {resultType:'complete', ...result} : result});
  switch (method) {
    case 'server/discover':
      return reply({resultType:'complete', supportedVersions, capabilities, ttlMs:3600000, cacheScope:'private',
        _meta:{'io.modelcontextprotocol/serverInfo':serverInfo}});
    case 'initialize':
      return reply({protocolVersion:legacy.includes(params.protocolVersion) ? params.protocolVersion : legacy[0], serverInfo, capabilities});
    case 'ping':
      return reply({});
    case 'tools/list':
      return reply({tools, ...(requested === modern ? {ttlMs:3600000, cacheScope:'private'} : {})});
    case 'tools/call': {
      const tool = tools.find(item => item.name === params.name);
      if (!tool) return error(id, -32602, 'Unknown tool');
      return reply(await callTool(tool, params.arguments === undefined ? {} : params.arguments, context));
    }
    default:
      return error(id, -32601, 'Method not found');
  }
}

// Newline-delimited JSON-RPC over stdio. Reserve stdout exclusively for protocol replies.
export async function serve(context) {
  const {stdin, stdout, signal} = context;
  const lines = createInterface({input:stdin, crlfDelay:Infinity, terminal:false, signal});
  for await (const line of lines) {
    if (signal?.aborted) break;
    if (!line.trim()) continue;
    const result = line.length > 65536 ? error(null, -32600, 'Request too large') : await dispatch(line, context);
    if (result && !stdout.write(JSON.stringify(result) + '\n')) await once(stdout, 'drain', {signal});
  }
}
