import {currentUser} from '/auth-session.js';
const instructions = {
  codex:'在 Codex 用户配置 ~/.codex/config.toml 中合并 [mcp_servers.sanzo]，Windows 使用用户主目录下的 .codex 文件夹。',
  claude:'把 mcpServers.sanzo 对象作为 JSON 参数，用 claude mcp add-json --scope user sanzo 添加到 Claude Code。若只供当前项目使用，可合并到项目的 .mcp.json。',
  cursor:'把 mcpServers.sanzo 合并到 Cursor 用户配置 ~/.cursor/mcp.json。',
  vscode:'打开命令面板，运行 “MCP: Open User Configuration”，将 servers.sanzo 合并到打开的 mcp.json。',
  generic:'在客户端的 MCP 设置中添加名为 sanzo 的本地 stdio 服务，填入输出中的 command 和 args。'
};
const agents = document.querySelectorAll('[data-agent]');
const status = document.querySelector('.copy-status');
const install = document.getElementById('install-prompt');
const config = document.getElementById('step-2');
let timer;
let previous;
function clearFeedback() {
  clearTimeout(timer);
  status.textContent = '';
  if (previous) {
    previous.querySelector('span').textContent = previous.dataset.label;
    previous.querySelector('use').setAttribute('href', '#copy-icon');
    previous = null;
  }
}

function choose(button) {
  clearFeedback();
  const agent = button.dataset.agent;
  const name = agent === 'generic' ? '当前 MCP 客户端' : button.textContent.trim();
  for (const item of agents) item.setAttribute('aria-pressed', String(item === button));
  config.textContent = 'sanzo plugin config ' + agent;
  document.getElementById('config-tip').textContent = '执行命令后，' + instructions[agent] + '保留原有配置，保存后重启客户端。';
  document.getElementById('install-tip').textContent = '复制下方提示词，粘贴到 ' + name + ' 的对话框中。';
  install.textContent = [
    '请帮我给' + (agent === 'generic' ? '' : ' ') + name + ' 安装 SANZO Music 的本地 MCP 插件。',
    '1. 检查 Node.js 24+ 和 npm，执行 ' + document.getElementById('step-0').textContent + ' 安装或更新 CLI。',
    '2. 运行 ' + config.textContent + ' 获取本机配置。' + instructions[agent] + '只修改 sanzo 条目，保留其他配置。无法操作时请告诉我手动步骤。',
    '3. 提醒我在本机终端自行运行 sanzo login。不要索取密码、Cookie、密钥或读取登录文件。',
    '4. 告诉我如何重启客户端并验证连接。仅用 sanzo_status 和 sanzo_models 验证，未经我明确同意不要提交任何生成请求。'
  ].join('\n');
}
for (const button of agents) button.addEventListener('click', () => choose(button));
choose(agents[0]);

for (const button of document.querySelectorAll('[data-copy]')) {
  const source = document.getElementById(button.dataset.copy);
  button.dataset.label = button.querySelector('span').textContent;
  if (source.tagName === 'CODE') button.setAttribute('aria-label', '复制' + source.closest('li').querySelector('h3').textContent + '命令');
  button.addEventListener('click', async () => {
    const text = source.textContent;
    clearFeedback();
    try {
      await navigator.clipboard.writeText(text);
      if (text !== source.textContent) return;
      clearFeedback();
      previous = button;
      button.querySelector('span').textContent = '已复制';
      button.querySelector('use').setAttribute('href', '#done-icon');
      status.textContent = '已复制到剪贴板';
      timer = setTimeout(clearFeedback, 2200);
    } catch {
      if (text !== source.textContent) return;
      const range = document.createRange();
      range.selectNodeContents(source);
      const selection = window.getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
      status.textContent = '已选中文字，请手动复制';
      timer = setTimeout(clearFeedback, 4800);
    }
  });
}

const studioStates = {
  offline:'未连接，歌曲使用 RunningHub',
  cold:'等待首单，确认提交后将尝试唤醒 GPU',
  warming:'等待 GPU 就绪，歌曲暂由 RunningHub 处理',
  ready:'已就绪，可接收新歌曲',
  busy:'正在生成或回传，其他新歌使用 RunningHub',
  drain:'暂停接收新歌，等待当前结果'
};
const studioModels = {'ace-step':'ACE-Step XL','yue2':'YuE2','minimax-music':'MiniMax Music 3'};
const guide = document.getElementById('studio-guide');
const refresh = document.getElementById('refresh-studio');
const info = document.getElementById('studio-state');
async function checkStudio() {
  refresh.disabled = true;
  try {
    const response = await fetch('/api/colab/status', {cache:'no-store'});
    if ([401,403].includes(response.status)) { guide.hidden = true; return; }
    if (!response.ok) throw Error();
    const {state,models} = await response.json();
    const labels = models?.map(m => studioModels[m]).filter(Boolean).join('、');
    info.textContent = [studioStates[state], labels].filter(Boolean).join(' · ');
  } catch {
    info.textContent = '未能获取连接状态，请稍后刷新。';
  } finally { refresh.disabled = false; }
}
refresh.addEventListener('click',checkStudio);
currentUser().then(user => {
  if (user?.role === 'admin') { guide.hidden = false; return checkStudio(); }
}).catch(() => {});
