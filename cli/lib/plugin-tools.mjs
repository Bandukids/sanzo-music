import {createCommands} from './commands.mjs';
import {Client} from './client.mjs';
import {configPath, readConfig, validateCookie} from './config.mjs';

const commands = new Map(createCommands().map(c => [c.path, c]));
const string = maxLength => ({type:'string', minLength:1, maxLength});
const choices = (...values) => ({type:'string', enum:values});
const confirm = {type:'boolean', enum:[true], description:'仅在用户明确同意本次消耗额度后传 true。'};
const requestKey = {...string(100), minLength:16, pattern:'^[a-zA-Z0-9_-]+$',
  description:'每个新任务使用不同的 UUID。如遇超时，先查询任务，同一任务重试必须沿用原值。'};
const generation = {title:string(80), requestKey, confirm};

function tool(name, description, properties = {}, required = []) {
  const readOnlyHint = !properties.confirm;
  return {name, description, inputSchema:{type:'object', properties, required, additionalProperties:false},
    annotations:{readOnlyHint, destructiveHint:false, idempotentHint:readOnlyHint || !!properties.requestKey, openWorldHint:name !== 'sanzo_models'}};
}

export const tools = [
  tool('sanzo_status', '检查本机 SANZO CLI 登录状态，不返回账号信息。'),
  tool('sanzo_models', '列出插件支持的歌曲和语音模型，不调用 AI。'),
  tool('sanzo_jobs', '查看当前账号最近十个任务的摘要。'),
  tool('sanzo_job', '按任务 ID 查询状态，不触发重新提交。', {id:{...string(36), pattern:'^[a-f0-9-]{36}$'}}, ['id']),
  tool('sanzo_assistant', '根据主题写歌词或推荐音乐风格。消耗 AI 额度，请先向用户确认，不自动重试。',
    {action:choices('lyrics','styles'), text:string(500), confirm}, ['action','text','confirm']),
  tool('sanzo_song', '提交歌曲任务，提供歌词或指定纯音乐。消耗生成额度，先向用户确认。通过 sanzo_job 查询进度。',
    {...generation, model:choices('ace-step','minimax-music','yue2'), styles:string(1000), lyrics:string(5000), instrumental:{type:'boolean'}},
    ['styles','requestKey','confirm']),
  tool('sanzo_speech', '使用预设音色生成语音。消耗生成额度，先向用户确认。通过 sanzo_job 查询进度。',
    {...generation, text:string(3000), voice:choices('soft','bright','deep','energetic')}, ['text','requestKey','confirm'])
];

// Enforce the same small schema on the server even if a host skips input validation.
function valid({properties, required}, args) {
  if (!args || typeof args !== 'object' || Array.isArray(args) || required.some(k => !Object.hasOwn(args, k))) return false;
  return Object.entries(args).every(([key, value]) => {
    if (!Object.hasOwn(properties, key)) return false;
    const spec = properties[key];
    if (typeof value !== spec.type || (spec.enum && !spec.enum.includes(value))) return false;
    return spec.type !== 'string' || (value.trim() && value.length >= (spec.minLength || 1)
      && value.length <= (spec.maxLength || Infinity) && (!spec.pattern || new RegExp(spec.pattern).test(value)));
  });
}

function summary({id, status, input, createdAt, assetId}) {
  return {id, status, title:input?.title, model:input?.model, createdAt, assetId};
}
function response(value, isError = false) {
  return {content:[{type:'text', text:JSON.stringify(value)}], isError};
}

export async function callTool(tool, args, {env, fetchImpl, timeout, signal}) {
  const name = tool.name;
  if (!valid(tool.inputSchema, args)) return response({error:'请核对参数。消耗额度的操作须先得到用户确认并传入 confirm=true。'}, true);
  if (name === 'sanzo_song' && !!args.lyrics === !!args.instrumental) return response({error:'请提供歌词或指定纯音乐，二者选一。'}, true);
  const login = () => response({loggedIn:false, message:'请本人在本机终端运行 sanzo login，勿在对话中提供凭据。'}, name !== 'sanzo_status');
  try {
    const invoke = (path, options = {}, args = []) => {
      const command = commands.get(path);
      return command.handler({command, client, options, args, literalText:true, progress() {}});
    };
    let client;
    if (name === 'sanzo_models') {
      const {models} = await invoke('models');
      return response({models:models.filter(m => m.group === 'Songs' || m.id === 'qwen-voice-design')});
    }
    // Long-lived hosts should see a subsequent terminal login or logout immediately.
    const cookie = env.SANZO_COOKIE || (await readConfig(configPath(env))).cookie;
    if (!cookie) return login();
    client = new Client({cookie:validateCookie(cookie), fetchImpl, timeout, signal});
    switch (name) {
      case 'sanzo_status':
        await invoke('auth status');
        return response({loggedIn:true});
      case 'sanzo_jobs':
        return response({jobs:(await invoke('jobs list')).jobs.slice(0,10).map(summary)});
      case 'sanzo_job':
        return response(summary((await invoke('jobs get', {}, [args.id])).job));
      case 'sanzo_assistant': {
        const {result} = await invoke('assistant', {text:args.text, target:'description'}, [args.action]);
        return response({text:result.text, styles:result.styles});
      }
      case 'sanzo_song':
      case 'sanzo_speech': {
        const {requestKey, confirm, ...options} = args;
        const {job} = await invoke(name === 'sanzo_song' ? 'songs create' : 'speech design', {...options, 'request-key':requestKey});
        return response({...summary(job), requestKey});
      }
    }
  } catch (error) {
    if (error.status === 401 || error.code === 'SESSION') return login();
    // Never forward the unfiltered CLI error, HTTP response or provider details.
    return response({error:args.requestKey ? '提交未确认。先查 sanzo_jobs，勿换新标识重发。' : '操作失败，请检查登录状态、参数和网络。',
      status:error.status, requestKey:args.requestKey}, true);
  }
}
