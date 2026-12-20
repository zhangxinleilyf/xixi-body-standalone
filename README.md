# Loop Body 身体记录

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

打开 [身体记录](http://127.0.0.1:8732/)，首次使用 `body` 和 `.env` 中的 `BODY_PASSWORD` 登录。[健康检查](http://127.0.0.1:8732/healthz) 返回 `{"ok":true}` 说明服务已连接数据库。`docker compose down` 停止服务并保留 PostgreSQL 的 `postgres-data` 卷。图片覆盖目录仍在 `runtime/img`。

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

**热量差**：按所查看日期当日或此前最近一次实测体重，用 Mifflin–St Jeor 公式估算基础代谢。非训练日以基础代谢 × 1.2 作为基线，粗略涵盖日常活动与消化；训练日只加高于静息的净运动消耗。优先使用记录的训练时长，没有时长的力量组按约 3 分钟估算。当天尚未结束、过往少于两顿正餐或缺少身体资料的日期不纳入缺口计算。图表和周期统计均采用估算，不再用短期掉秤倒推单日消耗。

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
| `/api/v1/workouts` | `title` 和 `exercises` 数组。每个动作包含 `name` 和 `sets`，可加 `muscle`、`equipment`。每组需要 `weight` 和 `reps`，可加 `note`、`rpe`、`warmup`。 |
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

网页使用 React、Lucide 和本地打包的 Manrope 字体，运行镜像在 `/app/licenses` 保留相应许可。动作示范库包含来自 free-exercise-db 的素材，署名及许可信息见动作库；食物配图仅为示意。

### 体型趋势与复盘

数据趋势会并列显示近 7 天实测体重均值、最近腰围和同动作同次数的训练对照。体重对比需要两个窗口各至少 3 个实测日期，不补造缺失数据。

周期评估里的「生成 AI 复盘」先生成可预览的草稿，只有点击保存才写入历史。本机 Docker Model Runner 有可用模型时，可在 .env 中设置 BODY_REVIEW_MODEL 为已安装的模型名，然后重建 body 容器。复盘的数字由程序计算，模型只收到少量聚合统计，用于选择下一项行动；不会发送饮食明细、用药或照片。模型未配置、超时或返回无效结果时，页面会明确显示为本地数据摘要。


## 可选：身体记录 MCP（Streamable HTTP）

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

- 本地和公网的浏览器登录均须通过四位数字图形验证码，验证码两分钟有效，每次尝试即作废。
  验证码签发和提交有独立限速，账户密码校验也有限速。
  服务端只按直连地址限速，不相信客户端自报 IP；生产边缘代理还应独立限制每访客的验证码和登录请求。
- 公网登录用独立 `__Host-`、Secure、HttpOnly、SameSite=Strict 会话；四小时有效，不提供保持登录 30 天。
  本地免验入口与旧会话不适用于公网模式。
- 公网模式关闭旧版 Basic/Bearer 入口及 `/mcp`；MCP 使用另设的 **私网** 入口，不对公网发布。
- 图形验证码仅增加批量尝试成本，不是第二因素。对真实健康数据，推荐在前面再加身份白名单或 MFA（例如 Access / 支持 MFA 的反代）。
  若只给自己用，优先保留 Tailscale，不需要公网发布。
