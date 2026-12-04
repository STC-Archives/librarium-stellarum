import type { AnnotationColor } from './library-contract';

export type NoteDialogResult =
  | { action: 'save'; note: string; color: AnnotationColor }
  | { action: 'delete' }
  | null;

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
  allowColorChange?: boolean;
  allowDelete?: boolean;
}): Promise<NoteDialogResult> {
  const dialog = ensureDialog();
  const form = dialog.querySelector<HTMLFormElement>('.note-dialog-form')!;
  const titleEl = dialog.querySelector<HTMLElement>('#note-dialog-title')!;
  const quoteEl = dialog.querySelector<HTMLElement>('#note-dialog-quote')!;
  const colorsEl = dialog.querySelector<HTMLElement>('#note-dialog-colors')!;
  const input = dialog.querySelector<HTMLTextAreaElement>('#note-dialog-input')!;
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

  function syncColors() {
    quoteEl.dataset.color = selectedColor;
    for (const btn of colorBtns) {
      btn.setAttribute('aria-pressed', String(btn.dataset.color === selectedColor));
    }
  }
  syncColors();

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
    const onSubmit = (e: SubmitEvent) => {
      e.preventDefault();
      finish({ action: 'save', note: input.value.trim(), color: selectedColor });
    };
    const onDelete = () => finish({ action: 'delete' });
    const onCancelClick = () => finish(null);
    const onNativeCancel = (e: Event) => { e.preventDefault(); finish(null); };
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
        e.preventDefault();
        finish({ action: 'save', note: input.value.trim(), color: selectedColor });
      }
    };
    const onBackdropClick = (e: MouseEvent) => {
      if (e.target === dialog) finish(null);
    };

    function cleanup() {
      colorsEl.removeEventListener('click', onColorClick);
      form.removeEventListener('submit', onSubmit);
      deleteBtn.removeEventListener('click', onDelete);
      for (const btn of cancelBtns) btn.removeEventListener('click', onCancelClick);
      dialog.removeEventListener('cancel', onNativeCancel);
      dialog.removeEventListener('click', onBackdropClick);
      input.removeEventListener('keydown', onKeyDown);
    }

    colorsEl.addEventListener('click', onColorClick);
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
