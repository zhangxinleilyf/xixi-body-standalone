<div align="center">

# LoopBody · 身体记录

**把饮食、训练和身体变化，记录成一套真正可持续的数据。**

面向健身爱好者的开源、自托管身体记录工具。支持手机、Web、Windows 和 macOS，兼顾手动记录与 AI 助手。

[![MIT License](https://img.shields.io/badge/license-MIT-green.svg)](LICENSE)
[![FastAPI](https://img.shields.io/badge/backend-FastAPI-009688.svg)](backend/)
[![React](https://img.shields.io/badge/frontend-React-61DAFB.svg)](web/)
[![PostgreSQL](https://img.shields.io/badge/database-PostgreSQL-4169E1.svg)](compose.yaml)
[![Docker Compose](https://img.shields.io/badge/deploy-Docker%20Compose-2496ED.svg)](compose.yaml)

[快速开始](#快速开始) · [功能介绍](#功能介绍) · [系统截图](#系统截图) · [AI-助手](#ai-助手) · [部署文档](docs/DEPLOYMENT.md)

</div>

![LoopBody 每日概览：热量、营养素、饮水、体重与近期摄入](docs/images/dashboard.jpg)

> 截图来自独立演示环境，全部使用虚构记录；不包含真实用户的健康数据。

## 为什么做 LoopBody

当饮食记录、训练日志和体型变化分散在多个应用里，想了解最近训练是否进步、热量是否合理，就得来回复制数据。LoopBody 把这些记录统一到同一个账户中，让日常记录能持续积累，也方便在需要时让 AI 读取和补录。

- **数据自己掌握**：通过 Docker 自托管，业务记录保存在部署者管理的 PostgreSQL。
- **一个账号，多端同步**：手机与桌面共用同一个后端，无需为每个端维护不同记录。
- **记录与复盘结合**：既关注热量和体型，也关注每个动作的实际训练数据。
- **可接入 AI，不强制使用 AI**：手动记录始终可用；AI 连接与写入权限由用户控制。

## 功能介绍

| 模块 | 能做什么 |
| --- | --- |
| 🍽️ 饮食管理 | 记录三餐与加餐，查看热量、碳水、蛋白质、脂肪；支持食物库、常吃餐模板及自定义食物。 |
| 🏋️ 训练日志 | 记录动作、重量、次数、组数、RPE、热身组；统计训练容量与估算 1RM。 |
| 📚 动作库 | 按训练部位、器械、具体肌群搜索，查看动作示范、主辅肌群、个人训练历史；可自定义动作。 |
| 📈 身体指标与趋势 | 记录体重、体脂、腰围等数据，查看周趋势、营养结构、训练肌群分布及体型变化。 |
| 💧 饮水与目标 | 自定义饮水目标，支持减脂、维持、增肌模式，以及按实际训练消耗调整热量目标。 |
| 📋 周期评估 | 按周期汇总饮食和训练，生成可供审核的复盘草稿，确认后保存。 |
| 🤖 AI 记录 | 可通过 Windows 本机 Codex 连接器或按账号授权的 MCP 助手，用自然语言查询、添加记录和补充资料。 |
| 🔐 多用户管理 | 账号数据隔离，管理员与普通成员权限区分，支持独立连接令牌、会话管理和可选 TOTP 双因素认证。 |

> 热量消耗、营养参考值及 e1RM 都是估算结果，并非医疗或实验室测量；缺图和缺失记录不伪造。

## 系统截图

### 桌面版与 Web

| 训练日志 | 数据趋势 |
| --- | --- |
| ![训练日志](docs/images/training.jpg) | ![数据趋势](docs/images/trends.jpg) |

**动作库**：通过肌群与器械组合筛选动作，查看示意图及个人历史。

![动作库与筛选](docs/images/exercise-library.jpg)

### 手机端

同一套后端与响应式界面，支持快捷记餐、常吃餐复用、训练日志等功能。

<p align="center">
  <img src="docs/images/mobile-dashboard.jpg" width="300" alt="手机端每日概览" />
  &nbsp;&nbsp;
  <img src="docs/images/mobile-training.jpg" width="300" alt="手机端训练日志" />
</p>

界面支持浅色、深色及按北京时间自动切换。

## 技术架构

```mermaid
flowchart LR
    Web["Web / 手机浏览器"]
    Win["Windows 客户端"]
    Android["Android WebView"]
    Agent["外部 AI 助手"]
    API["FastAPI · React 静态页面 / REST API / MCP"]
    DB[("PostgreSQL")]
    Assets["内置动作与食物资源"]
    CLI["本机 Codex CLI"]
    Web --> API
    Win --> API
    Android --> API
    Agent -->|"按账号授权 MCP"| API
    Win -->|"本机连接器"| CLI
    CLI -->|"临时会话 MCP"| API
    API --> DB
    API --> Assets
```

| 层级 | 技术 |
| --- | --- |
| 前端 | React · JavaScript · CSS · Lucide |
| 后端 | Python 3.13 · FastAPI |
| 数据库 | PostgreSQL 17 |
| Windows | Electron · Codex CLI / App Server |
| Android | Java · Android WebView |
| 部署 | Docker Compose · 可选 HTTPS 反向代理 |
| AI 接口 | MCP（Streamable HTTP）· HTTP API |

## 快速开始

### 1. 获取代码

```bash
git clone https://github.com/zhangxinleilyf/xixi-body-standalone.git
cd xixi-body-standalone
```

正式部署优先选择已经验证的版本 tag，不要直接部署正在开发的功能分支。升级前先备份数据库。

### 2. 配置环境变量

将项目根目录的 `.env.example` 复制为 `.env`。

```bash
# Linux / macOS
cp .env.example .env
```

```powershell
# Windows PowerShell
Copy-Item .env.example .env
```

设置随机且独立的 `BODY_PASSWORD`（24–256 个字符）与 `POSTGRES_PASSWORD`。不要把真实 `.env`、数据库备份或认证密钥提交到 Git。

### 3. 启动服务

```bash
docker compose up -d --build --wait
docker compose ps
```

打开 [http://127.0.0.1:8732/](http://127.0.0.1:8732/)，首次管理员用户名为 `body`，密码为上一步配置的 `BODY_PASSWORD`。

默认仅监听本机回环地址。公网使用时，应通过 HTTPS 反向代理并配置公网模式、独立账户认证、限速和备份；不要直接公开本地 HTTP 端口。

详细配置、数据迁移、数据库备份、接口及安全说明请见 **[部署与开发指南](docs/DEPLOYMENT.md)**。

## 多端使用

| 客户端 | 使用方式 |
| --- | --- |
| Web / 手机浏览器 | 打开已部署的 LoopBody 站点即可，服务端升级后自动使用最新版网页。 |
| iOS / iPadOS | 使用 Safari 将站点添加到主屏幕。 |
| Android | 轻量 WebView 客户端；已有 APK 与固定站点配套，服务端页面升级通常不需要重新安装。源码及构建见 [Android 客户端](android-client/README.md)。 |
| Windows / macOS | Electron 桌面客户端，与 Web 共用后端，可额外连接本机 Codex CLI。通用版和预置站点的配置版分别构建。 |

安装包与服务端采用独立发布节奏，只有客户端原生功能发生变化才需重新打包。正式版本及安装包（若已上传）可查看 [GitHub Releases](https://github.com/zhangxinleilyf/xixi-body-standalone/releases)。

## AI 助手

**方式一：桌面版内置连接器**

1. 启用服务端 `BODY_DESKTOP_RECORDING_ENABLED=true`，重建服务。
2. 本机安装并登录官方 Codex CLI，在 LoopBody 桌面版中登录同一个账户。
3. 打开「AI 记录 → AI 配置 → 设置连接器」，检测并连接可用的 CLI。
4. 在 AI 记录界面自然语言描述餐食、饮水或训练；核对返回的真实记录回执。

连接器无需修改 Codex 全局 MCP 配置；模型可用性和服务额度由本机 Codex 账户决定。照片与消息会由使用的模型服务处理。

**方式二：外部 MCP 助手**

在 AI 配置的「高级：外部 MCP（可选）」中，按当前账号创建独立授权，选择读写权限，将 `/mcp/agent` 连接至兼容 Streamable HTTP 的助手。支持查询、记录，以及补充食物库和动作库数据。不要将访问令牌放入公开聊天、README 或日志。

更多配置参考 [MCP 接入指南](docs/DEPLOYMENT.md#可选身体记录-mcpstreamable-http)。

## 开发与测试

```bash
npm ci
npm run build
npm test
```

后端使用 `requirements.txt` 安装 Python 依赖；涉及数据库的测试须使用独立测试数据库。

```bash
python -m pip install -r requirements.txt -r requirements-test.txt
python -m unittest discover -s tests -p "test_exercise_images.py"
```

运行数据库集成测试时，每个测试模块使用独立空库（避免测试账号和迁移数据相互影响），通过 `DATABASE_URL` 指定测试库。根据模块还需配置 `TEST_DATABASE_URL`、`MCP_TEST_DATABASE_URL`、`EXERCISE_TEST_DATABASE_URL`、`DESKTOP_TEST_DATABASE_URL`、`MUSCLE_TEST_DATABASE_URL` 等对应变量。初始化测试库后，按模块执行 `python -m unittest discover -s tests -p "模块文件名.py"`，不要把测试指向真实数据库。Windows 构建、SQLite 迁移、API 测试和其他开发细节见 [部署与开发指南](docs/DEPLOYMENT.md)。

## 项目结构

```text
backend/          FastAPI、认证、记录、营养计算、MCP
web/              React 页面与响应式样式
data/             食物动作参考资料、配图
desktop/          Windows Electron 客户端及本机连接器
android-client/   Android WebView 客户端
scripts/          构建脚本、前端与集成验证
tests/            Python 单元及集成测试
docs/             部署指南、演示截图
```

## 数据来源与许可

项目代码采用 [MIT License](LICENSE)。营养参考值来自中国疾控中心营养与健康所、台湾食药署资料集、USDA FoodData Central 以及核对过的商品营养标签；具体来源可在食物库中查看。扩充动作参考资料来自 Free Exercise DB v1.1.0 的 Unlicense JSON 数据，新增示范图独立生成。旧素材的授权仍需逐项核对，勿将代码许可理解为所有第三方图片的再授权。

欢迎提交 Issue 或 Pull Request，共同改进记录体验、算法、动作与食物参考资料。

---

<div align="center">让每一餐、每一次训练，都有迹可循。 · LoopBody</div>


## macOS 桌面客户端（Apple Silicon）

- 安装依赖：Node.js 24 或以上，npm ci。
- 通用版：npm run desktop:build:mac（首次启动填写站点）。
- 自用配置版：设置 LOOPBODY_DESKTOP_SITE 为已部署的 HTTPS LoopBody 站点，运行 npm run desktop:build:configured:mac。产物位于 dist/desktop-configured-mac。
- 菜单「本机 AI 配置」或 Cmd+, 打开本机连接器，Cmd+R 刷新。支持发现 ChatGPT 桌面内置 CLI、Homebrew、npm/nvm 及 VS Code 扩展；实际模型检测由用户主动点击，会消耗关联 Codex 账号少量额度。
- MAC 构建使用本地临时/adhoc 签名，未经过 Apple Developer ID 公证；正式对外分发需配备 Developer ID 签名并完成公证。Windows 原构建入口不变。
- Web 文案需后续部署网页服务后显示为 macOS/Windows；现有网页可通过同一受限桥使用连接器。
