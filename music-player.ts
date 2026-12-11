import { $ } from './dom';
import { createAmbientMixer, type AmbientTrackId } from './spatial-audio';
const MUSIC_TRACKS = [
  { title: 'Meditation Impromptu 01', file: 'meditation-01.mp3' },
  { title: 'Meditation Impromptu 02', file: 'meditation-02.mp3' },
];

/** One native audio element for the whole session; nothing plays or downloads until the user asks. */
export function installMusicPlayer() {
  const audio = $<HTMLAudioElement>('#music-audio'), panel = $('#music-panel'), play = $<HTMLButtonElement>('#music-play');
  const mute = $<HTMLButtonElement>('#music-mute'), volume = $<HTMLInputElement>('#music-volume'), track = $<HTMLSelectElement>('#music-track');
  const title = $('#music-title'), status = $('#music-status');
  const toggles = [...document.querySelectorAll<HTMLButtonElement>('[data-music-toggle]')];
  let selected = 0, loaded = -1, playRequest = 0, resumeAfterVisibility = false;
  const getPreference = (key: string, fallback: string) => { try { return localStorage.getItem(key) ?? fallback; } catch { return fallback; } };
  const savePreference = (key: string, value: string) => { try { localStorage.setItem(key, value); } catch {} };
  const savedVolume = Number(getPreference('stellar-library:music-volume', '0.35'));
  audio.volume = Number.isFinite(savedVolume) ? Math.min(1, Math.max(0, savedVolume)) : 0.35;
  audio.muted = getPreference('stellar-library:music-muted', 'false') === 'true';
  const ambient = createAmbientMixer();
  ambient.setMuted(audio.muted);
  const ambientInputs: Record<AmbientTrackId, HTMLInputElement | null> = {
    rain: document.querySelector<HTMLInputElement>('#ambient-rain'),
    hearth: document.querySelector<HTMLInputElement>('#ambient-hearth'),
    cosmos: document.querySelector<HTMLInputElement>('#ambient-cosmos'),
  };
  const AMBIENT_PRESETS: Record<'night' | 'hearth' | 'cosmos' | 'off', Record<AmbientTrackId, number>> = {
    night: { rain: 0.45, hearth: 0, cosmos: 0.2 },
    hearth: { rain: 0.15, hearth: 0.55, cosmos: 0 },
    cosmos: { rain: 0, hearth: 0, cosmos: 0.5 },
    off: { rain: 0, hearth: 0, cosmos: 0 },
  };
  function applyAmbient(levels: Record<AmbientTrackId, number>) {
    for (const id of ['rain', 'hearth', 'cosmos'] as const) {
      const input = ambientInputs[id];
      if (input) input.value = String(levels[id]);
      ambient.setTrack(id, levels[id]);
    }
  }
  volume.value = String(audio.volume);

  function setStatus(state: string, message: string) {
    panel.dataset.state = state; status.textContent = message;
  }
  function syncButtons() {
    const playing = !audio.paused && !audio.ended;
    play.textContent = playing ? '暂停' : '播放';
    play.setAttribute('aria-pressed', String(playing));
    mute.textContent = audio.muted ? '取消静音' : '静音';
    mute.setAttribute('aria-pressed', String(audio.muted));
  }
  function setPanel(open: boolean) {
    panel.hidden = !open;
    for (const button of toggles) {
      button.setAttribute('aria-expanded', String(open));
      button.setAttribute('aria-label', open ? '关闭背景音乐' : '打开背景音乐');
    }
  }
  function prepare() {
    if (loaded === selected) return;
    audio.src = `${import.meta.env.BASE_URL}music/${MUSIC_TRACKS[selected].file}`;
    audio.load(); loaded = selected;
  }
  async function startPlayback() {
    const request = ++playRequest;
    prepare(); setStatus('loading', `正在载入 ${MUSIC_TRACKS[selected].title}…`);
    try { await audio.play(); }
    catch {
      if (request !== playRequest) return;
      if (panel.dataset.state !== 'error') setStatus('blocked', '播放未开始。请再次点按播放；阅读功能不受影响。');
      syncButtons();
    }
  }
  function chooseTrack(index: number, keepPlaying = false) {
    ++playRequest; resumeAfterVisibility = false; loaded = -1; audio.pause();
    audio.removeAttribute('src'); audio.load();
    selected = index; track.value = String(index); title.textContent = MUSIC_TRACKS[index].title;
    panel.dataset.track = String(index);
    setStatus('idle', `已选择 ${MUSIC_TRACKS[index].title}。`); syncButtons();
    if (keepPlaying) startPlayback();
  }

  for (const button of toggles) button.addEventListener('click', () => setPanel(!!panel.hidden));
  $('#music-close').addEventListener('click', () => {
    setPanel(false);
    (toggles.find(button => button.offsetParent !== null) ?? toggles[0]).focus();
  });
  play.addEventListener('click', () => {
    if (audio.paused) startPlayback();
    else { ++playRequest; resumeAfterVisibility = false; audio.pause(); setStatus('paused', `已暂停 ${MUSIC_TRACKS[selected].title}。`); }
  });
  mute.addEventListener('click', () => {
    audio.muted = !audio.muted;
    ambient.setMuted(audio.muted);
    savePreference('stellar-library:music-muted', String(audio.muted));
    syncButtons();
  });
  volume.addEventListener('input', () => {
    audio.volume = Number(volume.value); savePreference('stellar-library:music-volume', volume.value);
  });
  track.addEventListener('change', () => chooseTrack(Number(track.value), !audio.paused && loaded >= 0));
  for (const id of ['rain', 'hearth', 'cosmos'] as const) {
    const input = ambientInputs[id];
    input?.addEventListener('input', () => {
      ambient.setTrack(id, Number(input.value));
    });
  }
  for (const btn of panel.querySelectorAll<HTMLButtonElement>('[data-ambient-preset]')) {
    btn.addEventListener('click', () => {
      const key = btn.dataset.ambientPreset as 'night' | 'hearth' | 'cosmos' | 'off';
      if (key in AMBIENT_PRESETS) {
        applyAmbient(AMBIENT_PRESETS[key]);
        setStatus(key === 'off' ? 'idle' : 'playing', key === 'off' ? '已关闭环境白噪。' : `已启用环境声景预设（${btn.textContent}）。`);
      }
    });
  }
  audio.addEventListener('play', () => {
    setStatus('playing', `正在播放 ${MUSIC_TRACKS[selected].title}；曲库将顺序循环。`); syncButtons();
  });
  audio.addEventListener('pause', () => {
    syncButtons();
    if (loaded < 0 || ['blocked', 'error'].includes(panel.dataset.state ?? '')) return;
    setStatus(resumeAfterVisibility ? 'background' : 'paused', resumeAfterVisibility ? '页面在后台，音乐已暂停；返回后继续。' : `已暂停 ${MUSIC_TRACKS[selected].title}。`);
  });
  audio.addEventListener('ended', () => chooseTrack((selected + 1) % MUSIC_TRACKS.length, true));
  audio.addEventListener('error', () => {
    const failedTitle = MUSIC_TRACKS[selected].title;
    ++playRequest; resumeAfterVisibility = false; loaded = -1; audio.removeAttribute('src');
    setStatus('error', `${failedTitle} 加载失败。可重试或切换曲目；阅读功能不受影响。`); syncButtons();
  });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      if (!audio.paused) { ++playRequest; resumeAfterVisibility = true; audio.pause(); setStatus('background', '页面在后台，音乐已暂停；返回后继续。'); }
    } else if (resumeAfterVisibility) { resumeAfterVisibility = false; startPlayback(); }
  });
  document.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || panel.hidden) return;
    event.preventDefault(); event.stopImmediatePropagation(); setPanel(false);
  }, { capture: true });
  syncButtons(); setPanel(false);
}
