# LoopBody 部署与开发指南

[返回项目首页](../README.md)

在本机记录饮食、饮水、训练和身体指标，按日浏览历史，查看趋势并保存周、月复盘。桌面和手机布局共用同一个 React 网页。FastAPI 提供页面文件和业务 API，PostgreSQL 保存账号和记录，两项服务由 Docker Compose 管理。保留 MIT 许可。

通过主导航的 **食物库**（手机端在 **更多**）可按名称或别名搜索，浏览配图、每 100 克的热量和三大营养素，也可带入饮食记录表单。有图而尚无可靠营养数据的条目同样可查看和手动记录；「营养待补」「缺配图」可单独筛选。

新增参考值来自[中国疾控中心营养与健康所食物营养成分查询平台](https://nlc.chinanutri.cn/fq/)、[台湾食药署食品营养成分资料集](https://data.gov.tw/dataset/8543)、[USDA FoodData Central（SR Legacy）](https://fdc.nal.usda.gov/download-datasets/)和已核对的商品营养标签。页面显示参考样品或标签来源；同类做法估算单独注明，配方和部位不同的实际营养会有差异。查不到同款标签的品牌食品，不套用其他品牌的数字。

## Docker 启动与升级

在项目根目录操作，使用 Docker Desktop 或带 Compose v2 的 Docker。

首次安装时，将 `.env.example` 复制为 `.env`。设置 24 至 256 个字符的随机 `BODY_PASSWORD`，以及单独的 `POSTGRES_PASSWORD`。已有 SQLite 数据的部署先走下方迁移步骤。

```sh
docker compose up -d --build --wait
docker compose ps
```

打开 [身体记录](http://127.0.0.1:8732/)，首次使用 `body` 和 `.env` 中的 `BODY_PASSWORD` 登录。[健康检查](http://127.0.0.1:8732/healthz) 返回 `{"ok":true}` 表示 HTTP 服务可访问；数据库初始化及容器状态请一并核对。`docker compose down` 停止服务并保留 PostgreSQL 的 `postgres-data` 卷。图片覆盖目录仍在 `runtime/img`。

- 默认只监听宿主机回环地址。手机布局可在本机浏览器模拟查看，其他设备不能直接连接本机的 `127.0.0.1`。请勿把这个 HTTP 端口直接暴露到公网。
- `BODY_PORT` 设置宿主机端口，默认 8732。需要只读登录时，让 `BODY_LOCAL_VIEW_HOST` 与浏览器使用的 `127.0.0.1:端口` 完全匹配。留空即可关闭只读入口。
- `BODY_SECURE_COOKIE` 默认关闭。仅在浏览器通过 HTTPS 访问时设为 `true`。日期按 `Asia/Shanghai` 处理。

## 登录与用户管理

- 点击右上角头像，进入 **用户管理 → 新建用户**。默认角色为普通成员，也可以授予管理员权限。开启短信认证后，访客也可用中国大陆手机号注册普通账号。
- 用户名为 3 至 32 个字符，必须以英文字母或数字开头，可包含点、短横线和下划线，不区分大小写。新设密码为 8 至 256 个字符。
- 各账号独立保存饮食、饮水、训练、身体数据、复盘、资料和目标。管理员界面提供账号管理，不展示其他人的健康记录。管理员可编辑其他非主管理员账号、调整角色、停用或重新启用账号、重置密码。停用保留记录。停用、改密、重置密码或调整角色后，相关账号的已有会话失效。
- 在 **个人设置** 修改自己的昵称和密码。网页默认使用浏览器会话 Cookie，服务端有效期最长 12 小时。勾选 **保持登录 30 天** 后可跨浏览器重启使用。**只读模式** 仍需认证，只可查看自己的记录，退出后可正常登录。
- 网页改密后重启服务会保留新密码。只改 `.env` 不会覆盖已有账号的密码。

### 中国大陆手机号注册与短信登录

在阿里云号码认证服务（PNVS）控制台开通「短信认证」。创建仅可调用
`dypns:SendSmsVerifyCode` 和 `dypns:CheckSmsVerifyCode` 的 RAM 凭据，使用控制台提供的一对预置签名和验证码模板。
模板需要支持 `code` 和 `min` 两个变量。把以下设置写入本机 `.env`：

- `BODY_SMS_ACCESS_KEY_ID` 和 `BODY_SMS_ACCESS_KEY_SECRET` 为 RAM 凭据。
- `BODY_SMS_SIGN_NAME` 和 `BODY_SMS_TEMPLATE_CODE` 为配套的签名和模板。
- `BODY_SMS_SCHEME_NAME` 可留空使用默认方案。

重建容器后，登录页会显示「短信登录」和「手机号注册」。发送短信前需要填写图形验证码。
短信验证码为六位数字，有效期五分钟。同一手机号一分钟内最多发一次。
注册会创建普通成员账号。已有用户名账号继续使用原登录方式。
短信配置整体留空时，手机号入口关闭。

### 主管理员恢复登录

仅在忘记主管理员密码时操作。先将 `.env` 的 `BODY_PASSWORD` 设置为新的随机密码，再执行以下命令让容器读取新值并重置 `body`。重置将注销该账号的全部会话，使用旧密码的接口调用也需要更新。

```sh
docker compose up -d --force-recreate --wait body
docker compose exec -T body python -m backend.auth --reset-admin-from-env
```

## 数据与备份

**热量差**：使用当天或此前最近一次实测体重，若当天早于首次称重，则使用首次实测体重。仅用于估算，不补写体重记录。基础代谢采用 Mifflin–St Jeor 公式。非训练日以基础代谢 × 1.2 作为基线，粗略涵盖日常活动与消化；训练日只加高于静息的净运动消耗。优先使用记录的训练时长，没有时长的力量组按约 3 分钟估算。当天尚未结束、过往少于两顿正餐或缺少身体资料的日期不纳入缺口计算。图表和周期统计均采用估算，不再用短期掉秤倒推单日消耗。

数据库保存在 Compose 命名卷 `postgres-data`，数据库端口仅供 Compose 内部服务访问。配套动作和食物库图片分别随镜像提供于 `data/img` 和 `data/img/food`。原有的 `runtime/img` 可继续作为只读图片覆盖目录。

在运行中的 PostgreSQL 容器生成一致性备份，再将文件复制到宿主机。例如在 PowerShell 中执行：

```powershell
$stamp = Get-Date -Format yyyyMMdd-HHmmss
$dump = "body-$stamp.dump"
New-Item -ItemType Directory -Force runtime/backups | Out-Null
docker compose exec -T db sh -c 'pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Fc -f "/tmp/$1"' sh "$dump"
if ($LASTEXITCODE -eq 0) { docker compose cp "db:/tmp/$dump" "runtime/backups/$dump" }
```

备份包含账号和个人记录，请按私有数据保管。迁至另一台主机时，先启动空的 `db` 服务，使用 `pg_restore` 导入备份，再启动 `body`。

### 从 SQLite 导入 PostgreSQL

1. 在旧 Node.js 版本仍可运行时暂停写入，通过它的 `scripts/snapshot.js` 生成一致性 SQLite 快照。例如在旧容器中执行 `node scripts/snapshot.js /runtime/xixi-body/body.db /runtime/backups/body-before-postgres.db`。保留旧快照和 `runtime/img`。
2. 切换到本分支，在原 `.env` 中补充 `POSTGRES_PASSWORD`。先启动数据库和构建镜像，暂缓启动 API。

```sh
docker compose up -d --wait db
docker compose build body
docker compose run --rm --no-deps body python -m backend.migrate_sqlite /runtime/backups/body-before-postgres.db
docker compose up -d --wait body
```

导入只接受空的业务库，使用事务复制账号、手机号、密码哈希、记录和原始 ID。已有密码可继续使用。导入后的 PostgreSQL 是独立数据源，旧 SQLite 快照可留作备份。

## 记录 API

外部程序可使用 HTTP Basic 加账号及当前密码，或沿用 `Authorization: Bearer <主管理员当前密码>` 以 `body` 身份访问。账号管理只接受网页登录会话。服务端从认证信息确定数据归属。

向下列地址发送 `POST`，使用 `Content-Type: application/json` 和唯一的 `Idempotency-Key`。所有请求都需要 `date`，格式为 `YYYY-MM-DD`。

| 路径 | 请求字段 |
| --- | --- |
| `/api/v1/meals` | `meal` 取 `breakfast`、`lunch`、`dinner` 或 `snack`。每个 `items` 元素包含 `name`、`amount`、`unit`，可加 `kcal`、`protein`、`carbs`、`fat` 等。单位为 `g`、`ml` 或 `serving`。 |
| `/api/v1/workouts` | `title` 和 `exercises` 数组。每个动作包含 `name` 和 `sets`，可加 `muscle`、`equipment`。动作内的 `durationMinutes` 为本次新增正式组的合计分钟数，传 `null` 按每组 3 分钟估算。省略该字段沿用旧版整场计时，顶层 `durationMinutes` 只分配给这些组。每组需要 `weight` 和 `reps`，可加 `note`、`rpe`、`warmup`。 |
| `/api/v1/body` | 至少提供 `weight`、`body_fat`、`waist` 中的一项，支持 `note`。 |
| `/api/v1/water` | `ml` 为整数。默认 `mode` 为 `add`，设为 `set` 可修改当天总量。 |

请求键按账号隔离，最长 128 个字符，可使用英文字母、数字、下划线、短横线、点和冒号。首次成功返回 201，用同一键重发相同路径和原始 JSON 内容时返回 200 和原结果。键冲突或上次写入结果未知时返回 409，请通过网页或 `GET /api/plugins/xixi-body/day?date=YYYY-MM-DD` 核对后再决定是否补记。

## 本地开发

前端使用 Node.js 24，执行 `npm ci` 和 `npm run build`。后端使用 Python 3.13 和 `requirements.txt`。开发时可通过 `POSTGRES_*` 或 `DATABASE_URL` 指向独立的 PostgreSQL 数据库。

```sh
python -m pip install -r requirements.txt
python -m uvicorn backend.main:app --host 127.0.0.1 --port 8732 --no-proxy-headers
```

`scripts/fastapi-smoke.py` 可通过 `BODY_SMOKE_URL` 和 `BODY_SMOKE_PASSWORD` 验证 FastAPI 接口。这个测试会写入训练、餐食和设置，请将它指向独立的测试服务及数据库。

### Windows 桌面版试用

1. 用 Node.js 24 执行 `npm ci` 和 `npm run desktop` 启动 Windows 应用。生成 Windows x64 试用安装包用 `npm run desktop:build`，输出在 `dist/desktop`。
2. 首次填写现有 LoopBody 站点，使用原账号登录。应用主窗口提供和网页版相同的完整功能，之后启动会打开已设置的站点。浏览器和手机继续使用原站点。
3. 在测试 NAS 的 `.env` 设置 `BODY_DESKTOP_RECORDING_ENABLED=1` 并更新后端。Windows 安装官方 Codex CLI（未登录时在终端执行 `codex login`），打开 LoopBody 并登录自己的账号。
4. Windows 打开「AI 记录 → AI 配置 → 设置连接器」，点击「一键检测」，首个 CLI 实际回复通过即暂停并默认选中，可立即连接或继续检测其他 CLI；正在检测也可手动停止。连接器自动读取本机 CLI 登录状态，使用同账号会话授权设备，启动受限 App Server 并动态注入 LoopBody MCP；不修改全局 Codex 配置，也不需要打开 Codex 桌面应用。成功后显示「已连接」。连接阶段完成 Codex App Server 和专属临时会话的预热，后续消息复用同一进程与会话（支持时使用低推理力度）；本地回环 MCP 中继按当前消息绑定服务端 job，断开或取消后清除临时上下文，不将设备凭据交给模型。手机登录同一 LoopBody 账号即可聊天，无需扫描二维码、复制令牌或手工安装 MCP。关闭 Windows 应用即离线；不自启动。外部独立 AI 的 MCP 授权仍在高级配置中。
5. 从应用或网页打开「AI 记录」，点击输入框左下角的加号拍照或从相册选择一张照片。发送前可点击附件缩略图查看。发送成功后，照片随该条消息保存。
6. AI 记录默认使用发送当天的北京时间，与当前正在浏览的日志日期无关。补记时在消息中写明「昨天」「12 月 18 日」等日期。日期识别需要同步更新 Windows 连接器。明确要求记录的内容由当前账号的 LoopBody MCP 直接保存，请核对聊天回执中的日期。普通问答只返回回复，信息不够时会追问。已保存的记录可以到原页面修改。
7. 等待回复时点右下角方块停止回答。服务端确认取消后不会写入该条记录。已完成的记录不会被撤销。

首版使用电脑向 NAS 发起的 HTTPS 轮询，由 NAS 保存记录并返回回执。测试包未签名。照片和消息会交给所用的模型服务处理，试用时请使用测试数据。

#### 命令行验证

本地原型通过 Codex app-server 接收文字和一张图片，输出餐食草稿。需要 Node.js 和 Windows 版 Codex CLI。先检查运行时，再用官方登录流程登录原型的专用配置目录。

```powershell
node scripts/desktop-codex-poc.mjs --check
node scripts/desktop-codex-poc.mjs --login
node scripts/desktop-codex-poc.mjs --text '午餐，鸡腿去皮，配菜是土豆丝' --image '.\lunch.jpg' --follow-up '土豆丝大概 80 克'
```

如果找不到 `codex.exe`，给上述命令加上 `--codex 'C:\实际路径\codex.exe'`。用测试图片和可信输入验证，图片会交给所用模型服务处理。此命令仅在终端输出草稿，完整的聊天与入账流程通过桌面应用试用。

网页使用 React、Lucide 和本地打包的 Manrope 字体，运行镜像在 `/app/licenses` 保留相应许可。原动作示范库包含历史素材，部分来源为 free-exercise-db，旧图具体授权仍需逐张核对；新增参考库仅使用明确 Unlicense 的 JSON 动作数据，配图独立生成。食物配图仅为示意。

### 体型趋势与复盘

数据趋势会并列显示近 7 天实测体重均值、最近腰围和同动作同次数的训练对照。体重对比需要两个窗口各至少 3 个实测日期，不补造缺失数据。

周期评估里的「生成 AI 复盘」先生成可预览的草稿，只有点击保存才写入历史。本机 Docker Model Runner 有可用模型时，可在 .env 中设置 BODY_REVIEW_MODEL 为已安装的模型名，然后重建 body 容器。复盘的数字由程序计算，模型只收到少量聚合统计，用于选择下一项行动；不会发送饮食明细、用药或照片。模型未配置、超时或返回无效结果时，页面会明确显示为本地数据摘要。


## 可选：身体记录 MCP（Streamable HTTP）

### 按账号添加 AI 助手

登录后打开「AI 记录 → AI 配置 → 外部 Codex 连接」，点击「生成 Codex 令牌」，选择读取或新增权限。创建后复制 MCP 地址和只显示一次的令牌。客户端需要支持 Streamable HTTP 和自定义 `Authorization: Bearer <令牌>`。个人连接使用 `/mcp/agent`，令牌有效期 90 天，可在「AI 配置」中单独撤销。

同一台电脑上的客户端可以使用回环地址。运行在其他设备或云端的客户端需要可达的 HTTPS 地址。公网模式允许专属令牌访问 `/mcp/agent`，仍停用下方的旧版 `/mcp`。

### Codex 扫码授权（通过 ChatGPT 插件）

使用 HTTPS 反向代理提供 Loop Body，按下方公网部署说明配置 `BODY_PUBLIC_MODE=true`
和 `BODY_PUBLIC_ORIGIN`，再设置 `BODY_MCP_PUBLIC_URL=https://body.example.com/mcp/agent`，
重建 body 容器。ChatGPT 和手机需要能访问该 HTTPS 地址，手机相机也需要网页的相机访问权限。

在公网版「AI 配置」复制 MCP 服务器 URL。在 ChatGPT 插件页的「添加自定义 MCP 服务器」中填入这个完整地址，身份验证选 OAuth，
注册方法选动态客户端注册（DCR）。查询使用 `read`，完整操作使用 `read write`，并在扫码授权时核对权限。
仅外部 ChatGPT 插件授权使用扫码，可从「AI 记录 → AI 配置 → 高级：外部 MCP（可选）」打开扫码；Windows 内置连接器不适用此流程。
二维码自生成起 15 分钟内有效。手机确认后，授权页会自动返回 ChatGPT。连接令牌有效期为 90 天，可在手机或电脑的「AI 配置」中单独撤销。

### 反向代理子路径部署

网站部署到子路径时，`BODY_PUBLIC_ORIGIN` 仍为不带路径的 HTTPS 源，`BODY_MCP_PUBLIC_URL` 则使用完整资源 URL，例如 `https://body.example.com/loop-body/mcp/agent`。OAuth issuer 自动使用 `https://body.example.com/loop-body`，并按 RFC 9728、RFC 8414 与 RFC 9207 发布资源、授权服务发现信息和 `iss` 回调。

反向代理需将网站子路径去除后转给后台，并额外精确转发两个发现地址 `/.well-known/oauth-protected-resource/loop-body/mcp/agent` 和 `/.well-known/oauth-authorization-server/loop-body` 至内部 `/.well-known/oauth-protected-resource/mcp/agent`、`/.well-known/oauth-authorization-server`。旧 `/mcp` 仍关闭。仅 MCP 专用路由可根据配图功能配置不超过约 1.5 MiB 的请求体，其他接口继续使用原有请求限制。应对动态注册、OAuth 和 MCP 请求独立限流。

### 通过 MCP 管理身体档案与每日测量

扫码授权后，读取权限可调用 `get_body_profile` 查看档案，写入权限可调用 `update_body_profile` 更新身高（height_cm）、性别（sex）、出生日期（birth_date）、活动量（activity）、目标体重（target_weight，kg）和目标（goal，cut 减脂、maintain 维持、bulk 增肌）。只提交要修改的字段，修改目标体重不会增加称重记录。

`log_body_metrics` 按日期保存体重（weight，kg）、体脂率（body_fat，百分数）、腰围（waist）、胸围（chest）、臂围（arm）、臀围（hip）和大腿围（thigh）。围度单位为厘米，每天每项一个数值。重试同一请求时复用 requestId，补录其他指标时使用新 requestId。通过 `get_day` 和 `get_body_trend` 查看当日数据和趋势。

### 自定义食物库、动作库与肌群趋势

- 网页和手机端「食物库／动作库 → 新增」可保存当前账号的条目，不直接创建饮食或训练记录。食物填写每 100 g 的完整热量及碳蛋脂，可填写参考份量和来源；动作选择训练部位、器械、主辅肌群，MET 不确定可留空。
- MCP 新增 `add_food` / `add_exercise`，需要新增／写入授权。与页面共用校验、按账号去重；相同请求复用 `requestId`，已有同名条目不会被覆盖。新增后可被记录工具查找和引用；图片按下节流程补充。
- 「趋势 → 肌群训练分布」以正式组数（排除热身和有氧）显示主肌群及辅助肌群，支持周期与自定义日期。一个复合动作可涉及多个肌群，同一大肌群内每组只计一次；色阶是该周期相对组数，不代表精确肌肉负荷或激活程度。名称无法判断的动作标为待标注，可以从动作详情编辑；修改仅影响当前账号的肌群标签和统计，不改训练重量及次数。
- 动作库按肌群、器械及具体肌肉筛选，可搜索名称和别名。每个动作详情都有正背面肌群示意图，同时着色主要和辅助肌群，点击肌肉查看名称。单动作历史与统计使用本人的实际记录、按确切动作区分，正式组统计排除热身；估算 1RM 不是实际最大力量，自重缺少当时体重及有氧等不适用场景不伪造数值。
- 手机饮食列表同时显示每餐和食物的碳水、蛋白质、脂肪。自动主题按服务端北京时间 07:00 / 19:00 切换，手动浅色／深色仍可独立选择；重新进入前台时校时。

### 通过 MCP 补充动作库和食物库配图

沿用扫码授权。只读连接可调用 `list_missing_images`，设置 `library` 为 `exercise` 或 `food`。支持按 `query` 搜索，用 `offset`、`limit` 分页。返回清单只包含当前账号在库中缺图的条目，缺营养数据单独处理。

有写入权限的助手可调用 `add_library_image`，传入 `library`、清单中的完整 `name` 和 `imageBase64`。图片由助手生成或使用已获授权的素材，客户端需要能把图片编码为 Base64 并传入工具。服务端不调用外部模型、不下载外链。只接受单帧 JPEG、PNG、WebP，原文件上限 1 MiB，每边 128–4096 像素，总计不超过 1200 万像素。服务端去除元数据，最长边缩至最多 768 像素，以 JPEG 存入当前账号的 PostgreSQL 数据。已有配图不会覆盖。

管理员已取得读写授权时，可调用 `list_missing_public_images` 查询公共动作或食物缺图（标准 ID 与完整名称）；在用户明确同意公开新生成或获授权的非私人图片后，调用 `add_public_library_image`，传入 `library`、清单内的 `id` 和 `name`、图片 Data URL 及 `confirmed=true`。仅补缺，不覆盖任何已有公共配图，不读取或自动公开个人图片；普通成员及只读授权不能使用。建议图片压缩到 170 KB 以内以适配约 250 KB 的 NAS 反代请求体上限。公共动作支持 GIF/动态 WebP，公共食物仅支持静态图。

补图后从第一页重新查询，刷新页面查看图片。已有插件若只显示旧工具，需要重新扫描 MCP 工具列表。示例提问为「检查动作库和食物库，列出缺图项。先给我看第一张示意图，确认后再补入库中。」

### 打包带图标的 Codex 插件

在仓库根目录运行 `python scripts/package-codex.py https://body.example.com --version 1.0.0`，将示例域名替换为实际的 HTTPS 网站 URL（子路径部署时包含子路径）。生成的 `dist/loop-body-1.0.0.zip` 包含插件清单、MCP 配置和回环图标。插件列表与输入框在浅色和深色模式下共用黑底白标。用户通过 OAuth 扫码授权，包内不含令牌。

按 [OpenAI 插件上传指南](https://developers.openai.com/plugins/deploy/submission) 在开发者控制台上传 ZIP 并测试草稿。手动添加 MCP 地址不会导入 ZIP 的品牌配置。临时域名仅用于测试，域名变化后要重新打包。公开送审前请配置稳定域名、支持页、隐私政策与服务条款，核对发布者及审核资料。

### 旧版本机 MCP


默认关闭。若要在自己电脑或 NAS 的私网启用，在部署用的 `.env` 写入
`BODY_MCP_TOKEN`。请生成独立随机令牌（在可信机器运行下方命令，结果不要发到聊天、不要提交 Git）：

```sh
node -e "console.log(require('node:crypto').randomBytes(32).toString('base64url'))"
```

重新构建并启动后，MCP 地址为 `http://127.0.0.1:8732/mcp`（若改过端口，
使用实际端口）。客户端选 Streamable HTTP，在每个请求里通过
`Authorization: Bearer <BODY_MCP_TOKEN>` 传递令牌。没有状态会话或订阅。
此私有端点使用预配置令牌，**不提供 OAuth 自动授权**；客户端必须支持自定义认证头。
令牌只允许操作现有主账号的 MCP 工具，不能登录网页，不提供账号管理和删除操作。
禁用时清空变量并重建/重启服务；轮换时换新值后重建容器。
不要把这个端点发布到公网；NAS 可继续用 Tailscale，在私网内限制允许访问的节点。
无需另外创建数据库，也不需要启动本地模型。

- `log_meal`、`log_workout`、`log_body_metrics`、`log_water`：写入实际记录。
  每次新操作使用新的 `requestId`；发生超时，先 `get_day` 核对，同一记录重试须复用原键和内容。
  `log_meal` 的每项食物可传实际份量的钠 `sodium_mg`（毫克）和糖 `sugar_g`（克）。例如每 100 g 含钠 180 mg、糖 4 g，吃 150 g 就传 `"sodium_mg": 270, "sugar_g": 6`。未知时省略。回执 `nutrients` 按原顺序给出记录 ID 和本次提交值，未填为 null。
- `update_meal_nutrients`：从 `get_day` 的 `meals[餐次].items[].id` 取得 `entryId`，传日期 `date` 和至少一个营养值，按总量覆盖指定项，省略项保持原值。需要写权限。
- `get_day` 和 `get_period_summary` 的 `totals` 包含已记录的钠和糖合计。历史记录中未填的值也会显示为 0，不能据此认定实际摄入为零。
- `get_day`、`get_period_summary`、`get_body_trend`：读现有记录和统计，供客户端分析。
  热量差为估算，缺失不等于零。没有认出的食物会回传 `unknownFoods`，应视为营养未核实。
- 日期明确传 `YYYY-MM-DD`，按该记录所属本地日期填写；训练负重以 kg 填写。
  MCP 只提供结构化事实，不代表每个客户端都已接入，也不改变 Docker/MCP 主机的可达性。


## 公网登录加固（默认关闭）

仅在受控的 HTTPS 反向代理后部署时，在 NAS 的 `.env` 配置：

```dotenv
BODY_PUBLIC_MODE=true
BODY_PUBLIC_ORIGIN=https://body.example.com
```

域名仅为示例；必须填写实际 HTTPS 源，不带路径和末尾斜杠。反代须保留该 Host，
**覆盖**（不得透传访客提供的值）`X-Forwarded-Proto: https`，负责跳转 HTTP 到 HTTPS，
并保持身体记录的 Docker 端口只绑定宿主机回环；不要在路由器上直接转发容器端口。
公网模式要求准确的 Host，修改类请求要求浏览器发出准确的 Origin。
如果代理不在同一台宿主机，使用受控的私有网络连接，严禁让外网直接访问容器。
先在自己的反代上验证合法地址访问、错误域名和未登录请求拒绝，再开放路由。

- 默认的本地登录及未启用 TOTP 的公网登录须通过四位数字图形验证码，验证码两分钟有效，每次尝试即作废。
  验证码签发和提交有独立限速，账户密码校验也有限速。
  服务端默认按直连地址限速，不相信客户端自报 IP；生产边缘代理还应独立限制每访客的验证码和登录请求。仅在受信反代直接连接应用回环地址时，可启用 `BODY_TRUST_PROXY_CLIENT=true` 并由反代覆盖 `X-Loop-Body-Client`。
- 公网登录用独立 `__Host-`、Secure、HttpOnly、SameSite=Strict 持久会话，首次有效期 30 天。剩余不超过 10 天时，前台打开或有效业务访问将有效期从本次使用重新计算 30 天；后台状态轮询不会续期。过期、退出、改密或停用后需重新验证。
  本地免验入口与旧会话不适用于公网模式。
- 公网模式关闭旧版 Basic/Bearer 入口和 `/mcp`。按账号授权的助手使用 `/mcp/agent`，每次请求都校验专属令牌和权限。
- 图形验证码仅增加批量尝试成本。公网部署推荐启用本项目的 TOTP 双因素验证，并考虑额外身份白名单，若只给自己用可保留私网访问。

### TOTP 双因素登录（可选）

配置 HTTPS 公网模式后，通过可信终端生成独立的 Fernet 加密密钥，设置 `BODY_TOTP_REQUIRED=true` 和 `BODY_TOTP_KEY`。将密钥与数据库备份分别妥善保管，不要提交 Git。密钥丢失时无法解密已有 TOTP 凭据。

```sh
python -c 'from cryptography.fernet import Fernet; print(Fernet.generate_key().decode())'
```

重建并启动容器后，由受信本地管理员为主管理员配置或恢复动态验证码。此命令会撤销该账号的原凭据与会话，并仅在当前终端输出新的设置密钥：

```sh
docker compose exec -T body python -m backend.totp --provision-user body
```

主管理员登录后可为普通成员创建账号。系统返回有效期 24 小时的一次性激活码，管理员通过受信渠道交给成员。成员在登录页点击「首次登录 · 绑定动态验证码」，输入账号、密码和激活码，扫码或手动添加身份验证器，并使用六位动态验证码完成绑定。绑定后激活码失效，同一时间步的动态验证码不能重复验证。管理员重新签发激活码会撤销目标账号原有的 TOTP 密钥与会话。已启用 TOTP 的公网模式关闭图形验证码、短信登录和密码找回等替代认证入口。

### 移动端

iPhone 和 iPad 使用 Safari 将网站添加到主屏幕，并选择作为 Web App 打开。安装清单、桌面图标及应用范围随网站提供。Android 可使用 `android-client/` 中的轻量 WebView 客户端，构建方式参见其 README。移动端与网页均使用同一个 NAS 服务及账号，会话遵循相同的服务端续期策略。

### 动作参考库扩充
- 依据 Free Exercise DB v1.1.0 官方公开数据（887 项，JSON 数据 Unlicense，来源 https://github.com/yuhonas/free-exercise-db/releases/tag/v1.1.0），只保存动作资料，不引入其图片。
- 来源版本和 SHA256 保存在 data/exercise-reference.json。中文动作名经过独立翻译；器械、难度、动作类型及原始主辅肌群字段可查看，英文动作要点保留原文。未细分到具体解剖区域的不编造；MET 未提供时保留为空，消耗仍用系统默认估算规则。
- 更新后对每个账号单事务增量导入：仅完整名称或唯一别名匹配，保留记录 ID、名称、既有分类、MET、自定义肌群、归档和所有历史训练，补充来源及缺失字段；同名冲突不重复插入。每个版本每个账号只处理一次。新增动作图片暂缺时显示占位，不使用未经授权的第三方图片。
#### 器械划船命名统一
本人 master 账号的「器械单边划船」「器械杠铃划船」在新版初始化时归一至已有「器械划船」，原动作标记归档、保留原始 ID 和资料，两旧名作为别名；组记录只迁移关联 ID 和必要组序号，原关联 ID 与序号保存在审计字段，训练日期、组记录 ID、负重、次数、备注等不变。若器械或 MET 不一致则不自动归一。新账号默认使用统一名称；已有其他账号不擅自合并历史。明确区分的「器械单边站姿划船」保留。
### Windows 双构建版本

- 通用开源版：`npm run desktop:build`，不绑定服务器，首次打开可填站点地址。
- 自用配置版：在本机 `.env` 设置 `LOOPBODY_DESKTOP_SITE=http://127.0.0.1:8732`；`npm run desktop:configured` 本地测试，`npm run desktop:build:configured` 打包。上线时只需换成 NAS HTTPS 部署地址即可重新构建。自用安装包输出到 `dist/desktop-configured`，与通用版区分；已保存的站点配置优先。仅站点地址会被预置，不打包 .env、凭据或个人数据。

### MCP 历史训练动作更换

先用 `preview_workout_exercise_replacement` 预览，不会写入数据。例如：

```json
{"sourceName":"站姿侧平举","targetName":"侧平举","scope":"all"}
```

只按当前授权账号的完整原动作名精确匹配，包括已有归并审计记录中能确认原动作 ID 的训练组，不匹配相似变式。可指定 `scope:"date_range"` 并填写 `startDate`、`endDate`（含首尾）；明确要创建尚不存在的同参数目标动作时可提供 `createTargetIfMissing:true`。预览返回 `matchedSets`、`affectedWorkouts`、起止日期、目标动作信息、`canApply`、`blockedReason` 和 `planToken`。

核对影响范围并取得用户授权后，使用写权限调用 `replace_workout_exercise`，传入与预览相同的参数以及返回的 `planToken`。记录变化则拒绝执行并要求重新预览。目标已归档、跨部位或自重/负重类型不同仍禁止迁移。器械或 MET 不同默认拦截；仅当用户明确确认是同义动作及差异后，使用 `allowMetadataMismatch=true` 重新预览，并以相同参数和新的 planToken 提交。此时为每个迁移组保存原有效 MET、器械及来源，历史消耗、运动回补和时长不变；再次合并保留最早快照，不修改公共动作定义及目标原有训练组。迁移保留原训练组 ID、日期、重量、次数、RPE、热身、备注和时长，仅转换动作关联，必要时重新排列同次训练内的组序号并保留原始审计字段；不删除旧动作、不修改其他账号。重复执行时无待改记录不会产生新增训练组。此次新增工具只需升级服务端，现有手机和 Windows 客户端不需重新安装。

### 公共动作库与管理员配图

公共动作库从项目已有的内置动作与 Free Exercise DB 参考数据初始化，不从任何个人动作库收集资料。管理员在「动作库 → 公共动作库」维护公共定义，新增及未使用动作的修改、归档同步到当前和未来账号；个人自定义动作独立保留。如任何用户已有对应动作的训练组或 PR 关联（包括可追溯的旧动作归并记录），服务端拒绝修改名称、属性或归档，只允许更新公共配图。管理员只看到聚合关联组数，不看到其他用户的训练内容。历史记录的动作替换仍走本人 MCP 预览和修改工具，不能借此改公共定义。

管理员可在自己创建的个人动作详情点击「转入公共动作库」，预览并明确确认将动作定义及当前图片公开给所有用户。服务端核对管理员身份、本人所有权、动作定义及图片摘要；同名或别名冲突时拒绝，不覆盖、不自动合并。成功后该动作进入公共库，原训练记录及关联 ID、重量、时长和消耗保持不变；不公开训练历史、备注或个人图片历史。普通用户没有此入口。

管理员可在公共动作详情上传 JPEG、PNG、GIF、动图 WebP，最大 5 MiB、单边 128–4096 像素，动图最多 120 帧且总像素不超过 6400 万。动图经过安全解码后保留播放（存为动图 WebP），静态图保存为 JPEG。不自动公开个人配图；确定替换后新公共图对所有登录用户生效，旧公共图保留版本记录。

「AI 生图」只连接当前管理员已登录的 Windows Codex 连接器，使用其原生 image_generation 能力与内置固定动作生图规则，无需额外 API Key。需先启用 BODY_DESKTOP_RECORDING_ENABLED=1，并安装含生图功能的新版 Windows 客户端，连接支持该能力的 Codex CLI。动作库和食物库均支持此流程。食物库只允许公共目录条目，使用独立白底食物摄影规则，不修改营养数据。服务端自动取公共原图（若为动图取首帧）、条目名称与可选文字描述，独立临时生图会话不含聊天历史、训练/饮食信息、账号凭据或日常记录 MCP。生图完成只产生草稿；管理员视觉核对后确认应用公共配图，取消、失败、原图发生变更均不覆盖原图。普通记录会话继续禁用生图、宿主技能等功能，不因本次新增权限扩大。原生生图会消耗所用 Codex 账号的额度；现阶段仅生成静态示意图，不承诺 AI 生成动图。新版客户端区分食物/动作生图能力，老客户端不会误领食物任务。生图阶段显示准备、模型生成、校验及上传；状态查询失败时明确提示，不重复提交任务。上传按完整 JSON 大小压缩至 230,000 字节内（包含 Base64 和 JSON 开销，适配约 250 KB 的请求体限制），HTTP 413 时用同一张图压缩至 110,000 字节内重试一次，不重复调用 Codex；仍失败时请检查 NAS 反向代理的请求体大小限制。

### Windows 客户端第三方 Codex 模型服务

Windows 0.1.5 起，连接器默认官方模式；仅使用第三方 Responses API 代理的用户，可在「设置连接器」勾选「使用本机配置的模型服务（含第三方代理）」。若 CLI 使用独立配置目录，填写实际 CODEX_HOME 的绝对路径，否则默认使用环境变量 CODEX_HOME 或用户目录的 .codex。按「一键检测」，首个实际模型回复成功的 CLI 会自动选中并暂停扫描，可直接连接或继续检测其他 CLI。连接器保留原模型 provider，不强制官方模型目录；支持本地 auth.json、环境变量 API Key 和 provider 声明的密钥变量（密钥不上传 NAS）。代理需支持 Codex 所用 Responses API、流式输出及工具调用。第三方服务会处理发送给模型的训练、饮食、图片及查询结果，请仅使用可信服务；配置服务地址变化须重新检测。此更新只需 Windows EXE，无须重新部署 NAS。

本机已绑定的设备断线后会自动重连；在 AI 配置的本机设备行右侧或连接器内均可手动重连。首次绑定、CLI 配置变更或授权失效时仍需打开设置连接器检测。设备行按钮需要新版网页、后端及桌面客户端配合；旧客户端保留外层设置入口。其他电脑的设备行不会错误触发本机重连。

第三方服务暂不宣告已验证的原生生图能力；需要管理员 AI 生图时，请选择并检测官方 Codex 模式。不会自动切换模型服务或把数据发送到另一提供方。


### Windows 连接器断线恢复

连接后如果 NAS 网络暂时中断、请求超时或 Codex 常驻会话结束，连接器会关闭旧会话并按 2、5、10、20、30 秒递增重试；每次都核验同一个已保存的设备令牌、站点及浏览器登录账号，不跨账号自动重新绑定。AI 配置的连接器内可选择「手动重连」跳过等待，主动断开后不会自动恢复。应用退出后不接收任务，下次打开时仅恢复此前已开启自动重连且仍有效的绑定。账号或设备授权失效、CLI 配置不兼容时停止自动恢复，重新登录并检测绑定即可。已开始但中断的 AI 记录不自动重播，先核对原记录及回执再手动重试。此功能需要更新 Windows EXE；现有 NAS 的连接检查、轮询、离线接口保持兼容。

### AI 记录照片上传与 Markdown（2026-12-24）

照片消息使用 POST /api/desktop/messages（公开部署子路径示例 /loop-body/api/desktop/messages），后端 JSON 请求上限为 8,010,000 字节。若反向代理返回 HTML 413，请仅为该消息路由配置 Nginx client_max_body_size 8m，保留原转发规则和请求头；检查 nginx -t 后再重载。前端会在第一次 413 时用同一 requestId 压缩并重试一次，完整 JSON 控制在 110,000 字节以内；不会自动重试网络超时、4xx 其他错误。模型返回 Markdown 使用安全的 React 渲染，不主动加载外部图片、不执行原始 HTML。应用内语音输入已移除。新提交的 AI 记录照片会作为附件持久化至 PostgreSQL，历史对话返回附件标记而非图片内容；图片通过同账号鉴权的接口按需读取。此前已被清空的临时图片无法恢复。现有容器需更新后端和 Web，启动会自动添加附件表。

### 模型周期复盘

「周期评估」可按周（周一至周日）或自然月选择历史日期；当前期截止今天，空期不发模型请求。进入生成窗口后明确选择已连接、支持复盘的新版桌面设备及其模型，主动点击生成；仅传输当前账号所选周期的训练组、饮食记录、必要统计，不传送照片、聊天记录、私人备注或账号配置。模型会话独立隔离且禁用 MCP、写入、外部工具；模型结果只作为可编辑草稿，重新生成不修改已保存历史，确认保存才入账。本地数据摘要明确标注未使用模型。旧客户端不会领取复盘任务，需更新 NAS 后端及网页和桌面安装包，无须改变原有账号数据或连接配置。

公共动作有关联历史训练时仍禁止普通编辑和归档；仅当原公共定义主、辅肌群均未设置且无法由内置映射推断时，管理员可使用独立「补充肌群」确认入口一次性补录。仅同步缺少标注的用户动作投影，保留已定义或明确空的个人标注；不修改名称、别名、器械、MET 或训练组、热量计算。正常编辑未提交名称时，不会自动规范化已有名称。

### MCP 动作库查询与创建

FastAPI 版 MCP 在记录训练前先调用只读 `search_exercises`，从本人公共/个人动作库查询完整名称和精确别名；无精确匹配时返回可解释的近似候选，禁止自动取最相似项。请由用户选择完整名称。用户确认候选均不合适且明确要求新建后，使用查询返回的 `createPlanToken` 和 `confirmed=true` 调用 `add_exercise` 创建本人动作（原 UI 手工新增不变）。旧客户端直接新增不存在的动作将被安全拒绝，需要按上述流程重新查询确认；现有精确名称重复请求仍不覆盖。MCP `log_workout` 服务端拒绝未知或歧义动作，整个请求均不写入；不会为记录或补图隐式新建，历史数据与迁移路径不变。配图工具仅接受当前库内已有动作的准确名称。

MCP 食物库采用同样的显式流程：search_foods 区分公共 canonical 和本人食物，按精确名称/别名搜索，近似候选仅供选择；缺少营养的条目返回 null，不把不同品牌、做法或仅名称相似的食物当成相同营养。明确需要自建且用户确认后才提交 add_food 的 createPlanToken 和 confirmed=true；已有精确项仍幂等不覆盖。拍照记录先拆可辨食材（包装成品/用户指定整道菜例外），逐项给份量和营养估算，未知油量、做法或份量先询问，不整道菜与食材重复入账；查库无精确项先推荐候选、询问是否加入个人食物库，若不建库仍允许单独记一餐。没有用户授权不得自动建库。


### 版本更新说明

发版页面选择 Tag 后展示对应 Git 标签说明。旧版标签使用发布时的实际标签/提交记录快照；新标签按需从公开仓库获取并缓存，不依赖现有部署 Agent 升级。无网络或没有说明时保留正常发版功能。

后续正式发版统一使用附注标签（git tag -a / -F）：中文写清新增、修复、优化、升级影响和测试结果。发版前同步相同说明到 data/release-notes.json，使该版本离线也可展示；不要为尚未生成的提交预填哈希。不要移动已发布标签，也不要把未验证内容写成已完成。

### 会员 AI 与问题反馈

管理员以系统初始化时的 master 身份（默认 body）作为超级管理员。普通管理员仅能查看 AI 用量，用户须申请并获超级管理员批准才能使用平台 AI。默认每日 30 次调用、100000 Token、2 张生图、并发 1；反馈后台分析免费开放且独立计量。用户可在 AI 配置中切换自己的 Codex 与会员 AI；任务一经创建不会偷偷切换模式。

建议在 NAS .env 中设置稳定的 BODY_MEMBER_AI_KEY，使用 Python cryptography.fernet.Fernet.generate_key() 生成并私下备份；不要把密钥放进仓库或发给用户。已有供应商加密记录依赖原密钥，不能随意替换或删除。管理员添加服务后先测试能力，确认模型支持对应功能再配置全局路由。实际文字/生图能力测试会调用供应商，可能占用供应商额度，但不会写入资料库。余额不足、明确限流才可安全切换，未知请求结果不自动重复提交。未返回的使用量显示未知。

反馈保留原文、每次修改版本和私有截图。管理员为拆解后的单个问题关联真实修复标签；未上线保持处理中，部署服务报告成功且验证该标签包含修复时自动完成。每次打新标签前执行 python scripts/update-release-ancestry.py <新版本号> 并提交生成的清单，确保新版本离线也能识别确实包含的历史修复。回退时没有包含该修复的版本会恢复处理中，不依据版本号大小猜测。

#### 硅基流动及生图独立路由

超级管理员在「AI 供应商」新增硅基流动，API 地址 `https://api.siliconflow.cn/v1`，密钥仅在配置页填入。文生图可配置 `Qwen/Qwen-Image`，已有原图的编辑可配置 `Qwen/Qwen-Image-Edit-2509`；仅勾选生图能力，不把这些模型当成文本模型。将硅基流动加入生图功能的优先顺序即可独立于聊天、复盘及反馈。文生图与参考图编辑按模型能力匹配，不会静默切换到 Codex。若未配置对应模型，用户会收到明确的提示。平台会员生图每账号每日上限 2 张（北京时间零点重置），所有平台供应商合并计数，管理员可下调个人额度；个人 Codex 使用其个人账号的额度。
