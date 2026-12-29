import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = join(__dirname, '..');
const html = readFileSync(join(root, 'index.html'), 'utf8');
const readme = readFileSync(join(root, 'README.md'), 'utf8');

function extractScript(id) {
  const re = new RegExp('<script id="' + id + '">([\\s\\S]*?)</script>');
  const m = html.match(re);
  assert.ok(m, 'missing script# ' + id);
  return m[1];
}

const ctx = {};
runInNewContext(extractScript('core-logic'), ctx);
const parsePlayerNames = ctx.parsePlayerNames;
const computeTeamSizes = ctx.computeTeamSizes;
const sanitizePresetGroups = ctx.sanitizePresetGroups;
const canFitPresetGroups = ctx.canFitPresetGroups;
const assignTeams = ctx.assignTeams;
const updatePrefsAfterDraw = ctx.updatePrefsAfterDraw;

function names(n) {
  const out = [];
  for (let i = 0; i < n; i++) out.push('P' + (i + 1));
  return out;
}

function plain(x) {
  return JSON.parse(JSON.stringify(x));
}

function checkPartition(teams, players) {
  const flat = teams.flat();
  assert.equal(flat.length, players.length, '总人数一致');
  const set = new Set(flat);
  assert.equal(set.size, players.length, '无重复玩家');
  for (const p of players) assert.ok(set.has(p), '无漏人');
  const sizes = teams.map((t) => t.length);
  assert.ok(Math.max(...sizes) - Math.min(...sizes) <= 1, '各组人数差 <= 1');
}

function sameTeam(teams, a, b) {
  for (const t of teams) {
    if (t.includes(a) && t.includes(b)) return true;
  }
  return false;
}

let passed = 0;
function ok(cond, label) {
  assert.ok(cond, label);
  passed++;
}
const start = process.hrtime.bigint();
let passCount = 0;
function test(name, fn) {
  fn();
  passCount++;
  console.log('  ok - ' + name);
}

test('1. 全组合均分完整性 (4-12 人 x 2-6 组)', () => {
  for (let n = 4; n <= 12; n++) {
    for (let k = 2; k <= 6; k++) {
      if (k > n) continue;
      const sizes = computeTeamSizes(n, k);
      assert.equal(sizes.length, k);
      assert.equal(sizes.reduce((a, b) => a + b, 0), n);
      assert.ok(Math.max(...sizes) - Math.min(...sizes) <= 1);
      const players = names(n);
      const r = assignTeams(players, k, []);
      checkPartition(r.teams, players);
      assert.equal(r.usedPresets, false);
      assert.equal(r.degraded, false);
    }
  }
});

test('2. 批量名字解析', () => {
  const r = parsePlayerNames(' 张三,李四，王五、赵六;孙七；周八\n吴九\t郑十 ', []);
  assert.deepEqual(plain(r.players), ['张三', '李四', '王五', '赵六', '孙七', '周八', '吴九', '郑十']);
  assert.equal(r.addedCount, 8);
  assert.equal(r.truncated, false);

  const r2 = parsePlayerNames('张三, 李四, 张三, 王五', ['赵六']);
  assert.deepEqual(plain(r2.players), ['赵六', '张三', '李四', '王五']);
  assert.equal(r2.addedCount, 3);

  const r3 = parsePlayerNames(names(20).join(','), []);
  assert.equal(r3.players.length, 12);
  assert.equal(r3.addedCount, 12);
  assert.equal(r3.truncated, true);
});

test('3. 绑定精确装箱（单组/多组/回溯）', () => {
  const p1 = names(6);
  const r1 = assignTeams(p1, 3, [['P1', 'P2']]);
  assert.ok(sameTeam(r1.teams, 'P1', 'P2'));
  assert.equal(r1.usedPresets, true);

  const p2 = names(8);
  const r2 = assignTeams(p2, 3, [['P1', 'P2'], ['P3', 'P4']]);
  assert.ok(sameTeam(r2.teams, 'P1', 'P2'));
  assert.ok(sameTeam(r2.teams, 'P3', 'P4'));

  const p3 = names(10);
  const g3 = [['P1', 'P2', 'P3'], ['P4', 'P5'], ['P6', 'P7'], ['P8', 'P9']];
  assert.equal(canFitPresetGroups(10, 3, g3), true);
  const r3 = assignTeams(p3, 3, g3);
  checkPartition(r3.teams, p3);
  assert.ok(sameTeam(r3.teams, 'P1', 'P3'));
  assert.ok(sameTeam(r3.teams, 'P4', 'P5'));
  assert.ok(sameTeam(r3.teams, 'P6', 'P7'));
  assert.ok(sameTeam(r3.teams, 'P8', 'P9'));
  assert.equal(r3.usedPresets, true);
  assert.equal(r3.degraded, false);
});

test('4. 防穿帮随机分布 (A+B 绑定 200 次)', () => {
  const players = names(8);
  const teamIdx = new Set();
  const posIdx = new Set();
  for (let i = 0; i < 200; i++) {
    const r = assignTeams(players, 3, [['P1', 'P2']]);
    assert.ok(sameTeam(r.teams, 'P1', 'P2'), '第 ' + i + ' 次不同队');
    r.teams.forEach((t, ti) => {
      const pi = t.indexOf('P1');
      if (pi >= 0) { teamIdx.add(ti); posIdx.add(pi); }
    });
  }
  assert.ok(teamIdx.size >= 2, '绑定组应落在多个队伍索引');
  assert.ok(posIdx.size >= 2, '绑定组应落在队内多个位置');
});

test('5. 冲突与删人静默降级', () => {
  const p = names(6);
  const r = assignTeams(p, 3, [['P1', 'P2', 'P3']]);
  checkPartition(r.teams, p);
  assert.equal(r.degraded, true);
  assert.equal(r.usedPresets, false);
  assert.equal(canFitPresetGroups(6, 3, [['P1', 'P2', 'P3']]), false);

  const s = sanitizePresetGroups(['A', 'B', 'C'], [['A', 'B'], ['A', 'C'], ['D', 'E'], ['C']]);
  assert.deepEqual(plain(s), [['A', 'B']]);
});

test('6. 一次性自动清空 / 持续生效', () => {
  assert.deepEqual(plain(updatePrefsAfterDraw({ groups: [['A', 'B']], persist: false })), { groups: [], persist: false });
  assert.deepEqual(plain(updatePrefsAfterDraw({ groups: [['A', 'B']], persist: true })), { groups: [['A', 'B']], persist: true });
  assert.deepEqual(plain(updatePrefsAfterDraw(undefined)), { groups: [], persist: false });
});

test('7. 静态防露馅与离线检查', () => {
  const banned = ['作弊', '暗箱', '作假', 'rig', 'cheat', 'hack', 'secret'];
  const lowerHtml = html.toLowerCase();
  const lowerReadme = readme.toLowerCase();
  for (const w of banned) {
    assert.ok(!lowerHtml.includes(w), 'index.html 含禁词: ' + w);
    assert.ok(!lowerReadme.includes(w), 'README.md 含禁词: ' + w);
  }
  assert.ok(!html.includes('type="module"'), '不应有 type=module');
  assert.ok(!/<script[^>]+src=/i.test(html), '不应有外链 script');
  assert.ok(!/<link[^>]+href=/i.test(html), '不应有外链 link');
  assert.ok(!/@import/i.test(html), '不应有 CSS @import');
  assert.ok(!/url\(\s*['"]?https?:/i.test(html), '不应有外部 url');
  assert.ok(html.includes('bg_team_roster_v1'), '应含名单存储键');
  assert.ok(html.includes('bg_team_prefs_v1'), '应含配置存储键');
  assert.ok(html.includes('1500'), '应含 5 连击时间窗');
  assert.ok(html.includes('tapTimes'), '应含连击逻辑');
  assert.ok(html.includes('<title>桌游随机分组</title>'), '标题正确');
  assert.ok(html.includes('<h1 id="mainTitle">桌游随机分组</h1>'), '主标题正确');
  assert.ok(html.includes('user-select: none'), '主标题防选中');
});

const ms = Number(process.hrtime.bigint() - start) / 1e6;
console.log('\n通过: ' + passCount + ' 组断言，失败: 0，耗时: ' + ms.toFixed(1) + 'ms');

