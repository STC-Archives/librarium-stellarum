"""Deterministic performance & loading benchmark for Stellar Library.

Measures HTTP transfer bytes/compression/caching, API latency, 3D startup time,
WebGL draw calls/triangles/textures, and active 2F gallery frame times.
"""
import io
import json
import os
import socket
import statistics
import subprocess
import sys
import tempfile
import time
import urllib.request
import zipfile
from pathlib import Path
from typing import Any

from playwright.sync_api import ConsoleMessage, Page, sync_playwright

ROOT = Path(__file__).resolve().parents[1]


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
            time.sleep(0.1)
    raise RuntimeError(f'Server did not start at {url}')


def build_epub(idx: int, collection: str) -> bytes:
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
            f'<?xml version="1.0" encoding="utf-8"?>'
            f'<package xmlns="http://www.idpf.org/opf" version="3.0">'
            f'<metadata xmlns:dc="http://purl.org/dc/elements/1.1/">'
            f'<dc:title>星穹观测卷宗 {idx:02d}</dc:title><dc:creator>档案员 {idx % 5 + 1}</dc:creator><dc:language>zh-CN</dc:language>'
            f'</metadata>'
            f'<manifest><item id="ch1" href="ch1.xhtml" media-type="application/xhtml+xml"/>'
            f'<item id="ch2" href="ch2.xhtml" media-type="application/xhtml+xml"/></manifest>'
            f'<spine><itemref idref="ch1"/><itemref idref="ch2"/></spine></package>',
        )
        zf.writestr(
            'OEBPS/ch1.xhtml',
            f'<html><body><h1>第一章 观测纪要 {idx}</h1>'
            f'<p>星光沿着穹顶玻璃弧面缓缓流动，记录第 {idx} 号天体轨道数据与{collection}馆藏摘要。</p>'
            f'</body></html>',
        )
        zf.writestr(
            'OEBPS/ch2.xhtml',
            f'<html><body><h1>第二章 索引补充 {idx}</h1>'
            f'<p>本地全文检索引擎支持中文三字分词与高速定位，编号 {idx}。</p>'
            f'</body></html>',
        )
    return buf.getvalue()


def api_json(base_url: str, path: str, method: str = 'GET', payload: dict[str, Any] | None = None, token: str | None = None) -> dict[str, Any]:
    data = None if payload is None else json.dumps(payload).encode('utf-8')
    headers: dict[str, str] = {}
    if data is not None:
        headers['Content-Type'] = 'application/json'
    if token is not None:
        headers['X-Library-Token'] = token
    req = urllib.request.Request(f'{base_url}{path}', data=data, headers=headers, method=method)
    with urllib.request.urlopen(req, timeout=20) as resp:
        raw = resp.read()
        return json.loads(raw.decode('utf-8')) if raw else {}


def seed_book(base_url: str, token: str, filename: str, raw_bytes: bytes, content_type: str, collection: str) -> dict[str, Any]:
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
        cur = api_json(base_url, f'/api/imports/{job["id"]}')
        if cur['status'] == 'ready':
            return api_json(base_url, f'/api/books/{cur["bookId"]}', 'PATCH', {'published': True, 'collection': collection}, token=token)
        if cur['status'] == 'failed':
            raise RuntimeError(f'Seed failed: {cur.get("error")}')
        time.sleep(0.05)
    raise RuntimeError('Seed timed out')


def measure_http_endpoint(base_url: str, path: str, accept_encoding: str = 'br, gzip') -> dict[str, Any]:
    req = urllib.request.Request(f'{base_url}{path}', headers={'Accept-Encoding': accept_encoding})
    t0 = time.perf_counter()
    with urllib.request.urlopen(req, timeout=15) as resp:
        body = resp.read()
        dt_ms = (time.perf_counter() - t0) * 1000
        return {
            'status': resp.status,
            'bytes': len(body),
            'encoding': resp.headers.get('Content-Encoding', 'identity'),
            'cacheControl': resp.headers.get('Cache-Control', ''),
            'etag': resp.headers.get('ETag', ''),
            'ms': round(dt_ms, 2),
        }


def launch_chromium(playwright: Any):
    args = ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--disable-audio-output']
    try:
        return playwright.chromium.launch(headless=True, args=args)
    except Exception:
        cache_dir = Path.home() / 'Library' / 'Caches' / 'ms-playwright'
        if cache_dir.is_dir():
            for pattern in (
                'chromium_headless_shell-*/chrome-headless-shell-*/chrome-headless-shell',
                'chromium-*/chrome-mac*/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing',
            ):
                matches = sorted(cache_dir.glob(pattern), reverse=True)
                if matches:
                    return playwright.chromium.launch(headless=True, executable_path=str(matches[0]), args=args)
        return playwright.chromium.launch(headless=True, channel='chrome', args=args)


def main() -> None:
    book_count = int(sys.argv[1]) if len(sys.argv) > 1 else 25
    assert (ROOT / 'dist' / 'index.html').is_file(), 'Build dist/ first with npm run build'

    port = free_port()
    base_url = f'http://127.0.0.1:{port}'
    with tempfile.TemporaryDirectory(prefix='stellar-bench-') as tmp_dir:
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
            token = api_json(base_url, '/api/library')['token']

            collections = ['天体物理', '观测日志', '星图典籍', '历史档案']
            sample_pdf = (ROOT / 'public' / 'books' / 'zh-0087_read.pdf').read_bytes()
            pdf_book = seed_book(base_url, token, 'zh-0087_read.pdf', sample_pdf, 'application/pdf', collections[0])
            epub_books = []
            for i in range(1, book_count):
                col = collections[i % len(collections)]
                epub_books.append(seed_book(base_url, token, f'log-{i:02d}.epub', build_epub(i, col), 'application/epub+zip', col))

            # Add a few annotations and reading states so realistic JOINs run
            for idx, b in enumerate(epub_books[:8]):
                api_json(base_url, f'/api/books/{b["id"]}/reading', 'PUT', {'page': 1, 'layout': 'single', 'zoom': 1}, token=token)
                api_json(base_url, f'/api/books/{b["id"]}/annotations', 'POST', {
                    'page': 1,
                    'rects': [{'x': 0, 'y': 0, 'w': 1, 'h': 0.05}],
                    'quote': f'星光沿着穹顶玻璃弧面缓缓流动 {idx}',
                    'note': f'测试批注 {idx}',
                    'color': 'gold',
                }, token=token)

            # 1. HTTP compression & caching check on key assets
            dist_assets = sorted((ROOT / 'dist' / 'assets').glob('*.js'))
            sample_js = f'/assets/{dist_assets[0].name}' if dist_assets else '/'
            http_checks = {
                'index_html': measure_http_endpoint(base_url, '/'),
                'sample_js': measure_http_endpoint(base_url, sample_js),
                'bookshelf_glb': measure_http_endpoint(base_url, '/assets/models/sci-fi-bookshelf.glb'),
                'night_hdr': measure_http_endpoint(base_url, '/assets/env/stellar-night.hdr'),
                'api_books': measure_http_endpoint(base_url, '/api/books?published=true&page=1&pageSize=100'),
                'api_cover': measure_http_endpoint(base_url, pdf_book['coverUrl']),
                'api_epub': measure_http_endpoint(base_url, f'/api/books/{epub_books[0]["id"]}/epub?version={epub_books[0]["versionId"]}'),
            }

            # Check ETag 304 behavior on sample_js
            etag = http_checks['sample_js']['etag']
            status_304 = None
            if etag:
                req304 = urllib.request.Request(f'{base_url}{sample_js}', headers={'If-None-Match': etag, 'Accept-Encoding': 'br, gzip'})
                try:
                    urllib.request.urlopen(req304, timeout=10)
                    status_304 = 200
                except urllib.error.HTTPError as e:
                    status_304 = e.code

            # 2. API Latency (median of 9 runs)
            api_timings: dict[str, dict[str, float]] = {}
            for name, path in [
                ('list_books', '/api/books?published=true&page=1&pageSize=100'),
                ('fts_search', '/api/search?q=%E6%98%9F%E5%85%89'),
                ('annotations', '/api/annotations?q=%E6%98%9F%E5%85%89'),
            ]:
                samples = []
                for _ in range(9):
                    t0 = time.perf_counter()
                    with urllib.request.urlopen(f'{base_url}{path}', timeout=10) as r:
                        r.read()
                    samples.append((time.perf_counter() - t0) * 1000)
                api_timings[name] = {
                    'p50_ms': round(statistics.median(samples), 2),
                    'min_ms': round(min(samples), 2),
                    'max_ms': round(max(samples), 2),
                }

            # 3. Browser 3D Startup, Draw Calls, Wire Transfer & Active Frame Time
            errors: list[str] = []
            with sync_playwright() as p:
                browser = launch_chromium(p)
                cold_times: list[float] = []
                cold_transfer_kb: list[float] = []
                warm_transfer_kb = 0.0
                warm_ready_ms = 0.0
                state_1f: dict[str, Any] = {}
                state_2f: dict[str, Any] = {}
                frame_stats_2f: dict[str, Any] = {}

                for run in range(3):
                    ctx = browser.new_context(viewport={'width': 1366, 'height': 840})
                    page: Page = ctx.new_page()
                    page.on('pageerror', lambda e: errors.append(f'pageerror: {e}'))
                    page.on('console', lambda m: errors.append(f'console.error: {m.text}') if m.type == 'error' else None)

                    t0 = time.perf_counter()
                    page.goto(f'{base_url}/', wait_until='domcontentloaded')
                    page.wait_for_function('window.__sceneReady === true', timeout=60000)
                    cold_times.append(round((time.perf_counter() - t0) * 1000, 1))

                    # Wait for async GLBs + personal books to settle
                    page.wait_for_timeout(1400)
                    transfer = page.evaluate("""() => {
                      const nav = performance.getEntriesByType('navigation')[0];
                      const res = performance.getEntriesByType('resource');
                      const total = (nav ? nav.transferSize : 0) + res.reduce((s, r) => s + (r.transferSize || 0), 0);
                      return { totalKB: Math.round(total / 102.4) / 10, count: res.length };
                    }""")
                    cold_transfer_kb.append(transfer['totalKB'])

                    if run == 2:
                        state_1f = page.evaluate('window.__sanctuary.getState()')
                        # Teleport to 2F gallery facing shelves & measure draw calls + active frame times
                        page.evaluate('window.__sanctuary.teleport(0, 5.4, 8.4, 0, -0.05)')
                        page.wait_for_timeout(300)
                        state_2f = page.evaluate('window.__sanctuary.getState()')

                        # Measure 25 rendered frames while continuously turning camera on 2F
                        frame_stats_2f = page.evaluate("""() => new Promise(resolve => {
                          const dts = [];
                          let last = performance.now();
                          let count = 0;
                          function step(now) {
                            dts.push(now - last);
                            last = now;
                            count++;
                            window.__sanctuary.teleport(0, 5.4, 8.4, count * 0.08, -0.05);
                            if (count < 25) requestAnimationFrame(step);
                            else {
                              const sorted = dts.slice(2).sort((a, b) => a - b);
                              const mid = sorted[Math.floor(sorted.length / 2)];
                              const p95 = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))];
                              resolve({
                                frames: sorted.length,
                                p50_ms: Math.round(mid * 10) / 10,
                                p95_ms: Math.round(p95 * 10) / 10,
                                approx_fps: Math.round(10000 / mid) / 10,
                              });
                            }
                          }
                          requestAnimationFrame(step);
                        })""")

                        # Warm reload in same browser context (tests HTTP cache!)
                        t_warm = time.perf_counter()
                        page.reload(wait_until='domcontentloaded')
                        page.wait_for_function('window.__sceneReady === true', timeout=60000)
                        warm_ready_ms = round((time.perf_counter() - t_warm) * 1000, 1)
                        page.wait_for_timeout(900)
                        warm_transfer_kb = page.evaluate("""() => {
                          const nav = performance.getEntriesByType('navigation')[0];
                          const res = performance.getEntriesByType('resource');
                          const total = (nav ? nav.transferSize : 0) + res.reduce((s, r) => s + (r.transferSize || 0), 0);
                          return Math.round(total / 102.4) / 10;
                        }""")

                    ctx.close()
                browser.close()

            report = {
                'books_seeded': book_count,
                'errors': errors,
                'http_checks': http_checks,
                'etag_304_status': status_304,
                'api_timings': api_timings,
                'cold_ready_ms': {
                    'median': statistics.median(cold_times),
                    'runs': cold_times,
                },
                'cold_transfer_kb': {
                    'median': statistics.median(cold_transfer_kb),
                    'runs': cold_transfer_kb,
                },
                'warm_reload': {
                    'ready_ms': warm_ready_ms,
                    'transfer_kb': warm_transfer_kb,
                },
                'scene_1f': {
                    'draws': state_1f.get('draws'),
                    'triangles': state_1f.get('triangles'),
                    'textures': state_1f.get('textures'),
                    'booksOnShelves': state_1f.get('booksOnShelves'),
                },
                'scene_2f': {
                    'draws': state_2f.get('draws'),
                    'triangles': state_2f.get('triangles'),
                    'textures': state_2f.get('textures'),
                    'frame_stats': frame_stats_2f,
                },
            }
            print(json.dumps(report, indent=2, ensure_ascii=False))
            if errors:
                sys.exit(1)
        finally:
            proc.terminate()
            try:
                proc.wait(timeout=5)
            except subprocess.TimeoutExpired:
                proc.kill()


if __name__ == '__main__':
    main()
