import test from 'node:test';
import assert from 'node:assert/strict';

async function feature(path, name) {
  const module = await import(path).catch(error => {
    if (error.code === 'ERR_MODULE_NOT_FOUND' && error.message.includes(path.slice(3))) return {};
    throw error;
  });
  assert.equal(typeof module[name], 'function', name + ' must be available');
  return module[name];
}

test('stores palette preferences for Alpha without overwriting the original app settings', async (t) => {
  const keys = new Map([['yutori_palette_settings_v1', 'original layout'], ['yutori_palette_drag_v024', 'original position']]);
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    getItem: (key) => keys.get(key), setItem: (key, value) => keys.set(key, value), removeItem: (key) => keys.delete(key),
  } });
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, 'localStorage', previous);
    else delete globalThis.localStorage;
  });
  const { loadPaletteSettings, loadPalettePosition, savePaletteSettings, savePalettePosition } =
    await import('../alpha-palette-settings.mjs');
  assert.deepEqual(loadPaletteSettings(), { position: 'top-right', size: 'medium', direction: 'horizontal' });
  savePalettePosition({ left: 65, top: 115 });
  assert.deepEqual(loadPalettePosition(), { left: 65, top: 115 });
  const settings = { position: 'bottom-left', size: 'large', direction: 'vertical' };
  assert.equal(savePaletteSettings(settings, { resetPosition: true }), true);
  assert.deepEqual(loadPaletteSettings(), settings);
  assert.equal(loadPalettePosition(), null);
  assert.equal(keys.get('yutori_palette_settings_v1'), 'original layout');
  assert.equal(keys.get('yutori_palette_drag_v024'), 'original position');
});

test('rotating a landscape scan swaps both pixel and paper dimensions', async () => {
  const size = await feature('../alpha-media.mjs', 'pageSize');
  assert.deepEqual(size({width: 1500, height: 1000, mmWidth: 297, mmHeight: 210, rotation: 90}),
    {width: 1000, height: 1500, mmWidth: 210, mmHeight: 297});
});

test('state snapshots separate the image payload from mutable grading data', async () => {
  const split = await feature('../alpha-store.mjs', 'splitImages');
  const join = await feature('../alpha-store.mjs', 'joinImages');
  const input = {templates:[{pages:[{id:'page-1',dataUrl:'data:image/jpeg;base64,YQ=='}]}],sessions:[]};
  const {metadata, images} = split(input);
  assert.equal(metadata.templates[0].pages[0].dataUrl, undefined);
  assert.equal(images.size, 1);
  assert.deepEqual(join(metadata, images), input);
  assert.equal(input.templates[0].pages[0].dataUrl, 'data:image/jpeg;base64,YQ==');
  assert.throws(() => join(metadata, new Map()), /画像/);
});

test('roster accepts pasted tabular data and rejects repeated attendance numbers', async () => {
  const parse = await feature('../alpha-csv.mjs', 'parseRoster');
  assert.deepEqual(parse('出席番号\t氏名\n2\t田中 花\n１\t青木 海'), [
    {no: '1', name: '青木 海'}, {no: '2', name: '田中 花'}
  ]);
  assert.throws(() => parse('1,佐藤\n１,山田'), /重複/);
});

test('results CSV scopes rows, splits criteria, and preserves absence and actual zero', async () => {
  const build = await feature('../alpha-csv.mjs', 'buildResultCsv');
  const template = {pages:[{}], criteria:['知識','思考'],
    regions:[{id:'q1',kind:'answer',page:0,points:3,criterion:'知識'},{id:'q2',kind:'answer',page:0,points:2,criterion:'思考'}]};
  const row = {studentId:'p01',no:'1',name:'青木',confirmed:true,pages:[{}],grades:{q1:{mark:'ng',points:0},q2:{mark:'partial',points:1}}};
  const session = {id:'s1',name:'漢字',year:'2026',term:'2学期',template,cohorts:[{classId:'c1',name:'1組',school:'小学校',grade:'6',rows:[row,{no:'2',name:'坂本',absent:true}]}]};
  const other = {...session,id:'s2',name:'他校',cohorts:[{...session.cohorts[0],school:'他校'}]};
  const csv = build([session,other], {year:'2026',school:'小学校',grade:'6'}).csv.replaceAll('"','');
  assert.match(csv, /クラス,出席番号,氏名/);
  assert.match(csv, /漢字[^\n]*知識[^\n]*思考/);
  assert.match(csv, /1組,1,青木,0,1/);
  assert.match(csv, /1組,2,坂本,欠席,欠席/);
  assert.doesNotMatch(csv, /他校/);
});
test('backup preserves a shared original PDF once alongside rendered pages', async () => {
  const createBackup=await feature('../alpha-store.mjs','createBackup');
  const restoreBackup=await feature('../alpha-store.mjs','restoreBackup');
  const sourcePdf={id:'p-original',name:'原本.pdf',dataUrl:'data:application/pdf;base64,JSVQREY='};
  const pages=[{id:'page-1',dataUrl:'data:image/jpeg;base64,YQ==',sourcePdf},{id:'page-2',dataUrl:'data:image/jpeg;base64,Yg==',sourcePdf}];
  const state={templates:[{id:'t',name:'原本',pages,regions:[]}],classes:[],sessions:[]};
  const file=createBackup(state);
  assert.equal(file.match(/JSVQREY=/g).length,1);
  assert.deepEqual(restoreBackup(file),state);
});

test('restoring a backup applies the original term to linked default terms while preserving manual terms and scores', async () => {
  const { createBackup, restoreBackup } = await import('../alpha-store.mjs');
  const page = { id: 'term-paper', width: 50, height: 50, dataUrl: 'data:image/jpeg;base64,YQ==' };
  const original = { id: 'term-original', name: '架空のテスト', term: '2学期', pages: [page], regions: [] };
  const unrelatedOriginal = { ...original, id: 'different-original', term: '' };
  const grades = { q1: { mark: 'partial', points: 5, notes: [{ kind: 'text', text: '確認済み' }] } };
  const cohort = { classId:'sample', rows: [{ studentId: 'fictional-one', pages: [page], grades }] };
  const snapshot = { ...original, term: '' };
  const record = { id: 'legacy', template: snapshot, term: 'term1', finished: true, finishedAt: 12, cohorts: [cohort] };
  const state = { templates: [original, unrelatedOriginal], classes: [], sessions: [
    record,
    { ...record, id: 'legacy-override', term: '3学期' },
    { ...record, id: 'manual-override', termSource: 'manual' },
    { ...record, id: 'previous-original', term: '前期', template: { ...snapshot, term: '前期' } },
    { ...record, id: 'unrelated', template: unrelatedOriginal },
  ] };
  const restored = restoreBackup(createBackup(state));
  assert.deepEqual(restored.sessions.map(session => session.term), ['2学期', '3学期', 'term1', '2学期', 'term1']);
  assert.equal(restored.sessions[0].template.term, '2学期');
  assert.equal(restored.sessions[0].finished, true);
  assert.equal(restored.sessions[0].finishedAt, 12);
  assert.deepEqual(restored.sessions[0].cohorts[0].rows[0].grades, grades);
  assert.deepEqual(restoreBackup(createBackup(restored)), restored);
});

test('original sharing round-trips one portable original and teacher model without grading or roster data', async () => {
  const { createTemplateShare, readTemplateShare, splitImages } = await import('../alpha-store.mjs');
  const sourcePdf = { id: 'original-pdf', name: '原本.pdf', dataUrl: 'data:application/pdf;base64,JSVQREY=' };
  const modelPdf = { id: 'model-pdf', name: 'お手本.pdf', dataUrl: 'data:application/pdf;base64,SGVsbG8=' };
  const page = (id, dataUrl, pdf, rotation) => ({ id, dataUrl, sourcePdf: pdf, width: 1600, height: 1120,
    mmWidth: 420, mmHeight: 297, rotation });
  const pages = [
    page('front', 'data:image/jpeg;base64,YQ==', sourcePdf, 90),
    page('back', 'data:image/png;base64,Yg==', sourcePdf, 270),
  ];
  const practiceModelPages = [page('teacher-model', 'data:image/webp;base64,Yw==', modelPdf, 180)];
  const bounds = { x: .12, y: .22, w: .28, h: .24 };
  const regions = [
    { id: 'answer', page: 1, kind: 'answer', label: '小問1', ...bounds, points: 5.5, answer: '青空',
      criterion: '知識', practice: true, practiceText: '青空', practiceModelRegion: { page: 0, ...bounds },
      redoProblemId: 'major', redoSubquestionId: 'minor' },
    { id: 'paused', kind: 'answer', page: 0, ...bounds, practiceModelRegion: null },
    { id: 'score', page: 1, kind: 'score', label: '得点範囲', ...bounds, scope: 0, criterion: '知識' },
    { id: 'stats', page: 0, kind: 'stats', ...bounds, scope: 'all' },
  ];
  const redoProblems = [
    { id: 'major', page: 0, label: '表の大問1', ...bounds, criterion: '知識',
      subquestions: [{ id: 'minor', label: '小問1', ...bounds, points: 5.5 }, { id: 'empty', label: '小問2', usePreviousPrompt: true, points: 2 }] },
    { id: 'draft', page: 1, label: '裏の大問2' },
  ];
  const template = { id: 'test', name: '架空の漢字テスト', subject: '国語', grade: '3', criteria: ['知識'],
    criterionOptions: ['知識', '思考'], pages, practiceModelPages, regions, redoProblems };
  const original = { ...template, classes: [{ name: 'PRIVATE-CLASS' }], sessions: [{ name: 'PRIVATE-ANSWERS' }],
    pages: [{ ...pages[0], private: 'PRIVATE-SCAN', sourcePdf: { ...sourcePdf, private: 'PRIVATE-PDF' } }, pages[1]],
    regions: [{ ...regions[0], notes: [{ text: 'PRIVATE-GRADE' }] }, ...regions.slice(1)] };
  const exported = createTemplateShare(original);
  const archive = JSON.parse(exported);
  assert.equal(archive.kind, 'yutori-alpha-template');
  assert.equal(archive.version, 1);
  assert.deepEqual(archive.assets.map(([id]) => id).toSorted(), ['back', 'front', 'teacher-model']);
  assert.doesNotMatch(exported, /sourcePdf|JSVQREY=|SGVsbG8=/);
  assert.doesNotMatch(exported, /PRIVATE-/);

  let nextId = 0;
  const uid = () => 'new-' + ++nextId;
  const first = readTemplateShare(exported, uid);
  const second = readTemplateShare(exported, uid);
  assert.notEqual(first.id, template.id);
  assert.notEqual(first.id, second.id);
  assert.deepEqual(first.regions, regions);
  assert.deepEqual(first.redoProblems, redoProblems);
  assert.deepEqual(first.criteria, template.criteria);
  assert.deepEqual(first.criterionOptions, template.criterionOptions);
  assert.deepEqual(first.pages.map(({ rotation, mmWidth, mmHeight }) => [rotation, mmWidth, mmHeight]), [[90, 420, 297], [270, 420, 297]]);
  assert.deepEqual(first.pages.map(({ dataUrl }) => dataUrl), pages.map(({ dataUrl }) => dataUrl));
  assert.equal(first.practiceModelPages[0].dataUrl, practiceModelPages[0].dataUrl);
  assert.equal(first.practiceModelPages[0].sourcePdf, undefined);
  assert.notEqual(first.practiceModelPages[0].id, practiceModelPages[0].id);
  assert.notEqual(first.pages[0].id, pages[0].id);
  assert.equal(first.pages[0].sourcePdf, undefined);
  assert.equal(splitImages({ templates: [template, first, second] }).images.size, 11);
});

test('original sharing accepts a legacy source without a retained PDF and rejects broken or wrong files', async () => {
  const { createBackup, createTemplateShare, readTemplateShare } = await import('../alpha-store.mjs');
  const template = { id: 'legacy', name: '原本のみ',
    pages: [{ id: 'one', width: 840, height: 1120, dataUrl: 'data:image/jpeg;base64,YQ==' }],
    regions: [{ id: 'older-q', kind: 'answer', page: 0, x: 0, y: 0, w: .3, h: .3, practice: '旧語句' }] };
  const shared = createTemplateShare(template);
  assert.equal(readTemplateShare(shared).name, template.name);
  assert.equal(Object.hasOwn(readTemplateShare(shared), 'answerRegistrationMode'), false);
  assert.equal(readTemplateShare(shared).pages[0].sourcePdf, undefined);
  assert.deepEqual(readTemplateShare(shared).criteria, []);
  assert.equal(readTemplateShare(shared).regions[0].practice, '旧語句');
  assert.equal(Object.hasOwn(readTemplateShare(shared).regions[0], 'practicePrompt'), false);
  assert.throws(() => readTemplateShare('{'), /原本共有ファイル/);
  assert.throws(() => readTemplateShare(createBackup({ templates: [template], classes: [], sessions: [] })), /原本共有ファイル/);
  const broken = [
    archive => { archive.version = 2; },
    archive => { archive.metadata.answerRegistrationMode = 'unknown'; },
    archive => { archive.assets = []; },
    archive => { archive.assets.push(['unexpected', 'data:image/jpeg;base64,Yg==']); },
    archive => { archive.assets.push(archive.assets[0]); },
    archive => { archive.assets[0][1] = 'data:image/jpeg;base64,@bad'; },
    archive => { archive.assets[0][1] = 'data:application/pdf;base64,YQ=='; },
    archive => { archive.metadata.pages[0].width = -2; },
    archive => { archive.metadata.pages[0].$image = 'other'; },
    archive => { archive.metadata.regions = [{ id: 'elsewhere', kind: 'answer', page: 1, x: 0, y: 0, w: .3, h: .3 }]; },
    archive => { archive.metadata.regions = [{ id: 'linked', kind: 'answer', page: 0, x: 0, y: 0, w: .3, h: .3,
      redoProblemId: 'bad' }]; },
  ];
  for (const corrupt of broken) {
    const archive = JSON.parse(shared);
    corrupt(archive);
    assert.throws(() => readTemplateShare(JSON.stringify(archive)), /原本共有ファイル/);
  }
  assert.throws(() => readTemplateShare(shared, () => 'one'), /原本共有ファイル/);
});

test('original sharing and backups preserve the selected answer registration method and both answer forms', async () => {
  const { createBackup, createTemplateShare, readTemplateShare, restoreBackup } = await import('../alpha-store.mjs');
  const bounds = { x: .1, y: .2, w: .3, h: .1 };
  const page = { id: 'worksheet', width: 840, height: 1120, dataUrl: 'data:image/jpeg;base64,YQ==' };
  const modelPage = { ...page, id: 'model', dataUrl: 'data:image/png;base64,Yg==' };
  const original = { id: 'original', name: '架空の英単語テスト', pages: [page], practiceModelPages: [modelPage], regions: [
    { id: 'answer', kind: 'answer', page: 0, ...bounds, answer: 'green tea', practicePrompt: '緑茶',
      practiceModelRegion: { page: 0, ...bounds } },
  ] };

  for (const mode of ['image', 'text']) {
    const template = { ...original, id: mode + '-original', answerRegistrationMode: mode };
    const imported = readTemplateShare(createTemplateShare(template));
    assert.equal(imported.answerRegistrationMode, mode);
    assert.equal(imported.practiceModelPages[0].dataUrl, modelPage.dataUrl);
    assert.deepEqual(imported.regions, template.regions);

    const state = { templates: [original, template], classes: [], sessions: [
      { id: 'grading-record', template, cohorts: [] },
    ] };
    assert.deepEqual(restoreBackup(createBackup(state)), state);
  }
});

test('adjusting a scan carries annotations to the same handwriting', async () => {
  const reproject=await feature('../alpha-media.mjs','reprojectPoint');
  const source={width:1500,height:1000,mmWidth:297,mmHeight:210};
  const changed={...source,rotation:90,shiftX:.08,shiftY:.02};
  const point=reproject(source,changed,.2,.4);
  assert.ok(Math.abs(point.x-.68)<1e-9);
  assert.ok(Math.abs(point.y-.22)<1e-9);
});
test('results export reports old graded questions without a registered criterion', async () => {
  const build=await feature('../alpha-csv.mjs','buildResultCsv');
  const session={id:'old',name:'要確認',year:'2026',template:{pages:[{}],criteria:['知識'],
    regions:[{id:'q',kind:'answer',page:0,points:5,criterion:''}]},cohorts:[{classId:'c',name:'1組',
      school:'小学校',grade:'6',rows:[{no:'1',name:'山田',confirmed:true,pages:[{}],grades:{q:{mark:'ok',points:5}}}]}]};
  assert.throws(()=>build([session],{year:'2026',school:'小学校',grade:'6'}),/観点/);
});
