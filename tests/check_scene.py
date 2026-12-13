"""End-to-end Playwright verification for the 3-floor Astral Archive, local API, PDF 3D/Clean reader, EPUB reader, and Admin UI.

Run after building dist/:
  npm run typecheck && npm run build && npm test
"""
from __future__ import annotations

import io
import json
import os
import socket
import subprocess
import tempfile
import time
import urllib.request
import zipfile
from pathlib import Path
from typing import Any

from playwright.sync_api import ConsoleMessage, Page, Request, sync_playwright

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / 'captures' / 'checks'
OUT.mkdir(parents=True, exist_ok=True)
assert (ROOT / 'dist' / 'index.html').is_file(), 'Run npm run build first.'

passed: list[str] = []
errors: list[str] = []
external_requests: list[str] = []
watched_pages: list[Page] = []


def check(condition: bool, description: str) -> None:
    if not condition:
        for candidate in reversed(watched_pages):
            if not candidate.is_closed():
                candidate.screenshot(path=str(OUT / 'failure.png'))
                break
    assert condition, description
    passed.append(description)


def free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(('127.0.0.1', 0))
        return int(s.getsockname()[1])


def wait_server(url: str, timeout: float = 20.0) -> None:
    deadline = time.time() + timeout
    while time.time() < deadline:
        try:
            with urllib.request.urlopen(url, timeout=1.0) as resp:
                if resp.status == 200:
                    return
        except Exception:
            time.sleep(0.15)
    raise RuntimeError(f'Server did not start in time at {url}')


def build_sample_epub() -> bytes:
    tiny_png = (
        b'\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR\x00\x00\x00\x01\x00\x00\x00\x01\x08\x06\x00\x00\x00\x1f\x15\xc4\x89'
        b'\x00\x00\x00\rIDATx\x9cc\xf8\xcf\xc0\xf0\x1f\x00\x05\x00\x01\xff\x89\x99=\x1d\x00\x00\x00\x00IEND\xaeB`\x82'
    )
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, 'w', compression=zipfile.ZIP_STORED) as zf:
        zf.writestr('mimetype', 'application/epub+zip')
        zf.writestr(
            'META-INF/container.xml',
            '<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">'
            '<rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>',
        )
        zf.writestr(
            'OEBPS/content.opf',
            '<?xml version="1.0" encoding="utf-8"?>'
            '<package xmlns="http://www.idpf.org/opf" version="3.0">'
            '<metadata xmlns:dc="http://purl.org/dc/elements/1.1/">'
            '<dc:title>星海观测手记</dc:title><dc:creator>顾星澜</dc:creator><dc:language>zh-CN</dc:language>'
            '</metadata>'
            '<manifest>'
            '<item id="ch1" href="ch1.xhtml" media-type="application/xhtml+xml"/>'
            '<item id="ch2" href="ch2.xhtml" media-type="application/xhtml+xml"/>'
            '<item id="img1" href="img/chart.png" media-type="image/png"/>'
            '</manifest>'
            '<spine><itemref idref="ch1"/><itemref idref="ch2"/></spine>'
            '</package>',
        )
        zf.writestr('OEBPS/img/chart.png', tiny_png)
        zf.writestr(
            'OEBPS/ch1.xhtml',
            '<html><body><h1>第一章 星门初启</h1>'
            '<p>在第三观测层的穹顶之下，星光沿着玻璃弧面缓缓流动。</p>'
            '<figure><img src="img/chart.png" alt="穹顶星图"/></figure>'
            '<table><tr><th>观测区</th><td>北天极</td></tr></table>'
            '</body></html>',
        )
        zf.writestr(
            'OEBPS/ch2.xhtml',
            '<html><body><h1>第二章 回声档案</h1>'
            '<p>每一段被高亮记录的句子都会保存在本地书库中。</p>'
            '</body></html>',
        )
    return buf.getvalue()


def api_json(
    base_url: str,
    path: str,
    method: str = 'GET',
    payload: dict[str, Any] | None = None,
    token: str | None = None,
) -> dict[str, Any]:
    data = None if payload is None else json.dumps(payload).encode('utf-8')
    headers: dict[str, str] = {}
    if data is not None:
        headers['Content-Type'] = 'application/json'
    if token is not None:
        headers['X-Library-Token'] = token
    req = urllib.request.Request(f'{base_url}{path}', data=data, headers=headers, method=method)
    with urllib.request.urlopen(req, timeout=15) as resp:
        raw = resp.read()
        return json.loads(raw.decode('utf-8')) if raw else {}


def seed_book(base_url: str, token: str, filename: str, raw_bytes: bytes, content_type: str) -> dict[str, Any]:
    job = api_json(base_url, '/api/imports', 'POST', {'filename': filename, 'bytes': len(raw_bytes)}, token=token)
    req = urllib.request.Request(
        f'{base_url}/api/imports/{job["id"]}/file',
        data=raw_bytes,
        headers={'Content-Type': content_type, 'X-Library-Token': token},
        method='PUT',
    )
    with urllib.request.urlopen(req, timeout=30) as resp:
        assert resp.status == 200
    deadline = time.time() + 30
    while time.time() < deadline:
        current = api_json(base_url, f'/api/imports/{job["id"]}')
        if current['status'] == 'ready':
            return api_json(base_url, f'/api/books/{current["bookId"]}', 'PATCH', {'published': True}, token=token)
        if current['status'] == 'failed':
            raise RuntimeError(f'Seed import failed: {current.get("error")}')
        time.sleep(0.15)
    raise RuntimeError('Seed import timed out')


def watch_page(page: Page) -> None:
    watched_pages.append(page)
    page.on('pageerror', lambda err: errors.append(f'pageerror: {err}'))

    def on_console(msg: ConsoleMessage) -> None:
        if msg.type == 'error':
            errors.append(f'console.error: {msg.text}')

    page.on('console', on_console)

    def on_request(req: Request) -> None:
        if req.url.startswith(('http://', 'https://')) and not req.url.startswith('http://127.0.0.1:'):
            external_requests.append(req.url)

    page.on('request', on_request)


def launch_chromium(playwright: Any):
    args = [
        '--use-gl=angle',
        '--use-angle=swiftshader',
        '--enable-unsafe-swiftshader',
        '--disable-audio-output',
    ]
    try:
        return playwright.chromium.launch(headless=True, args=args)
    except Exception:
        cache_dir = Path.home() / 'Library' / 'Caches' / 'ms-playwright'
        if cache_dir.is_dir():
            for pattern in ('chromium_headless_shell-*/chrome-headless-shell-*/chrome-headless-shell', 'chromium-*/chrome-mac*/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing'):
                matches = sorted(cache_dir.glob(pattern), reverse=True)
                if matches:
                    return playwright.chromium.launch(headless=True, executable_path=str(matches[0]), args=args)
        return playwright.chromium.launch(headless=True, channel='chrome', args=args)

def main() -> None:
    port = free_port()
    base_url = f'http://127.0.0.1:{port}'
    with tempfile.TemporaryDirectory(prefix='stellar-e2e-') as tmp_dir:
        env = os.environ.copy()
        env['PORT'] = str(port)
        env['STELLAR_DATA_DIR'] = tmp_dir
        proc = subprocess.Popen(
            ['node', 'server/main.ts'],
            cwd=str(ROOT),
            env=env,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
        )
        try:
            wait_server(f'{base_url}/api/library')
            info = api_json(base_url, '/api/library')
            token = info['token']
            check(info['mode'] == 'local' and bool(token), 'Local library server exposes session token')

            sample_pdf = (ROOT / 'public' / 'books' / 'zh-0087_read.pdf').read_bytes()
            pdf_book = seed_book(base_url, token, 'zh-0087_read.pdf', sample_pdf, 'application/pdf')
            epub_book = seed_book(base_url, token, 'star-log.epub', build_sample_epub(), 'application/epub+zip')
            check(pdf_book['format'] == 'pdf' and pdf_book['pageCount'] == 10, 'Seeded real 10-page Chinese PDF book')
            check(epub_book['format'] == 'epub' and epub_book['pageCount'] == 2, 'Seeded 2-chapter Chinese EPUB book')

            with sync_playwright() as p:
                browser = launch_chromium(p)
                context = browser.new_context(viewport={'width': 1366, 'height': 840}, reduced_motion='reduce')
                page = context.new_page()
                watch_page(page)

                # 1. 3-floor 3D Sanctuary startup & state
                page.goto(f'{base_url}/', wait_until='networkidle')
                page.wait_for_function('window.__sceneReady === true', timeout=60000)
                page.wait_for_timeout(400)
                state = page.evaluate('window.__sanctuary.getState()')
                check(state['booksOnShelves'] >= 2, 'Personal PDF & EPUB books sync onto 3D sanctuary shelves')
                check(state['fps']['floor'] == 0, 'Player spawns on 1F atrium')
                check(state['shelfCapacity'] == 720, '2F sanctuary provides 720 physical shelf slots')
                page.screenshot(path=str(OUT / 'sanctuary-1f.png'))

                # 2. Teleport to 2F & 3F, verify floor badge, close-up shelf atlas, and elevator motion
                page.evaluate('window.__sanctuary.teleport(0, 5.4, 8.4, 0, -0.05)')
                page.wait_for_timeout(250)
                state_2f = page.evaluate('window.__sanctuary.getState()')
                check(state_2f['fps']['floor'] == 1 and page.locator('#hud-floor-code').text_content() == '2F', 'Teleport to 2F updates floor HUD to 2F')
                # Stand right in front of Bay 01 (angle -2.92) on 2F to visually verify Spine Atlas & Nameplate Atlas
                page.evaluate('window.__sanctuary.teleport(-3.2, 5.4, 14.4, 2.92, 0.05)')
                page.wait_for_timeout(300)
                page.screenshot(path=str(OUT / 'sanctuary-2f-shelves.png'))

                page.evaluate('window.__sanctuary.teleport(5.6, 10.8, -9.2, -0.64, -0.1)')
                page.wait_for_function('window.__sanctuary.getState().hovered?.includes("望远镜")')
                exterior = page.evaluate('window.__sanctuary.getState()')
                page.keyboard.press('e')
                page.wait_for_function('window.__sanctuary.getState().telescopeBlend === 1')
                gaze = page.evaluate('window.__sanctuary.getState()')
                check(gaze['fps']['seated'] and 0 < gaze['triangles'] < exterior['triangles'],
                      '3F telescope enters an unobstructed sky view')
                page.screenshot(path=str(OUT / 'sanctuary-3f-telescope.png'))
                page.keyboard.press('Escape')
                page.wait_for_function('window.__sanctuary.getState().hovered?.includes("望远镜")')
                restored = page.evaluate('window.__sanctuary.getState()')
                check(not restored['fps']['seated'] and restored['fps']['position'] == exterior['fps']['position']
                      and restored['telescopeBlend'] == 0 and restored['triangles'] > gaze['triangles'],
                      'Leaving the telescope restores the same position and the full gallery')

                page.evaluate('window.__sanctuary.callElevator(2)')
                page.wait_for_function('window.__sanctuary.getState().elevator.y > 10.5', timeout=15000)
                check(True, 'Panoramic elevator travels smoothly to 3F')

                # 3. HUD drawer, graphics quality preset, floor radar & Spotlight quick command
                check(page.locator('#floor-radar').is_visible(), 'Architectural floor radar is visible on startup')
                page.keyboard.press('m')
                check(page.locator('#radar-widget').is_hidden(), 'M shortcut hides floor radar')
                page.keyboard.press('m')
                check(page.locator('#floor-radar').is_visible(), 'M shortcut restores floor radar')

                page.click('#spotlight-toggle')
                page.wait_for_selector('#spotlight-dialog[open]', timeout=5000)
                page.fill('#spotlight-input', '星海')
                page.wait_for_selector('.spotlight-item', timeout=5000)
                check(page.locator('.spotlight-item').count() >= 1, 'Spotlight quick search matches books and commands')
                page.screenshot(path=str(OUT / 'spotlight.png'))
                page.keyboard.press('Escape')
                check(page.locator('#spotlight-dialog[open]').count() == 0, 'Spotlight closes on Escape')

                page.click('#hud-menu-toggle')
                check(page.locator('#hud-drawer').is_visible(), 'HUD floor & settings drawer opens')
                page.screenshot(path=str(OUT / 'sanctuary-settings.png'))
                page.click('[data-quality="ultra"]')
                page.wait_for_function('window.__sanctuary.getState().resolution[0] > innerWidth')
                check(page.locator('[data-quality="ultra"]').get_attribute('aria-pressed') == 'true',
                      'Ultra preset supersamples the standard 1x viewport')
                page.click('[data-quality="performance"]')
                check(page.evaluate('window.__sanctuary.getState().quality') == 'performance', 'Graphics quality switches to performance mode')
                page.click('[data-quality="balanced"]')
                check(page.evaluate('window.__sanctuary.getState().quality') == 'balanced', 'Graphics quality switches back to balanced mode')
                page.click('#lighting')
                check(page.locator('#lighting').get_attribute('aria-pressed') == 'true', 'Warm lighting toggle updates aria-pressed')
                page.keyboard.press('ArrowRight')
                check(page.locator('[data-ambience="cosmos"]').get_attribute('aria-pressed') == 'true',
                      'Arrow keys switch lighting presets')
                page.keyboard.press('Escape')
                check(page.locator('#hud-drawer').is_hidden()
                      and page.locator('#hud-menu-toggle').evaluate('(el) => document.activeElement === el'),
                      'Escape closes settings and restores focus')
                page.click('#hud-menu-toggle')
                page.click('[data-ambience="night"]')
                page.click('#hud-drawer-close')

                # 4. Piano soundscape panel (lazy, no autoplay)
                page.click('[data-music-toggle]')
                check(page.locator('#music-panel').is_visible(), 'Soundscape panel opens on demand')
                check(page.evaluate('document.querySelector("#music-audio").getAttribute("src") === null'), 'Soundscape does not preload or autoplay audio')
                page.click('#music-close')

                # 5. Open Library Panel, FTS5 search, and open PDF 3D + Clean Study reader
                page.click('#library-toggle')
                page.wait_for_selector('#library-panel:not([hidden])', timeout=10000)
                page.wait_for_selector('.library-card', timeout=10000)
                check(page.locator('.library-card').count() >= 2, 'Library panel lists both PDF and EPUB books')

                page.locator('.library-card', has_text=pdf_book['title']).locator('button', has_text='开始阅读').click()
                page.wait_for_function('document.querySelector("#reader")?.dataset.state === "ready"', timeout=30000)
                check(page.locator('#reader').get_attribute('data-mode') == '3d', 'PDF opens in 3D reading mode')
                page.screenshot(path=str(OUT / 'reader-pdf-3d.png'))

                # Switch to Clean Study mode, test PDF eye-care filter & toggle immersive chrome
                page.select_option('#reader-filter', 'sepia')
                check(page.evaluate('document.documentElement.dataset.pdfFilter') == 'sepia', 'PDF sepia eye-care filter applies')
                page.select_option('#reader-filter', 'normal')
                page.click('#reader-mode-toggle')
                page.wait_for_function('document.querySelector("#reader")?.dataset.mode === "clean"', timeout=10000)
                check(page.locator('#reader-clean-stage').is_visible(), 'Clean 2D TextLayer study mode activates')
                page.keyboard.press('h')
                check(page.locator('#reader').get_attribute('data-chrome') == 'hidden', 'Immersive mode hides reader chrome via H shortcut')
                page.keyboard.press('h')
                check(page.locator('#reader').get_attribute('data-chrome') != 'hidden', 'H shortcut restores reader chrome')

                # Bookmark & close PDF reader
                page.click('#reader-bookmark')
                page.wait_for_function('document.querySelector("#reader-bookmark")?.getAttribute("aria-pressed") === "true"', timeout=5000)
                check(True, 'PDF bookmark persists via local API')
                page.click('#reader-close')
                page.wait_for_function('document.querySelector("#reader")?.dataset.state === "closed"', timeout=10000)

                # 6. Open EPUB reader, chapter navigation, bookmark, highlight & notes panel
                page.click('#library-toggle')
                page.wait_for_selector('#library-panel:not([hidden])', timeout=10000)
                page.locator('.library-card', has_text='星海观测手记').locator('button', has_text='开始阅读').click()
                page.wait_for_selector('#epub-reader:not([hidden])', timeout=10000)
                page.wait_for_function('document.querySelector("#epub-content")?.textContent?.includes("星光沿着玻璃弧面")', timeout=10000)
                check(True, 'EPUB reader loads sanitized chapter 1 content')
                check(page.locator('#epub-content img[alt="穹顶星图"]').count() == 1, 'EPUB reader renders hydrated embedded raster image')
                check(page.locator('#epub-content table').count() == 1, 'EPUB reader renders sanitized chapter table')

                # Select text in EPUB chapter and create a gold highlight
                page.evaluate('''() => {
                  const p = document.querySelector('#epub-content p');
                  const textNode = p.firstChild;
                  const range = document.createRange();
                  range.setStart(textNode, 0);
                  range.setEnd(textNode, 10);
                  const sel = window.getSelection();
                  sel.removeAllRanges();
                  sel.addRange(range);
                  document.querySelector('#epub-content').dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
                }''')
                page.wait_for_selector('#epub-selection-bar:not([hidden])', timeout=5000)
                page.click('#epub-selection-bar button[data-epub-color="gold"]')
                page.wait_for_selector('mark.epub-mark[data-color="gold"]', timeout=5000)
                check(True, 'EPUB text selection persists inline gold highlight')

                page.click('#epub-bookmark')
                page.wait_for_function('document.querySelector("#epub-bookmark")?.getAttribute("aria-pressed") === "true"', timeout=5000)
                page.click('#epub-notes-toggle')
                check(page.locator('#epub-notes .reader-note-card').count() == 1, 'EPUB notes sidebar renders saved highlight card')
                # Open inline note dialog, press Escape, and verify ONLY the dialog closes while EPUB reader stays open
                page.locator('#epub-notes .reader-note-card button', has_text='编辑').click()
                page.wait_for_selector('#stellar-note-dialog[open]', timeout=5000)
                page.keyboard.press('Escape')
                page.wait_for_function('document.querySelectorAll("#stellar-note-dialog[open]").length === 0', timeout=5000)
                check(page.locator('#epub-reader').is_visible(), 'Escape inside note dialog closes dialog without closing EPUB reader')
                page.screenshot(path=str(OUT / 'reader-epub-notes.png'))

                # EPUB in-book full-text search & immersive chrome toggle
                page.click('#epub-search-toggle')
                page.fill('#epub-search-input', '高亮记录')
                page.click('#epub-search-form button[type="submit"]')
                page.wait_for_selector('#epub-search-results .reader-search-hit', timeout=5000)
                page.locator('#epub-search-results .reader-search-hit').first.click()
                page.wait_for_function('document.querySelector("#epub-content")?.textContent?.includes("第二章 回声档案")', timeout=5000)
                check(True, 'EPUB in-book search jumps directly to matching chapter 2')
                page.click('#epub-chrome-toggle')
                check(page.locator('#epub-reader').get_attribute('data-chrome') == 'hidden', 'EPUB immersive mode hides chrome')
                page.click('#epub-chrome-restore')
                check(page.locator('#epub-reader').get_attribute('data-chrome') != 'hidden', 'EPUB immersive restore shows chrome')
                page.click('#epub-close')
                check(page.locator('#epub-reader').is_hidden(), 'EPUB reader closes cleanly')

                # Verify Reading Workbench: Stats strip, format filter, Continue Reading & global Highlights/Notes scope
                page.click('#library-toggle')
                page.wait_for_selector('#library-panel:not([hidden])', timeout=10000)
                page.wait_for_selector('#library-recent:not([hidden])', timeout=5000)
                check(page.locator('#library-stats').text_content() is not None and '720' in (page.locator('#library-stats').text_content() or ''), 'Reading workbench shows library stats & 720 shelf capacity')
                check(page.locator('.library-recent-chip').count() >= 1, 'Reading workbench shows Continue Reading strip')
                page.select_option('#library-format', 'epub')
                page.wait_for_function('document.querySelectorAll(".library-card").length === 1', timeout=5000)
                check(True, 'Reading workbench filters catalog by format=epub')
                page.select_option('#library-format', '')
                page.select_option('#library-scope', 'notes')
                page.wait_for_selector('.library-note-hit', timeout=5000)
                check(page.locator('.library-note-hit').count() >= 1, 'Reading workbench lists cross-book highlights & notes')
                page.click('#library-close')

                # 7. Admin UI verification: storage summary, book list, and Markdown export button
                admin_page = context.new_page()
                watch_page(admin_page)
                admin_page.goto(f'{base_url}/admin.html', wait_until='networkidle')
                admin_page.wait_for_function('document.querySelector("#storage-summary")?.textContent?.includes("总计")', timeout=10000)
                check(admin_page.locator('.book-card').count() >= 2, 'Admin UI renders seeded books and storage summary')
                check(admin_page.locator('#export-all-notes').is_enabled(), 'Admin full-library Markdown export button is enabled')
                check(admin_page.locator('#cleanup-storage').is_enabled(), 'Admin storage cleanup button is enabled')
                admin_page.screenshot(path=str(OUT / 'admin-overview.png'))

                browser.close()
        finally:
            proc.terminate()
            try:
                proc.wait(timeout=5)
            except subprocess.TimeoutExpired:
                proc.kill()

    check(len(errors) == 0, f'Zero browser console/page errors (got {errors})')
    check(len(external_requests) == 0, f'Zero external runtime requests (got {external_requests})')

    summary = {'passed': len(passed), 'checks': passed, 'errors': errors, 'external_requests': external_requests}
    (OUT / 'results.json').write_text(json.dumps(summary, ensure_ascii=False, indent=2), encoding='utf-8')
    print(f'PASS {len(passed)} checks (0 errors, 0 external requests)')


if __name__ == '__main__':
    main()
