// Layout of the dashboard in a real browser (Chromium through Playwright). The root tests load docs/app-*.js into a
// stub DOM that does not lay anything out, so what depends on measured sizes is checked here: the matrix's
// row-for-row alignment across the environment cards (equalizeComponentRowHeights) and the flags lists scrolled
// together (syncFlagsScroll), every view of the menu rendering without a script error and without a horizontal
// scrollbar, and the suite's shell (the menu, folded on a phone).
// The page is docs/index.html over file://, so it shows the built-in FALLBACK sample data and fetches nothing.
// Run: npm ci && npx playwright install chromium && npm test (in browser-test/). CHROMIUM_PATH picks another
// Chromium binary, e.g. one installed system-wide.

const { test, before, after } = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { chromium } = require('playwright');

const PAGE = pathToFileURL(path.join(__dirname, '..', 'docs', 'index.html')).href;
// ?pdi=1: the sample data with the pdi layer, so the Release plan is in the menu too.
const PAGE_PDI = `${PAGE}?pdi=1`;
const TABS = ['product', 'tech', 'history', 'notes', 'plan'];

let browser;

before(async () => {
    browser = await chromium.launch(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {});
});

after(async () => {
    await browser?.close();
});

/** A page on the given view of the menu (null: the default one), with every script error and console error it reports. */
async function open(t, { tab = 'product', width = 1440, height = 900 } = {}) {
    const page = await browser.newPage({ viewport: { width, height } });
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
    t.after(() => page.close());
    await page.goto(PAGE_PDI);
    if (tab) await page.click(`.nav-view[data-view="${tab}"]`);
    if (tab === 'tech') await page.waitForSelector('#matrix .comp-row');
    return { page, errors };
}

/** Each env card's component rows: height, and top relative to the card's first row. */
function matrixRows(page) {
    return page.evaluate(() => [...document.querySelectorAll('#matrix .env-card')].map((card) => {
        const rows = [...card.querySelectorAll('.comp-row')];
        const top = rows[0]?.getBoundingClientRect().top ?? 0;
        return rows.map((r) => ({ height: r.getBoundingClientRect().height, top: r.getBoundingClientRect().top - top }));
    }));
}

const close = (a, b) => Math.abs(a - b) < 0.5;

test('the sample data has a component whose rows differ in natural height, so alignment is exercised', async (t) => {
    const { page } = await open(t, { tab: 'tech' });
    const natural = await page.evaluate(() => {
        document.querySelectorAll('#matrix .comp-row').forEach((r) => { r.style.height = ''; });
        return [...document.querySelectorAll('#matrix .env-card')].map((c) => [...c.querySelectorAll('.comp-row')].map((r) => r.getBoundingClientRect().height));
    });
    const differs = natural[0].some((_, i) => new Set(natural.map((card) => Math.round(card[i]))).size > 1);
    assert.ok(differs, `natural row heights per card: ${JSON.stringify(natural)}`);
});

test('the matrix keeps each component on one line across the three environment cards', async (t) => {
    const { page, errors } = await open(t, { tab: 'tech' });
    const cards = await matrixRows(page);
    assert.strictEqual(cards.length, 3);
    for (const card of cards) assert.strictEqual(card.length, cards[0].length);
    cards[0].forEach((_, i) => {
        const row = cards.map((card) => card[i]);
        assert.ok(row.every((r) => close(r.height, row[0].height)), `row ${i} heights: ${row.map((r) => r.height).join(', ')}`);
        assert.ok(row.every((r) => close(r.top, row[0].top)), `row ${i} offsets: ${row.map((r) => r.top).join(', ')}`);
    });
    assert.ok(cards[0].every((r) => r.height >= 70 - 0.5), 'every row keeps its 70px minimum');
    assert.deepStrictEqual(errors, []);
});

test('scrolling one environment card\'s flags list scrolls the others to the same place', async (t) => {
    const { page } = await open(t, { tab: 'tech' });
    const lists = page.locator('#matrix .env-flags-scroll');
    assert.strictEqual(await lists.count(), 3);
    const scrollable = await lists.first().evaluate((el) => el.scrollHeight > el.clientHeight + 40);
    assert.ok(scrollable, 'the sample flags overflow the list, so it can scroll');

    const scrollTops = () => lists.evaluateAll((els) => els.map((el) => el.scrollTop));
    for (const [index, to] of [[0, 40], [2, 15]]) {
        await lists.nth(index).evaluate((el, y) => { el.scrollTop = y; }, to);
        await page.waitForFunction((y) => [...document.querySelectorAll('#matrix .env-flags-scroll')].every((el) => el.scrollTop === y), to);
        assert.deepStrictEqual(await scrollTops(), [to, to, to]);
        // The other lists answer with scroll events of their own a frame later; let them land before the next jump.
        await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
        assert.deepStrictEqual(await scrollTops(), [to, to, to]);
    }
});

for (const tab of TABS) {
    for (const width of [1440, 1024]) {
        test(`the ${tab} view renders without a script error or a horizontal scrollbar at ${width}px`, async (t) => {
            const { page, errors } = await open(t, { tab, width });
            await page.waitForTimeout(100);
            const { scrollWidth, clientWidth } = await page.evaluate(() => ({ scrollWidth: document.documentElement.scrollWidth, clientWidth: document.documentElement.clientWidth }));
            assert.ok(scrollWidth <= clientWidth, `page is ${scrollWidth}px wide in a ${clientWidth}px window`);
            assert.deepStrictEqual(errors, []);
        });
    }
}

test('the menu: the address names the view, a click on a matrix row opens its Deployment history', async (t) => {
    const { page, errors } = await open(t, { tab: 'tech' });
    assert.strictEqual(new URL(page.url()).hash, '#environments');
    assert.strictEqual(await page.textContent('#viewTitle'), 'Environments');
    await page.click('#matrix .env-card:last-child .comp-row');
    assert.strictEqual(new URL(page.url()).hash, '#history');
    assert.ok(await page.isVisible('#view-history #timeline'));
    assert.strictEqual(await page.inputValue('#filterEnv'), 'prod');
    assert.strictEqual(await page.getAttribute('.nav-view[data-view="history"]', 'aria-current'), 'page');

    await page.goto(`${PAGE_PDI}#summary`);
    await page.waitForTimeout(100);
    assert.ok(await page.isVisible('#view-notes'), 'a link to a view opens it');
    assert.strictEqual(await page.title(), 'DI Release — Delivery summary');
    assert.deepStrictEqual(errors, []);
});

test('the menu folds on a phone: a button opens it, choosing a view closes it', async (t) => {
    const { page, errors } = await open(t, { tab: null, width: 390, height: 844 });
    assert.ok(!(await page.isVisible('.dis-menu .nav-view[data-view="tech"]')), 'folded');
    await page.click('label.dis-menu-button');
    assert.ok(await page.isVisible('.dis-menu .nav-view[data-view="tech"]'), 'open');
    await page.click('.nav-view[data-view="tech"]');
    assert.ok(await page.isVisible('#view-tech'));
    assert.ok(!(await page.isVisible('.dis-menu .nav-view[data-view="tech"]')), 'folded again');
    assert.deepStrictEqual(errors, []);
});
