# 自托管站点的 Google Drive 媒体库

启用后，站点把上传音频、参考音色、ABC 文件、生成结果和封面直接保存在站点管理员的 Google Drive。播放和拖动进度条仍走原有的站内媒体地址，浏览器不会拿到 Drive 凭据。站点不依赖原媒体盘。账号、作品列表、任务和授权配置仍保存在服务器的 `DATA_DIR`，需要持久化并单独保护。

这是站点级存储选项。所有账号的媒体进入同一个管理员私有目录。启用前请确认该账号适合管理这些数据。网站自带的静态封面、示例音色和首页视频仍随前端构建发布。Cloudflare Worker 继续使用 R2。

## 首次连接

1. 在 [Google Cloud 控制台](https://console.cloud.google.com/apis/library/drive.googleapis.com) 为项目启用 Drive API，配置 OAuth 同意屏幕，按需添加测试用户。在[客户端页面](https://console.cloud.google.com/auth/clients)创建「桌面应用」客户端，下载 JSON，保存在仓库外。
2. 安装 Node.js 24。确认自托管站点的 `.env.local` 和 `DATA_DIR` 对应实际部署。默认数据目录为项目下的 `.sanzo-data`。
3. Windows 双击 `connect-google-drive.cmd`，选择 JSON 并在浏览器确认，完成后会预览迁移数量。其他系统或命令行可以运行以下命令。

```sh
npm run drive:connect -- "/path/to/google-client.json"
npm run drive:status
npm run drive:migrate
```

连接采用[桌面 OAuth](https://developers.google.com/identity/protocols/oauth2/native-app) 和本机回调。只申请 [drive.file 权限](https://developers.google.com/workspace/drive/api/guides/api-specific-auth)，首次连接时建立独立的「SANZO Music · 私有媒体库」。聊天连接器整理的文件不会自动变成该应用可访问的文件。请勿共享此目录，也不要直接在 Drive 中移动、替换或删除库内对象。

浏览器与连接命令必须运行在同一台电脑。无桌面的服务器可先在管理电脑授权，再通过已有的安全传输渠道把 `drive-auth.json` 放到服务器的实际 `DATA_DIR` 下，仅允许运行服务的账号读写。重新授权时请使用原客户端和账号，并保留原配置以校验文件夹。不要把客户端密钥、刷新令牌或这份配置提交到 Git、发到聊天或复制进前端目录。

## 新建站点（没有旧数据库）

准备独立的空数据目录，设置 `DATA_DIR` 和 `PUBLIC_ORIGIN` 后先执行上面的连接命令。授权文件必须和新站数据库使用同一个数据目录。只在这个新目录执行以下命令。

```sh
npm run setup:selfhost -- --drive --email admin@example.com
npm run drive:status
```

将邮箱替换为实际的管理员邮箱。工具首先检查私有 Drive 文件夹和写入权限。目录已有数据库或其他站点文件时会停止。首次设置会生成 `admin-setup.txt`，使用其中的一次性链接设置管理员密码，链接请勿外发。站点无需本地媒体盘，数据库和后台授权仍需安全持久化。

如果没有原站的精选音频，构建时设置环境变量 `SANZO_DEMO_CATALOG=1`，再执行 `npm run build` 和 `npm run preview`。Windows PowerShell 可用以下命令。

```powershell
$env:SANZO_DEMO_CATALOG = '1'
npm.cmd run build
npm.cmd run preview
```

此构建使用浏览器合成的演示音轨，保留源码中的原曲索引。恢复原站数据库和媒体后，清除这个环境变量并重新构建即可。演示模式不影响用户新发布的歌曲。

## 已有站点的迁移及启用

先备份并停止站点和后台任务，确认没有上传中的素材。保持原媒体盘可读，检查预览输出的数据库路径、文件数和总大小。找不到数据库时迁移会停止，不会自动建库。

```sh
npm run drive:migrate
npm run drive:migrate -- --apply
npm run drive:status
```

预览只读。执行时按文件流式复制并从云端回读，逐个核对字节数和 SHA-256。失败时保留原盘和已完成的云端副本，修复网络或授权后可重复执行。若提示已有副本损坏，需要先核对原件和备份，工具不会覆盖冲突文件。全部通过并复核数据库清单后才写入 `drive-active.json`。

切换后建议在服务端设置 `MEDIA_BACKEND=google-drive`，这样即使启用标记丢失也会拒绝使用旧盘。重启站点后测试上传、试听、拖动进度条和恢复。旧盘保留到独立备份和恢复都验证完成。Drive 不可用时请求会失败并提示重试。

## Docker 部署

现有 NAS 版 Compose 配置含强制媒体挂载。先将授权文件安全放入原数据库卷的 `/data/drive-auth.json`，核对 `.deploy.env` 中的卷名。用可访问原媒体盘的容器执行迁移。不要在宿主机的空数据目录代替实际容器数据库执行切换。

```sh
docker compose --env-file .deploy.env build app
docker compose --env-file .deploy.env stop app
docker compose --env-file .deploy.env run --rm --no-deps app node scripts/google-drive.mjs migrate
docker compose --env-file .deploy.env run --rm --no-deps app node scripts/google-drive.mjs migrate --apply
```

确认迁移成功，再用独立的 Drive 配置启动。此配置复用原数据库卷，移除了 NAS 绑定，并强制校验云端启用标记。之后使用相同的 `-f compose.drive.yaml` 参数操作该站点。原 NAS 部署与定时备份脚本仍要求 NAS 挂载。

```sh
docker compose --env-file .deploy.env -f compose.drive.yaml up -d app
```

## 备份与恢复

在有足够空间的独立位置运行 `node scripts/backup.mjs --to /backup/new-snapshot`。命令从 Drive 读取原件并验证校验和，生成可用原有恢复流程恢复的快照。备份不包含 Google 授权。恢复至空的数据库和媒体目录后，如需继续使用 Drive，重新连接并核对迁移结果。切换后的新增作品只在云端，不能直接改回旧盘。
