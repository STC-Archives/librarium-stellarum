import { $ } from './dom';

/** Keep focus, the top-bar toggle, and FPS input in sync during reversals. */
export function createSettingsDrawer(reducedMotion: MediaQueryList, onChange: (open: boolean) => void) {
  const panel = $('#hud-drawer');
  const toggle = $<HTMLButtonElement>('#hud-menu-toggle');
  const close = $<HTMLButtonElement>('#hud-drawer-close');
  let open = false;
  let animation: Animation | null = null;

  function setOpen(next: boolean) {
    if (open === next) return;
    open = next;
    if (open) {
      if (!$('#music-panel').hidden) $('.hud-top [data-music-toggle]').click();
      panel.hidden = false;
      $('.hud-drawer-body').scrollTop = 0;
    }
    toggle.setAttribute('aria-expanded', String(open));
    if (!open && panel.contains(document.activeElement)) toggle.focus({ preventScroll: true });
    panel.inert = !open;
    if (open) close.focus({ preventScroll: true });
    onChange(open);

    if (reducedMotion.matches || !panel.animate) {
      animation?.cancel();
      animation = null;
      panel.hidden = !open;
    } else if (animation) {
      animation.reverse();
    } else {
      animation = panel.animate([
        { opacity: 0, transform: 'translateY(-7px) scale(.98)' },
        { opacity: 1, transform: 'translateY(0) scale(1)' },
      ], { duration: open ? 180 : 135, direction: open ? 'normal' : 'reverse', easing: 'cubic-bezier(.2,.75,.25,1)' });
      animation.onfinish = () => {
        panel.hidden = !open;
        animation = null;
      };
    }
  }

  toggle.addEventListener('click', () => setOpen(!open));
  close.addEventListener('click', () => setOpen(false));
  document.addEventListener('pointerdown', event => {
    if (open && event.target instanceof Node && !panel.contains(event.target) && !toggle.contains(event.target)) setOpen(false);
  });
  panel.addEventListener('keydown', event => {
    if (!(event.target instanceof HTMLButtonElement)) return;
    const group = event.target.closest('.hud-quality-row, .hud-scenes');
    if (!group || !['ArrowLeft', 'ArrowRight'].includes(event.key)) return;
    event.preventDefault();
    const choices = [...group.querySelectorAll('button')];
    const step = event.key === 'ArrowRight' ? 1 : -1;
    const button = choices[(choices.indexOf(event.target) + step + choices.length) % choices.length];
    button.focus();
    button.click();
  });
  panel.addEventListener('focusout', event => {
    if (open && event.relatedTarget instanceof Node && !panel.contains(event.relatedTarget) && !toggle.contains(event.relatedTarget)) setOpen(false);
  });
  return { get open() { return open; }, setOpen };
}
