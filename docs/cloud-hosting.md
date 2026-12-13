# SANZO Music 云端运行与发布

正式站由 Cloudflare Workers 提供页面和 API。一个使用 SQLite 的 Durable Object 保存账号、工作区、素材索引和任务记录。Google Drive 保管上传素材，浏览器通过站内权限校验后分段读取。Windows、NAS 和 Tunnel 均可离线。

## 当前部署

- 使用 `wrangler.site.jsonc` 和 `worker/cloud.mjs`。保留 Worker 名、`SanzoSite` 类名、迁移记录和对象名 `sanzo-site-v1`，否则可能连接到新的空数据库。
- `sanzomusic.com/*` 路由优先于旧源站。保留此域名的 Cloudflare 代理 DNS 记录。站点没有回源请求，Workers 直接提供资源。不要在切换 DNS 前移除原有代理记录。
- `SANZO_DRIVE_AUTH` 只能通过 Workers Secrets 设置。它保存限制到原媒体库的 Google 授权信息。公开注册默认关闭。可独立配置 `DEEPSEEK_API_KEY`、`RUNNINGHUB_CN_API_KEY` 和 `RUNNINGHUB_AI_API_KEY`，这些外部服务的费用独立于网站托管。
- 检查 [健康状态](https://sanzomusic.com/healthz) 应看到 `ok=true` 和 `host=cloudflare`。此检查会核验数据库、Google 授权和原私有目录的写入权限，不会创建文件。后台只在有未完成任务时安排同步。
- [Workers 免费额度](https://developers.cloudflare.com/workers/platform/limits/) 和 [Durable Objects 免费额度](https://developers.cloudflare.com/durable-objects/platform/pricing/) 分开计算。关注动态请求、数据库读写行数、存储和执行时长。超限可能导致请求失败。单对象适合当前的小型站点。

## 更新已有站点

使用干净的发布目录、Node.js 24 和 Wrangler 4。用 `wrangler whoami` 确认登录到该域名所属的账号。发布环境单独提供 `SANZO_CONTACT` 和 `SANZO_VERIFICATION`，后者只填 Search Console 验证标签的 content 值。个人邮箱和验证值不进 Git。使用演示曲库时，在构建环境设置 `SANZO_DEMO_CATALOG=1`。

```sh
npm ci
npm test
npm run build
node scripts/cloud-assets.mjs
wrangler deploy -c wrangler.site.jsonc --dry-run
wrangler deploy -c wrangler.site.jsonc --route "sanzomusic.com/*"
```

检查首页的验证标记、隐私政策及条款的邮箱、登录和作品页，并确认退出状态访问管理页跳转到登录页。检查健康状态与音频 Range 响应。普通更新保留原有 Secrets 和数据库，切勿重新导入。数据库结构变更时，使用 `worker/schema-tools.mjs` 对照本机迁移并为已存在的对象编写版本升级逻辑。

## 从原站一次性迁入

仅供新建空对象使用。确保管理员已设密码，原站使用已激活的 Drive 目录，暂停数据修改并保留原始备份。首次发布也要先完成上述构建、品牌填充和试打包。不要将原站的 data 目录和发布目录放在一起。

1. 在原站私有目录使用 `scripts/cloud-snapshot.mjs` 的 `deploymentSecrets(dataDir)`。它以只读事务导出业务表和账号，校验表结构、管理员、上传状态和 Drive 标记。旧会话、邀请链接、限流计数和运行日志留在原站，用户须重新登录。压缩后超过 4800 字符就会停止，不能截断数据。
2. 仅在私有目录中短暂生成包含该对象的 JSON 文件，使用 `wrangler deploy -c wrangler.site.jsonc --route "sanzomusic.com/healthz*" --secrets-file <私有文件路径>` 预发布。无论结果如何均清除临时文件。禁止在命令参数或日志里输出内容。
3. 请求健康检查。首次导入在单个事务内完成，逐表核对行数，缺少有效管理员或首次数据时拒绝初始化。验证成功后执行 `wrangler secret delete SANZO_BOOTSTRAP -c wrangler.site.jsonc`。确认仅保留运行所需的密钥，再次检查健康状态。
4. 确认原站数据在导入期间没有变化，再使用上面的全站发布命令。先检查各页面与 API，再停用原站服务和自启动，最后重新做一遍公网检查。

## 恢复

应用代码回退优先使用 Cloudflare 的历史部署，选择已移除临时导入密钥的版本。代码回退不恢复数据库或 Drive 文件。数据库恢复需单独检查 Durable Object 的恢复点。原主机数据停留在迁移时刻，若云端已有新写入，先暂停写入并核对差异，避免直接切回旧库导致数据丢失。只有在确认数据一致、原服务及隧道恢复并验证正常后，才能切走 Worker 路由。
