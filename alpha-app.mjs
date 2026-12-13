import './alpha-version.js';
import * as media from './alpha-media.mjs';
import {openStore,createBackup,restoreBackup,createTemplateShare,readTemplateShare} from './alpha-store.mjs';
import {groupScope,listScopes,buildResultCsv} from './alpha-csv.mjs';
import {formatRoster,parseRoster,preserveRosterReading,updateRosterReadings} from './alpha-roster.mjs';
import {duplicateTemplate,renderTemplate,renderNewSession,renderAssignments,renderLateAnswers,lateEligibleRows,termOptions,gradingTermLabel} from './alpha-import.mjs';
import {renderGrade,questionRegions,studentResult,gradingProgress} from './alpha-grading.mjs';
import {renderIndividual} from './alpha-return.mjs';
import {renderCriteriaSync} from './alpha-criteria-sync.mjs';
import {loadPaletteSettings,paletteSettingFields,savePaletteSettings} from './alpha-palette-settings.mjs';
import {annotationStampMaxLength,loadAnnotationStamps,saveAnnotationStamps} from './alpha-stamp-settings.mjs';

const workspace=document.getElementById('workspace');
const toast=document.getElementById('site-toast');
let toastTimer;
let store;
let state;
let pendingRecordChange;
const deselectedGradingClasses=new Map();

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
  function saveTemplates(templates,errorMessage) {
    const owner=state;
    pendingRecordChange=Promise.resolve().then(()=>store.save({...owner,templates})).then(()=>{
      owner.templates=templates;
      return true;
    },error=>{
      message(errorMessage+(error.message || ''),true);
      return false;
    }).finally(()=>{pendingRecordChange=null;});
    return pendingRecordChange;
  }

  const fileInput=el('input',{type:'file',accept:'.yutori-original,application/json',hidden:true,'data-alpha-original-file':''});
  const importOriginal=button('原本共有ファイルを取り込む',()=>fileInput.click(),{'data-alpha-import-original':''});
  fileInput.addEventListener('change',async()=>{
    const file=fileInput.files[0];
    if (!file) return;
    fileInput.value='';
    importOriginal.disabled=true;
    try {
      const original=readTemplateShare(await file.text(),uid);
      while (pendingRecordChange) await pendingRecordChange;
      if (!root.isConnected) return;
      if (!await saveTemplates([...state.templates,original],'原本共有ファイルを保存できませんでした。')) return;
      if (root.isConnected) go('templates');
      message('「'+original.name+'」をテスト一覧に追加しました。');
    } catch(error) {
      message(error.message || '原本共有ファイルを読み込めませんでした。',true);
    } finally { importOriginal.disabled=false; }
  });
  root.append(heading('テスト一覧','未記入の原本PDFを登録し、解答欄と配点を設定します。',
    button('＋ 原本PDFを登録',()=>go('template'),{class:'primary'}),importOriginal),fileInput);
  const grade=optionsOf([],{id:'test-grade-filter'});
  const subject=optionsOf([]);
  const order=optionsOf([['recent','登録日の新しい順'],['grade','学年順'],['subject','教科順'],['term','学期順']]);
  const termOrder=new Map(termOptions.map((term,index)=>[term,index]));
  const list=el('div',{class:'stack'});
  const hiddenCount=badge('0件');
  const hiddenSummary=el('summary',{},'非表示ファイル',hiddenCount);
  const hiddenList=el('div',{class:'template-hidden-list'});
  const hiddenSection=el('details',{class:'panel template-hidden-section','data-alpha-hidden-templates':''},
    hiddenSummary,hiddenList);

  function refreshFilters() {
    for (const [select,key,label] of [[grade,'grade',gradeText],[subject,'subject']]) {
      const selected=select.value;
      select.replaceChildren(...allOptions(state.templates.map(test=>test[key]),label).options);
      if ([...select.options].some(option=>option.value===selected)) select.value=selected;
    }
  }

  async function changeVisibility(test,hidden) {
    if (pendingRecordChange || !state.templates.includes(test)) return;
    const updated=state.templates.map(item=>item===test?{...item,hiddenFromList:hidden}:item);
    if (!await saveTemplates(updated,'表示設定を保存できませんでした。')) return;
    if (root.isConnected) {
      refresh();
      if (hidden) {
        hiddenSection.open=true;
        hiddenSummary.focus({preventScroll:true});
      } else {
        const button=Array.from(list.querySelectorAll('[data-alpha-hide-template]'))
          .find(control=>control.dataset.alphaHideTemplate===test.id);
        (button || hiddenSummary).focus({preventScroll:true});
      }
    }
    message('「'+test.name+'」を'+(hidden?'非表示にしました。':'表示に戻しました。'));
  }

  async function removeOriginal(test) {
    if (pendingRecordChange || !state.templates.includes(test)) return;
    const prompt=[
      '「'+test.name+'」の原本を削除しますか？',
      '登録した原本と設定が削除されます。元に戻すことはできません。',
    ];
    if (state.sessions.some(session=>session.template.id===test.id)) {
      prompt.push('この原本で作成した採点記録は残ります。');
    }
    if (!globalThis.confirm(prompt.join('\n'))) return;
    if (!await saveTemplates(state.templates.filter(item=>item!==test),'原本を削除できませんでした。')) return;
    if (root.isConnected) {
      refreshFilters();
      refresh();
      grade.focus({preventScroll:true});
    }
    message('「'+test.name+'」の原本を削除しました。');
  }

  function refreshHidden() {
    const tests=state.templates.toReversed().filter(test=>test.hiddenFromList===true);
    hiddenCount.textContent=tests.length+'件';
    if (!tests.length) {
      hiddenList.replaceChildren(el('p',{class:'muted'},'非表示のテストはありません。'));
      return;
    }
    hiddenList.replaceChildren(el('ul',{},tests.map(test=>{
      const info=[gradeText(test.grade),test.subject,test.term].filter(Boolean).join('・');
      return el('li',{},
        el('div',{},el('strong',{},test.name),info?el('small',{class:'muted'},info):null),
        button('表示に戻す',()=>changeVisibility(test,false),{
          'data-alpha-restore-template':test.id,'aria-label':'「'+test.name+'」を表示に戻す',
        }));
    })));
  }

  function refresh() {
    refreshHidden();
    const visibleTests=state.templates.filter(test=>test.hiddenFromList!==true);
    const tests=visibleTests.reverse().filter(test=>
      (!grade.value || String(test.grade)===grade.value) && (!subject.value || test.subject===subject.value));
    if (order.value==='grade' || order.value==='subject') {
      tests.sort((a,b)=>sortLabels.compare(String(a[order.value] || ''),String(b[order.value] || '')));
    } else if (order.value==='term') {
      tests.sort((a,b)=>(termOrder.get(a.term) ?? termOrder.size) - (termOrder.get(b.term) ?? termOrder.size));
    }
    if (!tests.length) {
      if (visibleTests.length) {
        list.replaceChildren(empty('条件に合うテストがありません','絞り込み条件を変更してください。'));
      } else if (state.templates.length) {
        list.replaceChildren(empty('表示中のテストがありません','「非表示ファイル」からテストを表示に戻せます。'));
      } else {
        list.replaceChildren(empty('登録したテストがありません','市販テストのスキャンや、Wordから書き出した印刷用PDFを登録できます。'));
      }
      return;
    }
    const cards=tests.map(test=>{
      const questions=questionRegions(test);
      const points=questions.reduce((sum,q)=>sum+Number(q.points),0);
      return el('article',{class:'card template-card','data-alpha-template-card':test.id},
        el('header',{class:'template-card-head'},el('h2',{},test.name),
          button('削除',()=>removeOriginal(test),{
            class:'danger','data-alpha-delete-template':test.id,'aria-label':'「'+test.name+'」の原本を削除',
          })),
        el('div',{class:'toolbar'},[test.subject,gradeText(test.grade),termOrder.has(test.term)?test.term:'',test.pages.length+'ページ',questions.length+'問',points+'点']
          .filter(Boolean).map(badge)),
        el('div',{class:'toolbar'},
          button('採点を始める',()=>go('newSession',{templateId:test.id}),{class:'primary',disabled:!questions.length}),
          button('原本の設定',()=>go('template',{id:test.id}),{'data-alpha-edit-template':test.id}),
          state.sessions.some(session=>session.template.id===test.id)?
            button('採点記録に観点を反映',()=>go('criteriaSync',{templateId:test.id}),{'data-alpha-apply-original-criteria':test.id}):null),
        el('div',{class:'template-card-share-actions'},
          button('複製',async({currentTarget:control})=>{
            if (pendingRecordChange || !control.isConnected) return;
            const original=duplicateTemplate(test,uid());
            control.disabled=true;
            try {
              if (!await saveTemplates([...state.templates,original],'原本を複製できませんでした。')) return;
              if (root.isConnected) refresh();
              message('「'+original.name+'」をテスト一覧に追加しました。');
            } finally { control.disabled=false; }
          },{
            'data-alpha-duplicate-template':test.id,'aria-label':'「'+test.name+'」を複製',
          }),
          button('原本共有ファイルを保存',()=>saveSharedOriginal(test),{
            'data-alpha-share-original':test.id,'aria-label':'「'+test.name+'」の原本共有ファイルを保存',
          })),
        el('div',{class:'toolbar'},button('非表示にする',()=>changeVisibility(test,true),{
          'data-alpha-hide-template':test.id,'aria-label':'「'+test.name+'」を非表示にする',
        })));
    });
    list.replaceChildren(el('div',{class:'grid template-grid'},cards));
  }
  for (const input of [grade,subject,order]) input.addEventListener('change',refresh);
  sidebar.append(el('section',{class:'panel stack'},
    field('学年',grade),field('教科',subject),field('並び順',order),
    button('条件をリセット',()=>{grade.value='';subject.value='';order.value='recent';refresh();})),hiddenSection);
  root.append(list);
  refreshFilters();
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
  return Number.isFinite(date.getTime()) ? { iso:date.toISOString(), label:sessionDateFormat.format(date), time:date.getTime() } : null;
}

function sessionSaveTimes(session,savedAt,finishedNow) {
  return {lastSavedAt:savedAt,finishedAt:finishedNow?savedAt:session.finished?session.finishedAt:null};
}

async function saveCurrentState(session,{finishedNow=false}={}) {
  if (pendingRecordChange) await pendingRecordChange;
  if (!session) return store.save(state);
  if (!state.sessions.includes(session)) throw new Error('対象の採点記録が更新されました。画面を開き直してください。');
  const previous={lastSavedAt:session.lastSavedAt,finishedAt:session.finishedAt};
  const times=sessionSaveTimes(session,new Date().toISOString(),finishedNow);
  Object.assign(session,times);
  try {
    await store.save(state);
  } catch(error) {
    if (session.lastSavedAt===times.lastSavedAt) Object.assign(session,previous);
    throw error;
  }
}

function commitSessionChange(session,nextSession,options) {
  return commitSessionChanges(new Map([[session,nextSession]]),options);
}

async function commitSessionChanges(changes,{original,nextOriginal=original,finishedNow=false}={}) {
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
  const savedAt=new Date().toISOString();
  const sessions=owner.sessions.map(item=>{
    const changed=changes.get(item);
    return changed?{...changed,...sessionSaveTimes(changed,savedAt,finishedNow)}:item;
  });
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
      deselectedGradingClasses.delete(session.id);
      onRemoved();
      message('採点記録を削除しました。');
    }, error=>message('採点記録を削除できませんでした。'+(error.message || ''),true))
    .finally(()=>{
      pendingRecordChange=null;
      setButtonsDisabled(false);
    });
  return pendingRecordChange;
}

const gradingModes=[
  ['new','新しく採点を始める','新しい答案PDFを読み込み、採点を開始します'],
  ['resume','採点を再開する','採点途中のデータを選んで、続きから採点します'],
  ['finished','終了した採点を確認する','終了した採点を確認し、必要に応じて再開できます'],
];
const gradingFilters={resume:{},finished:{}};
let gradingEntryMode='new';

const defaultGradingEntryMode=()=>state.sessions.some(session=>!session.finished)?'resume':'new';

function renderGradingHome(ctx,{mode=gradingEntryMode==='finished'?'finished':defaultGradingEntryMode(),templateId}={}) {
  const {root,sidebar,sidebarHeading}=ctx;
  root.classList.add('alpha-grading-entry');
  root.parentElement.classList.add('alpha-grading-entry-layout');
  const sidebarTitle=sidebarHeading.querySelector('h2');
  const subtitle=el('p',{},'答案PDFの確認と採点');
  sidebarHeading.classList.add('alpha-grading-sidebar-heading');
  sidebarHeading.prepend(el('div',{},sidebarTitle,subtitle));
  sidebarTitle.textContent='採点メニュー';

  const newForm=el('div',{class:'alpha-grading-new-form'});
  const newPanel=el('section',{class:'panel alpha-grading-new',id:'alpha-grading-new'},
    el('h1',{},gradingModes[0][1]),newForm);
  const catalog=el('div',{id:'alpha-grading-catalog'});
  const menu=el('nav',{class:'alpha-grading-entry-menu','aria-label':'採点の入口'});
  const buttons=gradingModes.map(([key,label,description])=>{
    const note=el('p',{id:'alpha-grading-mode-note-'+key},description);
    const control=button(label,()=>showMode(key),{
      'data-grading-mode':key,'aria-controls':key==='new'?newPanel.id:catalog.id,'aria-describedby':note.id,
    });
    menu.append(el('div',{},control,note));
    return control;
  });
  sidebar.append(menu);
  root.append(newPanel,catalog);

  function showNewForm(id) {
    renderNewSession({...ctx,root:newForm,sidebar:null},id,undefined,{
      onTemplateChange(nextId) {
        showNewForm(nextId);
        newForm.querySelector('select')?.focus();
      },
    });
  }

  function showMode(key) {
    gradingEntryMode=key;
    for (const control of buttons) control.setAttribute('aria-pressed',String(control.dataset.gradingMode===key));
    newPanel.hidden=key!=='new';
    catalog.hidden=key==='new';
    if (key==='new') {
      if (!newForm.childElementCount) showNewForm(templateId);
    } else {
      renderGradingCatalog(catalog,key,()=>{if (catalog.isConnected && gradingEntryMode===key) showMode(key);});
    }
  }
  showMode(mode);
}

function queryKey(value) {
  return String(value ?? '').normalize('NFKC').toLocaleLowerCase('ja').trim();
}

function gradingYearKey(year) {
  const value=String(year ?? '').trim();
  if (!value) return '';
  try {
    return globalThis.YutoriAcademicYears.parseInput(value).key.match(/^gregorian:(\d+)$/)?.[1] ?? value;
  } catch {
    return value;
  }
}

function gradingPeriod(now,terms) {
  const month=now.getMonth();
  const trimester=month<3?'3学期':month<8?'1学期':'2学期';
  const semester=month>=3 && month<9?'前期':'後期';
  const hasSemesters=terms.includes('前期') || terms.includes('後期');
  const hasTrimesters=termOptions.slice(0,3).some(term=>terms.includes(term));
  return hasSemesters?(hasTrimesters?[trimester,semester]:[semester]):[trimester];
}

function gradingGroup(group,sessionGrade='') {
  const school=group.school || '';
  const grade=String(group.grade || sessionGrade).normalize('NFKC').replace(/^(\d+)年(?:生)?$/,'$1');
  const name=group.name || group.classId || '';
  return {school,grade,name,key:JSON.stringify([school,grade,name])};
}

function renderGradingCatalog(root,mode,onChanged) {
  const finished=mode==='finished';
  const records=state.sessions.toReversed().filter(session=>Boolean(session.finished)===finished);
  const groups=[...state.classes.map(group=>gradingGroup(group)),
    ...state.sessions.flatMap(session=>session.cohorts.map(group=>gradingGroup(group,session.grade)))];
  const namedClasses=[...new Map(groups.filter(group=>group.name).map(group=>[group.key,group])).values()];
  const classes=namedClasses.map(group=>[
    group.key,namedClasses.some(other=>other!==group && other.name===group.name)?
      [group.school,gradeText(group.grade),group.name].filter(Boolean).join(' / '):group.name,
  ]).sort((a,b)=>sortLabels.compare(a[1],b[1]));
  const now=new Date();
  const year=String(globalThis.YutoriAcademicYears.fiscalYearNumber(now));
  const savedTerms=valuesOf([...state.templates.map(template=>gradingTermLabel(template.term)),
    ...state.sessions.map(session=>gradingTermLabel(session.term))]);
  const termsThisYear=valuesOf([...state.templates.map(template=>gradingTermLabel(template.term)),
    ...state.sessions.filter(session=>gradingYearKey(session.year)===year).map(session=>gradingTermLabel(session.term))]);
  const currentTerms=gradingPeriod(now,termsThisYear.some(term=>termOptions.includes(term))?termsThisYear:savedTerms);
  const termValues=[...termOptions,...savedTerms.filter(term=>!termOptions.includes(term))];
  const period=finished?'終了日時':'最終保存';
  const defaults={year,term:currentTerms.length===1?currentTerms[0]:'current',school:'',grade:'',class:'',subject:'',query:'',sort:'newest'};
  const remembered=gradingFilters[mode];
  const selected={...defaults,...remembered};
  const nativeControls=new Map();
  const choiceButtons=new Map();

  function setChoice(key,value) {
    selected[key]=value;
    remembered[key]=value;
    refresh();
  }

  function nativeField(key,label,control) {
    nativeControls.set(key,control);
    control.value=selected[key];
    if (control.tagName==='SELECT' && control.selectedIndex<0) control.value=defaults[key];
    selected[key]=control.value;
    control.addEventListener(key==='query'?'input':'change',()=>setChoice(key,control.value));
    return field(label,control);
  }

  function choiceRow(key,label,items) {
    const labelId='alpha-grading-filter-'+key;
    const options=el('div',{class:'alpha-grading-filter-options',role:'group','aria-labelledby':labelId});
    if (items.length<=1) {
      selected[key]='';
      options.append(el('span',{},items[0]?.[1] || '—'));
    } else {
      const choices=new Map(items);
      if (!choices.has(selected[key])) selected[key]='';
      const buttons=items.map(([value,text])=>[value,button(text,()=>setChoice(key,selected[key]===value?'':value),{'aria-pressed':'false'})]);
      choiceButtons.set(key,buttons);
      options.append(...buttons.map(([,control])=>control));
    }
    return el('div',{class:'alpha-grading-filter-row','data-grading-filter':key},el('span',{id:labelId},label),options);
  }

  const years=allOptions([year,...state.sessions.map(session=>gradingYearKey(session.year))],
    value=>value.endsWith('年度')?value:value+'年度');
  const terms=optionsOf([['','すべて'],...(currentTerms.length>1?[['current',currentTerms.join('・')]]:[]),
    ...termValues.map(term=>[term,term])]);
  const labeled=(values,format=value=>value)=>valuesOf(values).map(value=>[value,format(value)]);
  const filters=[
    nativeField('year','年度',years),
    choiceRow('school','学校',labeled(groups.map(group=>group.school))),
    choiceRow('grade','学年',labeled(groups.map(group=>group.grade),gradeText)),
    nativeField('term','学期',terms),
    choiceRow('class','クラス',classes),
    choiceRow('subject','教科',labeled([...state.templates.map(template=>template.subject),
      ...state.sessions.map(session=>session.subject || session.template.subject)])),
    nativeField('query','テスト名検索',el('input',{type:'search',placeholder:'例：分数、漢字'})),
  ];
  const sortField=nativeField('sort','並び順',
    optionsOf([['newest',period+'の新しい順'],['oldest',period+'の古い順'],['name','テスト名順']]));
  const reset=button('条件をリセット',()=>{
    for (const key of Object.keys(defaults)) delete remembered[key];
    Object.assign(selected,defaults);
    for (const [key,control] of nativeControls) control.value=defaults[key];
    refresh();
  },{class:'wide'});
  const count=el('span',{class:'badge','aria-live':'polite'});
  const list=el('div',{class:'alpha-grading-results-list stack',role:'region','aria-label':'保存された採点の一覧',tabindex:0});
  const cards=new Map();
  const getDate=session=>sessionCreation(finished?session.finishedAt:session.lastSavedAt) ?? sessionCreation(session.createdAt);

  function refresh() {
    for (const [key,buttons] of choiceButtons) {
      for (const [value,control] of buttons) control.setAttribute('aria-pressed',String(selected[key]===value));
    }
    const {year,school,grade,term,class:classKey,subject,query,sort}=selected;
    const needle=queryKey(query);
    const wantedTerms=term==='current'?currentTerms:[term];
    const matching=records.filter(session=>
      (!year || gradingYearKey(session.year)===year) &&
      (!term || wantedTerms.includes(gradingTermLabel(session.term))) &&
      (!subject || (session.subject || session.template.subject)===subject) &&
      (!needle || queryKey(session.name).includes(needle)) &&
      ((!school && !grade && !classKey) || session.cohorts.some(cohort=>{
        const group=gradingGroup(cohort,session.grade);
        return (!school || group.school===school) && (!grade || group.grade===grade) && (!classKey || group.key===classKey);
      })));
    if (sort==='name') matching.sort((a,b)=>sortLabels.compare(a.name,b.name));
    else {
      const dates=new Map(matching.map(session=>[session,getDate(session)?.time]));
      // Older backups can have no recorded dates. Keep their original list order.
      matching.sort((a,b)=>{
        const first=dates.get(a),second=dates.get(b);
        if (first==null || second==null) return Number(first==null)-Number(second==null);
        return sort==='oldest'?first-second:second-first;
      });
    }
    count.textContent=matching.length+'件';
    list.replaceChildren(...(matching.length?matching.map(session=>{
      if (!cards.has(session)) cards.set(session,renderGradingCard(session,mode,onChanged));
      return cards.get(session);
    }):[el('p',{class:'muted'},'該当する採点がありません。')]));
  }

  root.replaceChildren(el('section',{class:'panel alpha-grading-catalog'},
    el('h1',{},gradingModes.find(([key])=>key===mode)[1]),
    el('div',{class:'alpha-grading-catalog-grid'},
      el('section',{class:'alpha-grading-catalog-filters','aria-labelledby':'alpha-grading-filters-title'},
        el('h2',{id:'alpha-grading-filters-title'},'絞り込み'),
        el('div',{class:'alpha-grading-filter-fields'},filters,reset)),
      el('section',{class:'alpha-grading-catalog-results','aria-labelledby':'alpha-grading-results-title'},
        el('div',{class:'alpha-grading-results-head'},
          el('h2',{id:'alpha-grading-results-title'},finished?'終了した採点の一覧':'採点途中の一覧'),
          el('div',{class:'alpha-grading-results-controls'},count,sortField)),list))));
  refresh();
}

function renderGradingCard(session,mode,onChanged) {
  const created=sessionCreation(session.createdAt);
  const deselected=deselectedGradingClasses.get(session.id) ?? new Set();
  const selectedClassIds=()=>session.cohorts.filter(group=>!deselected.has(group.classId)).map(group=>group.classId);
  const gradeSelected=button('選択クラスを採点',()=>{
    const classIds=selectedClassIds();
    if (classIds.length) go('grade',{sessionId:session.id,classIds});
  },{class:'primary',disabled:!selectedClassIds().length,'data-alpha-grade-selected':''});
  const remove=button('削除',()=>removeSession(session,created,onChanged),{class:'danger','data-alpha-delete-session':session.id,'aria-label':'「'+session.name+'」の採点記録を削除',
    disabled:Boolean(pendingRecordChange)});
  const displayed=sessionCreation(mode==='finished'?session.finishedAt:session.lastSavedAt);
  const date=displayed ?? created;
  const dateLabel=displayed?(mode==='finished'?'終了 ':'最終保存 '):'作成 ';
  const movingToFinished=!session.finished;
  const canFinish=()=>gradingProgress(session).ready;
  const lifecycle=button(movingToFinished?'採点を完了':'採点を再開するに戻す',async()=>{
    if (movingToFinished && !canFinish()) return;
    lifecycle.disabled=true;
    try {
      await commitSessionChange(session,{...session,finished:movingToFinished},{finishedNow:movingToFinished});
      onChanged();
      message(movingToFinished?'採点を完了しました。':'採点途中の一覧に戻しました。');
    } catch(error) {
      message('採点の状態を変更できませんでした。'+(error.message || ''),true);
    } finally { lifecycle.disabled=movingToFinished && !canFinish(); }
  },{disabled:movingToFinished && !canFinish()});
  const card=el('section',{class:'panel stack grade-session-card','data-alpha-grade-session':session.id},
    el('header',{class:'grade-session-card-head'},
      el('div',{class:'toolbar grade-session-card-info'},el('h2',{},session.name),badge(session.finished?'採点済み':'採点中'),
        session.year?badge(session.year+'年度'):null,
        date?el('time',{class:'muted',datetime:date.iso},dateLabel+date.label):null),
      remove),
    el('div',{class:'toolbar grade-session-card-actions'},
      button('クラスを追加',()=>go('newSession',{templateId:session.template.id,sessionId:session.id})),gradeSelected));
  for (const group of session.cohorts) {
    const complete=group.rows.filter(row=>studentResult(session.template,row).status==='complete').length;
    const count=group.rows.filter(row=>!row.absent).length;
    const absent=lateEligibleRows(group);
    const duplicate=session.cohorts.some(other=>other!==group && other.name===group.name);
    const groupLabel=duplicate?[group.school,group.name].filter(Boolean).join(' '):group.name;
    const classChoice=el('label',{class:'grade-class-choice'},el('input',{
      type:'checkbox',checked:!deselected.has(group.classId),'data-alpha-select-class':group.classId,
      onchange:event=>{
        if (event.currentTarget.checked) deselected.delete(group.classId);
        else deselected.add(group.classId);
        if (deselected.size) deselectedGradingClasses.set(session.id,deselected);
        else deselectedGradingClasses.delete(session.id);
        gradeSelected.disabled=!selectedClassIds().length;
      },
    }),el('strong',{},groupLabel));
    const open=view=>go(view,{sessionId:session.id,classId:group.classId});
    card.append(el('div',{class:'grade-session-class','data-alpha-class-row':group.classId},
      el('div',{class:'grade-session-class-line'},
        el('div',{class:'grade-session-class-summary'},classChoice,badge(complete+' / '+count+'人')),
        el('div',{class:'grade-session-class-actions'},
          button('確認と修正',()=>open('assign'),{'aria-label':groupLabel+'の確認と修正'}),
          button('採点',()=>open('grade'),{class:'primary','aria-label':groupLabel+'の採点'}),
          button('答案を追加',()=>open('lateAnswers'),{
            disabled:!absent.length,'data-alpha-late-answers':group.classId,'aria-label':groupLabel+'の答案を追加',
          }))),
      absent.length>0 && el('ul',{
        class:'grade-absence-list',role:'list','aria-label':'欠席者','data-alpha-absent-students':group.classId,
      },absent.map(row=>el('li',{},row.no?row.no+'番 '+row.name:row.name)))));
  }
  card.append(el('footer',{class:'grade-session-card-foot'},lifecycle));
  return card;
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
      deselectedGradingClasses.clear();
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
  newSession:(ctx,args)=>args.sessionId?renderNewSession(ctx,args.templateId,args.sessionId):renderGradingHome(ctx,{mode:'new',templateId:args.templateId}),
  assign:(ctx,args)=>renderAssignments(ctx,args.sessionId,args.classId,args.studentId),
  lateAnswers:(ctx,args)=>renderLateAnswers(ctx,args.sessionId,args.classId),
  grade:(ctx,args)=>renderGrade(ctx,args.sessionId,args.classIds ?? args.classId),
  individual:(ctx,args)=>args.sessionId?renderIndividual(ctx,args.sessionId):renderIndividualHome(ctx),
  criteriaSync:(ctx,args)=>renderCriteriaSync(ctx,args,sessionCreation),
  csv:renderCsv,
  classes:(ctx,args)=>renderClasses(ctx,args.id),
};
const navSection={template:'templates',criteriaSync:'templates',newSession:'grading',assign:'grading',lateAnswers:'grading',grade:'grading'};

const sideTitles={
  templates:'絞り込み・並べ替え',template:'原本の設定',criteriaSync:'観点の反映',grading:'採点メニュー',newSession:'採点の準備',
  assign:'確認と修正',lateAnswers:'欠席者の答案を追加',grade:'採点の操作',individual:'個票出力メニュー',csv:'出力の設定',classes:'設定メニュー',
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
    if (item.dataset.route===(navSection[view]||view)) item.setAttribute('aria-current','page');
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

globalThis.yutoriAlphaReady=(async()=>{
  document.title = 'YUTORIα ' + globalThis.YUTORI_ALPHA_VERSION;
  if (location.protocol==='file:') {
    workspace.replaceChildren(empty('YUTORIαを開く','フォルダ内の「YUTORI-alpha.cmd」からアプリを起動してください。'));
    return;
  }
  try {
    store=await openStore();
    state=store.state;
    document.querySelectorAll('[data-route]').forEach(button=>button.addEventListener('click',()=>go(button.dataset.route,button.dataset.route==='grading'?{mode:defaultGradingEntryMode()}:{})));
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
