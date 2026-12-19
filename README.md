# Xixi Body 身体记录

在本机记录饮食、饮水、训练和身体指标，按日浏览历史，查看趋势并保存周、月复盘。桌面和手机布局共用同一个网页。服务沿用 dsh-xixi-body 的计算和 SQLite 数据，保留 MIT 许可，无需单独的数据库容器或大模型服务。

通过主导航的 **食物库**（手机端在 **更多**）可按名称或别名搜索，浏览配图、每 100 克的热量和三大营养素，也可带入饮食记录表单。有图而尚无可靠营养数据的条目同样可查看和手动记录；「营养待补」「缺配图」可单独筛选。

新增参考值来自[中国疾控中心营养与健康所食物营养成分查询平台](https://nlc.chinanutri.cn/fq/)、[台湾食药署食品营养成分资料集](https://data.gov.tw/dataset/8543)、[USDA FoodData Central（SR Legacy）](https://fdc.nal.usda.gov/download-datasets/)和已核对的商品营养标签。页面显示参考样品或标签来源；同类做法估算单独注明，配方和部位不同的实际营养会有差异。查不到同款标签的品牌食品，不套用其他品牌的数字。

## Docker 启动与升级

在项目根目录操作，使用 Docker Desktop 或带 Compose v2 的 Docker。

1. **首次安装**时，将 `.env.example` 复制为 `.env`，把 `BODY_PASSWORD` 改为 24 至 256 个字符的随机密码。不要使用示例值。已有 `.env` 的部署直接沿用。
2. **从旧版本升级**时，先保留数据库一致性快照和原素材目录。沿用原来的 `runtime` 挂载，旧记录和历史请求键归主管理员 `body` 所有。不要用空库覆盖旧库。
3. 在项目根目录构建并启动。

```sh
docker compose up -d --build --wait
docker compose ps
```

打开 [身体记录](http://127.0.0.1:8732/)，首次使用 `body` 和 `.env` 中的 `BODY_PASSWORD` 登录。[健康检查](http://127.0.0.1:8732/healthz) 返回 `{"ok":true}` 说明服务已连接数据库。执行 `docker compose down` 可停止服务，保留 `runtime` 即可在下次启动时继续使用。

- 默认只监听宿主机回环地址。手机布局可在本机浏览器模拟查看，其他设备不能直接连接本机的 `127.0.0.1`。请勿把这个 HTTP 端口直接暴露到公网。
- `BODY_PORT` 设置宿主机端口，默认 8732。需要只读登录时，让 `BODY_LOCAL_VIEW_HOST` 与浏览器使用的 `127.0.0.1:端口` 完全匹配。留空即可关闭只读入口。
- `BODY_SECURE_COOKIE` 默认关闭。仅在浏览器通过 HTTPS 访问时设为 `true`。日期按 `Asia/Shanghai` 处理。

## 登录与用户管理

- 点击右上角头像，进入 **用户管理 → 新建用户**。默认角色为普通成员，也可以授予管理员权限。系统不开放自主注册。
- 用户名为 3 至 32 个字符，必须以英文字母或数字开头，可包含点、短横线和下划线，不区分大小写。新设密码为 10 至 256 个字符。
- 各账号独立保存饮食、饮水、训练、身体数据、复盘、资料和目标。管理员界面提供账号管理，不展示其他人的健康记录。管理员可编辑其他非主管理员账号、调整角色、停用或重新启用账号、重置密码。停用保留记录。停用、改密、重置密码或调整角色后，相关账号的已有会话失效。
- 在 **个人设置** 修改自己的昵称和密码。网页默认使用浏览器会话 Cookie，服务端有效期最长 12 小时。勾选 **保持登录 30 天** 后可跨浏览器重启使用。**只读模式** 仍需认证，只可查看自己的记录，退出后可正常登录。
- 网页改密后重启服务会保留新密码。只改 `.env` 不会覆盖已有账号的密码。

### 主管理员恢复登录

仅在忘记主管理员密码时操作。先将 `.env` 的 `BODY_PASSWORD` 设置为新的随机密码，再执行以下命令让容器读取新值并重置 `body`。重置将注销该账号的全部会话，使用旧密码的接口调用也需要更新。

```sh
docker compose up -d --force-recreate --wait body
docker compose exec -T body node scripts/reset-admin.js --from-env
```

## 数据与备份

**热量差**：按所查看日期当日或此前最近一次实测体重，用 Mifflin–St Jeor 公式估算基础代谢。非训练日以基础代谢 × 1.2 作为基线，粗略涵盖日常活动与消化；训练日只加高于静息的净运动消耗。优先使用记录的训练时长，没有时长的力量组按约 3 分钟估算。当天尚未结束、过往少于两顿正餐或缺少身体资料的日期不纳入缺口计算。图表和周期统计均采用估算，不再用短期掉秤倒推单日消耗。

数据库位于 `runtime/xixi-body/body.db`。配套动作和食物库图片分别随镜像提供于 `data/img` 和 `data/img/food`。原有的 `runtime/img` 可继续作为本机图片覆盖目录：同名本机图片优先，并以只读路径提供给应用。未找到图片时显示图标。Linux 主机需允许容器用户 UID 1000 写入 `runtime`。

服务运行期间请使用 SQLite 在线备份，单独复制正在使用的 WAL 主文件可能遗漏数据。在 PowerShell 中执行以下命令，快照会写入宿主机的 `runtime/backups`。脚本拒绝覆盖同名文件。

```powershell
$stamp = Get-Date -Format yyyyMMdd-HHmmss
docker compose exec -T body node scripts/snapshot.js /runtime/xixi-body/body.db "/runtime/backups/body-$stamp.db"
```

快照包含账号、会话和个人记录。不要把快照、原始个人照片、`runtime` 或 `.env` 提交到 Git 或打包进镜像。迁移到另一台主机时，在首次启动前将快照放到新项目的 `runtime/xixi-body/body.db`，按需迁移本机覆盖图片和配置。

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

使用 Node.js 24 或更新版本，执行 `npm ci` 和 `npm test`。测试会先构建前端，并在独立临时数据库上运行。修改 `web/` 后可用 `npm run build` 重新打包。若要和 Docker 版本同时调试，可使用独立目录和端口。

```powershell
$env:DSH_HOME = Join-Path $env:TEMP 'xixi-body-dev'
$env:PORT = '18733'
$env:TZ = 'Asia/Shanghai'
$env:BODY_LOCAL_VIEW_HOST = '127.0.0.1:18733'
node --env-file=.env server.js
```

网页使用 React、Lucide 和本地打包的 Manrope 字体，运行镜像在 `/app/licenses` 保留相应许可。动作示范库包含来自 free-exercise-db 的素材，署名及许可信息见动作库；食物配图仅为示意。

### 体型趋势与复盘

数据趋势会并列显示近 7 天实测体重均值、最近腰围和同动作同次数的训练对照。体重对比需要两个窗口各至少 3 个实测日期，不补造缺失数据。

周期评估里的「生成 AI 复盘」先生成可预览的草稿，只有点击保存才写入历史。本机 Docker Model Runner 有可用模型时，可在 .env 中设置 BODY_REVIEW_MODEL 为已安装的模型名，然后重建 body 容器。复盘的数字由程序计算，模型只收到少量聚合统计，用于选择下一项行动；不会发送饮食明细、用药或照片。模型未配置、超时或返回无效结果时，页面会明确显示为本地数据摘要。
