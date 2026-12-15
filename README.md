# 身体记录（独立版）

复用 dsh-xixi-body 的界面、计算和 SQLite 数据结构。无需运行 DeepSeek 或额外的数据库容器。保留原项目 MIT 许可。本项目仅设计为本机单用户使用；不要把当前 HTTP 端口公开到互联网。

## 一键部署

准备一次：将 .env.example 复制成 .env，设置至少 24 字符的随机 BODY_PASSWORD。历史迁移把完整 SQLite 快照放在 runtime/xixi-body/body.db，将原素材目录复制到 runtime/img（食物在 food 子目录）。启动只需：

    docker compose up -d --build

打开 http://127.0.0.1:8732 ，用户名 body，密码是 .env 中设置的值。停止可用 docker compose down，不要删除 runtime。Linux 需要宿主 runtime 对容器 UID 1000 可写。新库可以预先建好 runtime/img。

## 记录 API

对 /api/v1/meals、/api/v1/workouts、/api/v1/body 发 POST，Content-Type: application/json；使用与网页相同的 Basic 认证，或 Authorization: Bearer 加访问密码。每次带唯一 Idempotency-Key（建议使用原消息 ID，最长 128 字符）。相同键相同内容会返回原结果，不重复记；不同内容或上次写入状态不明时返回 409，先用网页核对，不盲重试。

- meals：date、meal（breakfast/lunch/dinner/snack）、items（name、amount、unit、kcal、protein、carbs、fat 等）、可选 note。
- workouts：date、title、exercises（name、muscle、equipment、sets；每组 weight、reps、可选 note、rpe、warmup）。
- body：date 和至少一项 weight、body_fat、waist；可选 note。
- date 用 YYYY-MM-DD。可在网页或原只读 API 下按日核对。换硬盘时用 SQLite backup API 做在线快照，不要只拷正在使用的 WAL 主文件。

git 忽略真实数据库、图片、凭据和构建产物。仅代码可以发布，runtime 单独备份。
