import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {existsSync} from 'node:fs';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {once} from 'node:events';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {dirname,extname,resolve,join,sep} from 'node:path';
import {fileURLToPath} from 'node:url';

const app=resolve(dirname(fileURLToPath(import.meta.url)),'..');
const chrome=[
  process.env.YUTORI_ALPHA_CHROME,
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  '/usr/bin/chromium',
].find(path=>path&&existsSync(path));

const types={'.html':'text/html','.mjs':'text/javascript','.js':'text/javascript','.css':'text/css',
  '.svg':'image/svg+xml','.png':'image/png','.webmanifest':'application/manifest+json'};
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function until(fn,description) {
  for (let tries=0;tries<150;tries++) {
    const value=await fn().catch(()=>false);
    if (value) return value;
    await sleep(80);
  }
  throw new Error('Timed out: '+description);
}
function serverForApp() {
  return createServer(async (request,response)=>{
    try {
      const url=new URL(request.url,'http://127.0.0.1');
      if (url.pathname==='/__setup__') {
        response.writeHead(200,{'content-type':'text/html'});
        response.end('<!doctype html><title>Test fixture</title>');
        return;
      }
      const file=resolve(app,url.pathname==='/'?'index.html':'.'+decodeURIComponent(url.pathname));
      if (!file.startsWith(app+sep)) throw new Error('out of scope');
      const data=await readFile(file);
      response.writeHead(200,{'content-type':types[extname(file)] || 'application/octet-stream'});
      response.end(data);
    } catch { response.writeHead(404).end(); }
  });
}
async function tabFor(browser,profile) {
  const port=await until(async()=>Number((await readFile(join(profile,'DevToolsActivePort'),'utf8')).split('\n')[0]),'Chrome');
  const listing=await (await fetch('http://127.0.0.1:'+port+'/json/list')).json();
  const socket=new WebSocket(listing.find(tab=>tab.type==='page').webSocketDebuggerUrl);
  await once(socket,'open');
  let counter=0;
  const waits=new Map();
  socket.addEventListener('message',event=>{
    const result=JSON.parse(event.data);
    const promise=waits.get(result.id);
    if (!promise) return;
    waits.delete(result.id);
    if (result.error) promise.reject(new Error(result.error.message));
    else promise.resolve(result.result);
  });
  return {
    close:()=>socket.close(),
    call(method,params={}) {
      return new Promise((resolve,reject)=>{
        const id=++counter;
        waits.set(id,{resolve,reject});
        socket.send(JSON.stringify({id,method,params}));
      });
    },
  };
}
async function classroomFixture() {
  const {openStore}=await import('/alpha-store.mjs');
  const ctx=document.createElement('canvas');
  ctx.width=630;ctx.height=891;
  const pen=ctx.getContext('2d');
  pen.fillStyle='#fff';pen.fillRect(0,0,630,891);
  pen.fillStyle='#dde8fa';pen.fillRect(44,38,542,74);
  pen.fillStyle='#24344a';pen.font='24px sans-serif';pen.fillText('漢字テスト',70,84);
  pen.strokeStyle='#72839b';pen.lineWidth=3;pen.strokeRect(90,245,400,120);
  pen.fillText('学校の森',118,310);
  const page={width:630,height:891,mmWidth:210,mmHeight:297,dataUrl:ctx.toDataURL('image/jpeg')};
  const copy=id=>({...page,id});
  const template={id:'template',name:'漢字まとめ',grade:'6',subject:'国語',criteria:['知識・技能','思考・判断'],
    pages:[copy('original1'),copy('original2')],regions:[
      {id:'q1',kind:'answer',page:0,label:'1',answer:'森林',practice:'森林',points:5,criterion:'知識・技能',x:.14,y:.274,w:.64,h:.135},
      {id:'q2',kind:'answer',page:1,label:'2',answer:'木立',practice:'木立',points:5,criterion:'思考・判断',x:.14,y:.274,w:.64,h:.135},
      {id:'score1',kind:'score',page:0,label:'知識・技能',criterion:'知識・技能',scope:'',x:.76,y:.045,w:.14,h:.05},
      {id:'stats1',kind:'stats',page:0,label:'集計',x:.13,y:.58,w:.66,h:.13},
      {id:'model1',kind:'model',page:1,label:'模範解答',x:.13,y:.60,w:.66,h:.22},
    ]};
  const alice={studentId:'s1',no:'1',name:'青木 海',confirmed:true,pages:[copy('a1'),copy('a2')],grades:{
    q1:{mark:'ng',points:0,notes:[{kind:'line',x:.23,y:.33,x2:.48,y2:.33}]},q2:{mark:'ok',points:5}}};
  const bob={studentId:'s2',no:'2',name:'高橋 花',confirmed:true,pages:[copy('b1'),copy('b2')],grades:{
    q1:{mark:'ok',points:5},q2:{mark:'ok',points:5}}};
  const cohort={classId:'class',name:'1組',school:'サンプル小学校',grade:'6',
    rows:[alice,bob,{studentId:'s3',no:'3',name:'吉田 陸',absent:true,confirmed:false,pages:[null,null],grades:{}}]};
  const session={id:'session',name:template.name,template:{...template,term:'後期'},year:'2026',term:'後期',grade:'6',subject:template.subject,cohorts:[cohort],createdAt:Date.now(),finished:true};
  const first=await openStore();
  const stale=await openStore();
  const roster={id:'retained-class',name:'架空の1組',school:'サンプル小学校',grade:'6',students:[{id:'s1',no:'1',name:'青木 海'}]};
  await first.save({templates:[{...template,term:'後期'},{...template,id:'other-template',name:'計算テスト',grade:'4',subject:'算数'}],classes:[roster],sessions:[session]});
  try { await stale.save({templates:[],classes:[],sessions:[]}); }
  catch (error) { return error.message; }
  return '';
}

test('Chrome renders blue YUTORIα and downloads multiple-score CSV and print-ready PDF', {skip:!chrome,timeout:45000}, async()=>{
  const profile=await mkdtemp(join(tmpdir(),'yutori-alpha-cdp-'));
  const server=serverForApp();
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const origin=process.env.YUTORI_ALPHA_TEST_ORIGIN || ('http://127.0.0.1:'+server.address().port);
  const child=spawn(chrome,['--headless=new','--disable-gpu','--disable-sync','--no-first-run',
    '--remote-debugging-port=0','--user-data-dir='+profile,'about:blank'],{stdio:'ignore',windowsHide:true});
  let cdp;
  try {
    cdp=await tabFor(child,profile);
    const evaluate=async expression=>{
      const result=await cdp.call('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true,userGesture:true});
      if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
      return result.result.value;
    };
    await cdp.call('Page.enable');
    await cdp.call('Browser.setDownloadBehavior',{behavior:'deny'});
    await cdp.call('Emulation.setDeviceMetricsOverride',{width:1440,height:900,deviceScaleFactor:1,mobile:false});
    await cdp.call('Page.navigate',{url:origin+'/__setup__'});
    if (process.env.YUTORI_ALPHA_TEST_ORIGIN) await cdp.call('Page.navigate',{url:origin+'/'});
    await until(()=>evaluate("location.origin==="+JSON.stringify(origin)+" && document.readyState!=='loading'"),'fixture is on the app origin');
    assert.match(await evaluate('('+classroomFixture.toString()+')()'),/別の画面/);
    await cdp.call('Page.navigate',{url:origin+'/'});
    const waitText=text=>until(()=>evaluate('document.getElementById("workspace")?.innerText.includes('+JSON.stringify(text)+')'),text);
    const click=text=>evaluate('Array.from(document.querySelectorAll("button")).find(el=>el.textContent.trim()==='+JSON.stringify(text)+').click()');
    const check=text=>evaluate('Array.from(document.querySelectorAll("label")).find(el=>el.innerText.trim()==='+JSON.stringify(text)+').querySelector("input").click()');
    const setSelect=(text,value)=>evaluate('(()=>{const select=Array.from(document.querySelectorAll("label")).find(el=>!el.closest("[hidden]") && el.querySelector("span")?.textContent==='+JSON.stringify(text)
      +').querySelector("select");select.value='+JSON.stringify(value)+';select.dispatchEvent(new Event("change",{bubbles:true}));})()');
    await waitText('漢字まとめ');
    assert.match(await evaluate('document.title'), /^YUTORIα v\d+\.\d+\.\d+$/);
    assert.equal(await evaluate("document.querySelector('.pwa-titlebar')"), null);
    const branding=await evaluate("({logo:document.querySelector('.brand img')?.getAttribute('src'),symbol:document.querySelector('link[rel=icon]')?.getAttribute('href')})");
    assert.deepEqual(branding,{logo:'assets/yutori-alpha-logo.svg',symbol:'assets/yutori-alpha-symbol.svg'});
    await until(()=>evaluate("document.querySelector('.brand img').naturalWidth > 0"),'YUTORIα logo');
    const manifest=await evaluate("fetch('manifest.webmanifest').then(response=>response.json())");
    assert.equal(manifest.display,'minimal-ui');
    assert.equal(manifest.display_override,undefined);
    assert.deepEqual(manifest.icons.map(icon=>icon.src).toSorted(),[
      'assets/yutori-alpha-symbol-192.png',
      'assets/yutori-alpha-symbol-512.png',
      'assets/yutori-alpha-symbol.svg',
    ]);
    assert.equal(await evaluate("document.querySelector('.workspace-sidebar').getBoundingClientRect().right < document.querySelector('.workspace-main').getBoundingClientRect().left"), true);
    assert.equal(await evaluate("document.querySelector('.workspace-sidebar #test-grade-filter') !== null"),true);
    await setSelect('学年','4');
    assert.equal(await evaluate("document.querySelector('.workspace-main').innerText.includes('計算テスト') && !document.querySelector('.workspace-main').innerText.includes('漢字まとめ')"),true);
    await click('条件をリセット');
    await waitText('漢字まとめ');
    await setSelect('並び順','term');
    assert.deepEqual(await evaluate("Array.from(document.querySelectorAll('.template-card h2'), title=>title.textContent)"), ['漢字まとめ','計算テスト']);
    await click('原本の設定');
    await waitText('原本を編集');
    const termField="Array.from(document.querySelectorAll('label')).find(label=>label.querySelector('span')?.textContent==='学期').querySelector('select')";
    assert.equal(await evaluate(termField+'.value'),'後期');
    await setSelect('学期','2学期');
    await click('知識・技能 · 得点欄');
    await setSelect('集計するページ','1');
    await click('原本を保存');
    await waitText('漢字まとめ');
    assert.deepEqual(await evaluate("(async()=>{const {openStore}=await import('/alpha-store.mjs'); const record=(await openStore()).state.sessions[0]; const box=record.template.regions.find(region=>region.id==='score1'); return {scope:box.scope,finished:record.finished};})()"),{scope:1,finished:true});
    assert.ok((await evaluate("document.querySelector('[data-alpha-share-original=template]').closest('.template-card').innerText")).includes('2学期'));
    await evaluate("document.querySelector('[data-alpha-share-original=template]').closest('.template-card').querySelector('button.primary').click()");
    await waitText('答案PDFを読み込む');
    assert.equal(await evaluate(termField.replace('学期','学期設定')+'.value'),'2学期');
    await click('テスト一覧');
    await waitText('漢字まとめ');
    await evaluate("document.querySelector('.workspace-sidebar-toggle').click()");
    assert.equal(await evaluate("document.querySelector('.workspace-sidebar-body').hidden"),true);
    await evaluate("document.querySelector('.workspace-sidebar-toggle').click()");
    assert.equal(await evaluate("document.querySelector('.workspace-sidebar-body').hidden"),false);
    await cdp.call('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:1,mobile:true});
    assert.equal(await evaluate("document.querySelector('.brand').getBoundingClientRect().right <= document.querySelector('.header-tools').getBoundingClientRect().left"),true);
    assert.equal(await evaluate("document.querySelector('.workspace-sidebar').getBoundingClientRect().bottom < document.querySelector('.workspace-main').getBoundingClientRect().top"),true);
    await cdp.call('Emulation.setDeviceMetricsOverride',{width:1440,height:900,deviceScaleFactor:1,mobile:false});
    const toolbar = await evaluate("Array.from(document.querySelectorAll('.header-tools button')).map(button => [button.getAttribute('aria-label'), button.querySelector('img')?.getAttribute('src')])");
    assert.deepEqual(toolbar, [
      ['ホーム','assets/yutori-app-icon.svg'],
      ['バックアップ保存','assets/backup.svg'],
      ['各種設定','assets/settings.svg'],
    ]);
    const clickIcon=label=>evaluate('document.querySelector(".header-tools button[aria-label="+JSON.stringify('+JSON.stringify(label)+')+"]").click()');
    await clickIcon('各種設定');
    await waitText('クラス名簿を登録');
    await waitText('バックアップから復元');
    assert.equal(await evaluate("document.querySelector('.workspace-sidebar').innerText.includes('バックアップから復元') && document.querySelector('.workspace-main form') !== null"),true);
    const rosterChoices=await evaluate(`Object.fromEntries(['school','grade','class'].map(key=>{
      const input=document.getElementById('alpha-roster-'+key);
      return [key,Array.from(input?.list?.options || [],option=>option.value)];
    }))`);
    assert.deepEqual(rosterChoices,{school:['サンプル小学校'],grade:['6'],class:['架空の1組']});
    assert.equal(await evaluate("document.querySelector('#alpha-roster-grade + .roster-grade-suffix')?.textContent"),'年');
    await clickIcon('ホーム');
    await waitText('漢字まとめ');
    assert.equal(await evaluate("document.querySelector('.workspace-main input[type=file]')?.accept.includes('.yutori-original')"),true);
    assert.equal(await evaluate("getComputedStyle(document.documentElement).getPropertyValue('--accent').trim()"),'#8bb7e8');
    if (process.env.YUTORI_ALPHA_SCREENSHOT) {
      const shot=await cdp.call('Page.captureScreenshot',{format:'png'});
      await writeFile(process.env.YUTORI_ALPHA_SCREENSHOT,Buffer.from(shot.data,'base64'));
    }
    await evaluate("window.capture=[]; const make=URL.createObjectURL.bind(URL); URL.createObjectURL=blob=>{capture.push(blob);return make(blob)};");
    await clickIcon('バックアップ保存');
    await until(()=>evaluate("capture.some(blob=>blob.type==='application/json')"),'header backup download');
    const backup=JSON.parse(await evaluate("capture.find(blob=>blob.type==='application/json').text()"));
    assert.equal(backup.kind,'yutori-alpha-backup');
    assert.equal(backup.metadata.templates[0].name,'漢字まとめ');
    await evaluate("[...document.querySelectorAll('.template-card')].find(card=>card.querySelector('h2')?.textContent==='漢字まとめ').querySelector('[data-alpha-share-original]').click()");
    await until(()=>evaluate("capture.filter(blob=>blob.type==='application/json').length===2"),'original-only share download');
    const originalShare=JSON.parse(await evaluate("capture.filter(blob=>blob.type==='application/json')[1].text()"));
    assert.equal(originalShare.kind,'yutori-alpha-template');
    assert.equal(originalShare.metadata.name,'漢字まとめ');
    assert.equal(originalShare.metadata.term,'2学期');
    assert.deepEqual(originalShare.assets.map(([id])=>id).toSorted(),['original1','original2']);
    await click('採点');
    assert.equal(await evaluate("document.querySelector('.workspace-main').innerText.includes('答案の読み込みと採点')"),false);
    await click('終了した採点を確認する');
    await setSelect('年度','');
    await setSelect('学期','');
    assert.equal(await evaluate("document.querySelector('.alpha-grading-entry-menu [aria-pressed=true]').textContent"),'終了した採点を確認する');
    assert.deepEqual(await evaluate("Array.from(document.querySelector('.alpha-grading-filter-fields').children, row=>row.querySelector('span')?.textContent ?? row.textContent)"),
      ['年度','学校','学年','学期','クラス','教科','テスト名検索','条件をリセット']);
    assert.equal(await evaluate("document.querySelector('.alpha-grading-results-controls label > span').textContent"),'並び順');
    assert.equal(await evaluate("document.querySelector('[data-grading-filter=school] .alpha-grading-filter-options').textContent"),'サンプル小学校');
    await evaluate("const search=document.querySelector('.alpha-grading-catalog-filters input[type=search]');search.value='漢字';search.dispatchEvent(new Event('input'));");
    await click('採点を再開する');
    assert.equal(await evaluate("document.querySelectorAll('[data-alpha-grade-session]').length"),0);
    await click('終了した採点を確認する');
    await setSelect('年度','');
    await setSelect('学期','');
    assert.equal(await evaluate("document.querySelector('.alpha-grading-catalog-filters input[type=search]').value"),'漢字');
    await evaluate("Array.from(document.querySelectorAll('[data-alpha-class-row=class] button')).find(button=>button.textContent==='採点').click()");
    assert.equal(await evaluate("Boolean(document.querySelector('.workspace-main .grade-tabs [aria-selected=true]') && document.querySelector('.workspace-main .grade-initial-points input') && document.querySelector('.workspace-main .grade-column-setting select') && document.querySelector('.workspace-main .grade-grid'))"),true);
    assert.equal(await evaluate("Array.from(document.querySelectorAll('.grade-tabs [role=tab]')).at(-1).textContent"),'結果の確認');
    await click('結果の確認');
    await waitText('採点完了人数');
    const shownResults=await evaluate("Array.from(document.querySelectorAll('#alpha-grade-results tbody tr'), row=>row.textContent)");
    assert.equal(shownResults.length,3);
    assert.match(shownResults[0],/青木 海.*×.*○/);
    assert.match(shownResults[2],/吉田 陸.*欠席/);
    assert.equal(await evaluate("document.querySelector('#alpha-grade-answers').hidden"),true);
    await setSelect('並び順','score');
    assert.match(await evaluate("document.querySelector('#alpha-grade-results tbody tr').textContent"),/高橋 花/);
    await click('採点へ戻る');
    assert.equal(await evaluate("document.querySelector('#alpha-grade-answers').hidden"),false);
    await click('結果出力');
    await waitText('CSVプレビュー');
    assert.equal(await evaluate("document.querySelector('.workspace-sidebar').innerText.includes('テストとクラスを選択') && document.querySelector('.workspace-main').innerText.includes('CSVプレビュー')"),true);
    await click('CSVを保存');
    const csv=await evaluate("capture.find(blob=>blob.type.startsWith('text/csv')).text()");
    assert.match(csv, /知識・技能 2学期.*思考・判断 2学期/);
    assert.match(csv, /"1組",1,"青木 海",0,5/);
    assert.match(csv, /"1組",3,"吉田 陸","欠席","欠席"/);
    await click('個票出力');
    await click('返却用PDFを作成');
    await waitText('用紙と面付け');
    assert.equal(await evaluate("document.querySelector('.workspace-sidebar .return-settings') !== null && document.querySelector('.workspace-main .return-preview') !== null"),true);
    await cdp.call('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:1,mobile:true});
    assert.equal(await evaluate(`(() => {
      const panel = document.querySelector('.return-preview').getBoundingClientRect();
      const controls = document.querySelector('.return-preview-heading').getBoundingClientRect();
      const pages = document.querySelector('.return-page-nav');
      const pageRight = pages.getBoundingClientRect().right;
      return controls.right <= panel.right && document.documentElement.scrollWidth <= innerWidth
        && [...pages.querySelectorAll('button')].every(button => button.getBoundingClientRect().right <= pageRight);
    })()`), true);
    await cdp.call('Emulation.setDeviceMetricsOverride',{width:1440,height:900,deviceScaleFactor:1,mobile:false});
    const previewLabel=()=>evaluate("document.querySelector('.return-stage canvas')?.getAttribute('aria-label')");
    const selectedSide=()=>evaluate("document.querySelector('[data-alpha-return-side][aria-pressed=true]')?.dataset.alphaReturnSide");
    const pickPreviewStudent=async name=>{
      await evaluate("document.querySelector('[data-alpha-return-student-picker] summary').click()");
      assert.equal(await evaluate("document.querySelector('[data-alpha-return-student-picker]').open"),true);
      await evaluate("[...document.querySelectorAll('[data-alpha-return-student]')].find(button=>button.textContent.includes("+JSON.stringify(name)+")).click()");
      assert.equal(await evaluate("document.querySelector('[data-alpha-return-student-picker]').open"),false);
    };
    await until(async()=>/青木 海/.test(await previewLabel()),'first selected pupil preview');
    assert.equal(await selectedSide(),'1');
    assert.deepEqual(await evaluate("Array.from(document.querySelectorAll('[data-alpha-return-side]'),button=>button.textContent)"),['1ページ目','2ページ目']);
    await pickPreviewStudent('高橋 花');
    await until(async()=>/高橋 花/.test(await previewLabel()),'second pupil selected in accordion');
    await evaluate("document.querySelector('[data-alpha-return-side=\"2\"]').click()");
    assert.equal(await selectedSide(),'2');
    await until(async()=>/高橋 花.*2/.test(await previewLabel()),'second pupil backside canvas');
    await pickPreviewStudent('青木 海');
    assert.equal(await selectedSide(),'2');
    await until(async()=>/青木 海.*2/.test(await previewLabel()),'same backside after switching pupils');
    assert.equal(await evaluate("document.querySelectorAll('[data-alpha-return-students] input:checked').length"),2);
    await click('すべて解除');
    assert.equal(await evaluate("document.querySelector('[data-alpha-return-student-picker]').hidden"),true);
    assert.equal(await evaluate("document.querySelectorAll('[data-alpha-return-side]').length"),0);
    await click('すべて選択');
    assert.equal(await selectedSide(),'1');
    const returnOption = (group, value) => '[data-alpha-return-' + group + '="' + value + '"]';
    const chooseReturn = (group, value) => evaluate('document.querySelector(' + JSON.stringify(returnOption(group, value)) + ').click()');
    const activeReturn = group => evaluate(
      'document.querySelector("[data-alpha-return-' + group + '][aria-pressed=true]")?.getAttribute("data-alpha-return-' + group + '")');
    assert.deepEqual(await evaluate("Array.from(document.querySelectorAll('[data-alpha-return-paper]'),button=>button.textContent)"), ['A3', 'B4', 'A4', 'B5']);
    assert.equal(await activeReturn('layout'), 'duplex');
    assert.equal(await activeReturn('paper'), 'A4');
    assert.equal(await activeReturn('orientation'), 'portrait');
    await chooseReturn('paper', 'B5');
    assert.equal(await activeReturn('paper'), 'B5');
    await chooseReturn('layout', 'two-up');
    assert.equal(await activeReturn('paper'), 'A4');
    assert.equal(await activeReturn('orientation'), 'landscape');
    await chooseReturn('orientation', 'portrait');
    assert.equal(await activeReturn('orientation'), 'portrait');
    await chooseReturn('layout', 'duplex');
    assert.equal(await activeReturn('paper'), 'B5');
    await chooseReturn('layout', 'two-up');
    assert.equal(await activeReturn('orientation'), 'portrait');
    await chooseReturn('orientation', 'landscape');
    assert.deepEqual(await evaluate("Array.from(document.querySelectorAll('[data-alpha-return-side]'),button=>button.textContent)"),['1ページ目']);
    await check('模範解答を載せる');
    await check('設問別正答率を載せる');
    await click('返却用PDFを保存');
    await until(()=>evaluate("capture.filter(blob=>blob.type==='application/pdf').length===1"),'two-up PDF');
    const twoUpPdf = await evaluate("capture.filter(blob=>blob.type==='application/pdf')[0].text()");
    assert.match(twoUpPdf, /\/Count 2\b/);
    assert.match(twoUpPdf, /\/MediaBox \[0 0 841\.89 595\.276\]/);
    await check('漢字練習を裏面に付ける');
    assert.equal(await evaluate("Array.from(document.querySelectorAll('.return-settings label')).find(element=>element.querySelector('span')?.textContent.trim()==='書字方向')?.querySelector('select')?.value"),'vertical');
    const practiceSettings=await evaluate("(()=>{const values={}; for(const [label,value] of [['マスの大きさ（mm）','10'],['語句ごとの練習回数','3']]) {const field=[...document.querySelectorAll('.return-settings label')].find(element=>element.querySelector('span')?.textContent.trim()===label)?.querySelector('input[type=number]'); if(!field||field.closest('[hidden]')) continue; field.value=value;field.dispatchEvent(new Event('input',{bubbles:true}));field.dispatchEvent(new Event('change',{bubbles:true}));values[label]=field.value;}return values;})()");
    assert.deepEqual(practiceSettings,{'マスの大きさ（mm）':'10','語句ごとの練習回数':'3'});
    await click('返却用PDFを保存');
    await until(()=>evaluate("capture.filter(blob=>blob.type==='application/pdf').length===2"),'kanji practice PDF');
    const practicePdf=await evaluate("capture.filter(blob=>blob.type==='application/pdf')[1].text()");
    assert.match(practicePdf,/^%PDF/);
    assert.match(practicePdf,/\/Count 4\b/);
    assert.equal(await evaluate("(async()=>{ const pdf=capture.filter(blob=>blob.type==='application/pdf')[1]; const file=new File([pdf],'retained.pdf',{type:'application/pdf'}); const media=await import('/alpha-media.mjs'); const pages=await media.readPdf(file); return pages.length===4 && pages.every(page=>page.sourcePdf===pages[0].sourcePdf) && pages[0].sourcePdf.name==='retained.pdf' && pages[0].sourcePdf.dataUrl.startsWith('data:application/pdf;base64,'); })()"), true);
    await evaluate("(async()=>{ const {openStore}=await import('/alpha-store.mjs'); const fixture=await openStore(); const state=fixture.state; const original=state.sessions[0]; original.createdAt='2026-12-02T02:00:00.000Z'; const duplicate=structuredClone(original); duplicate.id='duplicate-session'; duplicate.createdAt='2026-12-02T03:00:00.000Z'; state.sessions.push(duplicate); await fixture.save(state); })()");
    await cdp.call('Page.reload');
    await waitText('漢字まとめ');
    await click('採点');
    await click('終了した採点を確認する');
    await setSelect('年度','');
    await setSelect('学期','');
    assert.deepEqual(await evaluate("[...document.querySelectorAll('[data-alpha-grade-session] time')].map(el=>el.dateTime)"),
      ['2026-12-02T03:00:00.000Z','2026-12-02T02:00:00.000Z']);

    await evaluate("window.confirm=text=>{window.deletePrompt=text;return false;}; document.querySelector('[data-alpha-delete-session=duplicate-session]').click();");
    assert.match(await evaluate("window.deletePrompt"), /漢字まとめ[\s\S]*作成日時[\s\S]*答案・点数・注釈[\s\S]*個票・成績処理用CSV/);
    assert.equal(await evaluate("document.querySelectorAll('[data-alpha-delete-session]').length"),2);
    await evaluate("(async()=>{const {openStore}=await import('/alpha-store.mjs'); const newer=await openStore(); await newer.save(newer.state);})()");
    await evaluate("window.confirm=()=>true; document.querySelector('[data-alpha-delete-session=duplicate-session]').click();");
    await until(()=>evaluate("document.querySelector('#site-toast').textContent.includes('採点記録を削除できませんでした')"),'failed deletion stays recoverable');
    assert.equal(await evaluate("document.querySelectorAll('[data-alpha-delete-session]').length"),2);

    await cdp.call('Page.reload');
    await waitText('漢字まとめ');
    await click('採点');
    await click('終了した採点を確認する');
    await setSelect('年度','');
    await setSelect('学期','');
    await setSelect('年度','2026');
    await evaluate("window.confirm=()=>true; document.querySelector('[data-alpha-delete-session=duplicate-session]').click();");
    await until(()=>evaluate("!document.querySelector('[data-alpha-delete-session=duplicate-session]')"),'selected assessment deleted');
    assert.deepEqual(await evaluate("(async()=>{const {openStore}=await import('/alpha-store.mjs'); const {state}=await openStore(); return {sessions:state.sessions.map(s=>s.id), originals:state.templates.map(t=>t.id), classes:state.classes.map(c=>c.id), preserved:state.sessions[0].cohorts[0].rows[0].pages[0].dataUrl.startsWith('data:image/'), year:[...document.querySelectorAll('.alpha-grading-catalog-filters label')].find(el=>el.querySelector('span')?.textContent==='年度').querySelector('select').value};})()"),
      {sessions:['session'], originals:['template','other-template'], classes:['retained-class'], preserved:true, year:'2026'});
    await click('個票出力');
    await waitText('返却用PDFを作成');
    assert.equal(await evaluate("[...document.querySelectorAll('#workspace button')].filter(b=>b.textContent==='返却用PDFを作成').length"),1);
    await evaluate(`(async()=>{
      const {openStore}=await import('/alpha-store.mjs');
      const fixture=await openStore();
      const session=fixture.state.sessions[0];
      const second=structuredClone(session.cohorts[0]);
      second.rows.push(
        {studentId:'s4',no:'4',name:'川村 紬',absent:true,confirmed:false,pages:[null,null],grades:{}},
        {studentId:'s5',no:'5',name:'森 奏',absent:true,confirmed:false,pages:[null,null],grades:{}},
      );
      session.cohorts.push({...second,classId:'class-2',name:'2組'});
      await fixture.save(fixture.state);
    })()`);
    await cdp.call('Page.reload');
    await waitText('漢字まとめ');
    await click('採点');
    await click('終了した採点を確認する');
    await setSelect('年度','');
    await setSelect('学期','');
    assert.equal(await evaluate("document.querySelector('[data-alpha-grade-selected]')?.disabled"),false);
    assert.equal(await evaluate("document.querySelector('[data-alpha-late-answers=class]')?.disabled"),false);
    assert.deepEqual(await evaluate("Array.from(document.querySelectorAll('[data-alpha-select-class]'), input=>input.checked)"),[true,true]);
    assert.deepEqual(await evaluate("Array.from(document.querySelector('.grade-session-card-actions').children,item=>item.textContent)"),
      ['クラスを追加','選択クラスを採点']);
    assert.deepEqual(await evaluate("Array.from(document.querySelector('.grade-session-class-actions').children,item=>item.textContent)"),
      ['確認と修正','採点','答案を追加']);
    assert.equal(await evaluate("Boolean(document.querySelector('.grade-session-card-head [data-alpha-delete-session]') && document.querySelector('.grade-session-card-foot button'))"),true);
    const cardButtonSizes=await evaluate(`(()=>{
      const card=document.querySelector('.grade-session-card');
      const buttons=[...card.querySelectorAll('.grade-session-card-head button, .grade-session-card-actions button, .grade-session-class-actions button, .grade-session-card-foot button')];
      return [...new Set(buttons.map(button=>{ const css=getComputedStyle(button); return [css.fontSize,css.padding,button.getBoundingClientRect().height].join('|'); }))];
    })()`);
    assert.equal(cardButtonSizes.length,1);
    const absenceLayout = classId=>evaluate(`(()=>{
      const names=document.querySelector('[data-alpha-absent-students=${classId}]');
      const line=names.previousElementSibling;
      return {
        names:[...names.querySelectorAll('li')].map(entry=>entry.textContent),
        below:names.getBoundingClientRect().top>=line.getBoundingClientRect().bottom,
        inside:names.getBoundingClientRect().right<=line.getBoundingClientRect().right,
      };
    })()`);
    assert.deepEqual(await absenceLayout('class'),{names:['3番 吉田 陸'],below:true,inside:true});
    const longList={names:['3番 吉田 陸','4番 川村 紬','5番 森 奏'],below:true,inside:true};
    assert.deepEqual(await absenceLayout('class-2'),longList);
    await cdp.call('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:1,mobile:false});
    assert.deepEqual(await absenceLayout('class-2'),longList);
    await cdp.call('Emulation.setDeviceMetricsOverride',{width:1440,height:900,deviceScaleFactor:1,mobile:false});
    await evaluate("document.querySelectorAll('[data-alpha-select-class]').forEach(input=>input.click())");
    assert.equal(await evaluate("document.querySelector('[data-alpha-grade-selected]')?.disabled"),true);
    await click('採点を再開する');
    await click('終了した採点を確認する');
    assert.deepEqual(await evaluate("Array.from(document.querySelectorAll('[data-alpha-select-class]'), input=>input.checked)"),[false,false]);
    await evaluate("document.querySelectorAll('[data-alpha-select-class]').forEach(input=>input.click())");
    await click('選択クラスを採点');
    await waitText('1組・2組');
    assert.deepEqual(await evaluate("Array.from(document.querySelectorAll('[data-alpha-grade-class]'),group=>group.dataset.alphaGradeClass)"),['class','class-2']);
    await click('テスト一覧');
    await waitText('漢字まとめ');
    await evaluate(`(() => {
      const duplicate=document.querySelector('[data-alpha-duplicate-template="template"]');
      duplicate.click();
      duplicate.click();
    })()`);
    await waitText('漢字まとめ（複製）');
    assert.equal(await evaluate("document.querySelector('.workspace-main').dataset.view"), 'templates');
    assert.equal(await evaluate(`[...document.querySelectorAll('.template-card h2')].filter(title=>title.textContent==='漢字まとめ（複製）').length`), 1);
    const copied=await evaluate(`(async()=>{
      const {openStore}=await import('/alpha-store.mjs');
      const {state}=await openStore();
      const duplicate=state.templates.find(test=>test.name==='漢字まとめ（複製）');
      return {id:duplicate.id, sourceName:state.templates.find(test=>test.id==='template').name,
        points:duplicate.regions.find(region=>region.id==='q1').points,
        hasCopiedGrading:state.sessions.some(record=>record.template.id===duplicate.id)};
    })()`);
    assert.notEqual(copied.id, 'template');
    assert.deepEqual({sourceName:copied.sourceName, points:copied.points, hasCopiedGrading:copied.hasCopiedGrading},
      {sourceName:'漢字まとめ', points:5, hasCopiedGrading:false});
    await evaluate(`document.querySelector('[data-alpha-edit-template="${copied.id}"]').click()`);
    await until(()=>evaluate("Boolean(document.querySelector('[data-alpha-replace-original-pdf]'))"), 'a saved copy can replace its original PDF');
    await click('テスト一覧');
    const hasSourceCard=()=>evaluate("Boolean(document.querySelector('[data-alpha-template-card=template]'))");
    await until(hasSourceCard,'original test is visible');
    assert.equal(await evaluate(`(() => {
      const card=document.querySelector('[data-alpha-template-card=template]');
      const duplicate=card.querySelector('[data-alpha-duplicate-template]').getBoundingClientRect();
      const share=card.querySelector('[data-alpha-share-original]').getBoundingClientRect();
      const title=card.querySelector('h2');
      const heading=title.getBoundingClientRect();
      const firstLineBottom=heading.top+parseFloat(getComputedStyle(title).lineHeight);
      const remove=card.querySelector('[data-alpha-delete-template]').getBoundingClientRect();
      return duplicate.top===share.top && duplicate.right<share.left && heading.right<remove.left
        && remove.height<duplicate.height && remove.top<heading.top
        && Math.abs(remove.bottom-firstLineBottom)<=4;
    })()`),true);
    await evaluate("document.querySelector('[data-alpha-hide-template=template]').click()");
    await until(()=>evaluate("Boolean(document.querySelector('[data-alpha-hidden-templates][open] [data-alpha-restore-template=template]'))"),
      'hidden original is listed beneath the filters');
    assert.equal(await hasSourceCard(),false);
    await until(()=>evaluate('Boolean(navigator.serviceWorker.controller)'), 'offline cache');
    await cdp.call('Network.enable');
    await cdp.call('Network.emulateNetworkConditions',{offline:true,latency:0,downloadThroughput:0,uploadThroughput:0});
    await cdp.call('Page.reload');
    await waitText('漢字まとめ（複製）');
    assert.equal(await hasSourceCard(),false);
    await evaluate(`document.querySelector('[data-alpha-hidden-templates] summary').click();
      document.querySelector('[data-alpha-restore-template=template]').click()`);
    await until(hasSourceCard,'restored original is visible');
    assert.equal(await evaluate("Boolean(document.querySelector('[data-alpha-restore-template=template]'))"),false);
    await evaluate(`window.confirm=text=>{window.originalDeletePrompt=text;return false;};
      document.querySelector('[data-alpha-delete-template=template]').click()`);
    assert.match(await evaluate('window.originalDeletePrompt'),/原本を削除しますか.*[\s\S]*採点記録は残ります/);
    assert.equal(await hasSourceCard(),true);
    const storedGrading=()=>evaluate(`(async()=>{
      const {openStore}=await import('/alpha-store.mjs');
      const {state}=await openStore();
      return JSON.stringify({cohorts:state.sessions.map(session=>session.cohorts),classes:state.classes});
    })()`);
    const gradingBefore=await storedGrading();
    await evaluate("window.confirm=()=>true; document.querySelector('[data-alpha-delete-template=template]').click()");
    await until(async()=>!await hasSourceCard(),'confirmed deletion removes the original card');
    assert.equal(await storedGrading(),gradingBefore);
    await cdp.call('Page.reload');
    await waitText('漢字まとめ（複製）');
    assert.equal(await hasSourceCard(),false);
  } finally {
    cdp?.close();
    child.kill();
    await Promise.race([once(child,'exit'),sleep(600)]);
    server.closeAllConnections();
    await new Promise(resolve=>server.close(resolve));
    if (dirname(profile)===tmpdir()) await rm(profile,{recursive:true,force:true,maxRetries:3,retryDelay:100}).catch(()=>{});
  }
});
