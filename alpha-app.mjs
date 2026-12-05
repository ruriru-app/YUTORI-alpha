import './alpha-version.js';
import {checkForAppUpdate} from './alpha-update.mjs';
import * as media from './alpha-media.mjs';
import {openStore,createBackup,restoreBackup,createTemplateShare,readTemplateShare} from './alpha-store.mjs';
import {groupScope,listScopes,buildResultCsv} from './alpha-csv.mjs';
import {formatRoster,parseRoster,preserveRosterReading,updateRosterReadings} from './alpha-roster.mjs';
import {renderTemplate,renderNewSession,renderAssignments,renderLateAnswers,lateEligibleRows} from './alpha-import.mjs';
import {renderGrade,questionRegions,studentResult} from './alpha-grading.mjs';
import {renderIndividual} from './alpha-return.mjs';
import {renderScoreScopeSettings} from './alpha-score-settings.mjs';
import {renderCriteriaSync} from './alpha-criteria-sync.mjs';
import {loadPaletteSettings,paletteSettingFields,savePaletteSettings} from './alpha-palette-settings.mjs';
import {annotationStampMaxLength,loadAnnotationStamps,saveAnnotationStamps} from './alpha-stamp-settings.mjs';

const workspace=document.getElementById('workspace');
const toast=document.getElementById('site-toast');
let toastTimer;
let store;
let state;
let pendingRecordChange;
const selectedGradingClasses=new Map();

function el(tag,attrs={},...children) {
  const node=document.createElement(tag);
  for (const child of children.flat(Infinity)) {
    if (child!==null && child!==undefined && child!==false) node.append(child instanceof Node ? child : String(child));
  }
  for (const [name,value] of Object.entries(attrs || {})) {
    if (value===null || value===undefined || value===false) continue;
    if (name.startsWith('on') && typeof value==='function') node.addEventListener(name.slice(2).toLowerCase(),value);
    else if (name==='class' || name==='className') node.className=value;
    else if (name==='style' && typeof value==='object') Object.assign(node.style,value);
    else if (name==='dataset') Object.assign(node.dataset,value);
    else if (name==='value' || (typeof value==='boolean' && name in node)) node[name]=value;
    else node.setAttribute(name,value===true?'':String(value));
  }
  return node;
}

function message(text,isError=false) {
  toast.hidden=false;
  toast.classList.toggle('error',Boolean(isError));
  toast.textContent=String(text);
  clearTimeout(toastTimer);
  toastTimer=setTimeout(() => { toast.hidden=true; },isError?9000:3500);
}

function download(data,name,type) {
  const url=URL.createObjectURL(new Blob([data],{type}));
  const link=el('a',{href:url,download:name});
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(()=>URL.revokeObjectURL(url),10_000);
}

const button=(name,onclick,attributes={})=>el('button',{type:'button',onclick,...attributes},name);
const field=(name,control)=>el('label',{class:'field'},el('span',{},name),control);
const badge=text=>el('span',{class:'badge'},text);
const fieldInput=(placeholder,value='')=>el('input',{type:'text',placeholder,value});
const empty=(title,description)=>el('section',{class:'panel empty-state'},el('h2',{},title),el('p',{class:'muted'},description));
const heading=(title,description,...actions)=>el('header',{class:'page-heading'},el('div',{},el('h1',{},title),
  description?el('p',{},description):null),actions.length?el('div',{class:'toolbar'},actions):null);
const uid=()=>crypto.randomUUID();

const sortLabels=new Intl.Collator('ja',{numeric:true});
const gradeText=grade=>/^\d+$/.test(grade)?grade+'年':grade;
const valuesOf=values=>Array.from(new Set(values.filter(Boolean).map(String))).sort(sortLabels.compare);
const optionsOf=(items,attributes={})=>el('select',attributes,items.map(([value,label])=>el('option',{value},label)));
const allOptions=(values,display=value=>value,attributes={})=>optionsOf(
  [['','すべて'],...valuesOf(values).map(value=>[value,display(value)])],attributes);

function renderTemplates({root,sidebar}) {
  const fileInput=el('input',{type:'file',accept:'.yutori-original,application/json',hidden:true,'data-alpha-original-file':''});
  const importOriginal=button('原本共有ファイルを取り込む',()=>fileInput.click(),{'data-alpha-import-original':''});
  fileInput.addEventListener('change',async()=>{
    const file=fileInput.files[0];
    if (!file) return;
    fileInput.value='';
    importOriginal.disabled=true;
    try {
      const original=readTemplateShare(await file.text(),uid);
      if (pendingRecordChange) await pendingRecordChange;
      if (!root.isConnected) return;
      const owner=state;
      const templates=[...owner.templates,original];
      pendingRecordChange=Promise.resolve().then(()=>store.save({...owner,templates})).then(()=>{
        owner.templates=templates;
        return true;
      },error=>{
        message('原本共有ファイルを保存できませんでした。'+(error.message || ''),true);
        return false;
      }).finally(()=>{pendingRecordChange=null;});
      if (!await pendingRecordChange) return;
      if (root.isConnected) go('templates');
      message('「'+original.name+'」をテスト一覧に追加しました。');
    } catch(error) {
      message(error.message || '原本共有ファイルを読み込めませんでした。',true);
    } finally { importOriginal.disabled=false; }
  });
  root.append(heading('テスト一覧','未記入の原本PDFを登録し、解答欄と配点を設定します。',
    button('＋ 原本PDFを登録',()=>go('template'),{class:'primary'}),importOriginal),fileInput);
  const grade=allOptions(state.templates.map(test=>test.grade),gradeText,{id:'test-grade-filter'});
  const subject=allOptions(state.templates.map(test=>test.subject));
  const order=optionsOf([['recent','登録日の新しい順'],['grade','学年順'],['subject','教科順']]);
  const list=el('div',{class:'stack'});
  function refresh() {
    const tests=state.templates.toReversed().filter(test=>
      (!grade.value || String(test.grade)===grade.value) && (!subject.value || test.subject===subject.value));
    if (order.value==='grade' || order.value==='subject') {
      tests.sort((a,b)=>sortLabels.compare(String(a[order.value] || ''),String(b[order.value] || '')));
    }
    if (!tests.length) {
      list.replaceChildren(state.templates.length?empty('条件に合うテストがありません','絞り込み条件を変更してください。'):
        empty('登録したテストがありません','市販テストのスキャンや、Wordから書き出した印刷用PDFを登録できます。'));
      return;
    }
    const cards=tests.map(test=>{
      const questions=questionRegions(test);
      const points=questions.reduce((sum,q)=>sum+Number(q.points),0);
      return el('article',{class:'card template-card'},
        el('h2',{},test.name),
        el('div',{class:'toolbar'},[test.subject,gradeText(test.grade),test.pages.length+'ページ',questions.length+'問',points+'点']
          .filter(Boolean).map(badge)),
        el('div',{class:'toolbar'},
          button('採点を始める',()=>go('newSession',{templateId:test.id}),{class:'primary',disabled:!questions.length}),
          button('原本の設定',()=>go('template',{id:test.id})),
          state.sessions.some(session=>session.template.id===test.id)?
            button('採点記録に観点を反映',()=>go('criteriaSync',{templateId:test.id}),{'data-alpha-apply-original-criteria':test.id}):null,
          button('原本共有ファイルを保存',()=>saveSharedOriginal(test),{
            'data-alpha-share-original':test.id,'aria-label':'「'+test.name+'」の原本共有ファイルを保存',
          })));
    });
    list.replaceChildren(el('div',{class:'grid template-grid'},cards));
  }
  for (const input of [grade,subject,order]) input.addEventListener('change',refresh);
  sidebar.append(el('section',{class:'panel stack'},
    field('学年',grade),field('教科',subject),field('並び順',order),
    button('条件をリセット',()=>{grade.value='';subject.value='';order.value='recent';refresh();})));
  root.append(list);
  refresh();
}

function saveSharedOriginal(template) {
  try {
    const safeName=template.name.trim().replace(/[<>:"/\\|?*\x00-\x1f]/g,'_').slice(0,90) || '原本';
    download(createTemplateShare(template),'YUTORIα_'+safeName+'.yutori-original','application/json');
    message('原本共有ファイルを保存しました。');
  } catch(error) {
    message(error.message || '原本共有ファイルを保存できませんでした。',true);
  }
}

function sessionFilters(sidebar, root, entries, {withStatus=false}={}) {
  const year=allOptions(entries.map(({session})=>session.year),value=>value+'年度');
  const grade=allOptions(entries.map(({session})=>session.grade),gradeText);
  const status=withStatus?allOptions(['採点途中','採点済み']):null;
  const noMatches=el('p',{class:'panel muted',hidden:true},'条件に合う採点データがありません。');
  if (entries.length) root.append(noMatches);
  if (!entries.length) {
    for (const input of [year,grade,status].filter(Boolean)) input.disabled=true;
  }
  function refresh() {
    for (const {session,card} of entries) {
      card.hidden=Boolean(
        (year.value && String(session.year)!==year.value) ||
        (grade.value && String(session.grade)!==grade.value) ||
        (status?.value && (session.finished?'採点済み':'採点途中')!==status.value));
    }
    noMatches.hidden=!entries.length || entries.some(({card})=>!card.hidden);
    for (const input of [year,grade,status].filter(Boolean)) input.disabled=!entries.length;
  }
  for (const input of [year,grade,status].filter(Boolean)) input.addEventListener('change',refresh);
  sidebar.append(el('section',{class:'panel stack'},el('h3',{},'絞り込み'),
    field('年度',year),field('学年',grade),status?field('採点の状態',status):null,
    button('条件をリセット',()=>{year.value='';grade.value='';if(status) status.value='';refresh();})));
  return refresh;
}

const sessionDateFormat=new Intl.DateTimeFormat('ja-JP',{
  year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23',
});

function sessionCreation(createdAt) {
  if (typeof createdAt!=='number' && typeof createdAt!=='string') return null;
  const date=new Date(createdAt);
  return Number.isFinite(date.getTime()) ? { iso:date.toISOString(), label:sessionDateFormat.format(date) } : null;
}

function saveCurrentState() {
  return pendingRecordChange ? pendingRecordChange.then(()=>store.save(state)) : store.save(state);
}

function commitSessionChange(session,nextSession,options) {
  return commitSessionChanges(new Map([[session,nextSession]]),options);
}

async function commitSessionChanges(changes,{original,nextOriginal=original}={}) {
  while (pendingRecordChange) await pendingRecordChange;
  const owner=state;
  for (const [session,nextSession] of changes) {
    if (!owner.sessions.includes(session) || session.id!==nextSession.id || (original && original.id!==session.template.id)) {
      throw new Error('対象の採点記録が更新されました。画面を開き直してください。');
    }
  }
  if (original && (!owner.templates.includes(original) || original.id!==nextOriginal?.id)) {
    throw new Error('元の原本が更新されました。画面を開き直してください。');
  }
  const sessions=owner.sessions.map(item=>changes.get(item)??item);
  const templates=original!==nextOriginal?owner.templates.map(item=>item===original?nextOriginal:item):owner.templates;
  const saving=Promise.resolve().then(()=>store.save({...owner,sessions,templates})).then(()=>{
    owner.sessions=sessions;
    owner.templates=templates;
  });
  pendingRecordChange=saving.catch(()=>{}).finally(()=>{pendingRecordChange=null;});
  await pendingRecordChange;
  await saving;
}

function removeSession(session, created, onRemoved) {
  if (pendingRecordChange || !state.sessions.some(({id})=>id===session.id)) return;
  const prompt=[
    '「'+session.name+'」の採点記録を削除しますか？',
    created && '作成日時 '+created.label,
    'この採点記録に登録した答案・点数・注釈が削除され、個票・成績処理用CSVに出力できなくなります。',
  ].filter(Boolean).join('\n');
  if (!globalThis.confirm(prompt)) return;
  const owner=state;
  const withoutSession=sessions=>sessions.filter(({id})=>id!==session.id);
  const setButtonsDisabled=disabled=>{
    for (const control of workspace.querySelectorAll('button[data-alpha-delete-session]')) control.disabled=disabled;
  };
  setButtonsDisabled(true);
  pendingRecordChange=Promise.resolve().then(()=>store.save({...owner,sessions:withoutSession(owner.sessions)}))
    .then(()=>{
      owner.sessions=withoutSession(owner.sessions);
      selectedGradingClasses.delete(session.id);
      onRemoved();
      message('採点記録を削除しました。');
    }, error=>message('採点記録を削除できませんでした。'+(error.message || ''),true))
    .finally(()=>{
      pendingRecordChange=null;
      setButtonsDisabled(false);
    });
  return pendingRecordChange;
}

function renderGradingHome({root,sidebar}) {
  root.append(heading('採点','原本を選んでクラス分の答案PDFを取り込みます。'));
  sidebar.append(button('＋ 新しく採点を始める',()=>go('newSession'),{class:'primary',disabled:!state.templates.length}));
  const noAssessments=()=>empty('採点データがありません','原本を登録すると、ここから新しく採点を始められます。');
  const entries=state.sessions.toReversed().map(session=>{
    const created=sessionCreation(session.createdAt);
    const multiple=session.cohorts.length>1;
    const checked=new Set(session.cohorts.filter(group=>selectedGradingClasses.get(session.id)?.has(group.classId)).map(group=>group.classId));
    const gradeSelected=multiple?button('選択クラスを採点',()=>{
      const classIds=session.cohorts.filter(group=>checked.has(group.classId)).map(group=>group.classId);
      if (classIds.length) go('grade',{sessionId:session.id,classIds});
    },{class:'primary',disabled:!checked.size,'data-alpha-grade-selected':''}):null;
    const remove=button('削除',()=>removeSession(session,created,()=>{
      if (!root.isConnected) return;
      entries.splice(entries.findIndex(({session:item})=>item.id===session.id),1);
      card.remove();
      refreshFilters();
      if (!entries.length) root.append(noAssessments());
    }),{class:'danger','data-alpha-delete-session':session.id,'aria-label':'「'+session.name+'」の採点記録を削除',
      disabled:Boolean(pendingRecordChange)});
    const card=el('section',{class:'panel stack','data-alpha-grade-session':session.id},
      el('div',{class:'toolbar'},el('h2',{},session.name),badge(session.finished?'採点済み':'採点中'),
        session.year?badge(session.year+'年度'):null,
        created?el('time',{class:'muted',datetime:created.iso},'作成 '+created.label):null),
      el('div',{class:'toolbar'},button('クラスを追加',()=>go('newSession',{templateId:session.template.id,sessionId:session.id})),
        gradeSelected,
        session.template.regions.some(region=>region.kind==='score')?
          button('得点欄の集計を修正',()=>go('scoreScope',{sessionId:session.id}),{'data-alpha-fix-score-scope':session.id}):null,
        remove));
    for (const group of session.cohorts) {
      const complete=group.rows.filter(row=>studentResult(session.template,row).status==='complete').length;
      const count=group.rows.filter(row=>!row.absent).length;
      const duplicate=session.cohorts.some(other=>other!==group && other.name===group.name);
      const groupName=el('strong',{},duplicate?[group.school,group.name].filter(Boolean).join(' '):group.name);
      const classChoice=multiple?el('label',{class:'grade-class-choice'},el('input',{
        type:'checkbox',checked:checked.has(group.classId),'data-alpha-select-class':group.classId,
        onchange:event=>{
          if (event.currentTarget.checked) checked.add(group.classId);
          else checked.delete(group.classId);
          if (checked.size) selectedGradingClasses.set(session.id,checked);
          else selectedGradingClasses.delete(session.id);
          gradeSelected.disabled=!checked.size;
        },
      }),groupName):groupName;
      card.append(el('div',{class:'toolbar','data-alpha-class-row':group.classId},classChoice,badge(complete+' / '+count+'人'),
        button('確認と修正',()=>go('assign',{sessionId:session.id,classId:group.classId})),
        button('採点を開く',()=>go('grade',{sessionId:session.id,classId:group.classId}),{class:'primary'}),
        button('欠席者の答案を追加',()=>go('lateAnswers',{sessionId:session.id,classId:group.classId}),{
          disabled:!lateEligibleRows(group).length,'data-alpha-late-answers':group.classId,
        })));
    }
    return {session,card};
  });
  const refreshFilters=sessionFilters(sidebar,root,entries,{withStatus:true});
  if (entries.length) root.append(...entries.map(({card})=>card));
  else root.append(noAssessments());
}

function renderIndividualHome({root,sidebar}) {
  root.append(heading('個票出力','採点した答案を選び、返却用PDFを作成します。'));
  const entries=state.sessions.toReversed().map(session=>({
    session,card:el('article',{class:'card template-card'},el('h2',{},session.name),
      el('p',{class:'muted'},session.cohorts.map(group=>group.name).join('、')),
      el('div',{class:'toolbar'},button('返却用PDFを作成',()=>go('individual',{sessionId:session.id}),{class:'primary'}))),
  }));
  sessionFilters(sidebar,root,entries);
  if (entries.length) root.append(el('div',{class:'grid template-grid'},entries.map(({card})=>card)));
  else root.append(empty('出力できる採点データがありません','答案を採点すると、ここから個票を作成できます。'));
}

function saveBackup() {
  try {
    const date=new Date().toLocaleDateString('sv-SE');
    download(createBackup(state),'YUTORI-alpha-'+date+'.yutori-alpha','application/json');
    message('バックアップを保存しました。');
  } catch(error) { message(error.message,true); }
}

function renderAnnotationStampSettings() {
  let stamps=loadAnnotationStamps();
  let editing=null;
  const title='🔍で使用するスタンプの登録';
  const entry=el('input',{type:'text',maxlength:annotationStampMaxLength,required:true,
    placeholder:'例　よくできました！','data-alpha-stamp-entry':''});
  const list=el('div',{class:'stack','data-alpha-stamp-list':'',hidden:true});
  const submit=el('button',{type:'submit',class:'primary'},'スタンプを追加');
  const cancel=button('キャンセル',()=>setEdit(null),{hidden:true});

  function setEdit(index, focus=true) {
    editing=index;
    entry.value=index===null?'':stamps[index];
    submit.textContent=index===null?'スタンプを追加':'変更を保存';
    cancel.hidden=index===null;
    if (focus) entry.focus();
  }

  function save(next) {
    if (!saveAnnotationStamps(next)) {
      message('スタンプをこの端末に保存できませんでした。',true);
      return false;
    }
    stamps=next;
    paintList();
    return true;
  }

  function paintList() {
    list.replaceChildren(...stamps.map((stamp,index)=>el('div',{class:'toolbar'},
      el('span',{style:{flex:'1 1 12rem',overflowWrap:'anywhere'}},stamp),
      button('編集',()=>setEdit(index),{'aria-label':'「'+stamp+'」を編集'}),
      button('削除',()=>{
        if (!save(stamps.filter((_,item)=>item!==index))) return;
        if (editing===index) setEdit(null);
        else if (editing!==null && editing>index) editing-=1;
        message('スタンプを削除しました。');
      },{class:'danger','aria-label':'「'+stamp+'」を削除'}))));
    list.hidden=!stamps.length;
  }

  const form=el('form',{class:'stack',onsubmit:event=>{
    event.preventDefault();
    const value=entry.value.trim();
    if (!value || value.length>annotationStampMaxLength) {
      message('スタンプの文字を'+annotationStampMaxLength+'文字以内で入力してください。',true);
      entry.focus();
      return;
    }
    const next=stamps.slice();
    const adding=editing===null;
    if (adding) next.push(value);
    else next[editing]=value;
    if (!save(next)) return;
    setEdit(null);
    message(adding?'スタンプを追加しました。':'スタンプを更新しました。');
  }},field('スタンプの文字',entry),el('div',{class:'toolbar'},submit,cancel));
  paintList();

  return el('section',{class:'panel stack',tabindex:-1,'data-alpha-stamp-settings':'','aria-labelledby':'alpha-stamp-settings-title'},
    el('h2',{id:'alpha-stamp-settings-title'},title),list,form);
}

function renderClasses(ctx,editingId) {
  const {root,sidebar}=ctx;
  const selected=state.classes.find(group=>group.id===editingId);
  const entryGrade=value=>String(value ?? '').trim().normalize('NFKC').replace(/年(?:生)?$/,'').trim();
  root.append(heading('設定','答案を出席番号順に割り当てるため、クラス名簿を登録します。'));
  const existing=el('section',{class:'panel stack'},el('h2',{},'登録したクラス'));
  if (!state.classes.length) existing.append(el('p',{class:'muted'},'登録したクラスがありません。'));
  for (const group of state.classes) {
    existing.append(el('div',{class:'toolbar'},el('strong',{},group.name),badge([group.school,group.grade+'年'].join(' ')),
      badge(group.students.length+'人'),button('編集',()=>go('classes',{id:group.id}))));
  }
  if (selected) existing.append(button('＋ 新しいクラスを登録',()=>go('classes')));
  const school=fieldInput('例　ゆとり小学校',selected?.school);
  const grade=fieldInput('例　6',entryGrade(selected?.grade));
  const name=fieldInput('例　1組',selected?.name);
  function identityField(label,key,control,values,suffix) {
    const id='alpha-roster-'+key;
    const list=id+'-options';
    control.id=id;
    control.setAttribute('list',list);
    const className=suffix?'roster-identity-field roster-identity-grade':'roster-identity-field';
    return el('label',{class:className},el('span',{},label),control,
      suffix?el('span',{class:'roster-grade-suffix','aria-hidden':'true'},suffix):null,
      el('datalist',{id:list},valuesOf(values).map(value=>el('option',{value}))));
  }
  const identityFields=el('div',{class:'roster-identity-fields'},
    identityField('学校','school',school,state.classes.map(group=>group.school)),
    identityField('学年','grade',grade,state.classes.map(group=>entryGrade(group.grade)),'年'),
    identityField('クラス名','class',name,state.classes.map(group=>group.name)));
  const pasted=el('textarea',{rows:9,placeholder:'出席番号\t氏名\tなまえ\n1\t山田 花\tやまだ はな\n2\t佐藤 海\tさとう うみ',value:formatRoster(selected?.students || [])});
  const feedback=el('p',{class:'notice error',hidden:true,role:'alert'});
  feedback.hidden=true;
  const submit=el('button',{type:'submit',class:'primary'},selected?'名簿を更新':'名簿を保存');
  const rosterFile=el('input',{type:'file',accept:'.csv,.tsv,.txt,text/plain,text/csv'});
  const preview=el('div',{class:'table-wrap roster-preview',hidden:true});
  function previewRoster() {
    preview.replaceChildren();
    preview.hidden=true;
    feedback.hidden=true;
    if (!pasted.value.trim()) return;
    try {
      const rows=parseRoster(pasted.value);
      if (!rows.length) return;
      const headers=['出席番号','氏名','なまえ'];
      preview.replaceChildren(el('table',{'aria-label':'名簿のプレビュー'},
        el('thead',{},el('tr',{},headers.map(label=>el('th',{scope:'col'},label)))),
        el('tbody',{},rows.map(row=>el('tr',{},[row.no,row.name,row.nameKana || ''].map(value=>el('td',{},value)))))));
      preview.hidden=false;
    } catch(error) {
      feedback.textContent=error.message;
      feedback.hidden=false;
    }
  }
  pasted.addEventListener('input',previewRoster);
  rosterFile.addEventListener('change',async () => {
    const file=rosterFile.files[0];
    if (!file) return;
    try {
      const bytes=new Uint8Array(await file.arrayBuffer());
      try { pasted.value=new TextDecoder('utf-8',{fatal:true}).decode(bytes); }
      catch { pasted.value=new TextDecoder('shift_jis').decode(bytes); }
      previewRoster();
    } catch(error) {
      feedback.textContent=error.message || '名簿ファイルを読み込めませんでした。';
      feedback.hidden=false;
    } finally { rosterFile.value=''; }
  });
  previewRoster();
  const form=el('form',{class:'stack',onsubmit:async event=>{
    event.preventDefault();
    feedback.hidden=true;
    submit.disabled=true;
    try {
      const info={name:name.value.trim(),school:school.value.trim(),grade:entryGrade(grade.value)};
      if (!info.name || !info.school || !info.grade) throw new Error('学校・学年・クラスを入力してください。');
      if (state.classes.some(group=>group.id!==selected?.id &&
        group.name===info.name && group.school===info.school && entryGrade(group.grade)===info.grade)) {
        throw new Error('この学校・学年・クラスの名簿はすでに登録されています。');
      }
      const roster=parseRoster(pasted.value);
      if (!roster.length) throw new Error('出席番号と氏名を入力してください。');
      if (pendingRecordChange) await pendingRecordChange;
      const old=new Map((selected?.students || []).map(row=>[String(row.no),row]));
      const students=roster.map(row=>{
        const current=old.get(row.no);
        const existing=current?.name===row.name?current:null;
        return {...preserveRosterReading(row,existing),id:existing?.id || uid()};
      });
      const revised={...info,id:selected?.id || uid(),students};
      const previousClasses=state.classes;
      const previousSessions=state.sessions;
      const explicitReadings=new Set(roster.filter(row=>typeof row.nameKana==='string').map(row=>row.no));
      const editedReadings=students.filter(student=>explicitReadings.has(student.no) && typeof student.nameKana==='string');
      const revisedSessions=selected && editedReadings.length
        ? updateRosterReadings(previousSessions,{...revised,students:editedReadings}) : previousSessions;
      state.classes=selected?previousClasses.map(group=>group.id===revised.id?revised:group):[...previousClasses,revised];
      state.sessions=revisedSessions;
      try { await ctx.save(); } catch (error) {
        state.classes=previousClasses;
        if (state.sessions===revisedSessions) state.sessions=previousSessions;
        throw error;
      }
      message('クラス名簿を保存しました。');
      go('classes');
    } catch (error) {
      feedback.textContent=error.message;
      feedback.hidden=false;
    } finally { submit.disabled=false; }
  }},identityFields,
  field('名簿（出席番号、氏名、なまえ）',pasted),
  el('p',{class:'muted'},'表計算ソフトの出席番号・氏名・なまえを貼り付けるか、名簿ファイルを選びます。なまえの列は省略できます。'),
  rosterFile,feedback,preview,
  el('div',{class:'toolbar'},submit));
  const backupFile=el('input',{type:'file',accept:'.yutori-alpha,application/json',hidden:true});
  backupFile.addEventListener('change',async () => {
    const file=backupFile.files[0];
    if (!file) return;
    try {
      const next=restoreBackup(await file.text());
      if (!confirm('この端末のYUTORIαデータを、選んだバックアップの内容に置き換えますか？')) return;
      await store.save(next);
      state=next;
      selectedGradingClasses.clear();
      message('バックアップから復元しました。');
      go('templates');
    } catch(error) { message(error.message || '復元できませんでした。',true); }
    finally { backupFile.value=''; }
  });
  let paletteSettings=loadPaletteSettings();
  const paletteFields=paletteSettingFields.map(({key,label,options})=>{
    const control=optionsOf(options);
    control.value=paletteSettings[key];
    control.addEventListener('change',()=>{
      const updated={...paletteSettings,[key]:control.value};
      if (savePaletteSettings(updated,{resetPosition:key==='position'})) paletteSettings=updated;
      else {
        control.value=paletteSettings[key];
        message('採点パレットの設定を保存できませんでした。',true);
      }
    });
    return field(label,control);
  });
  const palettePanel=el('section',{class:'panel stack',tabindex:-1,'aria-labelledby':'alpha-palette-settings-title'},
    el('h2',{id:'alpha-palette-settings-title'},'採点パレット設定'),
    el('div',{class:'fields'},paletteFields),
    el('p',{class:'muted'},'ドラッグした位置はこの端末に保存されます。表示位置を選び直すと、指定した隅に戻ります。'));
  const stampPanel=renderAnnotationStampSettings();
  root.append(el('section',{class:'panel stack'},el('h2',{},selected?'クラス名簿を編集':'クラス名簿を登録'),form),palettePanel,stampPanel);
  sidebar.append(existing,
    el('section',{class:'panel stack'},button('採点パレット設定',()=>{
      palettePanel.scrollIntoView({block:'center'});
      palettePanel.focus({preventScroll:true});
    }),button('スタンプの登録',()=>{
      stampPanel.scrollIntoView({block:'center'});
      stampPanel.focus({preventScroll:true});
    })),
    el('section',{class:'panel stack'},el('h2',{},'バックアップ'),el('p',{class:'muted'},'原本・答案・名簿・採点結果をまとめて保存できます。'),
      el('div',{class:'toolbar'},button('バックアップを保存',saveBackup),
        button('バックアップから復元',()=>backupFile.click())),backupFile));
}

function renderCsv({root,sidebar}) {
  root.append(heading('結果出力','複数のテストを選び、成績処理用CSVを作成します。'));
  const scopes=listScopes(state.sessions);
  if (!scopes.length) {
    root.append(empty('出力する結果がありません','採点を始めると、ここでテストを選べるようになります。'));
    return;
  }
  const select=el('select',{},scopes.map((scope,index)=>el('option',{value:index},
    [scope.school,scope.grade+'年',scope.year+'年度'].join(' ／ '))));
  const choices=el('section',{class:'panel stack'});
  const summary=el('section',{class:'panel stack'});
  const options=el('section',{class:'panel'},field('学校・学年・年度',select));
  sidebar.append(options,choices);
  root.append(summary);
  const change=() => {
    const scope=scopes[Number(select.value)] || scopes[0];
    const scopeKey=JSON.stringify(scope);
    const selected=new Set();
    const checkboxes=[];
    const candidates=state.sessions.map(session=>[session,session.cohorts.filter(group=>JSON.stringify(groupScope(session,group))===scopeKey)])
      .filter(([,groups])=>groups.length);
    const showTable=()=>{
      summary.replaceChildren(el('h2',{},'CSVプレビュー'));
      if (!selected.size) {
        summary.append(el('p',{class:'muted'},'出力するテストまたはクラスを選んでください。'));
        return;
      }
      try {
        const result=buildResultCsv(state.sessions,scope,selected);
        const table=el('table',{},el('thead',{},el('tr',{},result.headers.map(value=>el('th',{scope:'col'},value)))),
          el('tbody',{},result.rows.slice(0,12).map(row=>el('tr',{},row.map(value=>el('td',{},value))))));
        summary.append(el('p',{class:'muted'},result.rows.length+'人、得点 '+(result.headers.length-3)+'列'),
          el('div',{class:'table-wrap'},table),
          el('div',{class:'toolbar'},button('CSVを保存',()=>{
            const filename=[scope.school,scope.year+'年度',scope.grade+'年','テスト結果'].join('_')
              .replace(/[<>:"/\\|?*\x00-\x1f]/g,'_').slice(0,100)+'.csv';
            download(result.csv,filename,'text/csv;charset=utf-8');
          },{class:'primary'})));
      } catch(error) { summary.append(el('p',{class:'notice error',role:'alert'},error.message)); }
    };
    choices.replaceChildren(el('h2',{},'テストとクラスを選択'));
    for (const [session,groups] of candidates) {
      const groupBox=el('fieldset',{},el('legend',{},session.name));
      for (const group of groups) {
        const key=session.id+'\0'+group.classId;
        const checkbox=el('input',{type:'checkbox',checked:true,onchange:()=>{
          if (checkbox.checked) selected.add(key);
          else selected.delete(key);
          showTable();
        }});
        checkboxes.push([key,checkbox]);
        selected.add(key);
        groupBox.append(el('label',{class:'toolbar'},checkbox,group.name+'（'+group.rows.length+'人）'));
      }
      choices.append(groupBox);
    }
    const setAll=checked=>{
      selected.clear();
      for (const [key,input] of checkboxes) { input.checked=checked;if (checked) selected.add(key); }
      showTable();
    };
    choices.insertBefore(el('div',{class:'toolbar'},button('すべて選択',()=>setAll(true)),button('選択を解除',()=>setAll(false))),choices.children[1]);
    showTable();
  };
  select.addEventListener('change',change);
  change();
}

const views={
  templates:renderTemplates,
  template:(ctx,args)=>renderTemplate(ctx,args.id),
  grading:renderGradingHome,
  newSession:(ctx,args)=>renderNewSession(ctx,args.templateId,args.sessionId),
  assign:(ctx,args)=>renderAssignments(ctx,args.sessionId,args.classId,args.studentId),
  lateAnswers:(ctx,args)=>renderLateAnswers(ctx,args.sessionId,args.classId),
  grade:(ctx,args)=>renderGrade(ctx,args.sessionId,args.classIds ?? args.classId),
  individual:(ctx,args)=>args.sessionId?renderIndividual(ctx,args.sessionId):renderIndividualHome(ctx),
  scoreScope:renderScoreScopeSettings,
  criteriaSync:(ctx,args)=>renderCriteriaSync(ctx,args,sessionCreation),
  csv:renderCsv,
  classes:(ctx,args)=>renderClasses(ctx,args.id),
};
const navSection={template:'templates',criteriaSync:'templates',newSession:'grading',assign:'grading',lateAnswers:'grading',grade:'grading',scoreScope:'grading'};

const sideTitles={
  templates:'絞り込み・並べ替え',template:'原本の設定',criteriaSync:'観点の反映',grading:'採点メニュー',newSession:'採点の準備',
  assign:'確認と修正',lateAnswers:'欠席者の答案を追加',grade:'採点の操作',individual:'個票出力メニュー',scoreScope:'得点欄の集計',csv:'出力の設定',classes:'設定メニュー',
};
let sidebarCollapsed=false;

function makeWorkspace(view) {
  const sidebar=el('div',{class:'workspace-sidebar-body stack',id:'workspace-sidebar-controls'});
  const label=sideTitles[view] || sideTitles.templates;
  const toggle=button('‹',()=>{sidebarCollapsed=!sidebarCollapsed;update();},
    {class:'workspace-sidebar-toggle','aria-controls':sidebar.id});
  const sidebarHeading=el('div',{class:'workspace-sidebar-heading'},el('h2',{},label),toggle);
  const aside=el('aside',{class:'workspace-sidebar','aria-label':label},sidebarHeading,sidebar);
  const root=el('div',{class:'screen workspace-main','data-view':view});
  const frame=el('div',{class:'workspace-layout'},aside,root);
  function update() {
    frame.classList.toggle('is-sidebar-collapsed',sidebarCollapsed);
    sidebar.hidden=sidebarCollapsed;
    toggle.textContent=sidebarCollapsed?'›':'‹';
    const label=sidebarCollapsed?'メニューを開く':'メニューを折りたたむ';
    toggle.setAttribute('aria-expanded',String(!sidebarCollapsed));
    toggle.setAttribute('aria-label',label);
    toggle.title=label;
  }
  update();
  return {frame,root,sidebar,sidebarHeading};
}

function go(view,args={}) {
  if (pendingRecordChange) {
    void pendingRecordChange.then(()=>{
      if (!args.sessionId || state.sessions.some(({id})=>id===args.sessionId)) go(view,args);
    });
    return;
  }
  const render=views[view] || renderTemplates;
  const {frame,root,sidebar,sidebarHeading}=makeWorkspace(view);
  workspace.replaceChildren(frame);
  for (const item of document.querySelectorAll('.main-nav [data-route]')) {
    if (item.dataset.route===(view==='scoreScope' && args.from==='individual' ? 'individual' : navSection[view]||view)) item.setAttribute('aria-current','page');
    else item.removeAttribute('aria-current');
  }
  const ctx={root,sidebar,sidebarHeading,get state(){ return state; },el,uid,media,go,message,
    save:saveCurrentState,commitSessionChange,commitSessionChanges,download};
  const handle=error=>{
    if (root.isConnected) root.replaceChildren(empty('画面を開けませんでした',error.message || 'ページを再読み込みしてください。'));
    console.error(error);
  };
  try { Promise.resolve(render(ctx,args)).catch(handle); }
  catch(error) { handle(error); }
  window.scrollTo(0,0);
}

function setupAppHeader() {
  const titlebarMode=()=>document.documentElement.classList.toggle(
    'pwa-window-overlay', Boolean(navigator.windowControlsOverlay?.visible));
  navigator.windowControlsOverlay?.addEventListener('geometrychange',titlebarMode);
  titlebarMode();
  document.documentElement.classList.toggle('pwa-standalone',navigator.standalone===true);
  const version=document.querySelector('[data-app-version]');
  if (version) version.textContent=globalThis.YUTORI_ALPHA_VERSION;
  const refresh=document.querySelector('[data-action="refresh-app"]');
  refresh?.addEventListener('click',async()=>{
    refresh.disabled=true;
    try {
      const registration=await navigator.serviceWorker?.getRegistration();
      if (registration) await checkForAppUpdate(registration);
      while (pendingRecordChange) await pendingRecordChange;
      location.reload();
    } catch(error) {
      refresh.disabled=false;
      message('更新を確認できませんでした。通信を確認して、もう一度お試しください。',true);
    }
  });
}

globalThis.yutoriAlphaReady=(async()=>{
  setupAppHeader();
  if (location.protocol==='file:') {
    workspace.replaceChildren(empty('YUTORIαを開く','フォルダ内の「YUTORI-alpha.cmd」からアプリを起動してください。'));
    return;
  }
  try {
    store=await openStore();
    state=store.state;
    document.querySelectorAll('[data-route]').forEach(button=>button.addEventListener('click',()=>go(button.dataset.route)));
    const backupButton=document.querySelector('[data-action="backup"]');
    backupButton.addEventListener('click',saveBackup);
    backupButton.disabled=false;
    go('templates');
    if ('serviceWorker' in navigator) navigator.serviceWorker.register('./sw.js',{updateViaCache:'none'}).catch(error=>console.warn(error));
  } catch(error) {
    workspace.replaceChildren(empty('端末内の保存を開けませんでした',error.message || 'このブラウザで端末内の保存を許可してください。'));
  }
})();
window.addEventListener('unhandledrejection', event => message(event.reason?.message || '操作を完了できませんでした。',true));
