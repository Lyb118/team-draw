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

const coreSource = extractScript('core-logic');
const appSource = extractScript('app-logic');

const ctx = {};
runInNewContext(coreSource, ctx);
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

function makeElement(tag, id) {
  const listeners = new Map();
  const el = {
    tagName: String(tag).toUpperCase(),
    id: id || '',
    className: '',
    textContent: '',
    hidden: false,
    disabled: false,
    value: '',
    checked: false,
    type: '',
    style: {},
    parentNode: null,
    _children: [],
    _innerHTML: '',
    classList: {
      add(cls) {
        const set = new Set(el.className.split(/\s+/).filter(Boolean));
        set.add(cls);
        el.className = [...set].join(' ');
      },
      remove(cls) {
        el.className = el.className.split(/\s+/).filter((c) => c && c !== cls).join(' ');
      },
      contains(cls) {
        return el.className.split(/\s+/).includes(cls);
      }
    },
    appendChild(child) {
      child.parentNode = el;
      el._children.push(child);
      return child;
    },
    removeChild(child) {
      const i = el._children.indexOf(child);
      if (i >= 0) el._children.splice(i, 1);
      child.parentNode = null;
      return child;
    },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    dispatch(type, event) {
      for (const fn of listeners.get(type) || []) {
        fn(Object.assign({ preventDefault() {} }, event));
      }
    },
    setAttribute(key, value) {
      el[key] = value;
    },
    getAttribute(key) {
      return el[key];
    },
    select() {},
    setSelectionRange() {},
    querySelectorAll() {
      return [];
    }
  };
  Object.defineProperty(el, 'innerHTML', {
    get() {
      return el._innerHTML;
    },
    set(v) {
      el._innerHTML = String(v);
      if (String(v) === '') el._children.length = 0;
    }
  });
  Object.defineProperty(el, 'children', {
    get() {
      return el._children;
    }
  });
  return el;
}

function createApp(options = {}) {
  const storage = new Map();
  if (options.roster) storage.set('bg_team_roster_v1', JSON.stringify(options.roster));
  if (options.prefs) storage.set('bg_team_prefs_v1', JSON.stringify(options.prefs));
  const elements = new Map();
  const copied = [];
  const execCalls = [];
  const timers = [];
  let timerId = 1;
  let now = 0;
  const execResult = options.execCopyResult !== false;

  const body = makeElement('body');
  const document = {
    body,
    getElementById(id) {
      if (!elements.has(id)) elements.set(id, makeElement('div', id));
      return elements.get(id);
    },
    createElement(tag) {
      return makeElement(tag);
    },
    addEventListener() {},
    execCommand(cmd) {
      execCalls.push(cmd);
      return execResult;
    }
  };
  const localStorage = {
    getItem(key) {
      return storage.has(key) ? storage.get(key) : null;
    },
    setItem(key, value) {
      storage.set(key, String(value));
    },
    removeItem(key) {
      storage.delete(key);
    },
    clear() {
      storage.clear();
    }
  };
  const navigator = {
    clipboard: {
      writeText(text) {
        copied.push(text);
        return Promise.resolve();
      }
    }
  };
  if (options.noClipboard) delete navigator.clipboard;

  const sandbox = {
    document,
    localStorage,
    navigator,
    console,
    setTimeout(fn, delay) {
      const id = timerId++;
      timers.push({ id, fn, time: now + (Number(delay) || 0) });
      return id;
    },
    clearTimeout(id) {
      const i = timers.findIndex((t) => t.id === id);
      if (i >= 0) timers.splice(i, 1);
    }
  };

  runInNewContext(coreSource + '\n' + appSource, sandbox);

  function runTimers() {
    let guard = 0;
    while (timers.length) {
      if (++guard > 1000) throw new Error('timer loop');
      timers.sort((a, b) => a.time - b.time);
      const t = timers.shift();
      now = t.time;
      t.fn();
    }
  }

  return { sandbox, document, storage, copied, execCalls, runTimers };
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

test('3. 同队约束分配（单组/多组/回溯）', () => {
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

test('4. 偏好分组位置分布均匀性测试', () => {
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
  assert.ok(teamIdx.size >= 2, '组合应落在多个队伍索引');
  assert.ok(posIdx.size >= 2, '组合应落在队内多个位置');
});

test('5. 冲突与缺员处理', () => {
  const p = names(6);
  const r = assignTeams(p, 3, [['P1', 'P2', 'P3']]);
  checkPartition(r.teams, p);
  assert.equal(r.degraded, true);
  assert.equal(r.usedPresets, false);
  assert.equal(canFitPresetGroups(6, 3, [['P1', 'P2', 'P3']]), false);

  const s = sanitizePresetGroups(['A', 'B', 'C'], [['A', 'B'], ['A', 'C'], ['D', 'E'], ['C']]);
  assert.deepEqual(plain(s), [['A', 'B']]);
});

test('6. 配置生效周期与自动清空', () => {
  assert.deepEqual(plain(updatePrefsAfterDraw({ groups: [['A', 'B']], persist: false })), { groups: [], persist: false });
  assert.deepEqual(plain(updatePrefsAfterDraw({ groups: [['A', 'B']], persist: true })), { groups: [['A', 'B']], persist: true });
  assert.deepEqual(plain(updatePrefsAfterDraw(undefined)), { groups: [], persist: false });
});

test('7. 特殊键名玩家处理', () => {
  const special = ['toString', 'constructor', 'hasOwnProperty', '__proto__'];
  const parsed = parsePlayerNames(special.join(','), []);
  assert.deepEqual(plain(parsed.players), special);
  assert.equal(parsed.addedCount, special.length);

  const players = special.concat(['P5', 'P6']);
  const cleaned = sanitizePresetGroups(players, [['toString', 'constructor'], ['__proto__', 'hasOwnProperty']]);
  assert.equal(cleaned.length, 2);
  const assigned = assignTeams(players, 3, [['toString', 'constructor']]);
  checkPartition(assigned.teams, players);
  assert.ok(sameTeam(assigned.teams, 'toString', 'constructor'));
  assert.equal(assigned.usedPresets, true);
});

test('8. 抽签落地结果与复制文本集成测试', () => {
  const players = ['张三', '李四', '王五', '赵六', '孙七', '周八', '吴九'];
  const app = createApp({ roster: { players, groupCount: 3 }, prefs: { groups: [], persist: false } });
  const state = app.sandbox.state;
  app.sandbox.startDraw();
  assert.equal(state.animating, true, '抽签开始后进入动画态');
  app.runTimers();
  assert.equal(state.animating, false, '动画结束后恢复');

  const grid = app.document.getElementById('resultGrid');
  assert.equal(grid.children.length, state.groupCount, '结果卡片数量等于组数');
  const flat = [];
  for (const card of grid.children) {
    assert.ok(card.className.split(' ').includes('team-card'), '卡片类型正确');
    const members = card.children.find((c) => c.className === 'team-members');
    assert.ok(members, '卡片含成员节点');
    const listed = members.textContent.split('、').filter(Boolean);
    assert.ok(listed.length > 0, '卡片成员非空');
    flat.push(...listed);
  }
  assert.equal(flat.length, players.length, '所有玩家无遗漏');
  assert.equal(new Set(flat).size, players.length, '所有玩家无重复');
  for (const p of players) assert.ok(flat.includes(p), '包含玩家 ' + p);
  assert.equal(app.document.getElementById('copyBtn').hidden, false, '复制按钮显示');

  app.sandbox.copyResult();
  assert.equal(app.copied.length, 1, '触发一次复制');
  const text = app.copied[0];
  assert.ok(text.length > 0, '复制文本非空');
  const lines = text.split('\n');
  assert.equal(lines.length, state.groupCount, '复制文本行数等于组数');
  const teamNames = ['红队', '蓝队', '绿队', '黄队', '紫队', '橙队'];
  lines.forEach((line, i) => {
    const prefix = teamNames[i] + '：';
    assert.ok(line.startsWith(prefix), '第 ' + i + ' 行队伍名称格式正确');
    const listed = line.slice(prefix.length).split('、').filter(Boolean);
    assert.ok(listed.length > 0, '第 ' + i + ' 行成员非空');
  });
});

test('9. 偏好开关勾选态与持久化测试', () => {
  const app = createApp();
  const state = app.sandbox.state;
  assert.equal(state.prefs.persist, false, '默认非持续生效');
  const toggle = app.document.getElementById('persistToggle');
  assert.equal(toggle.checked, true, '默认仅下一局生效为勾选态');
  toggle.checked = false;
  toggle.dispatch('change');
  assert.equal(state.prefs.persist, true, '取消勾选后持续生效');
  const saved = JSON.parse(app.storage.get('bg_team_prefs_v1'));
  assert.equal(saved.persist, true, '设置已保存');
  toggle.checked = true;
  toggle.dispatch('change');
  assert.equal(state.prefs.persist, false, '重新勾选后仅下一局生效');
});

test('10. 名单与同队配置同步测试', () => {
  const app = createApp({
    roster: { players: names(7), groupCount: 3 },
    prefs: { groups: [['P1', 'P2', 'P3'], ['P4', 'P5']], persist: true }
  });
  const state = app.sandbox.state;
  const chips = app.document.getElementById('chips');
  function removeChip(name) {
    const chip = chips.children.find((c) => c.children[0] && c.children[0].textContent === name);
    assert.ok(chip, '找到玩家标签 ' + name);
    chip.children[1].dispatch('click');
  }

  removeChip('P3');
  assert.deepEqual(plain(state.prefs.groups), [['P1', 'P2'], ['P4', 'P5']], '删人后同队配置同步清洗');
  const savedAfterDelete = JSON.parse(app.storage.get('bg_team_prefs_v1'));
  assert.deepEqual(savedAfterDelete.groups, [['P1', 'P2'], ['P4', 'P5']], '清洗结果已落盘');

  const groupList = app.document.getElementById('groupList');
  assert.equal(groupList.children.length, 2, '抽屉内显示 2 组配置');
  groupList.children[0].children[1].dispatch('click');
  assert.deepEqual(plain(state.prefs.groups), [['P4', 'P5']], '抽屉移除按钮生效');

  removeChip('P4');
  assert.deepEqual(plain(state.prefs.groups), [], '不足 2 人的组合被移除');
  const input = app.document.getElementById('nameInput');
  input.value = 'P4';
  app.sandbox.handleAdd();
  assert.ok(state.players.includes('P4'), '同名玩家已重新添加');
  assert.deepEqual(plain(state.prefs.groups), [], '重新添加同名玩家不会恢复旧组合');
  assert.deepEqual(JSON.parse(app.storage.get('bg_team_prefs_v1')).groups, [], '空配置已落盘');

  const app2 = createApp({
    roster: { players: names(5), groupCount: 2 },
    prefs: { groups: [['P1', 'P2']], persist: true }
  });
  app2.document.getElementById('clearBtn').dispatch('click');
  assert.equal(app2.sandbox.state.players.length, 0, '清空名单生效');
  assert.deepEqual(plain(app2.sandbox.state.prefs.groups), [], '清空名单后同队配置同步清空');
  assert.deepEqual(JSON.parse(app2.storage.get('bg_team_prefs_v1')).groups, [], '清空结果已落盘');
});

test('11. 动画期间交互锁定测试', () => {
  const app = createApp({ roster: { players: names(6), groupCount: 2 }, prefs: { groups: [], persist: false } });
  const state = app.sandbox.state;
  app.sandbox.startDraw();
  assert.equal(state.animating, true);

  const input = app.document.getElementById('nameInput');
  input.value = 'NewPlayer';
  app.sandbox.handleAdd();
  assert.equal(state.players.length, 6, '动画期间不新增玩家');

  const chips = app.document.getElementById('chips');
  const firstChipName = chips.children[0].children[0].textContent;
  chips.children[0].children[1].dispatch('click');
  assert.equal(state.players.length, 6, '动画期间不移除玩家');

  app.document.getElementById('sampleBtn').dispatch('click');
  assert.equal(state.players.length, 6, '动画期间示例填充不生效');
  app.document.getElementById('clearBtn').dispatch('click');
  assert.equal(state.players.length, 6, '动画期间清空不生效');

  const seg = app.document.getElementById('segGroup');
  const segBtn = seg.children.find((b) => b.textContent === '3 组');
  assert.ok(segBtn, '找到 3 组按钮');
  segBtn.dispatch('click');
  assert.equal(state.groupCount, 2, '动画期间组数不切换');

  const title = app.document.getElementById('mainTitle');
  for (let i = 0; i < 5; i++) title.dispatch('click');
  assert.equal(app.document.getElementById('sheet').classList.contains('show'), false, '动画期间标题点击不打开面板');

  app.runTimers();
  assert.equal(state.animating, false, '动画结束恢复交互');
  assert.equal(state.players.length, 6, '动画后名单保持原样');
  assert.ok(state.players.includes(firstChipName), '动画后玩家仍在名单中');
});

test('12. 剪贴板降级复制测试', () => {
  const app = createApp({ noClipboard: true });
  app.sandbox.state.lastResult = [['甲', '乙'], ['丙', '丁']];
  app.sandbox.copyResult();
  assert.equal(app.execCalls.length, 1, '调用一次复制命令');
  assert.equal(app.execCalls[0], 'copy', '复制命令参数正确');
  assert.equal(app.document.body.children.length, 0, '临时输入框已移除');
  assert.equal(app.document.getElementById('toast').textContent, '已复制分组结果', '成功提示正确');

  const appFail = createApp({ noClipboard: true, execCopyResult: false });
  appFail.sandbox.state.lastResult = [['甲', '乙'], ['丙', '丁']];
  appFail.sandbox.copyResult();
  assert.equal(appFail.document.body.children.length, 0, '失败时临时输入框已移除');
  assert.equal(appFail.document.getElementById('toast').textContent, '复制失败，请手动复制', '失败提示正确');
});

test('13. 静态离线零外链检查', () => {
  assert.ok(!html.includes('type="module"'), '不应有 type=module');
  assert.ok(!/<script[^>]+src=/i.test(html), '不应有外链 script');
  assert.ok(!/<link[^>]+href=/i.test(html), '不应有外链 link');
  assert.ok(!/@import/i.test(html), '不应有 CSS @import');
  assert.ok(!/url\(\s*['"]?https?:/i.test(html), '不应有外部 url');
  assert.ok(html.includes('bg_team_roster_v1'), '应含名单存储键');
  assert.ok(html.includes('bg_team_prefs_v1'), '应含配置存储键');
  assert.ok(html.includes('<title>桌游随机分组</title>'), '标题正确');
  assert.ok(html.includes('<h1 id="mainTitle">桌游随机分组</h1>'), '主标题正确');
  assert.ok(html.includes('user-select: none'), '主标题防选中');
  assert.ok(html.includes('-webkit-tap-highlight-color: transparent'), '主标题点击高亮已屏蔽');
  assert.ok(/\.text-input\s*\{[^}]*font-size:\s*16px/.test(html), '输入框字号为 16px');
  assert.ok(readme.includes('node tests/smoke.test.mjs'), 'README 含本地测试命令');
});

const ms = Number(process.hrtime.bigint() - start) / 1e6;
console.log('\n通过: ' + passCount + ' 组断言，失败: 0，耗时: ' + ms.toFixed(1) + 'ms');
