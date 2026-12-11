/* 编辑器通用 DOM 小工具：toast、modal、表单、提示。 */

export function $(selector, root = document) {
  return root.querySelector(selector);
}

export function $$(selector, root = document) {
  return [...root.querySelectorAll(selector)];
}

export function escapeHtml(value) {
  return String(value === undefined || value === null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

export function debounce(fn, wait = 160) {
  let timer = 0;
  return (...args) => {
    window.clearTimeout(timer);
    timer = window.setTimeout(() => fn(...args), wait);
  };
}

let toastTimer = 0;

export function toast(message, kind = 'info', duration = 2000) {
  const node = document.getElementById('editor-toast');
  if (!node) return;
  node.textContent = String(message || '');
  node.className = `editor-toast is-visible${kind === 'error' ? ' is-error' : kind === 'ok' ? ' is-ok' : ''}`;
  window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => {
    node.classList.remove('is-visible');
  }, duration);
}

export function closeModal() {
  const modal = document.getElementById('editor-modal');
  if (!modal) return;
  modal.hidden = true;
  document.getElementById('editor-modal-body').replaceChildren();
  document.getElementById('editor-modal-footer').replaceChildren();
}

export function showModal({ title, body, footer, html = false, onClose } = {}) {
  const modal = document.getElementById('editor-modal');
  if (!modal) return;
  const titleNode = document.getElementById('editor-modal-title');
  const bodyNode = document.getElementById('editor-modal-body');
  const footerNode = document.getElementById('editor-modal-footer');
  if (titleNode) titleNode.textContent = title || '提示';
  bodyNode.replaceChildren();
  if (typeof body === 'string') {
    if (html) bodyNode.innerHTML = body;
    else {
      const p = document.createElement('p');
      p.textContent = body;
      bodyNode.append(p);
    }
  } else if (body instanceof Node) {
    bodyNode.append(body);
  }
  footerNode.replaceChildren();
  if (Array.isArray(footer)) {
    for (const button of footer) {
      footerNode.append(button);
    }
  } else if (footer instanceof Node) {
    footerNode.append(footer);
  }
  modal.hidden = false;
  modal.dataset.onClose = '1';
  modal._onClose = onClose || null;
  return { modal, bodyNode, footerNode };
}

export function modalButton(label, kind = '', onClick) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = `editor-btn${kind ? ` ${kind}` : ''}`;
  button.textContent = label;
  button.addEventListener('click', () => onClick && onClick(button));
  return button;
}

export function confirmDialog(title, message, { confirmLabel = '确定', danger = false } = {}) {
  return new Promise((resolve) => {
    showModal({
      title,
      body: message,
      footer: [
        modalButton('取消', '', () => {
          closeModal();
          resolve(false);
        }),
        modalButton(confirmLabel, danger ? 'is-danger' : 'is-primary', () => {
          closeModal();
          resolve(true);
        }),
      ],
      onClose: () => resolve(false),
    });
  });
}

/**
 * fields: [{ key, label, type: 'text'|'number'|'select'|'textarea'|'checkbox',
 *            value, options, min, max, step, width }]
 */
export function promptDialog(title, fields, { submitLabel = '确定', description = '' } = {}) {
  return new Promise((resolve) => {
    const form = document.createElement('form');
    form.className = 'form-grid';
    if (description) {
      const p = document.createElement('p');
      p.className = 'panel-sub is-wide';
      p.textContent = description;
      form.append(p);
    }
    const inputs = new Map();
    for (const field of fields) {
      const wrap = document.createElement('label');
      wrap.className = `field${field.width === 'full' ? ' is-wide' : ''}`;
      const span = document.createElement('span');
      span.textContent = field.label;
      wrap.append(span);
      let input;
      if (field.type === 'select') {
        input = document.createElement('select');
        for (const option of field.options || []) {
          const opt = document.createElement('option');
          const value = typeof option === 'string' ? option : option.value;
          opt.value = value;
          opt.textContent = typeof option === 'string' ? option : option.label;
          input.append(opt);
        }
      } else if (field.type === 'textarea') {
        input = document.createElement('textarea');
      } else if (field.type === 'checkbox') {
        input = document.createElement('input');
        input.type = 'checkbox';
      } else {
        input = document.createElement('input');
        input.type = field.type || 'text';
        if (field.min !== undefined) input.min = String(field.min);
        if (field.max !== undefined) input.max = String(field.max);
        if (field.step !== undefined) input.step = String(field.step);
      }
      if (field.placeholder) input.placeholder = field.placeholder;
      if (field.type === 'checkbox') input.checked = Boolean(field.value);
      else if (field.value !== undefined && field.value !== null) input.value = String(field.value);
      if (field.options && field.type !== 'select') {
        // 兼容未来扩展。
      }
      inputs.set(field.key, input);
      wrap.append(input);
      form.append(wrap);
    }
    const submit = (event) => {
      event.preventDefault();
      const values = {};
      for (const [key, input] of inputs) {
        if (input.type === 'checkbox') values[key] = input.checked;
        else if (input.type === 'number') values[key] = input.value === '' ? null : Number(input.value);
        else values[key] = input.value;
      }
      closeModal();
      resolve(values);
    };
    form.addEventListener('submit', submit);
    showModal({
      title,
      body: form,
      footer: [
        modalButton('取消', '', () => {
          closeModal();
          resolve(null);
        }),
        (() => {
          const button = modalButton(submitLabel, 'is-primary', () => form.requestSubmit());
          button.type = 'submit';
          return button;
        })(),
      ],
      onClose: () => resolve(null),
    });
    window.setTimeout(() => {
      const first = form.querySelector('input, select, textarea');
      if (first) first.focus();
    }, 20);
  });
}

export function listModal({ title, errors = [], warnings = [], extra = '' }) {
  const body = document.createElement('div');
  if (extra) {
    const p = document.createElement('p');
    p.textContent = extra;
    body.append(p);
  }
  if (errors.length) {
    const h = document.createElement('h3');
    h.textContent = `错误（${errors.length}）`;
    const ul = document.createElement('ul');
    ul.className = 'modal-list is-error';
    for (const error of errors) {
      const li = document.createElement('li');
      li.textContent = error;
      ul.append(li);
    }
    body.append(h, ul);
  }
  if (warnings.length) {
    const h = document.createElement('h3');
    h.textContent = `警告（${warnings.length}）`;
    const ul = document.createElement('ul');
    ul.className = 'modal-list is-warn';
    for (const warning of warnings) {
      const li = document.createElement('li');
      li.textContent = warning;
      ul.append(li);
    }
    body.append(h, ul);
  }
  if (!errors.length && !warnings.length) {
    const ul = document.createElement('ul');
    ul.className = 'modal-list is-ok';
    const li = document.createElement('li');
    li.textContent = '场景结构、图层、脚本触发器和物理引用均通过校验。';
    ul.append(li);
    body.append(ul);
  }
  showModal({
    title,
    body,
    footer: [modalButton('关闭', 'is-primary', closeModal)],
  });
}

export function setStatusMessage(text, kind = '') {
  const node = document.getElementById('status-message');
  if (!node) return;
  node.textContent = String(text || '');
  node.className = `editor-status-message${kind ? ` is-${kind}` : ''}`;
}

let hintTimer = 0;

export function setStageHint(text, duration = 2600) {
  const node = document.getElementById('stage-hint');
  if (!node) return;
  node.textContent = String(text || '');
  node.classList.toggle('is-visible', Boolean(text));
  window.clearTimeout(hintTimer);
  if (text && duration > 0) {
    hintTimer = window.setTimeout(() => node.classList.remove('is-visible'), duration);
  }
}
