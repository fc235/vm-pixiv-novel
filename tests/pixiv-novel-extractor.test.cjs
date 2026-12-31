const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const core = require('../pixiv-novel-extractor.user.js');

test('GitHub updates preserve the installed script identity and use the public script URL', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'pixiv-novel-extractor.user.js'), 'utf8');
  const header = source.split('// ==/UserScript==')[0];
  const meta = Object.fromEntries(
    Array.from(header.matchAll(/^\/\/ @(\w+)[ \t]+(.+)$/gm), ([, key, value]) => [key, value])
  );
  const scriptUrl = 'https://raw.githubusercontent.com/fc235/vm-pixiv-novel/master/pixiv-novel-extractor.user.js';
  assert.equal(meta.name, 'Pixiv 小说与作品下载器');
  assert.equal(meta.namespace, 'https://github.com/local/pixiv-novel-extractor');
  assert.equal(meta.updateURL, scriptUrl);
  assert.equal(meta.downloadURL, scriptUrl);
  assert.equal(meta.version, '0.3.3');
});

test('metadata declares artwork release dependencies', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'pixiv-novel-extractor.user.js'), 'utf8');
  assert.match(source, /\/\/ @match\s+https:\/\/www\.pixiv\.net\/artworks\/\*/);
  assert.match(source, /fflate@0\.8\.4\/umd\/index\.js/);
  assert.match(source, /\/\/ @grant\s+GM_xmlhttpRequest/);
  assert.match(source, /\/\/ @connect\s+i\.pximg\.net/);
  assert.doesNotMatch(source, /jszip@|fflate@(?:latest|\*)/i);
});

test('parses only Pixiv novel detail IDs', () => {
  assert.equal(core.parseNovelId('https://www.pixiv.net/novel/show.php?id=12345'), '12345');
  assert.equal(core.parseNovelId('https://www.pixiv.net/artworks/12345'), null);
});

test('parses only Pixiv artwork IDs', () => {
  assert.equal(core.parseArtworkId('https://www.pixiv.net/artworks/12345'), '12345');
  assert.equal(core.parseArtworkId('https://www.pixiv.net/artworks/nope'), null);
  assert.equal(core.parseArtworkId('https://www.pixiv.net/novel/show.php?id=12345'), null);
});

test('formats original image page names', () => {
  assert.equal(core.imageExtension('https://i.pximg.net/42_p0.PNG?x=1'), 'png');
  assert.equal(core.imageExtension('https://example.test/file.svg'), 'jpg');
  assert.equal(core.formatPageFilename(0, 12, 'https://i.pximg.net/42_p0.jpg'), '001.jpg');
  assert.equal(core.formatPageFilename(11, 12, 'https://i.pximg.net/42_p11.webp'), '012.webp');
});

test('maps artwork originals in Pixiv order', async () => {
  const calls = [];
  const client = core.createArtworkClient(async (url) => {
    calls.push(url);
    return url.includes('/pages')
      ? { error: false, body: [
          { urls: { original: 'https://i.pximg.net/10_p0.jpg' } },
          { urls: { original: 'https://i.pximg.net/10_p1.png' } }
        ] }
      : { error: false, body: { id: '10', title: '作品名', illustType: 0 } };
  });
  assert.deepEqual(await client.getArtwork('10'), {
    id: '10', title: '作品名', pages: [
      { index: 0, url: 'https://i.pximg.net/10_p0.jpg' },
      { index: 1, url: 'https://i.pximg.net/10_p1.png' }
    ]
  });
  assert.deepEqual(calls, ['/ajax/illust/10?lang=zh', '/ajax/illust/10/pages?lang=zh']);
});

test('rejects missing originals and ugoira', async () => {
  const missing = core.createArtworkClient(async (url) => url.includes('/pages')
    ? { error: false, body: [{ urls: {} }] }
    : { error: false, body: { title: '作品', illustType: 0 } });
  const ugoira = core.createArtworkClient(async () => ({
    error: false, body: { title: '动图', illustType: 2 }
  }));
  await assert.rejects(missing.getArtwork('10'), /原图地址/);
  await assert.rejects(ugoira.getArtwork('10'), /动图作品暂不支持/);
});

test('converts Pixiv markers to readable text', () => {
  const raw = '[chapter:序章]\n[[rb:漢字 > かんじ]][newpage][jump:3][pixivimage:42]';
  assert.equal(
    core.convertPixivText(raw),
    '序章\n\n漢字（かんじ）\n\n[跳转至第 3 页]\n[插图：Pixiv 作品 42]'
  );
});

test('preserves paragraphs while normalizing line endings and excess blanks', () => {
  assert.equal(core.convertPixivText('甲\r\n\r\n\r\n乙  \r\n'), '甲\n\n乙');
});

test('sanitizes Windows filenames', () => {
  assert.equal(core.sanitizeFilename('A/B:*?"<>|. '), 'A_B________');
  assert.equal(core.sanitizeFilename('   '), 'pixiv-novel');
  assert.ok(core.sanitizeFilename('文'.repeat(200)).length <= 120);
  assert.equal(core.sanitizeFilename('CON'), '_CON');
  assert.equal(core.sanitizeFilename(`${'a'.repeat(119)}.tail`).at(-1), '_');
});

test('formats a single novel and a partly failed series', () => {
  assert.equal(core.formatNovel({ title: '标题', text: '正文' }), '标题\n\n正文');
  assert.equal(
    core.formatSeries('系列', [
      { ok: true, novel: { title: '第一章', text: '甲' } },
      { ok: false, id: '2', error: '无权访问' }
    ]),
    '系列\n\n===== 第 1 篇：第一章 =====\n\n甲\n\n===== 第 2 篇：作品 2 =====\n\n[提取失败：无权访问]'
  );
});

test('maps a Pixiv novel response', async () => {
  const client = core.createPixivClient(async () => ({
    error: false,
    body: {
      id: '10',
      title: '原题',
      content: '[[rb:字 > じ]]',
      seriesNavData: { seriesId: '7', title: '系列名' }
    }
  }), async () => {});

  assert.deepEqual(await client.getNovel('10'), {
    id: '10',
    title: '原题',
    text: '字（じ）',
    series: { id: '7', title: '系列名' }
  });
});

test('resolves Pixiv novel inline images into downloadable image metadata', async () => {
  const calls = [];
  const client = core.createPixivClient(async (url) => {
    calls.push(url);
    if (url.includes('/insert_illusts')) {
      return {
        error: false,
        body: {
          '42-1': { illust: { images: { urls: { original: 'https://i.pximg.net/42_p0.png' } } } }
        }
      };
    }
    return {
      error: false,
      body: {
        id: '10',
        title: '带图小说',
        content: '开头\n[pixivimage:42]\n结尾\n[uploadedimage:7]',
        textEmbeddedImages: {
          7: { urls: { original: 'https://i.pximg.net/uploaded.jpg' } }
        }
      }
    };
  }, async () => {});

  const novel = await client.getNovel('10');

  assert.match(calls[1], /\/ajax\/novel\/10\/insert_illusts\?id\[\]=42-1/);
  assert.match(novel.text, /\[插图文件：images\/10-001\.png\]/);
  assert.match(novel.text, /\[插图文件：images\/10-002\.jpg\]/);
  assert.deepEqual(novel.images.map(({ name, url }) => [name, url]), [
    ['images/10-001.png', 'https://i.pximg.net/42_p0.png'],
    ['images/10-002.jpg', 'https://i.pximg.net/uploaded.jpg']
  ]);
});

test('paginates series content by last order without duplicates', async () => {
  const urls = [];
  const client = core.createPixivClient(async (url) => {
    urls.push(url);
    return urls.length === 1
      ? {
          error: false,
          body: {
            seriesContents: [
              { id: '10', series: { order: 1 } },
              { id: '11', series: { order: 2 } }
            ],
            total: 3
          }
        }
      : {
          error: false,
          body: {
            seriesContents: [{ id: '12', series: { order: 3 } }],
            total: 3
          }
        };
  }, async () => {});

  assert.deepEqual((await client.getSeriesEntries('7')).map((entry) => entry.id), [
    '10',
    '11',
    '12'
  ]);
  assert.match(urls[1], /last_order=2/);
});

test('supports the current Pixiv page.seriesContents response shape', async () => {
  const client = core.createPixivClient(async () => ({
    error: false,
    body: {
      page: {
        seriesContents: [
          { id: '10', series: { contentOrder: 1 } },
          { id: '11', series: { contentOrder: 2 } }
        ]
      }
    }
  }), async () => {});

  assert.deepEqual((await client.getSeriesEntries('7')).map((entry) => entry.id), ['10', '11']);
});

test('rejects an unrecognized or empty series response', async () => {
  const malformed = core.createPixivClient(async () => ({
    error: false,
    body: { changedSchema: [] }
  }), async () => {});
  const empty = core.createPixivClient(async () => ({
    error: false,
    body: { page: { seriesContents: [] } }
  }), async () => {});

  await assert.rejects(malformed.getSeriesEntries('7'), /系列章节/);
  await assert.rejects(empty.getSeriesEntries('7'), /系列没有可提取的章节/);
});

test('continues a series after one novel fails and reports progress', async () => {
  const progress = [];
  const client = core.createPixivClient(async (url) => {
    if (url.includes('series_content')) {
      return {
        error: false,
        body: {
          seriesContents: [
            { id: '1', series: { order: 1 } },
            { id: '2', series: { order: 2 } }
          ],
          total: 2
        }
      };
    }
    if (url.includes('/2?')) return { error: true, message: '无权访问' };
    return {
      error: false,
      body: {
        id: '1',
        title: '一',
        content: '正文',
        seriesNavData: { seriesId: '7', title: '系列' }
      }
    };
  }, async () => {});

  const result = await client.getWholeSeries(
    { series: { id: '7', title: '系列' } },
    (done, total) => progress.push([done, total])
  );

  assert.equal(result.successCount, 1);
  assert.equal(result.failureCount, 1);
  assert.deepEqual(progress, [[1, 2], [2, 2]]);
});

test('extracts title and rendered paragraphs from DOM fallback', () => {
  const nodes = {
    'main h1': { textContent: '标题' },
    '[data-testid="novel-text"]': { innerText: '第一段\n\n第二段' }
  };
  const doc = { querySelector: (selector) => nodes[selector] ?? null };

  assert.deepEqual(core.extractNovelFromDocument(doc, '9'), {
    id: '9',
    title: '标题',
    text: '第一段\n\n第二段',
    series: null
  });
});

test('extracts the current Pixiv nested-main body layout', () => {
  const nodes = {
    'main h1': { textContent: '当前标题' },
    'main > main': { innerText: '当前正文' }
  };
  const doc = { querySelector: (selector) => nodes[selector] ?? null };

  assert.equal(core.extractNovelFromDocument(doc, '9').text, '当前正文');
});

test('rejects an incomplete DOM fallback', () => {
  assert.throws(
    () => core.extractNovelFromDocument({ querySelector: () => null }, '9'),
    /页面正文/
  );
});

test('copyText completes when the clipboard API does not invoke a callback', async () => {
  const calls = [];
  const copying = core.copyText('内容', (text, info) => {
    calls.push([text, info]);
  });
  const outcome = await Promise.race([
    copying.then(() => 'resolved'),
    new Promise((resolve) => setTimeout(() => resolve('timed-out'), 20))
  ]);

  assert.equal(outcome, 'resolved');
  assert.deepEqual(calls, [['内容', 'text']]);
});

test('requests image binary with Pixiv referer', async () => {
  let sent;
  const data = new ArrayBuffer(2);
  const result = await core.requestBinary('https://i.pximg.net/a.jpg', (options) => {
    sent = options;
    options.onload({ status: 200, response: data });
  });
  assert.equal(result, data);
  assert.equal(sent.method, 'GET');
  assert.equal(sent.responseType, 'arraybuffer');
  assert.equal(sent.headers.Referer, 'https://www.pixiv.net/');
});

test('rejects failed image responses', async () => {
  await assert.rejects(core.requestBinary('https://i.pximg.net/a.jpg', (options) => {
    options.onload({ status: 403, response: null });
  }), /HTTP 403/);
});

test('interrupted image requests release their slot for the existing retry', async () => {
  const attempts = [];
  const downloader = core.createArtworkDownloader({
    requestBinary: (url) => core.requestBinary(url, (options) => {
      attempts.push(options);
      if (attempts.length === 1) options.onabort?.();
      else options.onload({ status: 200, response: new ArrayBuffer(1) });
    }),
    makeBlob: () => ({}),
    downloadFile: async () => {}
  });
  const finished = downloader.download({ id: '10', title: '单图', pages: artworkPages(1) });
  await new Promise(setImmediate);
  assert.equal(attempts.length, 2);
  assert.equal((await finished).successCount, 1);
});

test('downloads a UTF-8 text blob and revokes its URL', async () => {
  const calls = { blobs: [], downloads: [], revoked: [] };
  class FakeBlob {
    constructor(parts, options) {
      this.parts = parts;
      this.type = options.type;
      calls.blobs.push(this);
    }
  }
  const environment = {
    Blob: FakeBlob,
    createObjectURL: () => 'blob:test',
    revokeObjectURL: (url) => calls.revoked.push(url),
    download: (options) => {
      calls.downloads.push(options);
      options.onload();
    }
  };

  await core.downloadText('A/B', '正文', environment);

  assert.equal(calls.blobs[0].type, 'text/plain;charset=utf-8');
  assert.equal(calls.downloads[0].url, 'blob:test');
  assert.equal(calls.downloads[0].name, 'A_B.txt');
  assert.equal(calls.downloads[0].saveAs, true);
  assert.deepEqual(calls.revoked, ['blob:test']);
});

test('a save timeout releases the Blob URL and rejects the download', async () => {
  const revoked = [];
  await assert.rejects(core.downloadBlob('作品.zip', {}, {
    createObjectURL: () => 'blob:zip',
    revokeObjectURL: (url) => revoked.push(url),
    download(options) {
      options.ontimeout?.();
      options.onload();
    }
  }), /下载超时/);
  assert.deepEqual(revoked, ['blob:zip']);
});

test('downloads a novel with inline images as one self-contained HTML document', async () => {
  const files = [];
  const downloader = core.createNovelDownloader({
    requestBinary: async () => new Uint8Array([72, 105]),
    makeBlob: (parts, options) => ({ parts, type: options.type }),
    encodeBase64: (value) => Buffer.from(value, 'binary').toString('base64'),
    downloadFile: async (name, blob) => files.push([name, blob])
  });

  const result = await downloader.download({
    title: '带图/小说',
    text: '正文\n[插图文件：images/10-001.jpg]',
    images: [{ name: 'images/10-001.jpg', url: 'https://i.pximg.net/10.jpg' }]
  });

  assert.deepEqual(result, { kind: 'html', imageCount: 1 });
  assert.equal(files[0][0], '带图_小说.html');
  assert.equal(files[0][1].type, 'text/html;charset=utf-8');
  assert.match(files[0][1].parts[0], /data:image\/jpeg;base64,SGk=/);
  assert.doesNotMatch(files[0][1].parts[0], /src="images\/10-001\.jpg"/);
});

test('series HTML includes a linked table of contents', () => {
  const html = core.formatNovelHtml({
    title: '系列',
    text: '不使用系列正文',
    chapters: [
      { title: '第一章', text: '甲' },
      { title: '第二章', text: '乙' }
    ]
  });

  assert.match(html, /<nav aria-label="目录">/);
  assert.match(html, /href="#chapter-1">第 1 篇：第一章/);
  assert.match(html, /id="chapter-2"><h2>第 2 篇：第二章/);
  assert.doesNotMatch(html, /不使用系列正文/);
});

class FakeZip {
  constructor() {
    this.files = [];
    this.finished = false;
  }

  file(name, data) {
    this.files.push([name, data]);
    return this;
  }

  finish() {
    this.finished = true;
    return { zip: true };
  }
}

const artworkPages = (count) => Array.from({ length: count }, (_, index) => ({
  index,
  url: `https://i.pximg.net/10_p${index}.jpg`
}));

test('single artwork retries once and downloads without ZIP', async () => {
  let attempts = 0;
  let zipCalls = 0;
  const files = [];
  const events = [];
  const downloader = core.createArtworkDownloader({
    requestBinary: async () => {
      events.push('request');
      attempts += 1;
      if (attempts === 1) throw new Error('temporary');
      return new ArrayBuffer(1);
    },
    createZip: () => { zipCalls += 1; return new FakeZip(); },
    makeBlob: (parts, options) => ({ parts, type: options.type }),
    downloadFile: async (name, blob) => files.push([name, blob])
  });
  const result = await downloader.download({
    id: '10', title: 'A/B', pages: [{ index: 0, url: 'https://i.pximg.net/10_p0.png' }]
  }, (progress) => events.push(progress));
  assert.equal(attempts, 2);
  assert.equal(zipCalls, 0);
  assert.equal(files[0][0], '[pixiv_10] A_B.png');
  assert.deepEqual(events, [
    { phase: 'download', done: 0, total: 1 },
    'request',
    'request'
  ]);
  assert.deepEqual(result, { kind: 'single', successCount: 1, failureCount: 0 });
});

test('exactly 20% failures creates a partial ZIP and failure list', async () => {
  const attempts = new Map();
  const zip = new FakeZip();
  const downloads = [];
  const downloader = core.createArtworkDownloader({
    requestBinary: async (url) => {
      attempts.set(url, (attempts.get(url) ?? 0) + 1);
      if (url.includes('_p2.')) throw new Error('forbidden');
      return new ArrayBuffer(1);
    },
    createZip: () => zip,
    makeBlob: () => { throw new Error('single Blob path must not run'); },
    downloadFile: async (name, blob) => downloads.push([name, blob])
  });
  const result = await downloader.download({ id: '10', title: '漫画', pages: artworkPages(5) });
  assert.deepEqual(zip.files.map(([name]) => name), [
    '001.jpg', '002.jpg', '004.jpg', '005.jpg', '下载失败.txt'
  ]);
  assert.match(zip.files.at(-1)[1], /第 3 页.*forbidden/);
  assert.equal(zip.finished, true);
  assert.equal(downloads[0][0], '[pixiv_10] 漫画.zip');
  assert.deepEqual(result, { kind: 'zip', successCount: 4, failureCount: 1 });
});

test('multi-page artwork uses bounded concurrency and preserves ZIP order', async () => {
  const zip = new FakeZip();
  const percentages = [];
  let active = 0;
  let maxActive = 0;
  const downloader = core.createArtworkDownloader({
    concurrency: 2,
    requestBinary: async (url) => {
      const index = Number(url.match(/_p(\d+)\./)[1]);
      active += 1;
      maxActive = Math.max(maxActive, active);
      await new Promise((resolve) => setTimeout(resolve, 5));
      active -= 1;
      return new Uint8Array([index]);
    },
    createZip: () => zip,
    makeBlob: () => { throw new Error('multi-page path must not create a single Blob'); },
    downloadFile: async () => {}
  });

  const result = await downloader.download({ id: '10', title: '漫画', pages: artworkPages(4) },
    (progress) => {
      if (progress.phase === 'zip') percentages.push(progress.percent);
    });

  assert.equal(maxActive, 2);
  assert.deepEqual(percentages, [0, 25, 50, 75, 100]);
  assert.deepEqual(zip.files.map(([name]) => name), [
    '001.jpg', '002.jpg', '003.jpg', '004.jpg'
  ]);
  assert.deepEqual(result, { kind: 'zip', successCount: 4, failureCount: 0 });
});

test('exceeds 20% failures stops and creates no ZIP download', async () => {
  let attempts = 0;
  const zip = new FakeZip();
  const downloads = [];
  const downloader = core.createArtworkDownloader({
    requestBinary: async () => { attempts += 1; throw new Error('blocked'); },
    createZip: () => zip,
    makeBlob: () => ({}),
    downloadFile: async (...args) => downloads.push(args),
    concurrency: 1
  });
  await assert.rejects(
    downloader.download({ id: '10', title: '漫画', pages: artworkPages(5) }),
    /失败图片超过 20%/
  );
  assert.equal(attempts, 4);
  assert.equal(zip.finished, false);
  assert.deepEqual(zip.files, []);
  assert.equal(downloads.length, 0);
});

test('single image failure retries once and creates no file', async () => {
  let attempts = 0;
  let zipCalls = 0;
  const downloads = [];
  const downloader = core.createArtworkDownloader({
    requestBinary: async () => { attempts += 1; throw new Error('blocked'); },
    createZip: () => { zipCalls += 1; return new FakeZip(); },
    makeBlob: () => ({}),
    downloadFile: async (...args) => downloads.push(args)
  });
  await assert.rejects(
    downloader.download({ id: '10', title: '单图', pages: artworkPages(1) }),
    /blocked/
  );
  assert.equal(attempts, 2);
  assert.equal(zipCalls, 0);
  assert.equal(downloads.length, 0);
});

const makeControllerDependencies = (overrides = {}) => ({
  id: '9',
  client: {
    getNovel: async () => ({ id: '9', title: '标题', text: '正文', series: null }),
    getWholeSeries: async () => ({ title: '系列', results: [], successCount: 0, failureCount: 0 })
  },
  doc: {},
  fallback: () => ({ id: '9', title: '兜底', text: '页面正文', series: null }),
  copy: async () => {},
  download: async () => {},
  setStatus: () => {},
  setBusy: () => {},
  onNovelLoaded: () => {},
  ...overrides
});

test('controller falls back to the rendered document after an API failure', async () => {
  const calls = [];
  const controller = core.createController(makeControllerDependencies({
    client: {
      getNovel: async () => {
        calls.push('api');
        throw new Error('接口失败');
      }
    },
    fallback: () => {
      calls.push('dom');
      return { id: '9', title: '兜底', text: '页面正文', series: null };
    }
  }));

  assert.equal((await controller.loadCurrent()).title, '兜底');
  assert.deepEqual(calls, ['api', 'dom']);
});

test('controller copies and downloads the current novel', async () => {
  const copied = [];
  const downloaded = [];
  const statuses = [];
  const controller = core.createController(makeControllerDependencies({
    copy: async (text) => copied.push(text),
    download: async (title, text) => downloaded.push([title, text]),
    setStatus: (status) => statuses.push(status)
  }));

  await controller.copyCurrent();
  await controller.downloadCurrent();

  assert.deepEqual(copied, ['标题\n\n正文']);
  assert.deepEqual(downloaded, [['标题', '标题\n\n正文']]);
  assert.deepEqual(statuses, ['已复制当前小说', '已开始下载当前小说']);
});

test('controller rejects series download for standalone novels', async () => {
  const statuses = [];
  const controller = core.createController(makeControllerDependencies({
    setStatus: (status) => statuses.push(status)
  }));

  await assert.rejects(controller.downloadSeries(), /当前作品不属于系列/);
  assert.equal(statuses.at(-1), '失败：当前作品不属于系列');
  assert.equal(controller.copySeries, undefined);
});

test('controller reports series progress and partial success while downloading', async () => {
  const statuses = [];
  const downloaded = [];
  const results = [
    { ok: true, novel: { title: '第一章', text: '甲' } },
    { ok: false, id: '2', error: '无权访问' }
  ];
  const client = {
    getNovel: async () => ({
      id: '9',
      title: '标题',
      text: '正文',
      series: { id: '7', title: '系列' }
    }),
    getWholeSeries: async (_novel, onProgress) => {
      onProgress(1, 2);
      onProgress(2, 2);
      return { title: '系列', results, successCount: 1, failureCount: 1 };
    }
  };
  const controller = core.createController(makeControllerDependencies({
    client,
    download: async (title, text) => downloaded.push([title, text]),
    setStatus: (status) => statuses.push(status)
  }));

  await controller.downloadSeries();

  assert.equal(statuses[0], '正在提取系列：1 / 2');
  assert.equal(statuses.at(-1), '系列提取完成：成功 1 篇，失败 1 篇');
  assert.match(downloaded[0][1], /第 2 篇：作品 2/);
});

test('controller downloads a formatted series using its title', async () => {
  const downloaded = [];
  const client = {
    getNovel: async () => ({
      id: '9',
      title: '标题',
      text: '正文',
      series: { id: '7', title: '系列' }
    }),
    getWholeSeries: async () => ({
      title: '系列',
      results: [{ ok: true, novel: { title: '第一章', text: '甲' } }],
      successCount: 1,
      failureCount: 0
    })
  };
  const controller = core.createController(makeControllerDependencies({
    client,
    download: async (title, text) => downloaded.push([title, text])
  }));

  await controller.downloadSeries();

  assert.equal(downloaded[0][0], '系列');
  assert.match(downloaded[0][1], /^系列\n\n===== 第 1 篇：第一章 =====/);
});

test('controller sends series chapters to the HTML downloader for a table of contents', async () => {
  const documents = [];
  const client = {
    getNovel: async () => ({
      id: '9', title: '标题', text: '正文', series: { id: '7', title: '系列' }
    }),
    getWholeSeries: async () => ({
      title: '系列',
      results: [
        { ok: true, novel: { title: '第一章', text: '甲', images: [] } },
        { ok: false, id: '2', error: '无权访问' }
      ],
      successCount: 1,
      failureCount: 1
    })
  };
  const controller = core.createController(makeControllerDependencies({
    client,
    downloadNovel: async (document) => documents.push(document)
  }));

  await controller.downloadSeries();

  assert.equal(documents[0].forceHtml, true);
  assert.deepEqual(documents[0].chapters, [
    { title: '第一章', text: '甲' },
    { title: '作品 2', text: '[提取失败：无权访问]' }
  ]);
});

test('artwork controller reports download and ZIP progress', async () => {
  const statuses = [];
  const busy = [];
  let clientCalls = 0;
  let downloaderCalls = 0;
  let releaseDownload;
  let signalDownloadStarted;
  const downloadGate = new Promise((resolve) => { releaseDownload = resolve; });
  const downloadStarted = new Promise((resolve) => { signalDownloadStarted = resolve; });
  const artwork = { id: '10', title: '作品', pages: [{}, {}] };
  const controller = core.createArtworkController({
    resolveId: () => '10',
    client: {
      getArtwork: async () => {
        clientCalls += 1;
        return artwork;
      }
    },
    downloader: {
      download: async (_artwork, progress) => {
        downloaderCalls += 1;
        progress({ phase: 'download', done: 1, total: 2 });
        progress({ phase: 'zip', percent: 50 });
        signalDownloadStarted();
        await downloadGate;
        return { kind: 'zip', successCount: 2, failureCount: 0 };
      }
    },
    setStatus: (value) => statuses.push(value),
    setBusy: (value) => busy.push(value)
  });

  const firstDownload = controller.downloadArtwork();
  const concurrentDownload = controller.downloadArtwork();
  await downloadStarted;

  assert.equal(firstDownload, concurrentDownload);
  assert.equal(clientCalls, 1);
  assert.equal(downloaderCalls, 1);

  releaseDownload();
  await Promise.all([firstDownload, concurrentDownload]);

  assert.deepEqual(busy, [true, false]);
  assert.deepEqual(statuses, [
    '正在读取作品信息',
    '正在下载原图：1 / 2',
    '正在生成 ZIP：50%',
    'ZIP 下载完成：成功 2 张，失败 0 张'
  ]);

  await controller.downloadArtwork();
  assert.equal(clientCalls, 1);
  assert.equal(downloaderCalls, 2);
});

class FakeElement {
  constructor(tagName) {
    this.tagName = tagName.toUpperCase();
    this.children = [];
    this.attributes = {};
    this.listeners = {};
    this.disabled = false;
    this.textContent = '';
  }

  append(...children) {
    this.children.push(...children);
  }

  attachShadow() {
    this.shadowRoot = new FakeElement('shadow-root');
    return this.shadowRoot;
  }

  setAttribute(name, value) {
    this.attributes[name] = String(value);
  }

  addEventListener(name, listener) {
    this.listeners[name] = listener;
  }

  click() {
    this.listeners.click?.();
  }
}

class FakeDocument {
  constructor() {
    this.body = new FakeElement('body');
  }

  createElement(tagName) {
    return new FakeElement(tagName);
  }
}

const descendants = (element) => [
  element,
  ...element.children.flatMap((child) => descendants(child))
];

test('floating panel exposes three actions and preserves standalone series disabling', () => {
  const doc = new FakeDocument();
  const actions = {
    copyCurrent: async () => {},
    downloadCurrent: async () => {},
    downloadSeries: async () => {}
  };
  const panel = core.createPanel(doc, actions);
  const nodes = descendants(panel.host.shadowRoot);
  const actionButtons = nodes.filter((node) => node.attributes['data-action']);
  const status = nodes.find((node) => node.attributes['aria-live'] === 'polite');

  assert.deepEqual(actionButtons.map((button) => button.textContent), [
    '复制当前小说',
    '下载当前小说',
    '下载整个系列'
  ]);
  assert.ok(actionButtons.every((button) => typeof button.listeners.click === 'function'));
  assert.ok(status);

  panel.setSeriesAvailable(false);
  panel.setBusy(true);
  panel.setBusy(false);

  assert.equal(actionButtons[0].disabled, false);
  assert.equal(actionButtons[1].disabled, false);
  assert.equal(actionButtons[2].disabled, true);
});

test('shared panel renders one artwork action', () => {
  const doc = new FakeDocument();
  const panel = core.createPanel(doc, { downloadArtwork: async () => {} }, {
    titleText: 'Pixiv 作品下载',
    definitions: [['downloadArtwork', '下载当前作品', false]]
  });
  const nodes = descendants(panel.host.shadowRoot);
  const toggle = nodes.find((node) => node.attributes['data-role'] === 'panel-toggle');

  assert.equal(nodes.find((node) => node.tagName === 'STRONG').textContent, 'Pixiv 作品下载');
  assert.deepEqual(
    nodes.filter((node) => node.attributes['data-action']).map((node) => node.textContent),
    ['下载当前作品']
  );
  assert.equal(toggle.attributes.title, '最小化 Pixiv 作品下载面板');
});

test('panel minimizes to one circular launcher and restores without rebuilding', () => {
  const doc = new FakeDocument();
  const changes = [];
  const panel = core.createPanel(doc, {}, {
    initialCollapsed: false,
    onCollapsedChange: (value) => changes.push(value)
  });
  const nodes = descendants(panel.host.shadowRoot);
  const section = nodes.find((node) => node.tagName === 'SECTION');
  const toggle = nodes.find((node) => node.attributes['data-role'] === 'panel-toggle');
  const originalChildCount = panel.host.shadowRoot.children.length;

  assert.equal(toggle.attributes['aria-expanded'], 'true');
  toggle.click();
  assert.equal(section.attributes.class, 'collapsed');
  assert.equal(toggle.textContent, '▤');
  assert.equal(toggle.attributes['aria-label'], '展开提取面板');
  assert.equal(toggle.attributes['aria-expanded'], 'false');
  assert.deepEqual(changes, [true]);

  toggle.click();
  assert.equal(section.attributes.class, '');
  assert.equal(toggle.textContent, '−');
  assert.equal(toggle.attributes['aria-expanded'], 'true');
  assert.deepEqual(changes, [true, false]);
  assert.equal(panel.host.shadowRoot.children.length, originalChildCount);
});

test('collapsed-panel CSS defines the compact launcher contract', () => {
  const doc = new FakeDocument();
  const panel = core.createPanel(doc);
  const style = panel.host.shadowRoot.children.find((node) => node.tagName === 'STYLE');
  const collapsedRule = style.textContent.match(/section\.collapsed\s*\{([^}]*)}/)?.[1];
  const hiddenRule = style.textContent.match(
    /section\.collapsed strong, section\.collapsed \.actions, section\.collapsed \.status\s*\{([^}]*)}/
  )?.[1];

  assert.match(collapsedRule, /\bwidth:\s*44px/);
  assert.match(collapsedRule, /\bheight:\s*44px/);
  assert.match(collapsedRule, /\bborder-radius:\s*50%/);
  assert.match(hiddenRule, /\bdisplay:\s*none/);
});

test('panel starts minimized without writing the preference again', () => {
  const doc = new FakeDocument();
  const changes = [];
  const panel = core.createPanel(doc, {}, {
    initialCollapsed: true,
    onCollapsedChange: (value) => changes.push(value)
  });
  const nodes = descendants(panel.host.shadowRoot);
  const section = nodes.find((node) => node.tagName === 'SECTION');
  const toggle = nodes.find((node) => node.attributes['data-role'] === 'panel-toggle');

  assert.equal(section.attributes.class, 'collapsed');
  assert.equal(toggle.attributes['aria-expanded'], 'false');
  assert.deepEqual(changes, []);
});

test('collapsed preference reads and writes safely when storage throws', () => {
  assert.equal(core.readCollapsedPreference(() => true), true);
  assert.equal(core.readCollapsedPreference(() => { throw new Error('blocked'); }), false);
  assert.doesNotThrow(() => core.saveCollapsedPreference(() => { throw new Error('blocked'); }, true));
});

test('userscript bootstrap tolerates unavailable preference globals', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'pixiv-novel-extractor.user.js'), 'utf8');
  const sandbox = {
    URL,
    location: { href: 'https://www.pixiv.net/novel/show.php?id=not-a-novel' },
    document: {},
    fetch: () => {},
    GM_setClipboard: () => {},
    GM_download: () => {},
    GM_registerMenuCommand: () => {},
    Blob: class {},
    Promise,
    setTimeout
  };

  assert.doesNotThrow(() => vm.runInNewContext(source, sandbox));
});

test('artwork can finish in a hidden tab without page timers or a save prompt', async () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'pixiv-novel-extractor.user.js'), 'utf8');
  const doc = new FakeDocument();
  doc.hidden = false;
  doc.hasFocus = () => !doc.hidden;
  let start;
  let held = false;
  let lockDone;
  const requests = [];
  const saves = [];
  const entries = [];
  const sandbox = {
    document: doc, URL, Blob, MessageChannel, TextEncoder, Uint8Array,
    location: { href: 'https://www.pixiv.net/artworks/10' },
    setTimeout() { throw new Error('page timers suspended'); },
    navigator: { locks: {
      request(_name, options, run) {
        assert.equal(options.mode, 'shared');
        held = true;
        lockDone = Promise.resolve(run({})).finally(() => { held = false; });
        return lockDone;
      }
    } },
    GM_setClipboard() {},
    GM_registerMenuCommand(_name, run) { start = run; },
    fetch: async (url) => ({
      ok: true,
      json: async () => ({ body: url.includes('/pages')
        ? artworkPages(5).map(({ url }) => ({ urls: { original: url } }))
        : { id: '10', title: '漫画', illustType: 0 } })
    }),
    GM_xmlhttpRequest(options) {
      requests.push({ timeout: options.timeout, held });
      if (options.url.includes('_p1.')) options.ontimeout();
      else options.onload({ status: 200, response: new Uint8Array([requests.length]).buffer });
    },
    fflate: {
      Zip: class {
        constructor(write) { this.write = write; }
        add(entry) { entries.push(entry); }
        end() { this.write(null, new Uint8Array([1]), true); }
      },
      ZipPassThrough: class {
        constructor(name) { this.name = name; }
        push(bytes, final) { this.bytes = bytes; this.final = final; }
      }
    },
    GM_download(options) {
      saves.push({ name: options.name, saveAs: options.saveAs, held });
      options.onload();
    }
  };
  vm.runInNewContext(source, sandbox);
  start();
  doc.hidden = true;
  assert.ok(lockDone);
  await lockDone;
  assert.equal(held, false);
  assert.equal(requests.length, 6);
  assert.ok(requests.every((request) => request.held && request.timeout > 0));
  assert.deepEqual(entries.map((entry) => entry.name), [
    '001.jpg', '003.jpg', '004.jpg', '005.jpg', '下载失败.txt'
  ]);
  assert.ok(entries.every((entry) => entry.bytes instanceof Uint8Array && entry.final));
  assert.match(new TextDecoder().decode(entries.at(-1).bytes), /第 2 页.*超时/);
  assert.deepEqual(saves, [{ name: '[pixiv_10] 漫画.zip', saveAs: false, held: true }]);
});

test('bootstrap registers the three menu commands on a valid novel URL', () => {
  const labels = [];
  const writes = [];
  let panelOptions;
  const panel = {
    setActions(actions) { this.actions = actions; },
    setStatus() {},
    setBusy() {},
    setSeriesAvailable() {}
  };
  const controller = core.bootstrap({
    href: 'https://www.pixiv.net/novel/show.php?id=9',
    document: {},
    fetch: async () => ({ ok: true, json: async () => ({}) }),
    clipboard: () => {},
    download: () => {},
    registerMenuCommand: (label) => labels.push(label),
    Blob: class {},
    createObjectURL: () => 'blob:test',
    revokeObjectURL: () => {},
    delay: async () => {},
    getValue: (key, defaultValue) => {
      assert.equal(key, 'panelCollapsed');
      assert.equal(defaultValue, false);
      return true;
    },
    setValue: (key, value) => writes.push([key, value]),
    createPanel: (_doc, _actions, options) => {
      panelOptions = options;
      return panel;
    }
  });

  assert.deepEqual(labels, [
    '复制当前小说',
    '下载当前小说',
    '下载整个系列'
  ]);
  assert.equal(typeof controller.copyCurrent, 'function');
  assert.equal(controller.copySeries, undefined);
  assert.equal(panel.actions, controller);
  assert.equal(panelOptions.initialCollapsed, true);
  panelOptions.onCollapsedChange(false);
  assert.deepEqual(writes, [['panelCollapsed', false]]);
});

test('artwork URL registers only artwork download UI', () => {
  const labels = [];
  let panelOptions;
  const panel = {
    setActions(actions) { this.actions = actions; },
    setStatus() {},
    setBusy() {},
    setSeriesAvailable() {}
  };
  const controller = core.bootstrap({
    href: 'https://www.pixiv.net/artworks/10',
    document: {},
    fetch: async (url) => ({
      ok: true,
      json: async () => url.includes('/pages')
        ? { error: false, body: [{ urls: { original: 'https://i.pximg.net/10_p0.jpg' } }] }
        : { error: false, body: { id: '10', title: '作品', illustType: 0 } }
    }),
    clipboard: () => {},
    download: () => {},
    gmRequest: () => {},
    createZip: () => new FakeZip(),
    registerMenuCommand: (label) => labels.push(label),
    Blob: class {},
    createObjectURL: () => 'blob:test',
    revokeObjectURL: () => {},
    delay: async () => {},
    getValue: () => true,
    setValue: () => {},
    createPanel: (_doc, _actions, options) => { panelOptions = options; return panel; }
  });

  assert.deepEqual(labels, ['下载当前作品']);
  assert.equal(panelOptions.titleText, 'Pixiv 作品下载');
  assert.deepEqual(panelOptions.definitions.map((item) => item[1]), ['下载当前作品']);
  assert.equal(panelOptions.initialCollapsed, true);
  assert.equal(typeof controller.downloadArtwork, 'function');
  assert.equal(controller.copyCurrent, undefined);
});

test('artwork download follows live A to B SPA navigation', async () => {
  let href = 'https://www.pixiv.net/artworks/10';
  let focused = true;
  const apiRequests = [];
  const imageRequests = [];
  const downloads = [];
  const panel = {
    setActions() {},
    setStatus() {},
    setBusy() {},
    setSeriesAvailable() {}
  };
  const controller = core.bootstrap({
    getHref: () => href,
    document: { hidden: false, hasFocus: () => focused },
    fetch: async (url) => {
      apiRequests.push(url);
      const id = url.match(/\/illust\/(\d+)/)[1];
      return {
        ok: true,
        json: async () => url.includes('/pages')
          ? { error: false, body: [{ urls: { original: `https://i.pximg.net/${id}_p0.jpg` } }] }
          : { error: false, body: { id, title: `作品 ${id}`, illustType: 0 } }
      };
    },
    clipboard: () => {},
    download: (options) => {
      downloads.push([options.name, options.saveAs]);
      options.onload();
    },
    gmRequest: (options) => {
      imageRequests.push(options.url);
      options.onload({ status: 200, response: new ArrayBuffer(1) });
    },
    createZip: () => new FakeZip(),
    registerMenuCommand: () => {},
    Blob: class {},
    createObjectURL: () => 'blob:test',
    revokeObjectURL: () => {},
    delay: async () => {},
    getValue: () => false,
    setValue: () => {},
    createPanel: () => panel
  });

  await controller.downloadArtwork();
  href = 'https://www.pixiv.net/artworks/20';
  focused = false;
  await controller.downloadArtwork();

  assert.deepEqual(apiRequests, [
    '/ajax/illust/10?lang=zh',
    '/ajax/illust/10/pages?lang=zh',
    '/ajax/illust/20?lang=zh',
    '/ajax/illust/20/pages?lang=zh'
  ]);
  assert.deepEqual(imageRequests, [
    'https://i.pximg.net/10_p0.jpg',
    'https://i.pximg.net/20_p0.jpg'
  ]);
  assert.deepEqual(downloads, [
    ['[pixiv_10] 作品 10.jpg', true],
    ['[pixiv_20] 作品 20.jpg', false]
  ]);
});
