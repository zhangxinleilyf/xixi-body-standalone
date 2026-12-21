import { useId, useState } from 'react';
import { Bot, Copy, Link2, Plus, ScanLine } from 'lucide-react';
import { request, useAction, useApp, useData } from './api';
import { Button, Heading, IconButton, Load, Message, Modal } from './ui';
import './ai-connections.css';

const endpoint = '/api/auth/ai-connections';
const agentName = id => ({codex: 'Codex', chatgpt: 'ChatGPT'})[id] || id;
const localMcpUrl = new URL('mcp/agent', window.location.href).href;
const testPrompt = '请只用 Loop Body 查询今天的饮食记录，不要修改数据。';
const permissions = { read: '读取档案、记录和缺图清单', write: '更新档案与指标、添加日志和配图' };
const dateFormat = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium' });

function connectionStatus(connection, now) {
  if (connection.revokedAt) return 'revoked';
  return connection.expiresAt <= now ? 'expired' : 'active';
}

const statusLabels = { active: '授权有效', revoked: '已撤销', expired: '已过期' };

function ConnectionList({ connections, onSelect }) {
  const now = Date.now();
  const rows = connections.map(connection => ({
    connection, status: connectionStatus(connection, now)
  }));
  const activeCount = rows.filter(row => row.status === 'active').length;

  return <>
    <div className="card-head ai-list-heading">
      <h2 id="ai-connections-title">连接记录</h2>
      {rows.length > 0 && <span className="ai-list-count">{activeCount} 个有效连接</span>}
    </div>
    {rows.length ? <ul className="ai-managed-list">{rows.map(({ connection, status }) =>
      <li key={connection.id}>
        <div className="ai-managed-identity">
          <span className="ai-managed-icon"><Bot size={20} aria-hidden="true"/></span>
          <div>
            <b>{agentName(connection.agent)}</b>
            <small>{status === 'revoked' ? '撤销于 ' + dateFormat.format(connection.revokedAt)
              : '到期于 ' + dateFormat.format(connection.expiresAt)}</small>
          </div>
        </div>
        <div className="ai-managed-permissions" aria-label="已授予的权限">
          {connection.scopes.map(scope => <span key={scope}>{permissions[scope]}</span>)}
        </div>
        <span className={'ai-managed-status ' + status}>{statusLabels[status]}</span>
        <div className="ai-managed-action">
          {status === 'active' && <Button kind="soft" onClick={() => onSelect(connection)}>撤销</Button>}
          {status === 'revoked' && <Button kind="soft" onClick={() => onSelect(connection)}>删除</Button>}
        </div>
      </li>
    )}</ul> : <div className="ai-managed-empty">
      <span className="ai-managed-icon"><Link2 size={24} aria-hidden="true"/></span>
      <b>还没有连接记录</b>
      <p>完成授权后，你可以在这里查看权限、到期时间或撤销连接。</p>
    </div>}
  </>;
}

function CopyField({ label, value, secret = false }) {
  const id = useId();
  const [status, setStatus] = useState('');
  return <div className="field">
    <label className="field-label" htmlFor={id}>{label}<small aria-live="polite">{status}</small></label>
    <span className="input-box">
      <input id={id} type={secret ? "password" : "text"} value={value} readOnly spellCheck={false} onFocus={event => event.target.select()}/>
      <IconButton label={'复制' + label} icon={Copy} size={16} onClick={async () => {
        try {
          await navigator.clipboard.writeText(value);
          setStatus('已复制');
        } catch {
          setStatus('请选中上方内容手动复制');
        }
      }}/>
    </span>
  </div>;
}

function CodexGuide({ scan, enabled, mcpUrl, onCreate, onScan }) {
  return <section className="card ai-guide" aria-labelledby="codex-guide">
    <div className="card-head">
      <h2 id="codex-guide">连接 Codex</h2>
      {scan && <Button kind="soft" icon={ScanLine} onClick={onScan}>扫一扫</Button>}
    </div>
    {!enabled ? <p className="hint">MCP 暂未启用，请联系部署管理员配置连接地址。</p> : <>
    <p className="hint">{scan ? '电脑上添加插件，手机扫码授权。已经安装过？直接打开 Loop Body 插件，点击连接。'
      : '适用于这台电脑上的 Codex。云端插件需要公网 HTTPS 地址，请从 Loop Body 的公网入口打开本页。'}</p>
    <ol className="ai-flow">
      <li><b>{scan ? '打开插件页' : '生成令牌'}</b>
        <p>{scan ? '在电脑上用 Codex 同一账号打开 ChatGPT 的「插件」，点 ＋ → 添加自定义 MCP 服务器。'
          : '选择允许 Codex 做的事。默认读取及新增均可用，只想查询时取消新增权限。'}</p>
        {scan ? <a href="https://chatgpt.com/plugins" target="_blank" rel="noreferrer">打开插件页 ↗</a>
          : <Button icon={Plus} onClick={onCreate}>生成 Codex 令牌</Button>}
      </li>
      <li><b>{scan ? '填写连接信息' : '添加 MCP 服务器'}</b>
        {scan ? <>
          <p>名称填 Loop Body，描述填「查询和记录饮食、饮水与训练」。选择公网地址。</p>
          <CopyField label="MCP 服务器 URL" value={mcpUrl}/>
          <p>身份验证选 OAuth，注册方式选动态注册（DCR）。核对地址和权限后创建插件。</p>
        </> : <p>打开 Codex 的设置 → MCP 服务器 → 添加，选择 Streamable HTTP。生成令牌后可查看具体填法和命令。</p>}
      </li>
      <li><b>{scan ? '扫码确认' : '启用连接'}</b>
        <p>{scan ? '手机登录同一公网地址，点「扫一扫」。在 15 分钟内扫描电脑二维码，核对账号和权限再确认。保持电脑页面打开，等待跳转并完成安装。'
          : '保存后重启 Codex，检查 MCP 服务器列表中的 loop-body 是否已启用。'}</p>
      </li>
      <li><b>试着问一句</b>
        <p>{scan ? '在 Codex 新对话中输入 @，选中 Loop Body 后发送下方问题。' : '在 Codex 新对话中发送下方问题。'}确认回复使用了 Loop Body 工具。</p>
        <CopyField label="测试问题" value={testPrompt}/>
      </li>
    </ol>
    {scan && <><p className="hint">二维码过期？返回插件重新连接。找不到添加入口时，请检查工作区是否允许自定义 MCP。</p>
      <Button kind="soft" icon={Plus} onClick={onCreate}>生成独立 MCP 令牌</Button></>}
    </>}
  </section>;
}

export function AiConnections() {
  const { open } = useApp();
  const state = useData(endpoint);
  const mcpUrl = state.data?.serverUrl || localMcpUrl;
  const [dialog, setDialog] = useState(null);
  const [issued, setIssued] = useState(null);
  const { run, pending, error } = useAction();
  const deleting = Boolean(dialog?.revokedAt);

  function close() {
    setDialog(null);
    setIssued(null);
  }

  function create(event) {
    event.preventDefault();
    const values = new FormData(event.currentTarget);
    const scopes = values.getAll('scopes');
    if (!scopes.length) {
      run(() => { throw new Error('请至少选择一项权限'); });
      return;
    }
    run(async () => {
      const result = await request(endpoint, { method: 'POST', data: { agent: 'codex', scopes } });
      setIssued(result);
      state.retry();
    });
  }

  return <>
    <Heading title="AI 助手"/>
    {state.data && <CodexGuide scan={state.data.scanAvailable} enabled={state.data.enabled} mcpUrl={mcpUrl}
      onCreate={() => setDialog('add')} onScan={() => open('agent-scan')}/>}
    <section className="card" aria-labelledby="ai-connections-title">
      <Load state={state}>{({ connections }) => <ConnectionList connections={connections} onSelect={setDialog}/>}</Load>
    </section>
    {dialog === 'add' && <Modal title={issued ? '配置 Codex' : '允许 Codex 访问哪些记录？'} busy={pending} onClose={close}>
      {issued ? <div className="stack">
        <p className="hint">1 · 在 Windows 搜索「编辑账户的环境变量」，新建用户变量 LOOP_BODY_TOKEN。把下方令牌复制到变量值，保存后再打开 Codex。令牌只显示一次，请勿发到聊天里。</p>
        <CopyField label="LOOP_BODY_TOKEN 的值" value={issued.token} secret/>
        <p className="hint">2 · 设置 → MCP 服务器 → 添加。名称填 loop-body，类型选 Streamable HTTP，Bearer 令牌环境变量填 LOOP_BODY_TOKEN。</p>
        <CopyField label="服务器 URL" value={mcpUrl}/>
        <details><summary>使用 Codex CLI 添加</summary>
          <p>如果已安装 CLI，可在新终端运行下方命令，跳过手动添加。</p>
          <CopyField label="添加命令" value={'codex mcp add loop-body --url "' + mcpUrl + '" --bearer-token-env-var LOOP_BODY_TOKEN'}/>
        </details>
        <p className="hint">3 · 保存后重启 Codex，在新对话里测试。令牌有效期 90 天，遗失时请撤销后重新生成。</p>
        <Button onClick={close}>完成配置</Button>
      </div> : <form className="stack" onSubmit={create}>
        <fieldset className="ai-connection-scopes">
          <legend>允许的操作</legend>
          {Object.entries(permissions).map(([scope, label]) =>
            <label key={scope}><input type="checkbox" name="scopes" value={scope} defaultChecked/> {label}</label>
          )}
        </fieldset>
        {error && <Message error={error}/>}
        <Button type="submit" busy={pending}>生成令牌</Button>
      </form>}
    </Modal>}
    {dialog && typeof dialog === 'object' && <Modal title={deleting ? '删除连接记录' : '撤销连接'} busy={pending} onClose={close}>
      <div className="stack">
        <p>{deleting ? '删除后，这条已撤销的连接记录将从列表移除。'
          : `${agentName(dialog.agent)} 将失去这条连接的访问权限。`}</p>
        {error && <Message error={error}/>}
        <Button busy={pending} onClick={() => run(async () => {
          const path = endpoint + '/' + encodeURIComponent(dialog.id);
          await request(deleting ? path + '/record' : path, { method: 'DELETE', data: {} });
          close();
          state.retry();
        })}>{deleting ? '确认删除' : '确认撤销'}</Button>
      </div>
    </Modal>}
  </>;
}
