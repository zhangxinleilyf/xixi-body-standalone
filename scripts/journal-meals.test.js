import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { buildSync } from 'esbuild';

const root = fileURLToPath(new URL('..', import.meta.url));
const { outputFiles } = buildSync({
  stdin: {
    contents: `
      import { createElement } from 'react';
      import { renderToStaticMarkup } from 'react-dom/server';
      import { AppContext } from './web/api';
      import { Meals } from './web/journal';
      export function render(day, readOnly = false) {
        return renderToStaticMarkup(createElement(AppContext.Provider, {
          value: { user: { readOnly }, open: () => {} }
        }, createElement(Meals, { day })));
      }
    `,
    resolveDir: root, loader: 'jsx'
  },
  jsx: 'automatic', loader: { '.svg': 'dataurl' }, bundle: true, platform: 'node', format: 'cjs', write: false
});
const compiled = { exports: {} };
new Function('module', 'exports', 'require', outputFiles[0].text)(
  compiled, compiled.exports, createRequire(import.meta.url)
);
const { render } = compiled.exports;

const blank = { items: [], kcal: 0, carbs: 0, protein: 0, fat: 0 };
function fixture(breakfast) {
  return {
    count: breakfast.items.length, totals: { sodium_mg: 0, sugar_g: 0 },
    meals: { breakfast, lunch: blank, dinner: blank, snack: blank }
  };
}

test('每餐与单个食物分别显示三大营养素，真实的零不丢失', () => {
  const day = fixture({
    kcal: 220, carbs: 30, protein: 8.2, fat: 5.1,
    items: [
      { id: 1, food_name: '示例食物', amount: 100, unit: 'g',
        kcal: 220, carbs: 30, protein: 8.2, fat: 0, note: '估算的份量，可展开查看完整备注。' }
    ]
  });
  const html = render(day);
  assert.match(html, /class="meal-macros"><span>碳水 30g<\/span><span>蛋白 8.2g<\/span><span>脂肪 5.1g/);
  assert.match(html, /class="item-macros"><span>碳水 30g<\/span><span>蛋白 8.2g<\/span><span>脂肪 0g/);
  assert.equal((html.match(/class="meal-macros"/g) || []).length, 1);
  assert.match(html, /<details class="item-note"><summary><span>估算的份量，可展开查看完整备注。<\/span>/);
  assert.match(html, /class="item-energy">220 <small>kcal<\/small>/);
  assert.match(html, /aria-label="编辑示例食物"/);
});

test('缺少营养数据展示占位符，而不是零；只读模式仍展示营养', () => {
  const day = fixture({
    kcal: 30, protein: 0, carbs: 0, fat: 0,
    items: [{ id: 2, food_name: '示例无营养', amount: 100, unit: 'g', kcal: 30, protein: null }]
  });
  const html = render(day, true);
  for (const className of ['meal-macros', 'item-macros']) {
    assert.ok(html.includes(`class="${className}"><span>碳水 —</span><span>蛋白 —</span><span>脂肪 —</span>`));
  }
  assert.doesNotMatch(html, /aria-label="编辑示例无营养"/);
});
