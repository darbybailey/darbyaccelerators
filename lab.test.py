"""Local Chromium exercises for the optional workbench. Requires Python Playwright."""
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Thread
import json
import os

from playwright.sync_api import sync_playwright, expect

ROOT = Path(__file__).resolve().parent
TYPES = {'/': 'text/html', '/lab.css': 'text/css', '/lab.mjs': 'text/javascript',
         '/prompt.mjs': 'text/javascript', '/pack.mjs': 'text/javascript',
         '/lanes.mjs': 'text/javascript', '/packing-proof.mjs': 'text/javascript', '/packing-sample.mjs': 'text/javascript'}


class Static(BaseHTTPRequestHandler):
    def do_GET(self):
        if self.path not in TYPES:
            return self.send_error(404)
        body = (ROOT / (self.path[1:] or 'index.html')).read_bytes()
        self.send_response(200)
        self.send_header('Content-Type', TYPES[self.path] + '; charset=utf-8')
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *_):
        pass


with ThreadingHTTPServer(('127.0.0.1', 0), Static) as server, sync_playwright() as pw:
    Thread(target=server.serve_forever, daemon=True).start()
    origin = 'http://127.0.0.1:' + str(server.server_port)
    problems = []
    browser = pw.chromium.launch(executable_path=os.getenv('CHROMIUM') or None)
    p = browser.new_page(viewport={'width': 1280, 'height': 930})
    p.set_default_timeout(8000)

    def local(route):
        req = route.request
        if req.method == 'GET' and req.url in {origin + path for path in TYPES}:
            return route.continue_()
        problems.append(req.url)
        route.abort()

    p.route('**/*', local)
    p.on('pageerror', lambda error: problems.append(str(error)))
    p.on('console', lambda msg: problems.append(msg.text) if msg.type == 'error' else None)
    p.goto(origin + '/')
    expect(p.locator('#lab')).to_be_visible()

    def layout(method):
        for width in [320, 390, 730, 768, 1040, 1280]:
            p.set_viewport_size({'width': width, 'height': 930})
            assert p.evaluate('document.documentElement.scrollWidth') <= width, (method, width)
            assert p.locator('#bars svg').count() > 0
            if os.getenv('LAB_SHOTS') and width in (320, 390, 1280):
                p.screenshot(path=str(Path(os.environ['LAB_SHOTS']) / f'{method}-{width}.png'),
                             full_page=True)

    def export(method):
        with p.expect_download() as event:
            p.click('#save')
        file = event.value
        assert file.suggested_filename == 'darby-' + method + '-plan.json'
        report = json.loads(Path(file.path()).read_text())
        assert report == json.loads(p.text_content('#json'))
        assert report['format'] == 'darby-plan/1' and report['modeled']
        assert report['method'] == method and report['rowBase'] == 0
        return report['plan']

    def rejected():
        assert p.is_disabled('#save') and p.inner_text('#error')
        assert not p.locator('#bars li').count() and not p.text_content('#json')

    layout('prefix')
    plan = export('prefix')
    assert plan['fewerPrefillTokens'] == 16
    assert plan['planned']['prefillTokens'] == 18
    assert p.locator('#bars li').first.inner_text().startswith('P6')
    p.select_option('#workers', '2')
    assert p.is_visible('#parallel')
    parallel = export('prefix')['pool']
    assert len(parallel['lanes']) == 2 and parallel['peak']['prefillTokens'] < 18
    assert 'Busiest worker' in p.inner_text('#worker-detail')
    layout('parallel')
    p.click('#reset')
    assert p.is_hidden('#parallel') and p.input_value('#workers') == '1'
    p.click('#baseline')
    assert p.locator('#bars li').first.inner_text().startswith('P1')
    p.click('#less')
    assert p.input_value('#limit') == '1' and p.is_disabled('#less')
    p.click('#more')
    p.click('#more')
    assert p.input_value('#limit') == '3'
    assert export('prefix')['fewerPrefillTokens'] == 12
    p.fill('#rows', '[[123456, 12], [3, 1], [123456, 12]]')
    p.fill('#limit', '2')
    result = export('prefix')
    assert result['fewerPrefillTokens'] == 2 and '123456' not in p.text_content('#json')
    p.fill('#rows', '<i>invalid</i>')
    rejected()
    assert p.locator('#error i').count() == 0
    p.fill('#rows', '[[1.7]]')
    rejected()
    p.fill('#rows', '1 2\n1 2')
    p.fill('#limit', '0')
    rejected()
    p.fill('#limit', '1')
    p.press('#prefix', 'ArrowRight')
    expect(p.locator('#pack')).to_be_focused()
    layout('pack')
    p.click('#sample')
    layout('certificate')
    result = export('pack')
    assert result['bounds']['optimal'] and result['bounds']['lowerBound'] == 2046
    assert result['bounds']['weight']['total'] == 53174
    assert result['nextFit'] == {'binCount':2735, 'paddingTokens':1425199}
    assert p.inner_text('#headline') == '689'
    assert 'Minimum proven at 2,046 windows' in p.inner_text('#note')
    p.click('#more')
    rejected()
    assert p.get_attribute('#proof', 'aria-invalid') == 'true'
    p.click('#less')
    p.click('#clear')
    result = export('pack')
    assert not result['bounds']['optimal'] and result['bounds']['lowerBound'] == 2042
    assert 'Optimality remains open' in p.inner_text('#note')
    p.fill('#proof', '{"capacity":2048,"steps":[[0,0],[1,26]]}')
    rejected()
    p.fill('#proof', 'bad')
    rejected()
    p.click('#reset')
    assert p.input_value('#proof') == ''
    p.fill('#rows', '[6,4,5,5]')
    p.fill('#limit', '10')
    result = export('pack')
    assert result['bins'] == [[0,1],[2,3]] and result['paddingTokens'] == 0
    p.locator('#weights summary').click()
    p.fill('#proof', '{"capacity":10,"steps":[[0,0],[6,1]],"extra":"private phrase"}')
    assert export('pack')['bounds']['optimal'] and 'private phrase' not in p.text_content('#json')
    p.click('#clear')
    p.click('#baseline')
    assert p.locator('#bars li').count() == 2
    p.fill('#rows', '6 5 4 5')
    assert p.locator('#bars li').count() == 3
    p.click('#planned')
    assert p.locator('#bars li').count() == 2
    p.fill('#rows', '11,1')
    rejected()
    p.fill('#rows', '1, 3, 4')
    assert export('pack')['used'] == [8]
    p.fill('#rows', '1 '*4097)
    rejected()
    p.click('#reset')
    assert p.input_value('#limit') == '16'
    p.press('#pack', 'End')
    layout('context')
    result = export('context')
    assert result['selected'] == [0,2,3] and result['utility'] == 14
    p.fill("#limit", "3")
    rejected()
    p.fill('#limit', '6')
    p.fill('#rows', '[[4,0,1],[2,9,0],[1,8,0]]')
    result = export('context')
    assert result['selected'] == [0,1] and result['omitted'] == [2]
    p.click('#baseline')
    assert p.locator('#bars li').nth(1).inner_text().find('9') >= 0
    p.fill('#rows', '1 2 2')
    rejected()
    p.fill('#rows', '1 2 0')
    p.fill('#limit', '0')
    assert export('context')['used'] == 0
    p.press('#context', 'Home')
    assert p.input_value('#limit') == '1'
    assert p.input_value('#rows') == '1 2\n1 2'
    p.reload()
    assert p.input_value('#limit') == '2'
    assert p.evaluate('localStorage.length + sessionStorage.length') == 0
    browser.close()
    server.shutdown()
    assert not problems, problems
    print('Passed all three planning views, keyboard, six widths, validation, local exports and network checks.')
