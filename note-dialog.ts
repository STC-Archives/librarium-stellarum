import type { AnnotationColor } from './library-contract';

export type NoteDialogResult =
  | { action: 'save'; note: string; color: AnnotationColor; tags: string[] }
  | { action: 'delete' }
  | null;

function parseTagInput(raw: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of raw.split(/[,，\s]+/u)) {
    const cleaned = part.trim().replace(/^#+/u, '').toLowerCase().slice(0, 24);
    if (!cleaned || seen.has(cleaned)) continue;
    seen.add(cleaned);
    out.push(cleaned);
    if (out.length >= 8) break;
  }
  return out;
}

const COLORS: Array<{ id: AnnotationColor; label: string }> = [
  { id: 'gold', label: '暖金' },
  { id: 'cyan', label: '星青' },
  { id: 'mint', label: '薄荷' },
  { id: 'rose', label: '暮粉' },
];

let sharedDialog: HTMLDialogElement | null = null;

function ensureDialog(): HTMLDialogElement {
  if (sharedDialog && sharedDialog.isConnected) return sharedDialog;
  const dialog = document.createElement('dialog');
  dialog.id = 'stellar-note-dialog';
  dialog.className = 'stellar-note-dialog';
  dialog.innerHTML = `
    <form method="dialog" class="note-dialog-form">
      <header class="note-dialog-head">
        <strong id="note-dialog-title">编辑批注笔记</strong>
        <button type="button" class="note-dialog-close" data-note-cancel aria-label="关闭">×</button>
      </header>
      <blockquote id="note-dialog-quote" class="note-dialog-quote" hidden></blockquote>
      <div id="note-dialog-colors" class="note-dialog-colors" role="radiogroup" aria-label="高亮颜色">
        ${COLORS.map(c => `<button type="button" class="note-color-chip" data-color="${c.id}" aria-pressed="false" title="${c.label}"><i aria-hidden="true"></i>${c.label}</button>`).join('')}
      </div>
      <label class="note-dialog-label">批注内容
        <textarea id="note-dialog-input" rows="4" maxlength="2000" placeholder="写下你的思考、摘要或问题…（Ctrl/Cmd + Enter 保存）"></textarea>
      </label>
      <label class="note-dialog-label">标签（可选，逗号或空格分隔）
        <input id="note-dialog-tags" type="text" maxlength="160" placeholder="例如：宇宙学, 哲学, 方法论" />
      </label>
      <div id="note-dialog-tag-chips" class="note-dialog-tag-chips" hidden></div>
      <footer class="note-dialog-actions">
        <button type="button" id="note-dialog-delete" class="note-dialog-danger" hidden>删除高亮</button>
        <div class="note-dialog-spacer"></div>
        <button type="button" data-note-cancel>取消</button>
        <button type="submit" class="note-dialog-save">保存批注</button>
      </footer>
    </form>`;
  document.body.append(dialog);
  sharedDialog = dialog;
  return dialog;
}

/**
 * Non-blocking inline modal note editor replacing window.prompt() across PDF and EPUB readers.
 */
export function openNoteDialog(options: {
  title: string;
  quote?: string;
  note?: string;
  color?: AnnotationColor;
  tags?: string[];
  suggestedTags?: string[];
  allowColorChange?: boolean;
  allowDelete?: boolean;
}): Promise<NoteDialogResult> {
  const dialog = ensureDialog();
  const form = dialog.querySelector<HTMLFormElement>('.note-dialog-form')!;
  const titleEl = dialog.querySelector<HTMLElement>('#note-dialog-title')!;
  const quoteEl = dialog.querySelector<HTMLElement>('#note-dialog-quote')!;
  const colorsEl = dialog.querySelector<HTMLElement>('#note-dialog-colors')!;
  const input = dialog.querySelector<HTMLTextAreaElement>('#note-dialog-input')!;
  const tagsInput = dialog.querySelector<HTMLInputElement>('#note-dialog-tags')!;
  const tagChipsEl = dialog.querySelector<HTMLElement>('#note-dialog-tag-chips')!;
  const deleteBtn = dialog.querySelector<HTMLButtonElement>('#note-dialog-delete')!;
  const cancelBtns = [...dialog.querySelectorAll<HTMLButtonElement>('[data-note-cancel]')];
  const colorBtns = [...colorsEl.querySelectorAll<HTMLButtonElement>('.note-color-chip')];
  let selectedColor: AnnotationColor = options.color ?? 'gold';
  titleEl.textContent = options.title;
  if (options.quote) {
    quoteEl.textContent = options.quote.length > 220 ? `${options.quote.slice(0, 219)}…` : options.quote;
    quoteEl.dataset.color = selectedColor;
    quoteEl.hidden = false;
  } else {
    quoteEl.hidden = true;
  }
  colorsEl.hidden = options.allowColorChange === false;
  deleteBtn.hidden = !options.allowDelete;
  input.value = options.note ?? '';
  tagsInput.value = (options.tags ?? []).join(', ');

  const suggestions = [...new Set([...(options.tags ?? []), ...(options.suggestedTags ?? [])])].slice(0, 10);
  tagChipsEl.replaceChildren();
  if (suggestions.length > 0) {
    for (const tag of suggestions) {
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = 'note-tag-chip';
      chip.dataset.tag = tag;
      chip.textContent = `#${tag}`;
      tagChipsEl.append(chip);
    }
    tagChipsEl.hidden = false;
  } else {
    tagChipsEl.hidden = true;
  }

  function syncColors() {
    quoteEl.dataset.color = selectedColor;
    for (const btn of colorBtns) {
      btn.setAttribute('aria-pressed', String(btn.dataset.color === selectedColor));
    }
  }
  function syncTagChips() {
    const activeSet = new Set(parseTagInput(tagsInput.value));
    for (const btn of tagChipsEl.querySelectorAll<HTMLButtonElement>('.note-tag-chip')) {
      btn.setAttribute('aria-pressed', String(activeSet.has(btn.dataset.tag ?? '')));
    }
  }
  syncColors();
  syncTagChips();

  return new Promise(resolve => {
    let settled = false;
    const finish = (result: NoteDialogResult) => {
      if (settled) return;
      settled = true;
      cleanup();
      if (dialog.open) dialog.close();
      resolve(result);
    };

    const onColorClick = (e: Event) => {
      const btn = (e.target as HTMLElement | null)?.closest<HTMLButtonElement>('.note-color-chip');
      if (!btn?.dataset.color) return;
      selectedColor = btn.dataset.color as AnnotationColor;
      syncColors();
    };
    const onTagChipClick = (e: Event) => {
      const btn = (e.target as HTMLElement | null)?.closest<HTMLButtonElement>('.note-tag-chip');
      const tag = btn?.dataset.tag;
      if (!tag) return;
      const current = parseTagInput(tagsInput.value);
      const next = current.includes(tag) ? current.filter(t => t !== tag) : [...current, tag].slice(0, 8);
      tagsInput.value = next.join(', ');
      syncTagChips();
    };
    const onTagsInput = () => syncTagChips();
    const onSubmit = (e: SubmitEvent) => {
      e.preventDefault();
      finish({ action: 'save', note: input.value.trim(), color: selectedColor, tags: parseTagInput(tagsInput.value) });
    };
    const onDelete = () => finish({ action: 'delete' });
    const onCancelClick = () => finish(null);
    const onNativeCancel = (e: Event) => { e.preventDefault(); finish(null); };
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
        e.preventDefault();
        finish({ action: 'save', note: input.value.trim(), color: selectedColor, tags: parseTagInput(tagsInput.value) });
      }
    };
    const onBackdropClick = (e: MouseEvent) => {
      if (e.target === dialog) finish(null);
    };

    function cleanup() {
      colorsEl.removeEventListener('click', onColorClick);
      tagChipsEl.removeEventListener('click', onTagChipClick);
      tagsInput.removeEventListener('input', onTagsInput);
      form.removeEventListener('submit', onSubmit);
      deleteBtn.removeEventListener('click', onDelete);
      for (const btn of cancelBtns) btn.removeEventListener('click', onCancelClick);
      dialog.removeEventListener('cancel', onNativeCancel);
      dialog.removeEventListener('click', onBackdropClick);
      input.removeEventListener('keydown', onKeyDown);
    }

    colorsEl.addEventListener('click', onColorClick);
    tagChipsEl.addEventListener('click', onTagChipClick);
    tagsInput.addEventListener('input', onTagsInput);
    form.addEventListener('submit', onSubmit);
    deleteBtn.addEventListener('click', onDelete);
    for (const btn of cancelBtns) btn.addEventListener('click', onCancelClick);
    dialog.addEventListener('cancel', onNativeCancel);
    dialog.addEventListener('click', onBackdropClick);
    input.addEventListener('keydown', onKeyDown);
    dialog.showModal();
    input.focus({ preventScroll: true });
    input.setSelectionRange(input.value.length, input.value.length);
  });
}
