# SANZO Music CLI

这是 [sanzomusic.com](https://sanzomusic.com) 的专用 CLI，安装后直接操作网站上的创作、语音、Studio、作品与素材、专辑、封面、公开发布和账号管理。网站地址已内置，只需登录网站账号即可使用，无需配置网址、运行本地服务器或填写 DeepSeek / RunningHub 密钥。

需要 **Node.js 24+**。无第三方运行时依赖。当前版本 `0.5.0`。

## 安装

```sh
# 从已部署本版本的 SANZO 网站安装
npm install -g https://sanzomusic.com/sanzo-cli.tgz

# 或：克隆后安装独立 CLI
git clone https://github.com/Bandukids/sanzo-music.git
cd sanzo-music
npm install -g ./cli

sanzo --version
sanzo --help
sanzo songs create --help
```

源码也可直接运行 `node cli/bin/sanzo.mjs` 或 `npm run cli -- ...`，同样连接线上 sanzomusic.com。

## 在 Agent 里使用 SANZO

打开 [插件配置](https://sanzomusic.com/plugins/)，选择客户端，复制安装提示词发给它。插件与 CLI 在同一台电脑、同一用户下运行，通过 [MCP 标准输入输出](https://modelcontextprotocol.io/specification/2025-11-25/basic/transports) 通信。仅支持远程 URL 的客户端不能直接使用本地插件。

也可以手动安装。先按上文安装 CLI，确认 `sanzo --version` 至少为 `0.4.0`，再由本人在终端运行 `sanzo login`。运行下表对应的命令，只把输出中的 `sanzo` 项合并到已有配置，保存后重启客户端。命令使用本机 Node 和 CLI 的绝对路径，移动安装位置后需要重新生成。

| 客户端 | 获取配置 | 合并位置 |
| --- | --- | --- |
| [Codex](https://developers.openai.com/codex/mcp/) | `sanzo plugin config codex` | 用户目录下 `.codex/config.toml` 的 `[mcp_servers.sanzo]` |
| [Claude Code](https://code.claude.com/docs/en/mcp) | `sanzo plugin config claude` | 项目的 `.mcp.json` 中的 `mcpServers.sanzo`，也可使用 `claude mcp add-json` 进行用户级注册 |
| [Cursor](https://cursor.com/docs/context/mcp) | `sanzo plugin config cursor` | 用户目录下 `.cursor/mcp.json` 的 `mcpServers.sanzo` |
| [VS Code](https://code.visualstudio.com/docs/agent-customization/mcp-servers) | `sanzo plugin config vscode` | 在命令面板运行 `MCP: Open User Configuration`，合并 `servers.sanzo` |
| 其他本地 MCP 客户端 | `sanzo plugin config generic` | 选择 stdio，将输出中 `command` 和 `args` 分别填入命令和参数 |

新建对话，发送下面的验证提示词。

> 请调用 sanzo_status 检查 SANZO 登录状态，再用 sanzo_models 列出可用模型。只做查询，不要生成作品。

- `sanzo_status` 和 `sanzo_models` 可在登录前调用。`sanzo_jobs` 和 `sanzo_job` 只查询当前账号的任务摘要。
- `sanzo_assistant` 写词或推荐风格，`sanzo_song` 和 `sanzo_speech` 提交生成任务。这些操作会消耗额度，需要 Agent 传入 `confirm: true`。请在客户端保留逐次工具审批，参数本身不能证明用户已授权。每个新生成任务使用新的 `requestKey`，遇到超时先查询，同一任务重试使用原标识。
- 插件由客户端启动 `sanzo mcp`，无需另开监听端口。不要将登录配置、密码、Cookie 或 API 密钥发给 Agent，避免把含本机路径的配置提交到共享仓库。移除客户端中的 `sanzo` 条目即可断开插件。

## 个人 ColabStudio 创作会话

需要 SANZO 管理员账号、ColabStudio 本机网关和有效的 Colab 计算单元。请在本人交互创作时使用，遵守 [Colab 使用限制](https://research.google.com/colaboratory/faq.html)。网站和 RunningHub 可独立运行。

1. 用管理员账号运行 `sanzo login`。在 ColabStudio 中打开本机网关（127.0.0.1，端口 8788），创建专用 API Key。无需公网隧道。
2. 运行 `sanzo colab check`，在隐藏输入提示中粘贴网关密钥。此命令列出可运行和缺少的工作流，不会启动 GPU。
3. 确认 GPU 型号、计算单元余额和自动释放设置。在终端运行 `sanzo colab start --minutes 30` 并输入网关密钥。在[插件配置](https://sanzomusic.com/plugins/)中刷新个人算力状态，保持终端打开。
4. GPU 冷启动时，本人首个受支持的歌曲由 RunningHub 接单后，CLI 最多唤醒一次本机网关管理的实例。GPU 就绪后，空闲时接收一首新歌。启动中、繁忙、未连接或缺少工作流时，继续走 RunningHub。DeepSeek 仍负责编排。
5. 到期后停止接新歌，等待现有任务返回。按 Ctrl+C 可提前断开，**不会自动释放 GPU**。请在 ColabStudio 检查并释放不用的实例，避免持续消耗计算单元。

网关密钥只发送至本机。命令也接受 `--key-stdin` 或仅传给当前进程的 `SANZO_COLABSTUDIO_KEY`。不要把密钥粘贴到命令行、聊天或网页。意外断开后，使用同一账号、同一个网关密钥重连，可继续查询已确认的任务。提交状态不明时先检查本机任务记录，请勿重复生成。

## 登录后直接使用

```sh
# 使用 sanzomusic.com 的邮箱和密码，密码交互输入且不回显
sanzo login
sanzo auth status
sanzo jobs list
sanzo assets list
sanzo songs create --styles 'warm piano pop' --lyrics @lyrics.txt --wait

# 自动化：从秘密文件或密码管理器通过 stdin 传入，避免命令行参数暴露密码
sanzo auth login --email you@example.com --password-stdin < /secure/password.txt

# 开放注册时，直接注册并登录
sanzo signup

# 如需使用管理员发给你的邀请设置密码并登录
sanzo auth accept --invite 'https://sanzomusic.com/login/#invite=TOKEN'
sanzo auth logout
```

登录状态自动保存到 `~/.config/sanzo/config.json`（遵循 `XDG_CONFIG_HOME`），无需创建或编辑此文件。文件只存登录会话，权限为 `0600`；密码不落盘。会话过期时重新运行 `sanzo auth login`，`auth logout` 退出网站会话并清除本地副本。也可以在 [网站登录页](https://sanzomusic.com/login/) 注册。

也可导入 sanzomusic.com 的浏览器 Cookie，或为自动化临时提供 `SANZO_COOKIE`。导入值是该网站请求中的 Cookie 值，不含 `Cookie:` 前缀；导入前会验证账号。一般用户直接邮箱登录即可。

```sh
sanzo auth import-cookie --cookie-stdin < /secure/sanzomusic-cookie.txt
```

从 v0.1 升级后，CLI 自动复用原先属于 `https://sanzomusic.com` 的登录会话。已删除网址配置命令、`--url` 和 `--config`；旧的 `SANZO_URL`、`SANZO_CONFIG`、本地地址及其他网站会话不再生效。所有请求固定发送到 `https://sanzomusic.com`，不会跟随 API 跳转到其他域名。

## 歌曲与 ABC

```sh
sanzo models
sanzo assistant brief --text '写一首关于秋夜散步的中文歌曲'
sanzo assistant lyrics --text '雨后的城市' --context '{"styles":"jazz, piano"}'
sanzo assistant styles --text '温暖的民谣'
sanzo assistant translate --text @lyrics.txt --context '{"language":"en"}'
sanzo assistant polish --target lyrics --text @lyrics.txt
sanzo assistant name --text @lyrics.txt

sanzo songs create --model ace-step --title 秋夜 \
  --styles 'warm piano pop' --lyrics @lyrics.txt --bpm 85 --wait
sanzo songs create --model minimax-music --styles 'ambient piano' --instrumental
sanzo songs create --model yue2 --styles 'acoustic folk' --lyrics @lyrics.txt \
  --gender female --language zh --keyscale 'C major' --time-signature 4
sanzo abc create --styles 'gentle piano melody' --instrumental --wait

sanzo jobs list --model yue2-abc
sanzo jobs download JOB_ID --format abc --output score.abc
```

`--styles`、`--lyrics`、`--text` 等文本支持 `@文件`；`-` 从标准输入读取。字符串 JSON、`@文件`、`-` 也可用于 `--data`、`--context` 和 `--emotion`。每次调用的标准输入代表一份内容；不同字段需要不同内容时使用独立文件。

`songs create` 需要曲风以及歌词或 `--instrumental`。AI 灵感、写词和风格命令各自返回结果，选定内容后再提交生成。歌曲时长由服务端 AI 安排，不提供无效的手动时长参数。

## 语音与 Studio

```sh
sanzo speech design --text '欢迎来到 SANZO' --voice deep --title 欢迎词 --wait
sanzo speech design --text @script.txt --description '温暖柔和、吐字清晰的女声'
sanzo voices list
sanzo voices upload reference.wav --name 我的音色
sanzo speech clone --text @script.txt --voice preset:warm --wait
sanzo speech clone --model index-tts --voice UPLOAD_ID --text @script.txt \
  --emotion '[0.5,0,0,0,0,0,0.1,0.3]'
sanzo assistant emotion --text '平静中带一点喜悦'

sanzo assets upload original.mp3 --kind music
sanzo studio analyze --source UPLOAD_ID --wait
sanzo jobs get ANALYSIS_JOB_ID
sanzo jobs download ANALYSIS_JOB_ID --format lyrics --output original-lyrics.txt
sanzo jobs lyrics ANALYSIS_JOB_ID
sanzo studio cover --source UPLOAD_ID --analysis ANALYSIS_JOB_ID \
  --lyrics @new-lyrics.txt --styles 'acoustic jazz' --language zh --wait
sanzo studio convert --kind song --source UPLOAD_ID --voice preset:clear --wait
sanzo studio convert --kind speech --source SPEECH_ASSET_ID --voice MY_VOICE_ID
```

情绪向量顺序为 `[高兴, 愤怒, 悲伤, 恐惧, 反感, 低落, 惊讶, 平静]`，每项 0–1，仅用于 Index TTS。Studio 翻唱需要同一原曲已成功完成的解析任务；不传歌词会生成器乐。克隆与变声参考音频需为 MP3/WAV/FLAC 且小于 32 MB，遵循服务器校验。

## 任务与自动化

```sh
sanzo jobs list --status running
sanzo jobs get JOB_ID
sanzo jobs sync JOB_ID
sanzo jobs wait JOB_ID --interval 8 --wait-timeout 1800
sanzo jobs download JOB_ID --output song.mp3
sanzo jobs save JOB_ID

# 所有当前生成参数都能用 JSON 提交
sanzo jobs create --data @generation.json --wait --json
```

提交返回 `job` 和 `requestKey`。默认立即返回；`--wait` 等待完成。任务间隔至少 5 秒，封面至少 8 秒，默认最长等待 1800 秒。等待超时不会取消后台任务，使用同一任务 ID 继续 `jobs wait` 即可。`jobs save` 显式保存工作区作品，返回可用于专辑的 `draft.id`，重复保存保留用户编辑、回收站状态和封面。

生成和封面提交自动生成 UUID 作为 `requestKey`，普通模式会在发起请求前把它输出到 stderr。可显式传入固定的 `--request-key`（16–100 位字母、数字、下划线、连字符）。JSON 模式下返回值或错误详情也携带此标识。网络超时后保留原标识，使用完全相同的参数重试；CLI 不会自动重复提交计费任务。服务端返回 `unknown` 时先核对上游任务记录。

```sh
sanzo songs create --styles 'piano pop' --lyrics @lyrics.txt \
  --request-key my-song-20261024-0001 --json > job.json
```

## 素材、回收站、工作区与专辑

```sh
sanzo assets list
sanzo assets upload song.mp3 --kind music --name 秋日素材
sanzo assets upload voice.wav --kind speech
sanzo assets upload score.abc                  # 自动识别 ABC / TXT / MD
sanzo assets download ASSET_ID --output copy.mp3
sanzo assets rename ASSET_ID 新的显示名称
sanzo assets trash ASSET_ID
sanzo trash list
sanzo assets restore ASSET_ID
sanzo trash restore DRAFT_OR_ASSET_ID
sanzo trash purge DRAFT_OR_ASSET_ID --yes
sanzo trash empty --yes

sanzo workspaces list
sanzo workspaces create 灵感集
sanzo workspaces rename WORKSPACE_ID 秋天
sanzo workspaces move DRAFT_ID WORKSPACE_ID
sanzo albums list
sanzo albums create 秋日故事 --description '十月的声音'
sanzo albums update ALBUM_ID --title 雨夜
sanzo albums add ALBUM_ID DRAFT_ID
sanzo albums remove ALBUM_ID DRAFT_ID
sanzo albums delete ALBUM_ID --yes
```

上传音频最多 100 MB、乐谱最多 200 KB。`assets list` 列出服务器所有已保存文件，包括回收站文件；回收站状态由 `trash list` 查看。下载默认不覆盖已有文件，显式使用 `--force` 覆盖。下载中断会清理临时文件。上传成功后元数据保存若失败，错误详情会给出已上传 ID；文件仍可通过 `assets list` 访问。

移动到回收站可恢复；`purge`、`empty` 会永久删除文件及相关发布和封面，需 `--yes`。跨工作区和素材元数据的操作按服务器现有接口分步保存；若发生部分成功，错误会说明状态，保留 ID 修复后重试。

## 封面与网站发布

```sh
sanzo covers list
sanzo covers create song JOB_ID --prompt '雨夜的蓝色街道，无文字' --wait
sanzo covers create album ALBUM_ID --wait
sanzo covers upload song JOB_ID cover.png
sanzo covers sync COVER_JOB_ID
sanzo covers wait COVER_JOB_ID
sanzo covers download song JOB_ID --output cover.webp

sanzo releases list
sanzo releases publish JOB_ID
sanzo releases unpublish JOB_ID
sanzo releases download JOB_ID --output public-song.mp3
sanzo releases download JOB_ID --format cover --output public-cover.png
```

封面类型 `song` 的目标 ID 是生成任务 ID，`album` 为专辑 ID。封面服务可能返回 `fallback` 备用图，该状态视为等待完成，并在返回结果中保留状态。网站公开发布仅允许已保存的歌曲，不支持语音；`releases publish` 会使歌曲可被公开访问。

## 管理员与底层状态

```sh
sanzo health
sanzo account show
sanzo account rename 夜间电台
sanzo admin users
sanzo admin invite friend@example.com
sanzo admin user-update USER_ID --enabled false
sanzo admin user-update USER_ID --quota-bytes 2147483648
sanzo admin overview --days 7 --fresh
sanzo admin tasks --status issues --limit 50
sanzo admin events --level error --days 7
sanzo admin export --days 7 --output diagnostics.json

sanzo state get workspace --json > snapshot.json
# edited-data.json 只包含编辑后的 data，revision 使用 snapshot.json 中原始版本
sanzo state put workspace --data @edited-data.json --revision 12
sanzo api GET /api/account
sanzo api POST /api/assistant --data @assistant.json
```

管理员接口使用 sanzomusic.com 的管理员权限，普通账号无法使用。`state` 支持 `workspace`、`uploads`、`training`、`explore`、`people`；保存必须显式提供读取到的 revision。版本冲突返回 HTTP 409 和服务器当前状态，不会自动覆盖其他页面编辑。`api` 只访问 sanzomusic.com 的 `/api/`，DELETE 需 `--yes`。

## 输出与退出码

成功结果写 stdout，默认缩进 JSON；`--json` 输出紧凑 JSON，错误也为 JSON，写 stderr。进度仅写 stderr；JSON 模式不输出进度。帮助和版本为纯文本。支持 `--timeout` 设置单次请求超时秒数（默认 180，范围 1–3600）。Ctrl+C 终止客户端请求或等待，不取消已经提交的后台任务。

| 退出码 | 含义 |
| --- | --- |
| 0 | 成功 |
| 1 | 网络、HTTP、文件或其他运行错误 |
| 2 | 参数错误 |
| 3 | 登录、权限或登录跳转问题 |
| 4 | 状态版本冲突 |
| 5 | 生成任务失败或提交结果未知 |
| 6 | 请求或等待超时 |
| 130 | 用户取消 |

## 范围与开发

本 CLI 用于操作 sanzomusic.com 已接入的功能。播放器、五线谱/简谱视觉预览、浏览器本地 ABC 合成等界面功能仍在网站使用；Woosh 音效与模型训练尚未开放。

```sh
node --test tests/cli.test.mjs
npm test
mkdir -p output
npm run pack:cli
```

独立包只包含 `bin/`、`lib/` 和说明文档，不包含服务端密钥、会话、本地数据库或私人素材。测试使用临时账号、临时数据库、临时媒体目录与模拟上游，不提交真实付费生成任务。GitHub Actions 在 Linux、macOS 和 Windows 上检查 CLI。
