const test = require('node:test');
const assert = require('node:assert/strict');
const { escapeHtml, raw, html, applySizes, watchSizes } = require('../docs/app-html');

test('html escapes plain interpolated values, including inside attributes', () => {
    const evil = '"><img src=x onerror=alert(1)>';

    assert.equal(
        String(html`<div title="${evil}">${evil}</div>`),
        '<div title="&quot;&gt;&lt;img src=x onerror=alert(1)&gt;">&quot;&gt;&lt;img src=x onerror=alert(1)&gt;</div>'
    );
});

test('html does not double-escape nested html results, raw() constants, or arrays of them', () => {
    const item = name => html`<li>${name}</li>`;
    const out = String(html`<ul>${['a&b', '<c>'].map(item)}</ul>${raw('<svg></svg>')}`);

    assert.equal(out, '<ul><li>a&amp;b</li><li>&lt;c&gt;</li></ul><svg></svg>');
});

test('html treats null/undefined as empty, numbers as text, and escapes arrays of plain strings', () => {
    assert.equal(String(html`${null}|${undefined}|${0}|${['<', '>']}`), '||0|&lt;&gt;');
});

test('a string that merely looks like html is still escaped (only SafeHtml is trusted)', () => {
    assert.equal(String(html`${'<b>x</b>'}`), '&lt;b&gt;x&lt;/b&gt;');
    assert.equal(escapeHtml("it's"), 'it&#39;s');
});

test('el.innerHTML = html`…` coerces to the markup string', () => {
    const el = {};

    el.innerHTML = html`<p>${'<'}</p>`;
    assert.equal(`${el.innerHTML}`, '<p>&lt;</p>');
});

/** A stub element: attributes, a style object and the children applySizes() reaches through querySelectorAll. */
function sizedEl(attrs, children = []){
    return {
        style: {},
        hasAttribute: (name) => Object.prototype.hasOwnProperty.call(attrs, name),
        getAttribute: (name) => (Object.prototype.hasOwnProperty.call(attrs, name) ? attrs[name] : null),
        matches: () => 'data-w' in attrs || 'data-h' in attrs,
        querySelectorAll: () => children,
    };
}

test('applySizes sets data-w as a width in % and data-h as a height in px, on the root and under it', () => {
    const bar = sizedEl({ 'data-w': '33.3' });
    const column = sizedEl({ 'data-h': '42' });
    const root = sizedEl({ 'data-w': '120' }, [bar, column]);

    applySizes(root);
    assert.equal(root.style.width, '100%', 'a width is kept within 0–100 %');
    assert.equal(bar.style.width, '33.3%');
    assert.equal(column.style.height, '42px');
    assert.equal(column.style.width, undefined);
});

test('applySizes leaves out what is not a number and clamps below zero', () => {
    const odd = sizedEl({ 'data-w': 'calc(1px)', 'data-h': '-3' });

    applySizes(sizedEl({}, [odd]));
    assert.equal(odd.style.width, undefined);
    assert.equal(odd.style.height, '0px');
    assert.doesNotThrow(() => applySizes(null));
});

test('watchSizes applies at once and returns null where there is no MutationObserver', () => {
    const bar = sizedEl({ 'data-w': '5' });

    assert.equal(watchSizes(sizedEl({}, [bar])), null);
    assert.equal(bar.style.width, '5%');
});
