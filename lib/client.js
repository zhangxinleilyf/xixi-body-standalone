/* 宿主全局加载器入口：手写 h()，无打包、无依赖。 */
window.__ModuleLoader__.load({
  id: 'dsh-xixi-body',
  factory: (require) => {
    const react = require('react');
    const h = react.createElement;
    const inject = ['slots'];
    const ID = 'xixi-body';
    const API = '/api/plugins/xixi-body';

    const CSS = `
      .xb-app { height: 100%; overflow-y: auto; overscroll-behavior: contain; padding: 20px 40px 44px; max-width: 1120px; color: #1c1c1c; font-size: 14px; box-sizing: border-box; }
      .xb-head { display: flex; align-items: center; justify-content: space-between; gap: 16px; }
      .xb-title { display: flex; align-items: baseline; gap: 10px; }
      .xb-title h1 { margin: 0; font-size: 20px; font-weight: 650; letter-spacing: .2px; }
      .xb-sub { font-size: 12.5px; color: #9b9b9b; }
      .xb-tabs { display: inline-flex; background: #f7f6f4; border-radius: 10px; padding: 3px; }
      .xb-tabs button { border: 0; background: transparent; font: inherit; font-size: 13px; color: #6e6e6e;
        padding: 5px 13px; border-radius: 8px; cursor: pointer; }
      .xb-tabs button[data-on="1"] { background: #fff; color: #1c1c1c; font-weight: 600; box-shadow: 0 1px 2px rgba(0,0,0,.06); }
      .xb-bar { display: flex; align-items: center; justify-content: space-between; margin: 16px 0 12px; }
      .xb-nav { display: flex; align-items: center; gap: 6px; }
      .xb-nav button { width: 26px; height: 26px; border: 1px solid #ecebe8; border-radius: 8px; background: #fff; color: #6e6e6e; cursor: pointer; }
      .xb-nav b { font-size: 15px; margin: 0 4px; }
      .xb-nav span { font-size: 12px; color: #9b9b9b; }
      .xb-hint { font-size: 12px; color: #9b9b9b; }
      .xb-card { border: 1px solid #ecebe8; border-radius: 14px; background: #fff; }
      .xb-mini { display: flex; gap: 16px; flex-wrap: wrap; margin-top: 10px; padding-top: 10px; border-top: 1px solid #ecebe8; font-size: 12px; color: #6e6e6e; }
      .xb-mini b { color: #1c1c1c; font-weight: 600; }
      .xb-hero { display: grid; grid-template-columns: 150px 1fr; gap: 22px; padding: 18px 20px; align-items: center; }
      .xb-ring { position: relative; width: 150px; height: 150px; }
      .xb-ring svg { display: block; }
      .xb-ring .c { position: absolute; inset: 0; display: grid; place-content: center; text-align: center; }
      .xb-ring .c b { font-size: 24px; font-weight: 650; line-height: 1.1; }
      .xb-ring .c small { display: block; font-size: 11px; color: #9b9b9b; margin-top: 2px; }
      .xb-macro { margin-bottom: 13px; }
      .xb-macro:last-child { margin-bottom: 0; }
      .xb-macro .row { display: flex; align-items: baseline; gap: 8px; font-size: 13px; }
      .xb-macro .row b { font-weight: 600; }
      .xb-macro .row .v { margin-left: auto; font-variant-numeric: tabular-nums; color: #6e6e6e; font-size: 12.5px; }
      .xb-macro .row .v em { font-style: normal; color: #9b9b9b; }
      .xb-track { height: 6px; border-radius: 999px; background: #f1efed; margin-top: 6px; overflow: hidden; }
      .xb-track i { display: block; height: 100%; border-radius: 999px; }
      .xb-strip { display: grid; grid-template-columns: repeat(5, 1fr); padding: 12px 4px; }
      .xb-strip > div { border-right: 1px solid #ecebe8; padding: 0 16px; }
      .xb-strip > div:last-child { border-right: 0; }
      .xb-strip .k { font-size: 10.5px; color: #9b9b9b; }
      .xb-strip .v { font-size: 17px; font-weight: 650; margin-top: 2px; font-variant-numeric: tabular-nums; }
      .xb-strip .v u { font-size: 11px; text-decoration: none; color: #9b9b9b; }
      .xb-strip .d { font-size: 11px; margin-top: 2px; }
      .xb-strip .d.ok { color: #2f7d63; } .xb-strip .d.warn { color: #a3543f; } .xb-strip .d.note { color: #8a6d3b; }
      .xb-meals { margin-top: 12px; overflow: hidden; }
      .xb-meal + .xb-meal { border-top: 1px solid #ecebe8; }
      .xb-meal h3 { margin: 0; padding: 12px 20px 4px; font-size: 13.5px; font-weight: 600; }
      .xb-meal h3 span { font-weight: 400; color: #9b9b9b; font-size: 12px; margin-left: 8px; }
      .xb-entry { display: grid; grid-template-columns: 1fr 200px 70px 56px; gap: 10px; padding: 7px 20px; font-size: 13px; align-items: center; }
      .xb-acts { display: flex; gap: 4px; justify-content: flex-end; opacity: 0; }
      .xb-entry:hover .xb-acts { opacity: 1; }
      .xb-acts button { font-size: 11px; padding: 2px 6px; border: 1px solid #ecebe8; border-radius: 5px; background: #fff; color: #6e6e6e; cursor: pointer; }
      .xb-acts button:hover { color: #c96442; border-color: #eccbbd; }
      .xb-entry:hover { background: #fbfaf9; }
      .xb-entry .m { color: #6e6e6e; font-size: 12px; font-variant-numeric: tabular-nums; }
      .xb-entry .k { text-align: right; font-variant-numeric: tabular-nums; }
      .xb-empty { color: #9b9b9b; font-size: 12.5px; padding: 10px 20px 14px; }
      .xb-sum { display: flex; gap: 30px; padding: 12px 18px; border: 1px solid #ecebe8; border-radius: 12px; margin-bottom: 12px; }
      .xb-sum .k { font-size: 11px; color: #9b9b9b; }
      .xb-sum .v { font-size: 15px; font-weight: 650; margin-top: 2px; }
      .xb-eximg { width: 44px; height: 44px; border-radius: 8px; object-fit: cover; background: #f5f4f2; }
      .xb-ex { border: 1px solid #ecebe8; border-radius: 12px; padding: 12px 16px 6px; margin-bottom: 10px; }
      .xb-ex .h { display: flex; align-items: baseline; gap: 8px; }
      .xb-ex .h b { font-size: 14px; }
      .xb-ex .h span { font-size: 11.5px; color: #9b9b9b; }
      .xb-ex .h .r { margin-left: auto; font-size: 11.5px; color: #6e6e6e; }
      table.xb-set { width: 100%; border-collapse: collapse; font-size: 12.5px; margin-top: 6px; }
      .xb-set th { text-align: left; font-weight: 500; color: #9b9b9b; font-size: 11px; padding: 4px 6px; }
      .xb-set td { padding: 6px; border-top: 1px solid #ecebe8; font-variant-numeric: tabular-nums; }
      .xb-dot { display: inline-block; width: 6px; height: 6px; border-radius: 50%; margin-right: 5px; vertical-align: middle; }
      .xb-kpi { display: grid; grid-template-columns: repeat(4, 1fr); padding: 12px 4px; }
      .xb-kpi > div { border-right: 1px solid #ecebe8; padding: 0 16px; }
      .xb-kpi > div:last-child { border-right: 0; }
      .xb-kpi .k { font-size: 10.5px; color: #9b9b9b; }
      .xb-kpi .v { font-size: 16px; font-weight: 650; margin-top: 2px; }
      .xb-grid { display: grid; grid-template-columns: 1.3fr 1fr; gap: 12px; margin-top: 12px; }
      .xb-panel { padding: 14px 16px; }
      .xb-panel h3 { margin: 0 0 8px; font-size: 13px; font-weight: 600; }
      .xb-part { display: grid; grid-template-columns: 44px 1fr 48px; gap: 8px; align-items: center; font-size: 12px; color: #6e6e6e; padding: 4px 0; }
      .xb-part .t { height: 9px; background: #f2f0ee; border-radius: 999px; overflow: hidden; }
      .xb-part .t i { display: block; height: 100%; border-radius: 999px; background: #c96442; }
      .xb-row { display: grid; grid-template-columns: 66px 1.1fr 1.2fr 78px; gap: 10px; padding: 9px 16px; border-top: 1px solid #ecebe8; font-size: 12.5px; }
      .xb-row .d { font-weight: 600; }
      .xb-row .d span { display: block; font-size: 10.5px; color: #9b9b9b; font-weight: 400; }
      .xb-row .m { color: #6e6e6e; }
      .xb-row .m b { color: #1c1c1c; }
      .xb-row .w { text-align: right; color: #6e6e6e; }
      .xb-row:hover { background: #fbfaf9; }
      .xb-assess { padding: 18px 20px; }
      .xb-assess h2 { margin: 0 0 6px; font-size: 16px; font-weight: 650; }
      .xb-assess p { margin: 4px 0; font-size: 12.5px; color: #6e6e6e; line-height: 1.75; }
      .xb-cards { display: grid; grid-template-columns: repeat(3, 1fr); gap: 10px; margin-top: 12px; }
      .xb-cards .xb-panel .big { font-size: 18px; font-weight: 650; margin: 4px 0; }
      .xb-note { font-size: 11.5px; color: #9b9b9b; margin-top: 8px; }

      .xb-stack { display: flex; gap: 6px; align-items: flex-end; height: 150px; padding-top: 6px; }
      .xb-stack > div { flex: 1; display: flex; flex-direction: column-reverse; gap: 1px; height: 100%; justify-content: flex-start; }
      .xb-stack i { display: block; width: 100%; border-radius: 2px; }
      .xb-stack .lbl { font-size: 9.5px; color: #a8a29c; text-align: center; margin-top: 4px; height: 12px; }
      .xb-bars { display: flex; gap: 4px; align-items: flex-end; height: 110px; padding-top: 8px; }
      .xb-bars > div { flex: 1; display: flex; flex-direction: column; justify-content: flex-end; height: 100%; }
      .xb-bars i { display: block; border-radius: 3px 3px 2px 2px; min-height: 1px; }
      .xb-bars .d { font-size: 9px; color: #a8a29c; text-align: center; margin-top: 4px; white-space: nowrap; }
      .xb-dayrow { display: flex; justify-content: space-between; padding: 5px 0; border-top: 1px solid #ecebe8; font-size: 12.5px; }
      .xb-dayrow .k { color: #6e6e6e; } .xb-dayrow .v { font-weight: 600; }
      .xb-split { display: grid; grid-template-columns: 44px 1fr 46px; gap: 8px; align-items: center; font-size: 12px; color: #6e6e6e; padding: 4px 0; }
      .xb-split .t { height: 8px; background: #f2f0ee; border-radius: 999px; overflow: hidden; }
      .xb-split .t i { display: block; height: 100%; background: #c96442; border-radius: 999px; }
      .xb-fallback { padding: 30px; color: #9b9b9b; }
      .xb-cal { display: grid; grid-template-columns: repeat(7, 1fr); gap: 5px; margin-top: 8px; }
      .xb-cal .dw { font-size: 10.5px; color: #9b9b9b; text-align: center; }
      .xb-cal .c { height: 42px; border: 1px solid #ecebe8; border-radius: 8px; padding: 5px 6px; position: relative; font-size: 11.5px; color: #6e6e6e; cursor: pointer; background: #fff; }
      .xb-calbtn { width: 22px; height: 22px; border: 1px solid #ecebe8; border-radius: 6px; background: #fff; color: #6e6e6e; cursor: pointer; }
      .xb-cal .c.out { border-color: transparent; background: transparent; cursor: default; }
      .xb-cal .c.sel { border-color: #c96442; box-shadow: inset 0 0 0 1px #c96442; color: #c96442; font-weight: 600; }
      .xb-cal .c .dots { position: absolute; left: 6px; bottom: 5px; display: flex; gap: 3px; }
      .xb-cal .c .dot { width: 5px; height: 5px; border-radius: 50%; }
      .xb-chips { display: flex; gap: 7px; flex-wrap: wrap; margin: 0 0 10px; }
      .xb-chips span { font-size: 11.5px; color: #6e6e6e; border: 1px solid #ecebe8; border-radius: 999px; padding: 3px 9px; background: #fff; }
      .xb-chips b { color: #1c1c1c; }
      .xb-set td.acts { text-align: right; white-space: nowrap; }
      .xb-lib-search { width: 100%; box-sizing: border-box; height: 30px; padding: 0 10px; border: 1px solid #ecebe8; border-radius: 8px; font: inherit; font-size: 12.5px; margin: 6px 0 8px; }
      .xb-lib { max-height: 300px; overflow-y: auto; }
      .xb-grid2 { display: grid; grid-template-columns: repeat(3, 1fr); gap: 10px; }
      .xb-libitem { display: flex; gap: 10px; align-items: center; border: 1px solid #ecebe8; border-radius: 10px; padding: 8px 10px; }
      .xb-foodimg { width: 28px; height: 28px; border-radius: 7px; object-fit: cover; margin-right: 7px; vertical-align: middle; background: #f5f4f2; }
      .xb-thumbimg { width: 46px; height: 46px; border-radius: 10px; object-fit: cover; flex: 0 0 46px; background: #f5f4f2; }
      .xb-thumb { width: 44px; height: 44px; border-radius: 9px; display: grid; place-items: center; flex: 0 0 44px; }
      .xb-libitem .n { font-size: 13px; font-weight: 600; }
      .xb-libitem .m { font-size: 11px; color: #9b9b9b; margin-top: 1px; }
      .xb-libitem .met { margin-left: auto; font-size: 11px; color: #6e6e6e; background: #f7f6f4; border-radius: 6px; padding: 2px 6px; white-space: nowrap; }
      .xb-set td.acts button { font-size: 10.5px; padding: 1px 5px; border: 1px solid #ecebe8; border-radius: 4px; background: #fff; color: #6e6e6e; cursor: pointer; margin-left: 3px; opacity: 0; }
      .xb-set tr:hover td.acts button { opacity: 1; }
      .xb-pr { font-size: 10.5px; color: #c96442; border: 1px solid #eccbbd; background: #fdf3ee; border-radius: 5px; padding: 1px 6px; margin-left: 6px; }
      .xb-week { padding: 10px 16px 4px; font-size: 11px; color: #9b9b9b; border-top: 1px solid #ecebe8; }
      .xb-week b { color: #6e6e6e; margin-right: 8px; }
      .xb-hist-row { display: flex; gap: 8px; padding: 8px 0; border-top: 1px solid #ecebe8; font-size: 12px; color: #6e6e6e; }
      .xb-hist-row b { color: #9b9b9b; font-weight: 500; white-space: nowrap; }
    `;

    function BodyIcon({ size = 16, active = false } = {}) {
      return h('svg', {
        width: size, height: size, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor',
        strokeWidth: active ? 2.2 : 1.7, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true
      }, h('path', { d: 'M4 11h16a8 8 0 0 1-16 0Z' }), h('path', { d: 'M9 7c0-1.6 2.4-1.6 2.4-3.4' }));
    }

    const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
    const shift = (date, n) => {
      const [y, m, d] = date.split('-').map(Number);
      const t = new Date(Date.UTC(y, m - 1, d) + n * 86400000);
      return `${t.getUTCFullYear()}-${String(t.getUTCMonth() + 1).padStart(2, '0')}-${String(t.getUTCDate()).padStart(2, '0')}`;
    };
    const mdText = (date) => `${Number(date.slice(5, 7))}月${Number(date.slice(8, 10))}日`;
    const weekText = (date) => `周${'日一二三四五六'[new Date(date + 'T00:00:00Z').getUTCDay()]}`;
    const weekStart = (date) => {
      const t = new Date(date + 'T00:00:00Z');
      const back = (t.getUTCDay() + 6) % 7;
      return shift(date, -back);
    };

    async function get(path, signal) {
      const res = await fetch(API + path, { credentials: 'same-origin', cache: 'no-store', signal });
      const data = await res.json().catch(() => null);
      if (!data?.ok) throw new Error(data?.error || '读取失败');
      return data;
    }

    const MEAL = { breakfast: '早餐', lunch: '午餐', dinner: '晚餐', snack: '加餐' };

    function useApi(path, deps) {
      const [state, setState] = react.useState({ loading: true, data: null, error: '' });
      react.useEffect(() => {
        const c = new AbortController();
        setState((s) => ({ ...s, loading: true, error: '' }));
        get(path, c.signal).then((d) => setState({ loading: false, data: d, error: '' }))
          .catch((e) => { if (!c.signal.aborted) setState({ loading: false, data: null, error: String(e.message || e) }); });
        return () => c.abort();
      }, deps);
      return state;
    }

    function Ring({ value, max }) {
      const r = 64, c = 2 * Math.PI * r;
      const pct = Math.max(0, Math.min(1, max > 0 ? value / max : 0));
      return h('div', { className: 'xb-ring' },
        h('svg', { width: 150, height: 150, viewBox: '0 0 150 150' },
          h('circle', { cx: 75, cy: 75, r, fill: 'none', stroke: '#f2f0ee', strokeWidth: 10 }),
          h('circle', {
            cx: 75, cy: 75, r, fill: 'none', stroke: '#c96442', strokeWidth: 10, strokeLinecap: 'round',
            strokeDasharray: `${(c * pct).toFixed(1)} ${c.toFixed(1)}`, transform: 'rotate(-90 75 75)'
          })),
        h('div', { className: 'c' }, h('b', null, Math.round(value)), h('small', null, '已摄入 kcal')));
    }

    function Macro({ label, value, target, color }) {
      const pct = target > 0 ? Math.min(100, value / target * 100) : 0;
      return h('div', { className: 'xb-macro' },
        h('div', { className: 'row' }, h('b', null, label), h('span', { className: 'v' }, `${value} `, h('em', null, `/ ${target} g`))),
        h('div', { className: 'xb-track' }, h('i', { style: { width: `${pct}%`, background: color } })));
    }

    function DietView({ date, setDate }) {
      const [ver, setVer] = react.useState(0);
      const { data, error } = useApi(`/day?date=${date}&v=${ver}`, [date, ver]);
      const weekly = useApi(`/week?date=${date}`, [date]);
      if (error) return h('div', { className: 'xb-empty' }, error);
      if (!data) return h('div', { className: 'xb-empty' }, '读取中…');
      const day = data.day, t = day.totals, target = day.target;
      const w = weekly.data?.week;
      const status = (v, goal, tol = 0.1) => (goal <= 0 ? '—' : v < goal * (1 - tol) ? '偏低' : v > goal * (1 + tol) ? '偏高' : '合理');
      const pct = (a, b) => (b > 0 ? Math.round((a - b) / b * 100) : null);

      const editEntry = async (it) => {
        const value = window.prompt(`改「${it.food_name}」的克数（现在 ${it.grams} g）`, String(it.grams));
        if (value === null) return;
        const grams = Number(value);
        if (!Number.isFinite(grams) || grams <= 0) { window.alert('克数要是大于 0 的数字'); return; }
        const res = await fetch(`${API}/entries/${it.id}`, {
          method: 'PATCH', credentials: 'same-origin',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ amount: grams, unit: 'g' })
        }).then((r) => r.json()).catch(() => null);
        if (!res?.ok) { window.alert(res?.error || '没改成，稍后再试'); return; }
        setVer((n) => n + 1);
      };
      const removeEntry = async (it) => {
        if (!window.confirm(`删掉「${it.food_name} ${it.grams} g」？`)) return;
        const res = await fetch(`${API}/entries/${it.id}`, { method: 'DELETE', credentials: 'same-origin' })
          .then((r) => r.json()).catch(() => null);
        if (!res?.ok) { window.alert(res?.error || '没删掉，稍后再试'); return; }
        setVer((n) => n + 1);
      };

      const hero = h('div', { className: 'xb-card xb-hero' },
        h(Ring, { value: t.kcal, max: target.kcal }),
        h('div', null,
          h('div', { className: 'xb-hint', style: { marginBottom: 10 } },
            `目标 ${target.kcal} kcal${target.added ? `（${day.baseTarget?.kcal ?? target.kcal} + 训练回补 ${target.added}）` : ''}${day.source === 'adaptive' ? ' · 自适应' : ' · 公式'} · ${day.remaining >= 0 ? `还剩 ${day.remaining}` : `超了 ${Math.abs(day.remaining)}`} kcal`),
          h(Macro, { label: '碳水', value: t.carbs, target: target.carbs, color: '#d9a441' }),
          h(Macro, { label: '蛋白质', value: t.protein, target: target.protein, color: '#c96442' }),
          h(Macro, { label: '脂肪', value: t.fat, target: target.fat, color: '#6f8fa8' }),
          h('div', { className: 'xb-hint', style: { marginTop: 10 } },
            `${day.count} 条记录${day.balance ? ` · 消耗 ${day.balance.tdee}（含训练 ${day.balance.burn}）· 差 ${day.balance.diff}` : day.energy ? ` · BMR ${day.energy.bmr}` : ''}`),
          h('div', { className: 'xb-mini' },
            ...[
              ['饮水', day.water ?? 0, 2000, 'ml', false],
              ['钠', t.sodium_mg ?? 0, 2000, 'mg', true],
              ['糖', t.sugar_g ?? 0, 50, 'g', true]
            ].map(([label, value, ref, unit, cap]) => {
              const percent = ref > 0 ? Math.round(value / ref * 100) : 0;
              const tone = cap
                ? (percent <= 100 ? '#2f7d63' : percent <= 120 ? '#8a6d3b' : '#a3543f')
                : (percent >= 100 ? '#2f7d63' : '#6e6e6e');
              return h('span', { key: label },
                `${label} `,
                h('b', null, `${value}`),
                ` / ${ref} ${unit} `,
                h('span', { style: { color: tone } }, `${percent}%`));
            }))));

      const strip = w ? h('div', { className: 'xb-card', style: { marginTop: 12 } },
        h('div', { className: 'xb-hint', style: { padding: '10px 18px 0' } }, `本周 ${w.from.slice(5)}–${w.to.slice(5)} vs 上周同期 · 日均（记录 ${w.days} 天）`),
        h('div', { className: 'xb-strip' },
          h('div', null, h('div', { className: 'k' }, '日均摄入'), h('div', { className: 'v' }, Math.round(w.intake), h('u', null, ' kcal')),
            h('div', { className: 'd note' }, pct(w.intake, w.prevIntake) == null ? '上周无数据' : `${pct(w.intake, w.prevIntake) > 0 ? '↑' : '↓'} ${Math.abs(pct(w.intake, w.prevIntake))}% · 上周 ${Math.round(w.prevIntake)}`)),
          h('div', null, h('div', { className: 'k' }, '碳水'), h('div', { className: 'v' }, w.carbs, h('u', null, ' g')),
            h('div', { className: `d ${status(w.carbs, target.carbs) === '合理' ? 'ok' : 'warn'}` }, `${status(w.carbs, target.carbs)} · 目标 ${target.carbs}`)),
          h('div', null, h('div', { className: 'k' }, '蛋白质'), h('div', { className: 'v' }, w.protein, h('u', null, ' g')),
            h('div', { className: `d ${status(w.protein, target.protein) === '合理' ? 'ok' : 'warn'}` },
                `${status(w.protein, target.protein)} · 目标 ${target.protein}${day.energy ? ` · ${(w.protein / day.energy.weight).toFixed(1)} g/kg` : ''}`)),
          h('div', null, h('div', { className: 'k' }, '脂肪'), h('div', { className: 'v' }, w.fat, h('u', null, ' g')),
            h('div', { className: `d ${status(w.fat, target.fat) === '合理' ? 'ok' : 'warn'}` }, `${status(w.fat, target.fat)} · 目标 ${target.fat}`)),
          h('div', null, h('div', { className: 'k' }, '日均热量差'), h('div', { className: 'v' }, w.balance ?? '—', h('u', null, ' kcal')),
            h('div', { className: 'd note' }, w.prevBalance == null ? '—' : `上周 ${w.prevBalance}`)))) : null;

      const meals = h('section', { className: 'xb-card xb-meals' },
        ...Object.entries(MEAL).map(([key, label]) => {
          const m = day.meals[key];
          if (!m?.items.length) {
            return h('div', { className: 'xb-meal', key },
              h('h3', null, label, h('span', null, '未记录')),
              h('div', { className: 'xb-empty' }, '在对话里说一声就记上了'));
          }
          return h('div', { className: 'xb-meal', key },
            h('h3', null, label, h('span', null, `${m.kcal} kcal`)),
            ...m.items.map((it) => h('div', { className: 'xb-entry', key: it.id },
              h('div', null, it.image ? h('img', { src: API + it.image, alt: '', className: 'xb-foodimg' }) : null,
                it.food_name, h('span', { style: { color: '#9b9b9b', fontSize: 12, marginLeft: 6 } }, `${it.grams} g`)),
              h('div', { className: 'm' }, `碳 ${it.carbs} · 蛋 ${it.protein} · 脂 ${it.fat}`),
              h('div', { className: 'k' }, `${it.kcal}`),
              h('div', { className: 'xb-acts' },
                h('button', { onClick: () => editEntry(it), title: '改克数' }, '改'),
                h('button', { onClick: () => removeEntry(it), title: '删除' }, '删')))));
        }));

      return h(react.Fragment, null, hero, strip, meals);
    }

    function TrainView({ date, setDate }) {
      const [ver, setVer] = react.useState(0);
      const { data, error } = useApi(`/workout?date=${date}&v=${ver}`, [date, ver]);
      const weekly = useApi(`/week?date=${date}`, [date]);
      const stats = useApi('/stats', [date]);
      if (error) return h('div', { className: 'xb-empty' }, error);
      if (!data) return h('div', { className: 'xb-empty' }, '读取中…');
      const day = data.workout;
      const kpi = weekly.data?.week;
      const partsNow = stats.data?.parts?.at(-1)?.parts ?? {};
      const chips = Object.keys(partsNow).length
        ? h('div', { className: 'xb-chips' }, ...Object.entries(partsNow).sort((a, b) => b[1] - a[1]).map(([k, v]) =>
            h('span', { key: k }, `${k} `, h('b', null, `${v} 组`))))
        : null;

      const refresh = () => setVer((n) => n + 1);
      const addSet = async (workoutId, exName, bodyweight) => {
        const input = window.prompt(`给「${exName}」加一组：重量×次数@RPE，例如 ${bodyweight ? '0×8@8（自重）' : '60×8@8'}`, bodyweight ? '0×8' : '');
        if (input == null) return;
        const m = String(input).match(/(\d+(?:\.\d+)?)\s*[x×*]\s*(\d+)(?:\s*@\s*(\d+(?:\.\d+)?))?/i);
        if (!m) { window.alert('格式像 60×8 或 60×8@8'); return; }
        const res = await fetch(`${API}/sets`, {
          method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ workoutId, name: exName, weight: Number(m[1]), reps: Number(m[2]), rpe: m[3] ? Number(m[3]) : null })
        }).then((r) => r.json()).catch(() => null);
        if (!res?.ok) { window.alert(res?.error || '没加上'); return; }
        refresh();
      };
      const editSet = async (sv) => {
        const input = window.prompt('改这组：重量×次数@RPE（RPE 可空）', `${sv.weight_kg}×${sv.reps}${sv.rpe ? '@' + sv.rpe : ''}`);
        if (input == null) return;
        const m = String(input).match(/(\d+(?:\.\d+)?)\s*[x×*]\s*(\d+)(?:\s*@\s*(\d+(?:\.\d+)?))?/i);
        if (!m) { window.alert('格式像 60×8 或 60×8@8'); return; }
        const res = await fetch(`${API}/sets/${sv.id}`, {
          method: 'PATCH', credentials: 'same-origin', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ weight: Number(m[1]), reps: Number(m[2]), rpe: m[3] ? Number(m[3]) : sv.rpe })
        }).then((r) => r.json()).catch(() => null);
        if (!res?.ok) { window.alert(res?.error || '没改成'); return; }
        refresh();
      };
      const deleteSet = async (sv) => {
        if (!window.confirm(`删掉这组 ${sv.weight_kg}×${sv.reps}？`)) return;
        const res = await fetch(`${API}/sets/${sv.id}`, { method: 'DELETE', credentials: 'same-origin' })
          .then((r) => r.json()).catch(() => null);
        if (!res?.ok) { window.alert(res?.error || '没删掉'); return; }
        refresh();
      };

      return h(react.Fragment, null,
        h('div', { className: 'xb-sum' },
          h('div', null, h('div', { className: 'k' }, '训练'), h('div', { className: 'v' }, day.workouts.map((w) => w.title || '训练').join(' / ') || '没有')),
          h('div', null, h('div', { className: 'k' }, '组数'), h('div', { className: 'v' }, `${day.sets} 组`)),
          h('div', null, h('div', { className: 'k' }, '容量'), h('div', { className: 'v' }, `${day.volume} t`)),
          h('div', null, h('div', { className: 'k' }, '估算消耗'), h('div', { className: 'v' }, day.burn?.kcal ? `${day.burn.kcal} kcal` : '—')),
          h('div', null, h('div', { className: 'k' }, '本周热量差'), h('div', { className: 'v' }, kpi?.balance ?? '—'))),
        chips,
        day.workouts.length === 0
          ? h('div', { className: 'xb-card xb-empty' }, '这天没有训练 · 在对话里说「今天练了胸，卧推 60 公斤 8 次 3 组」')
          : day.workouts.flatMap((w) => w.exercises.map((ex) => h('section', { className: 'xb-ex', key: w.id + ex.name },
              h('div', { className: 'h' },
                ex.image ? h('img', { src: API + ex.image, alt: ex.name, className: 'xb-eximg' }) : null,
                h('b', null, ex.name),
                h('span', null, `${ex.equipment || ''} · ${ex.muscle || ''}${ex.met ? ` · MET ${ex.met}` : ''}`),
                ex.isPr ? h('span', { className: 'xb-pr' }, `PR · e1RM ${ex.e1rm}`) : null,
                h('span', { className: 'r' }, `${ex.sets.length} 组 · ${(ex.volume / 1000).toFixed(2)} t${ex.burn ? ` · 约 ${ex.burn} kcal` : ''}`),
                h('button', { className: 'xb-calbtn', style: { marginLeft: 8 }, title: '加一组', onClick: () => addSet(w.id, ex.name, ex.equipment === '自重') }, '＋')),
              h('table', { className: 'xb-set' },
                h('thead', null, h('tr', null, h('th', null, '组'), h('th', null, '重量'), h('th', null, '次数'), h('th', null, 'RPE'), h('th', null, 'e1RM'), h('th', null, ''))),
                h('tbody', null, ...ex.sets.map((sv, i) => {
                  const load = sv.effective_kg ?? sv.weight_kg;
                  const label = sv.bodyweight_kg != null
                    ? (sv.weight_kg > 0 ? `${sv.bodyweight_kg}+${sv.weight_kg}` : `自重 ${sv.bodyweight_kg}`)
                    : `${sv.weight_kg}`;
                  return h('tr', { key: sv.id },
                    h('td', null, i + 1), h('td', null, `${label} kg`), h('td', null, sv.reps),
                    h('td', null, sv.rpe ?? '—'),
                    h('td', null, (load * (1 + Math.min(sv.reps, 10) / 30)).toFixed(1)),
                    h('td', { className: 'acts' },
                      h('button', { onClick: () => editSet(sv) }, '改'),
                      h('button', { onClick: () => deleteSet(sv) }, '删')));
                })))))));
    }

    function DataView({ date, setDate }) {
      const { data, error } = useApi(`/stats?date=${date}`, [date]);
      const dayInfo = useApi(`/day?date=${date}`, [date]);
      const [month, setMonth] = react.useState(date.slice(0, 7));
      const hist = useApi(`/history?month=${month}`, [month]);
      react.useEffect(() => { setMonth(date.slice(0, 7)); }, [date]);
      if (error) return h('div', { className: 'xb-empty' }, error);
      if (!data) return h('div', { className: 'xb-empty' }, '读取中…');
      const { kpi, parts, progress, weight, energy, profile, target, days, meals, macros, body } = data;
      const current = parts[parts.length - 1]?.parts ?? {};
      const maxSets = Math.max(20, ...Object.values(current));

      const byDay = new Map((hist.data?.days ?? []).map((d) => [d.date, d]));
      const [y, m] = month.split('-').map(Number);
      const firstDow = new Date(Date.UTC(y, m - 1, 1)).getUTCDay();
      const totalDays = new Date(Date.UTC(y, m, 0)).getUTCDate();
      const cells = [];
      for (let i = 0; i < firstDow; i += 1) cells.push(null);
      for (let d = 1; d <= totalDays; d += 1) cells.push(`${month}-${String(d).padStart(2, '0')}`);
      const moveMonth = (n) => {
        const dt = new Date(Date.UTC(y, m - 1 + n, 1));
        setMonth(`${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}`);
      };

      const calendar = h('section', { className: 'xb-card xb-panel' },
        h('div', { style: { display: 'flex', alignItems: 'baseline', gap: 8 } },
          h('h3', null, '月历'),
          h('span', { className: 'xb-hint', style: { marginLeft: 'auto' } }, `${month.slice(0, 4)} 年 ${Number(month.slice(5))} 月`),
          h('button', { className: 'xb-calbtn', onClick: () => moveMonth(-1) }, '‹'),
          h('button', { className: 'xb-calbtn', onClick: () => moveMonth(1) }, '›')),
        h('div', { className: 'xb-cal' },
          ...'日一二三四五六'.split('').map((d) => h('div', { className: 'dw', key: d }, d)),
          ...cells.map((d, i) => {
            if (!d) return h('div', { className: 'c out', key: `o${i}` });
            const info = byDay.get(d);
            return h('div', { className: `c${d === date ? ' sel' : ''}`, key: d, onClick: () => setDate(d) },
              h('span', null, Number(d.slice(8))),
              info ? h('span', { className: 'dots' },
                info.meals ? h('i', { className: 'dot', style: { background: '#d9a441' } }) : null,
                info.sets ? h('i', { className: 'dot', style: { background: '#c96442' } }) : null) : null);
          })));

      const day = dayInfo.data?.day;
      const dayCard = h('section', { className: 'xb-card xb-panel' },
        h('h3', null, `${Number(date.slice(5, 7))} 月 ${Number(date.slice(8))} 日 · ${weekText(date)}`),
        day ? h(react.Fragment, null,
          h('div', { className: 'xb-dayrow' }, h('span', { className: 'k' }, '摄入'), h('span', { className: 'v' }, `${day.totals.kcal} kcal`)),
          h('div', { className: 'xb-dayrow' }, h('span', { className: 'k' }, '消耗（估算）'), h('span', { className: 'v' }, day.balance ? `${day.balance.tdee} kcal` : '—')),
          h('div', { className: 'xb-dayrow' }, h('span', { className: 'k' }, '热量差'), h('span', { className: 'v' }, day.balance ? `${day.balance.diff} kcal` : '—')),
          h('div', { className: 'xb-dayrow' }, h('span', { className: 'k' }, '饮水 / 钠 / 糖'), h('span', { className: 'v' }, `${day.water ?? 0} ml · ${day.totals.sodium_mg} mg · ${day.totals.sugar_g} g`)),
          h('div', { className: 'xb-dayrow' }, h('span', { className: 'k' }, '记录'), h('span', { className: 'v' }, `${day.count} 条`)),
          h('div', { className: 'xb-note', style: { marginTop: 8 } }, `基础代谢 ${energy?.bmr ?? '—'} · 日常消耗 ${energy?.tdee ?? '—'}`))
          : h('div', { className: 'xb-note', style: { marginTop: 8 } }, '这天还没有记录'));

      const partColors = { 胸: '#c96442', 背: '#6f8fa8', 肩: '#d9a441', 腿: '#8a9b6e', 臂: '#b98a7a', 核心: '#7a6f96', 有氧: '#3f8a72' };
      const maxTotal = Math.max(1, ...parts.map((p) => p.total));
      const stack = h('section', { className: 'xb-card xb-panel' },
        h('h3', null, '每周部位组数'),
        h('div', { className: 'xb-stack' }, ...parts.map((p, i) => h('div', { key: p.from },
          ...Object.entries(p.parts).sort((a, b) => b[1] - a[1]).map(([k, v]) =>
            h('i', { key: k, style: { height: `${v / maxTotal * 100}%`, background: partColors[k] || '#c9c4be' }, title: `${k} ${v} 组` })),
          h('span', { className: 'lbl' }, i === parts.length - 1 ? '本周' : `W${i + 1}`)))),
        h('div', { className: 'xb-hint', style: { marginTop: 6 } }, Object.keys(partColors).map((k) => `${k}`).join(' / ')));

      const curParts = h('section', { className: 'xb-card xb-panel' },
        h('h3', null, '本周部位组数'),
        Object.keys(current).length === 0 ? h('div', { className: 'xb-note' }, '本周还没练')
          : Object.entries(current).sort((a, b) => b[1] - a[1]).map(([k, v]) => h('div', { className: 'xb-part', key: k },
              h('span', null, k), h('span', { className: 't' }, h('i', { style: { width: `${v / maxSets * 100}%`, background: partColors[k] || '#c96442' } })), h('span', null, `${v} 组`))),
        h('div', { className: 'xb-note' }, '建议每个部位每周 10–20 组'));

      const diffs = days.filter((d) => d.diff != null);
      const maxAbs = Math.max(1, ...diffs.map((d) => Math.abs(d.diff)));
      const balance = h('section', { className: 'xb-card xb-panel' },
        h('h3', null, '热量差（近 14 天）'),
        h('div', { className: 'xb-bars' }, ...days.map((d) => h('div', { key: d.date },
          h('i', {
            style: {
              height: d.diff == null ? '2%' : `${Math.abs(d.diff) / maxAbs * 100}%`,
              background: d.diff == null ? '#f2f0ee' : d.diff < 0 ? '#8fa7b8' : '#c96442'
            },
            title: d.diff == null ? `${d.date} 没记` : `${d.date} ${d.diff}`
          }),
          h('span', { className: 'd' }, d.date.slice(8))))));

      const pts = weight.points ?? [];
      const ys = pts.map((p) => p.kg);
      const minY = Math.min(...ys), maxY = Math.max(...ys);
      const span = Math.max(0.5, maxY - minY);
      const poly = pts.map((p, i) => `${(i / Math.max(1, pts.length - 1)) * 280 + 10},${110 - (p.kg - minY) / span * 90}`).join(' ');
      const wCard = h('section', { className: 'xb-card xb-panel' },
        h('h3', null, '体重'),
        weight.count === 0 ? h('div', { className: 'xb-note' }, '还没记过体重')
          : h(react.Fragment, null,
              h('svg', { viewBox: '0 0 300 120', style: { width: '100%', height: 120 } },
                h('polyline', { points: poly, fill: 'none', stroke: '#c96442', strokeWidth: 2 }),
                ...pts.map((p, i) => h('circle', { key: p.date, cx: (i / Math.max(1, pts.length - 1)) * 280 + 10, cy: 110 - (p.kg - minY) / span * 90, r: 2.5, fill: '#c96442' }))),
              h('div', { className: 'xb-note' }, `最近 ${pts[pts.length - 1].kg} kg · 共 ${weight.count} 次称重${weight.delta ? ` · 上次以来 ${weight.delta.diff} kg / ${weight.delta.days} 天` : ''}`),
              (() => {
                const lastFat = [...(body ?? [])].reverse().find((b) => b.fat != null);
                const lastWaist = [...(body ?? [])].reverse().find((b) => b.waist != null);
                if (!lastFat && !lastWaist) return h('div', { className: 'xb-note' }, '体脂/腰围还没记过');
                return h('div', { className: 'xb-note' },
                  [lastFat ? `体脂 ${lastFat.fat}%（${lastFat.date.slice(5)}）` : null, lastWaist ? `腰围 ${lastWaist.waist} cm` : null].filter(Boolean).join(' · '));
              })()));

      const mealOrder = [['breakfast', '早餐'], ['lunch', '午餐'], ['dinner', '晚餐'], ['snack', '加餐']];
      const mealTotal = Math.max(1, meals?.total ?? 1);
      const split = h('section', { className: 'xb-card xb-panel' },
        h('h3', null, '餐次热量分布'),
        ...mealOrder.map(([k, label]) => h('div', { className: 'xb-split', key: k },
          h('span', null, label),
          h('span', { className: 't' }, h('i', { style: { width: `${(meals?.[k] ?? 0) / mealTotal * 100}%` } })),
          h('span', null, `${Math.round((meals?.[k] ?? 0) / mealTotal * 100)}%`))));

      const overview = h('section', { className: 'xb-card xb-panel' },
        h('h3', null, '训练概况'),
        h('div', { className: 'xb-kpi', style: { padding: '4px 0' } },
          h('div', null, h('div', { className: 'k' }, '频率'), h('div', { className: 'v' }, `${kpi.sessions} 次/周`)),
          h('div', null, h('div', { className: 'k' }, '平均时长'), h('div', { className: 'v' }, kpi.avgMinutes ? `${kpi.avgMinutes} 分` : '—')),
          h('div', null, h('div', { className: 'k' }, '平均 RPE'), h('div', { className: 'v' }, kpi.avgRpe ?? '—'))),
        h('div', { className: 'xb-note' }, `目标 ${({ cut: '减脂', maintain: '维持', bulk: '增肌' })[profile?.goal] ?? '未定'} · ${target?.kcal ?? '—'} kcal（碳 ${target?.carbs ?? '—'} / 蛋 ${target?.protein ?? '—'} / 脂 ${target?.fat ?? '—'}）`));

      return h(react.Fragment, null,
        h('div', { className: 'xb-card' },
          h('div', { className: 'xb-hint', style: { padding: '10px 18px 0' } }, `本周 ${String(kpi.from ?? '').slice(5)}–${String(kpi.weekTo ?? kpi.to ?? '').slice(5)} vs 上周同期`),
          h('div', { className: 'xb-kpi' },
            ...[
              ['周容量', `${kpi.volume} t`, kpi.volume, kpi.prevVolume],
              ['周组数', `${kpi.sets} 组`, kpi.sets, kpi.prevSets],
              ['训练次数', `${kpi.sessions} 次`, kpi.sessions, kpi.prevSessions],
              ['日均热量差', kpi.balance ?? '—', kpi.balance, kpi.prevBalance]
            ].map(([label, value, cur, prev]) => {
              const d = (cur != null && prev != null && prev !== 0) ? (cur - prev) : null;
              const arrow = d == null ? '上周无数据' : `${d >= 0 ? '↑' : '↓'} ${Math.abs(Math.round(d * 10) / 10)} · 上周 ${prev}`;
              return h('div', { key: label },
                h('div', { className: 'k' }, label), h('div', { className: 'v' }, value), h('div', { className: 'd note' }, arrow));
            }))),
        h('div', { className: 'xb-grid', style: { gridTemplateColumns: '1.4fr 1fr' } }, calendar, dayCard),
        h('div', { className: 'xb-grid', style: { gridTemplateColumns: '1.4fr 1fr' } }, stack, curParts),
        h('div', { className: 'xb-grid', style: { gridTemplateColumns: '1.4fr 1fr' } }, balance, wCard),
        h('div', { className: 'xb-grid', style: { gridTemplateColumns: '1.4fr 1fr' } },
          h('section', { className: 'xb-card xb-panel' },
            h('h3', null, '动作进步'),
            progress.length === 0 ? h('div', { className: 'xb-note' }, '还没有训练记录')
              : h('table', { className: 'xb-set' },
                  h('thead', null, h('tr', null, h('th', null, '动作'), h('th', null, 'e1RM'), h('th', null, '变化'), h('th', null, '状态'))),
                  h('tbody', null, ...progress.map((p) => h('tr', { key: p.name },
                    h('td', null, p.name), h('td', null, p.e1rm), h('td', null, `${p.delta > 0 ? '+' : ''}${p.delta}%`),
                    h('td', null, p.status === 'up' ? '进步' : p.status === 'down' ? '退步' : '持平')))))),
          overview),
        h('div', { className: 'xb-grid', style: { gridTemplateColumns: '1fr 1.4fr' } }, (() => {
          const eC = (macros?.carbs ?? 0) * 4, eP = (macros?.protein ?? 0) * 4, eF = (macros?.fat ?? 0) * 9;
          const totalE = Math.max(1, eC + eP + eF);
          const pctC = Math.round(eC / totalE * 100), pctP = Math.round(eP / totalE * 100), pctF = 100 - pctC - pctP;
          const r = 44, c = 2 * Math.PI * r;
          const seg = (pct, offset, color) => h('circle', {
            cx: 60, cy: 60, r, fill: 'none', stroke: color, strokeWidth: 14,
            strokeDasharray: `${c * pct / 100} ${c}`,
            strokeDashoffset: -c * offset / 100,
            transform: 'rotate(-90 60 60)'
          });
          return h('section', { className: 'xb-card xb-panel' },
            h('h3', null, '供能占比'),
            h('div', { style: { display: 'flex', alignItems: 'center', gap: 12 } },
              h('svg', { width: 120, height: 120, viewBox: '0 0 120 120' },
                h('circle', { cx: 60, cy: 60, r, fill: 'none', stroke: '#f2f0ee', strokeWidth: 14 }),
                seg(pctC, 0, '#d9a441'), seg(pctP, pctC, '#c96442'), seg(pctF, pctC + pctP, '#6f8fa8')),
              h('div', { className: 'xb-note' },
                h('div', null, `碳水 ${pctC}% · ${macros?.carbs ?? 0} g`),
                h('div', null, `蛋白 ${pctP}% · ${macros?.protein ?? 0} g`),
                h('div', null, `脂肪 ${pctF}% · ${macros?.fat ?? 0} g`))),
            h('div', { className: 'xb-note' }, `本周 ${macros?.days ?? 0} 天记录 · 按 4/4/9 折能量`));
        })(), split),
        h('div', { className: 'xb-note', style: { marginTop: 10 } },
          '热量差 = 摄入 −（基础代谢 × 活动系数 + 训练消耗）；训练消耗按 MET 和组数估。数据都能在饮食/训练/历史里找到出处。'));
    }

    function HistoryView({ date, onPick }) {
      const [month, setMonth] = react.useState(date.slice(0, 7));
      const { data, error } = useApi(`/history?month=${month}`, [month]);
      const move = (n) => {
        const [y, m] = month.split('-').map(Number);
        const d = new Date(Date.UTC(y, m - 1 + n, 1));
        setMonth(`${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`);
      };
      const bar = h('div', { className: 'xb-bar' },
        h('div', { className: 'xb-nav' },
          h('button', { onClick: () => move(-1) }, '‹'),
          h('b', null, `${month.slice(0, 4)} 年 ${Number(month.slice(5))} 月`),
          h('button', { onClick: () => move(1) }, '›')),
        h('span', { className: 'xb-hint' }, '删改走聊天'));

      let list;
      if (error) list = h('div', { className: 'xb-empty' }, error);
      else if (!data) list = h('div', { className: 'xb-empty' }, '读取中…');
      else if (!data.days.length) list = h('div', { className: 'xb-card xb-empty' }, '这个月还没有记录');
      else {
        const rows = [];
        let lastWeek = '';
        for (const d of data.days) {
          const ws = weekStart(d.date);
          if (ws !== lastWeek) {
            rows.push(h('div', { className: 'xb-week', key: `w${ws}` }, h('b', null, `${ws.slice(5)} 那周`), '按周分组'));
            lastWeek = ws;
          }
          rows.push(h('div', { className: 'xb-row', key: d.date, style: { cursor: 'pointer' }, onClick: () => onPick?.(d.date), title: '跳到这一天' },
            h('div', { className: 'd' }, d.date.slice(5), h('span', null, weekText(d.date))),
            h('div', { className: 'm' }, d.meals ? `饮食 ${d.kcal} kcal · ${d.meals} 条` : '这天没记饮食'),
            h('div', { className: 'm' }, d.sets ? `训练 ${d.title || ''} · ${d.sets} 组 · ${d.volume} t` : '没有训练'),
            h('div', { className: 'w' }, d.weight ? `${d.weight} kg` : '—')));
        }
        list = h('div', { className: 'xb-card' }, ...rows);
      }
      return h(react.Fragment, null, bar, list);
    }

    function AssessView({ date }) {
      const [range, setRange] = react.useState('week');
      const { data, error } = useApi(`/assessment?range=${range}`, [range]);
      if (error) return h('div', { className: 'xb-empty' }, error);
      if (!data) return h('div', { className: 'xb-empty' }, '读取中…');
      const f = data.facts;
      const parts = Object.entries(f.parts ?? {}).filter(([, v]) => v > 0);
      return h(react.Fragment, null,
        h('div', { className: 'xb-tabs', style: { marginBottom: 12 } },
          h('button', { 'data-on': range === 'week' ? '1' : '0', onClick: () => setRange('week') }, '本周'),
          h('button', { 'data-on': range === 'month' ? '1' : '0', onClick: () => setRange('month') }, '本月')),
        h('section', { className: 'xb-card xb-assess' },
          h('h2', null, f.days >= 5 ? '这周的数据够看，下面是事实' : '记录太少，先别急着下结论'),
          h('p', null, data.text),
          h('div', { className: 'xb-cards' },
            h('div', { className: 'xb-panel', style: { border: '1px solid #ecebe8' } },
              h('div', { className: 'xb-sub' }, '饮食'), h('div', { className: 'big' }, f.intake ? `${f.intake} kcal/天` : '—'),
              h('div', { className: 'xb-note' }, f.balance != null ? `热量差 ${f.balance}（估算）` : '资料不足，算不出 TDEE')),
            h('div', { className: 'xb-panel', style: { border: '1px solid #ecebe8' } },
              h('div', { className: 'xb-sub' }, '训练'), h('div', { className: 'big' }, `${parts.reduce((a, [, v]) => a + v, 0)} 组`),
              h('div', { className: 'xb-note' }, parts.map(([k, v]) => `${k} ${v}`).join(' · ') || '本周还没练')),
            h('div', { className: 'xb-panel', style: { border: '1px solid #ecebe8' } },
              h('div', { className: 'xb-sub' }, '体重'), h('div', { className: 'big' }, f.weight?.latest ? `${f.weight.latest.kg} kg` : '—'),
              h('div', { className: 'xb-note' }, f.weight?.delta ? `上次以来 ${f.weight.delta.diff} kg / ${f.weight.delta.days} 天` : '称重次数太少')))),
        h('div', { className: 'xb-note' }, '在对话里说「帮我评估这周」，结论会写给你；数字都来自上面这些记录。'),
        data.saved ? h('section', { className: 'xb-card xb-assess', style: { marginTop: 12 } },
          h('div', { className: 'xb-sub' }, `上次评估 · ${new Date(data.saved.created_at).toLocaleDateString('zh-CN')}`),
          h('p', { style: { whiteSpace: 'pre-wrap', marginTop: 8 } }, data.saved.content)) : null,
        data.history?.length ? h('section', { className: 'xb-card xb-panel', style: { marginTop: 12 } },
          h('h3', null, '历史评估'),
          ...data.history.map((r) => h('div', { className: 'xb-hist-row', key: r.id },
            h('b', null, new Date(r.created_at).toLocaleDateString('zh-CN')),
            h('span', null, String(r.content).slice(0, 60))))) : null);
    }


    const MUSCLE_STYLE = {
      胸: { bg: '#fdf1ec', fg: '#c96442' }, 背: { bg: '#eef2f6', fg: '#5f7d97' },
      腿: { bg: '#f1f3ea', fg: '#6f7f52' }, 肩: { bg: '#fbf4e6', fg: '#b08432' },
      臂: { bg: '#f8f0ec', fg: '#a06a55' }, 核心: { bg: '#f2f0f6', fg: '#7a6f96' },
      有氧: { bg: '#eef5f3', fg: '#3f8a72' }, 全身: { bg: '#f6f1ea', fg: '#8a6d3b' }
    };

    function Thumb({ muscle, equipment }) {
      const style = MUSCLE_STYLE[muscle] || { bg: '#f5f4f2', fg: '#8a8a8a' };
      const glyph = equipment === '哑铃'
        ? h('g', { strokeWidth: 2 },
            h('path', { d: 'M9 24h14M9 20v8M35 20v8' }), h('path', { d: 'M13 20v8M31 20v8' }))
        : equipment === '器械'
        ? h('g', { strokeWidth: 2 }, h('rect', { x: 14, y: 14, width: 20, height: 20, rx: 3 }), h('path', { d: 'M20 20h8M20 26h8' }))
        : equipment === '自重'
        ? h('g', { strokeWidth: 2 }, h('circle', { cx: 24, cy: 15, r: 3.5 }), h('path', { d: 'M24 19v7M18 22h12M24 26l-4 6M24 26l4 6' }))
        : equipment === '绳索'
        ? h('g', { strokeWidth: 2 }, h('path', { d: 'M24 10v10M18 20h12' }), h('circle', { cx: 18, cy: 28, r: 3 }), h('circle', { cx: 30, cy: 28, r: 3 }))
        : h('g', { strokeWidth: 2 }, h('path', { d: 'M8 24h32M12 18v12M36 18v12' }));
      return h('div', { className: 'xb-thumb', style: { background: style.bg, color: style.fg } },
        h('svg', { width: 30, height: 30, viewBox: '0 0 48 48', fill: 'none', stroke: 'currentColor', strokeLinecap: 'round', strokeLinejoin: 'round' }, glyph));
    }


    function BodyMap({ muscle }) {
      const all = muscle === '全身' || muscle === '有氧';
      const on = (m) => all || m === muscle;
      const f = (m) => (on(m) ? '#c96442' : '#ecebe8');
      return h('svg', { width: 132, height: 210, viewBox: '0 0 120 190', 'aria-label': `${muscle} 位置` },
        h('circle', { cx: 60, cy: 22, r: 11, fill: '#e6e2dd' }),
        h('path', { d: 'M50 36h20l10 18-4 34H44l-4-34Z', fill: f('背') === '#c96442' ? '#c96442' : '#f1efec' }),
        h('path', { d: 'M48 38h24l6 14-6 10H48l-6-10Z', fill: f('胸') }),
        h('rect', { x: 44, y: 66, width: 32, height: 26, rx: 6, fill: f('核心') }),
        h('rect', { x: 30, y: 40, width: 10, height: 46, rx: 5, fill: f('臂') }),
        h('rect', { x: 80, y: 40, width: 10, height: 46, rx: 5, fill: f('臂') }),
        h('circle', { cx: 36, cy: 40, r: 7, fill: f('肩') }),
        h('circle', { cx: 84, cy: 40, r: 7, fill: f('肩') }),
        h('rect', { x: 46, y: 94, width: 12, height: 62, rx: 5, fill: f('腿') }),
        h('rect', { x: 62, y: 94, width: 12, height: 62, rx: 5, fill: f('腿') }));
    }

    function LibraryView() {
      const { data, error } = useApi('/exercises', []);
      const [query, setQuery] = react.useState('');
      const [filter, setFilter] = react.useState('全部');
      const [selected, setSelected] = react.useState(null);
      if (error) return h('div', { className: 'xb-empty' }, error);
      if (!data) return h('div', { className: 'xb-empty' }, '读取中…');
      const all = data.exercises ?? [];
      const ql = query.trim().toLowerCase();
      const shown = all.filter((e) => {
        if (filter !== '全部' && e.muscle !== filter) return false;
        return ql ? `${e.name}${e.alias}${e.muscle}${e.equipment}`.toLowerCase().includes(ql) : true;
      });
      const detail = selected ? h('section', { className: 'xb-card', style: { marginBottom: 12, padding: '14px 18px' } },
        h('div', { style: { display: 'flex', gap: 18, alignItems: 'center' } },
          selected.image
            ? h('img', { src: API + selected.image, alt: selected.name, style: { width: 150, height: 150, objectFit: 'cover', borderRadius: 12, flex: '0 0 150px' } })
            : h(BodyMap, { muscle: selected.muscle || '全身' }),
          h('div', { style: { flex: 1 } },
            h('div', { style: { display: 'flex', alignItems: 'baseline', gap: 8 } },
              h('div', { style: { fontSize: 18, fontWeight: 650 } }, selected.name),
              h('span', { className: 'xb-hint' }, selected.alias ? selected.alias.split('、')[0] : ''),
              h('button', { className: 'xb-calbtn', style: { marginLeft: 'auto' }, onClick: () => setSelected(null) }, '关闭')),
            h('div', { className: 'xb-note', style: { marginTop: 6 } }, `${selected.muscle || '其他'} · ${selected.equipment || '—'} · MET ${selected.met ?? '—'}`),
            h('div', { className: 'xb-note' }, selected.unit ? '' : '训练时按着这个部位记，统计会自动归到对应肌群。')))) : null;

      return h(react.Fragment, null,
        h('div', { className: 'xb-bar' },
          h('span', { className: 'xb-hint' }, `共 ${all.length} 个动作 · MET 越高，同样时长消耗越多`),
          h('span', { className: 'xb-hint' }, '新动作跟我说「它是练哪的」')),
        h('input', { className: 'xb-lib-search', placeholder: '搜动作、部位或器械', value: query, onChange: (e) => setQuery(e.target.value) }),
        h('div', { className: 'xb-chips', style: { marginBottom: 10 } },
          ...['全部', '胸', '背', '腿', '肩', '臂', '核心', '有氧', '全身'].map((m) =>
            h('span', {
              key: m,
              style: filter === m ? { borderColor: '#e6cfc2', color: '#c96442', background: '#fdf4f0' } : null,
              onClick: () => setFilter(m)
            }, m))),
        detail,
        h('div', { className: 'xb-note', style: { marginBottom: 8 } }, '带图的动作来自 free-exercise-db（CC BY-SA 3.0）；没有图的用简图代替。'),
        shown.length === 0 ? h('div', { className: 'xb-card xb-empty' }, '没搜到')
          : h('div', { className: 'xb-grid2' }, ...shown.map((e) => h('div', {
              className: 'xb-libitem', key: e.name, style: { cursor: 'pointer' }, onClick: () => setSelected(e)
            },
              e.image
                ? h('img', { src: API + e.image, alt: e.name, className: 'xb-thumbimg' })
                : h(Thumb, { muscle: e.muscle, equipment: e.equipment }),
              h('div', null,
                h('div', { className: 'n' }, e.name),
                h('div', { className: 'm' }, `${e.muscle || '其他'} · ${e.equipment || '—'}`)),
              h('div', { className: 'met' }, e.met ? `MET ${e.met}` : 'MET —')))));
    }

    function BodyPage() {
      const [tab, setTab] = react.useState('diet');
      const [date, setDate] = react.useState(today());
      const tabs = [['diet', '饮食'], ['train', '训练'], ['data', '数据'], ['history', '历史'], ['assess', '评估'], ['lib', '动作库']];
      return h('section', { className: 'xb-app', 'aria-label': '身体记录' },
        h('style', { 'data-xb-style': true }, CSS),
        h('div', { className: 'xb-head' },
          h('div', { className: 'xb-title' }, h('h1', null, '身体记录'), h('span', { className: 'xb-sub' }, '饮食 · 训练 · 身体')),
          h('div', { className: 'xb-tabs' }, ...tabs.map(([key, label]) => h('button', {
            key, type: 'button', 'data-on': tab === key ? '1' : '0', onClick: () => setTab(key)
          }, label)))),
        tab === 'diet' || tab === 'train'
          ? h('div', { className: 'xb-bar' },
              h('div', { className: 'xb-nav' },
                h('button', { onClick: () => setDate(shift(date, -1)) }, '‹'),
                h('b', null, mdText(date)), h('span', null, weekText(date)),
                h('button', { onClick: () => setDate(shift(date, 1)) }, '›')),
              h('span', { className: 'xb-hint' }, '记录都来自对话'))
          : null,
        h('div', { style: { marginTop: tab === 'diet' || tab === 'train' ? 0 : 16 } },
          tab === 'diet' ? h(DietView, { date, setDate })
            : tab === 'train' ? h(TrainView, { date })
            : tab === 'data' ? h(DataView, { date, setDate })
            : tab === 'history' ? h(HistoryView, { date, onPick: (d) => { setDate(d); setTab('diet'); } })
            : tab === 'lib' ? h(LibraryView)
            : h(AssessView, { date })));
    }

    class Boundary extends react.Component {
      constructor(p) { super(p); this.state = { failed: false }; }
      static getDerivedStateFromError() { return { failed: true }; }
      render() { return this.state.failed ? h('div', { className: 'xb-fallback' }, '身体记录暂时打不开，刷新试试') : this.props.children; }
    }

    function apply(ctx) {
      ctx.effect(() => ctx.slots.inject('main', function* () {
        yield ctx.slots.register({ name: 'main', key: ID }, () => h(Boundary, null, h(BodyPage)));
        yield ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
          name: 'sidebar.panellist', id: ID, order: 2.5, label: () => '身体记录'
        }, BodyIcon));
      }), 'xixi-body: panel');
    }

    return { apply, inject };
  }
});
