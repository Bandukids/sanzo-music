import {readFile, mkdir, open, rename, chmod, rm} from 'node:fs/promises';
import {dirname, resolve, join} from 'node:path';
import {homedir} from 'node:os';
import {randomUUID} from 'node:crypto';
import {CliError} from './errors.mjs';

export const SITE_ORIGIN = 'https://sanzomusic.com';

export function configPath(env) {
  return resolve(join(env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'sanzo', 'config.json'));
}

export async function readConfig(path) {
  try {
    const data = JSON.parse(await readFile(path, 'utf8'));
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw Error('shape');
    // Upgrade only the sanzomusic.com session from v0.1; discard other sites and URLs.
    const cookie = data.cookie ?? data.sessions?.[SITE_ORIGIN]?.cookie;
    return cookie ? {cookie: validateCookie(cookie)} : {};
  } catch (error) {
    if (error.code === 'ENOENT') return {};
    throw new CliError('无法读取本地登录信息，请运行 sanzo auth login 重新登录。', {code: 'SESSION', exitCode: 3});
  }
}

export async function writeConfig(path, data) {
  const session = data.cookie ? {cookie: validateCookie(data.cookie)} : {};
  await mkdir(dirname(path), {recursive: true, mode: 0o700});
  const temporary = `${path}.${randomUUID()}.tmp`;
  try {
    const file = await open(temporary, 'wx', 0o600);
    try { await file.writeFile(JSON.stringify(session, null, 2) + '\n'); } finally { await file.close(); }
    await rename(temporary, path);
    await chmod(path, 0o600);
  } finally { await rm(temporary, {force: true}); }
}

export function validateCookie(value) {
  if (typeof value !== 'string' || !value.trim() || /[\r\n\x00-\x1f\x7f]/.test(value) || value.length > 16384 || !value.includes('=')) throw new CliError('Cookie 格式无效；请输入请求的 Cookie 值，不含 Cookie: 前缀。');
  return value.trim();
}
