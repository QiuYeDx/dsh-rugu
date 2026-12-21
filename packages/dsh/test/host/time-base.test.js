import test from 'node:test';
import assert from 'node:assert/strict';
import { renderInjectBlock, renderRecallResult, renderLookResult } from '../../src/host/render.js';

const timeBase = { at: Date.parse('2026-12-20T20:15:00+08:00'), tzOffsetMin: 480 };
const items = [{ layer: 'recalled', id: 'p1', rendered: '（今晚 19:13 · 1 小时前）试纸船' }];
for (const render of [renderInjectBlock, renderRecallResult, renderLookResult]) {
  test(render.name + '：历史中的时间以该块生成时刻为准，保留条目和空结果', () => {
    for (const style of ['guided', 'purpose']) {
      const original = render({ items }, { style });
      const result = render({ items, timeBase }, { style });
      assert.ok(result.text.includes('2026-12-20 20:15 UTC+08:00'));
      assert.ok(result.text.includes(items[0].rendered));
      assert.deepEqual(result.used, original.used);
      assert.equal(result.truncated, 0);
      assert.equal(render({ items: [], timeBase }, { style }).text, '');
      const west = render({ items, timeBase: { ...timeBase, tzOffsetMin: -210 } }, { style });
      assert.ok(west.text.includes('2026-12-20 08:45 UTC-03:30'));
    }
  });
}
test('块头算进手写硬上限，旧核心缺少生成时刻时不伪造时间', () => {
  const legacy = renderInjectBlock({ items });
  assert.ok(!legacy.text.includes('UTC'));
  const len = [...renderInjectBlock({ items, timeBase }).text].length;
  const limited = renderInjectBlock({ items, timeBase }, { inject: { blockMaxChars: len - 1 } });
  assert.equal(limited.text, '');
  assert.equal(limited.truncated, 1);
});
