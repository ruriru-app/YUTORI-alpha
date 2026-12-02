import './assets/yutori-academic-years.js';
import './assets/yutori-class-identity.js';
import './assets/yutori-assessment-context.js';
import './assets/yutori-results-export.js';
import {questionRegions,studentResult} from './alpha-grading.mjs';

const collator=new Intl.Collator('ja',{numeric:true});
const stateLabels={absent:'欠席',missing:'答案なし',ungraded:'未採点',partial:'採点途中'};

export function parseRoster(raw) {
  const seen=new Set();
  const entries=[];
  for (const [index,line] of String(raw).replace(/^\uFEFF/,'').split(/\r?\n/).entries()) {
    if (!line.trim()) continue;
    const match=/^\s*"?([^"\t,]+)"?\s*[\t,](.*)$/u.exec(line);
    const rawNo=match?.[1]?.trim().normalize('NFKC') || '';
    if (['番号','出席番号','No','No.'].includes(rawNo) && !entries.length) continue;
    const name=match?.[2]?.trim().replace(/^"|"$/g,'').replaceAll('""','"') || '';
    if (!/^\d+$/.test(rawNo) || !Number.isSafeInteger(Number(rawNo)) || Number(rawNo)<1 || !name) {
      throw new Error('名簿の'+(index+1)+'行目を「出席番号、氏名」の順に入力してください。');
    }
    const no=String(Number(rawNo));
    if (seen.has(no)) throw new Error('出席番号 '+no+' が重複しています。');
    seen.add(no);
    entries.push({no,name});
  }
  return entries.sort((a,b) => collator.compare(a.no,b.no));
}

export function groupScope(session,group) {
  return {school:String(group.school || '学校未設定'),grade:String(group.grade || session.grade || '学年未設定'),
    year:String(session.year || '年度未設定')};
}

const sameScope=(a,b) => a.school===b.school && a.grade===b.grade && a.year===b.year;

export function listScopes(sessions) {
  return Array.from(new Map(sessions.flatMap(session=>session.cohorts.map(group=>groupScope(session,group)))
    .map(scope=>[JSON.stringify(scope),scope])).values()).sort((a,b)=>collator.compare(a.school+a.grade+a.year,b.school+b.grade+b.year));
}

export function buildResultCsv(sessions,scope,checked=null) {
  const roster=new Map();
  const columns=[];
  const seenHeaders=new Set();
  for (const session of sessions) {
    const groups=session.cohorts.filter(group=>sameScope(groupScope(session,group),scope) &&
      (!checked || checked.has(session.id+'\0'+group.classId)));
    if (!groups.length) continue;
    const scores=new Map();
    for (const group of groups) {
      for (const row of group.rows) {
        const number=Number(row.no);
        const no=Number.isSafeInteger(number)&&number>0?number:String(row.no);
        const key=JSON.stringify([group.name,no]);
        if (roster.has(key) && roster.get(key).name!==row.name) throw new Error(group.name+'・'+no+'番の氏名がテスト間で異なります。');
        if (scores.has(key)) throw new Error(group.name+'・'+no+'番の答案が同じテストに重複しています。');
        roster.set(key,{name:row.name,no,group:group.name});
        scores.set(key,studentResult(session.template,row));
      }
    }
    const criteria=session.template.criteria?.length ? session.template.criteria : [''];
    const questions=questionRegions(session.template);
    if (session.template.criteria?.length && questions.some(question=>!criteria.includes(question.criterion))) {
      throw new Error('「'+session.name+'」に観点が未設定の設問があります。原本の設定と採点データを確認してください。');
    }
    for (const criterion of criteria) {
      const max=questions.filter(question=>!criterion || question.criterion===criterion).reduce((sum,q)=>sum+Number(q.points),0);
      const term=globalThis.YutoriAssessmentContext.TERMS.find(item=>item.value===session.term)?.label || session.term || '';
      const heading=[session.name,criterion,term,max+'点'].filter(Boolean).join(' ');
      let header=heading;
      let suffix=2;
      while (seenHeaders.has(header)) header=heading+'（'+suffix+++'）';
      seenHeaders.add(header);
      columns.push({header,value(key) {
        const result=scores.get(key);
        if (!result) return '対象外';
        if (result.status!=='complete') return stateLabels[result.status] || '未採点';
        return criterion ? result.byCriterion[criterion]?.points || 0 : result.points;
      }});
    }
  }
  if (!columns.length) throw new Error('CSVに出力するテストを選んでください。');
  const headers=['クラス','出席番号','氏名',...columns.map(c=>c.header)];
  const rows=Array.from(roster.entries()).sort(([,a],[,b])=>collator.compare(a.group,b.group) || collator.compare(String(a.no),String(b.no)))
    .map(([key,person])=>[person.group,person.no,person.name,...columns.map(c=>c.value(key))]);
  const csv=globalThis.YutoriResultsExport.encodeResultsCsv({headers,rows,errors:[]});
  return {headers,rows,csv};
}