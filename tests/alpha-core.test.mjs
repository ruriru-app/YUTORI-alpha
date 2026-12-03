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
