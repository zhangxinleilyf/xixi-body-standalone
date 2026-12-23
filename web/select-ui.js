// 全局下拉框美化：用与站点主题一致的弹层替代移动端浏览器原生 select 弹窗。

let current = null;

function labelOf(select) {
  const explicit = select.getAttribute('aria-label') || select.dataset.label;
  if (explicit) return explicit;
  if (select.id) {
    const el = document.querySelector('label[for="' + CSS.escape(select.id) + '"]');
    if (el) return el.textContent.trim();
  }
  return select.closest('.field')?.querySelector('.field-label')?.textContent.trim() || '';
}

function close() {
  if (current) {
    current.dialog.close();
    current = null;
  }
}

function open(select) {
  close();
  if (select.disabled || select.multiple || !select.options.length) return;
  const rect = select.getBoundingClientRect();
  const mobile = window.matchMedia('(max-width: 600px)').matches;
  const dialog = document.createElement('dialog');
  dialog.className = 'select-sheet-dialog' + (mobile ? ' mobile' : '');
  dialog.setAttribute('aria-label', labelOf(select) || '请选择');

  const wrapper = document.createElement('div');
  wrapper.className = 'select-sheet';
  const title = labelOf(select);
  if (title) {
    const head = document.createElement('div');
    head.className = 'select-sheet-head';
    head.textContent = title;
    wrapper.appendChild(head);
  }
  const list = document.createElement('div');
  list.className = 'select-sheet-list';
  list.setAttribute('role', 'listbox');
  for (const option of select.options) {
    const item = document.createElement('button');
    item.type = 'button';
    item.className = 'select-option';
    item.setAttribute('role', 'option');
    const selected = option.value === select.value;
    item.setAttribute('aria-selected', selected ? 'true' : 'false');
    item.disabled = option.disabled;
    const text = document.createElement('span');
    text.className = 'select-option-text';
    text.textContent = option.textContent;
    const mark = document.createElement('span');
    mark.className = 'select-option-mark';
    item.append(text, mark);
    item.addEventListener('click', () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set;
      setter.call(select, option.value);
      select.dispatchEvent(new Event('change', { bubbles: true }));
      close();
    });
    list.appendChild(item);
  }
  wrapper.appendChild(list);
  dialog.appendChild(wrapper);
  document.body.appendChild(dialog);

  if (!mobile) {
    const width = Math.max(rect.width, 200);
    const left = Math.max(12, Math.min(rect.left, window.innerWidth - width - 12));
    dialog.style.margin = '0';
    dialog.style.inset = 'auto';
    dialog.style.left = left + 'px';
    dialog.style.width = Math.min(width, window.innerWidth - 24) + 'px';
    if (rect.bottom + 280 > window.innerHeight && rect.top > 280) {
      dialog.style.bottom = (window.innerHeight - rect.top + 6) + 'px';
      dialog.style.maxHeight = Math.min(rect.top - 20, 380) + 'px';
    } else {
      dialog.style.top = (rect.bottom + 6) + 'px';
      dialog.style.maxHeight = Math.min(window.innerHeight - rect.bottom - 20, 380) + 'px';
    }
  }
  dialog.addEventListener('close', () => {
    if (current?.dialog === dialog) current = null;
    dialog.remove();
  });
  dialog.addEventListener('click', event => {
    if (event.target === dialog) close();
  });
  dialog.showModal();
  current = { select, dialog };
  const focusItem = list.querySelector('[aria-selected="true"]') || list.querySelector('.select-option:not(:disabled)');
  focusItem?.focus({ preventScroll: true });
}

let lastOpen = { select: null, at: 0 };

export function installSelectUI() {
  // 桌面端在 mousedown 阶段阻止原生 select 弹出；触屏合成鼠标事件不拦截，避免破坏 click 时序
  document.addEventListener('mousedown', event => {
    const select = event.target.closest?.('select');
    if (select && !select.disabled && !select.multiple && !event.sourceCapabilities?.firesTouchEvents) {
      event.preventDefault();
    }
  }, true);

  // 统一在 click 阶段接管：移动端 pointerdown 上 preventDefault 会干扰 tap/长按判定，导致弹层闪烁
  document.addEventListener('click', event => {
    const select = event.target.closest?.('select');
    if (!select) return;
    event.preventDefault();
    event.stopPropagation();
    if (select.disabled || select.multiple || !select.options.length) return;
    if (current?.select === select) return;
    const now = Date.now();
    if (lastOpen.select === select && now - lastOpen.at < 350) return;
    lastOpen = { select, at: now };
    open(select);
  }, true);
  document.addEventListener('keydown', event => {
    if (current) {
      if (event.key === 'Escape') { event.preventDefault(); close(); return; }
      const items = [...current.dialog.querySelectorAll('.select-option:not(:disabled)')];
      const index = items.indexOf(document.activeElement);
      if (event.key === 'ArrowDown') { event.preventDefault(); items[Math.min(index + 1, items.length - 1)]?.focus(); }
      else if (event.key === 'ArrowUp') { event.preventDefault(); items[Math.max(index - 1, 0)]?.focus(); }
      else if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); document.activeElement?.click(); }
      return;
    }
    if (event.target.matches?.('select') && ['Enter', ' ', 'ArrowDown'].includes(event.key)) {
      event.preventDefault();
      open(event.target);
    }
  }, true);
  window.addEventListener('resize', close);
  // 仅监听页面自身滚动；捕获阶段会连弹层内部滚动一起关闭，造成刚打开就闪退
  window.addEventListener('scroll', close);
}
