import { sessionsWithOriginalTerms, validPageRect } from './alpha-import.mjs';
import { normalizeRosterState } from './alpha-roster.mjs';

const DB_NAME = 'yutori-alpha-local-v1';
const BACKUP_TYPE = 'yutori-alpha-backup';
const TEMPLATE_SHARE_TYPE = 'yutori-alpha-template';
const EMPTY = () => ({templates:[],classes:[],sessions:[]});
const imagePattern = /^data:image\/(?:jpeg|png|webp);base64,/;
const assetPattern = /^data:(?:image\/(?:jpeg|png|webp)|application\/pdf);base64,/;

function transform(value, visit) {
  if (Array.isArray(value)) return value.map(item => transform(item,visit));
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(visit(value)).map(([key,item]) => [key,transform(item,visit)]));
}

export function splitImages(state) {
  const images = new Map();
  const metadata = transform(state, value => {
    if (typeof value.dataUrl !== 'string' || !assetPattern.test(value.dataUrl)) return value;
    const {dataUrl,...record}=value;
    const key=String(record.id || '');
    if (!key) throw new Error('保存する画像の識別情報が見つかりません。');
    if (images.has(key) && images.get(key) !== dataUrl) throw new Error('重複した画像の識別情報があります。');
    images.set(key,dataUrl);
    return {...record,$image:key};
  });
  return {metadata,images};
}

export function joinImages(metadata, images) {
  return transform(metadata, value => {
    if (!Object.hasOwn(value,'$image')) return value;
    const {$image,...record}=value;
    if (!images.has($image)) throw new Error('保存した答案画像の一部を読み込めませんでした。');
    return {...record,dataUrl:images.get($image)};
  });
}

const request = action => new Promise((resolve,reject) => {
  action.onsuccess=() => resolve(action.result);
  action.onerror=() => reject(action.error);
});

function transactionEnd(transaction) {
  return new Promise((resolve,reject) => {
    transaction.oncomplete=resolve;
    transaction.onabort=() => reject(transaction.error || new Error('保存処理が中断されました。'));
    transaction.onerror=() => reject(transaction.error);
  });
}

function normalizeStoredState(state) {
  const normalized = normalizeRosterState(state);
  const sessions = sessionsWithOriginalTerms(normalized.templates, normalized.sessions);
  return sessions === normalized.sessions ? normalized : { ...normalized, sessions };
}

export async function openStore() {
  const opening=indexedDB.open(DB_NAME,1);
  opening.onupgradeneeded=() => {
    opening.result.createObjectStore('metadata');
    opening.result.createObjectStore('pages',{keyPath:'id'});
  };
  const database=await request(opening);
  const reading=database.transaction(['metadata','pages'],'readonly');
  const [metadata,pages]=await Promise.all([
    request(reading.objectStore('metadata').get('app')),
    request(reading.objectStore('pages').getAll()),
  ]);
  let known=new Map(pages.map(({id,data}) => [id,data]));
  let revision=metadata?.revision || 0;
  let writes=Promise.resolve();
  return {
    state:metadata?normalizeStoredState(joinImages(metadata.data || metadata,known)):EMPTY(),
    save(state) {
      const next=splitImages(state);
      const pending=writes.catch(() => {}).then(async () => {
        const transaction=database.transaction(['metadata','pages'],'readwrite');
        const end=transactionEnd(transaction);
        const main=transaction.objectStore('metadata');
        const latest=await request(main.get('app'));
        if ((latest?.revision || 0)!==revision) {
          transaction.abort();
          await end.catch(()=>{});
          throw new Error('別の画面で保存されました。最新のデータを読み込むため、ページを再読み込みしてください。');
        }
        const images=transaction.objectStore('pages');
        for (const [id,data] of next.images) if (known.get(id)!==data) images.put({id,data});
        for (const id of known.keys()) if (!next.images.has(id)) images.delete(id);
        main.put({revision:revision+1,data:next.metadata},'app');
        await end;
        known=next.images;
        revision+=1;
      });
      writes=pending;
      return pending;
    },
  };
}

export function createBackup(state) {
  const {metadata,images}=splitImages(state);
  return JSON.stringify({kind:BACKUP_TYPE,version:2,savedAt:new Date().toISOString(),metadata,assets:[...images]});
}

export function restoreBackup(text) {
  const backup=JSON.parse(text);
  if (backup?.kind!==BACKUP_TYPE || ![1,2].includes(backup.version)) throw new Error('YUTORIαのバックアップを選んでください。');
  let state=backup.state;
  if (backup.version===2) {
    if (!Array.isArray(backup.assets) || !backup.assets.every(asset=>Array.isArray(asset) && asset.length===2 &&
        typeof asset[0]==='string' && typeof asset[1]==='string' && assetPattern.test(asset[1]))) {
      throw new Error('バックアップのPDF・画像データを読み込めませんでした。');
    }
    const assets=new Map(backup.assets);
    if (assets.size!==backup.assets.length) throw new Error('バックアップに重複したPDF・画像が含まれています。');
    state=joinImages(backup.metadata,assets);
  }
  if (!state ||
      !['templates','classes','sessions'].every(key => Array.isArray(state[key])) ||
      !state.templates.every(test => typeof test?.id==='string' && typeof test.name==='string' &&
        Array.isArray(test.regions) && Array.isArray(test.pages) && test.pages.every(page => imagePattern.test(page?.dataUrl))) ||
      !state.classes.every(group => typeof group?.name==='string' && Array.isArray(group.students)) ||
      !state.sessions.every(session => typeof session?.id==='string' && Array.isArray(session.template?.pages) &&
        Array.isArray(session.template?.regions) && Array.isArray(session.cohorts) &&
        session.cohorts.every(group => Array.isArray(group?.rows) && group.rows.every(row => Array.isArray(row?.pages))))) {
    throw new Error('YUTORIαのバックアップを選んでください。');
  }
  splitImages(state);
  return normalizeStoredState(state);
}

const shareFormatError = 'YUTORIαの原本共有ファイルを選んでください。';
const shareContentError = '原本共有ファイルの原本設定または画像データを読み込めませんでした。';
const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const isText = (value) => typeof value === 'string';
const isId = (value) => isText(value) && value.trim().length > 0;
const positive = (value) => Number.isFinite(value) && value > 0;
const isPoints = (value) => Number.isFinite(value) && value >= 0;
const isTextList = (value) => Array.isArray(value) && value.every(isText);
const rectKeys = ['x','y','w','h'];
const rectFields = Object.fromEntries(rectKeys.map((key) => [key,Number.isFinite]));
const pageFields = {
  id:isId,width:positive,height:positive,mmWidth:positive,mmHeight:positive,
  rotation:Number.isFinite,angle:Number.isFinite,shiftX:Number.isFinite,shiftY:Number.isFinite,
};
const regionKinds = new Set(['answer','identity','score','stats','model']);

function requireShare(valid) {
  if (!valid) throw new Error(shareContentError);
}

function shareFields(source, validators) {
  requireShare(isRecord(source));
  return Object.fromEntries(Object.entries(validators).flatMap(([key, check]) => {
    if (!Object.hasOwn(source,key) || source[key] === undefined) return [];
    requireShare(check(source[key]));
    return [[key,source[key]]];
  }));
}

function shareDataUrl(value) {
  if (!isText(value) || !imagePattern.test(value)) return false;
  const data = value.slice(value.indexOf(',') + 1);
  return data.length % 4 === 0 && /^[a-z0-9+/]+={0,2}$/i.test(data);
}

function shareOriginal(template, asset) {
  const head = shareFields(template, {
    id:isId,name:isId,subject:isText,grade:isText,term:isText,criteria:isTextList,criterionOptions:isTextList,
    answerRegistrationMode:(mode) => mode === 'image' || mode === 'text',
  });
  requireShare(head.id && head.name && Array.isArray(template.pages) && template.pages.length && Array.isArray(template.regions));

  function pageRecord(page) {
    const fields = shareFields(page,pageFields);
    requireShare(fields.id && fields.width && fields.height);
    return { ...fields,...asset(page) };
  }

  const pages = template.pages.map(pageRecord);
  const extra = {};
  if (template.practiceModelPages != null) {
    requireShare(Array.isArray(template.practiceModelPages));
    extra.practiceModelPages = template.practiceModelPages.map(pageRecord);
  }

  function problemRect(source, problemPage) {
    const result = shareFields(source, { id:isId,label:isText,criterion:isText,...rectFields });
    requireShare(result.id && typeof result.label === 'string');
    if (rectKeys.some((key) => Object.hasOwn(result,key))) {
      requireShare(validPageRect(pages,{...result,page:problemPage}));
    }
    return result;
  }

  const problemSlots = new Map();
  if (template.redoProblems != null) {
    requireShare(Array.isArray(template.redoProblems));
    extra.redoProblems = template.redoProblems.map((problem) => {
      const result = problemRect(problem,problem?.page);
      requireShare(Number.isInteger(problem.page) && pages[problem.page] && !problemSlots.has(result.id));
      result.page = problem.page;
      const ids = new Set();
      if (problem.subquestions != null) {
        requireShare(Array.isArray(problem.subquestions));
        result.subquestions = problem.subquestions.map((subquestion) => {
          const slot = { ...problemRect(subquestion,problem.page),...shareFields(subquestion,{
            points:isPoints, usePreviousPrompt:(value) => typeof value === 'boolean',
          }) };
          requireShare(!ids.has(slot.id));
          ids.add(slot.id);
          return slot;
        });
      }
      problemSlots.set(result.id,ids);
      return result;
    });
  }

  const hasPage = (value) => Number.isInteger(value) && Boolean(pages[value]);
  const isScope = (value) => value === null || value === '' || value === 'all' || hasPage(value)
    || (isText(value) && /^\d+$/.test(value) && hasPage(Number(value)));
  const regionIds = new Set();
  const regions = template.regions.map((region) => {
    const result = shareFields(region, {
      id:isId,kind:(kind) => regionKinds.has(kind),label:isText,page:hasPage,...rectFields,
      answer:isText,points:isPoints,criterion:isText,scope:isScope,
      practice:(value) => typeof value === 'boolean' || isText(value),practiceText:isText,practicePrompt:isText,
      redoProblemId:isId,redoSubquestionId:isId,
    });
    requireShare(result.id && result.kind && validPageRect(pages,result) && !regionIds.has(result.id));
    regionIds.add(result.id);
    if (result.redoProblemId || result.redoSubquestionId) {
      const slots = problemSlots.get(result.redoProblemId);
      requireShare(result.kind === 'answer' && slots && (!result.redoSubquestionId || slots.has(result.redoSubquestionId)));
    }
    if (region.practiceModelRegion === null) result.practiceModelRegion = null;
    else if (region.practiceModelRegion !== undefined) {
      const cutout = shareFields(region.practiceModelRegion, { page:Number.isInteger,...rectFields });
      requireShare(validPageRect(extra.practiceModelPages ?? [],cutout));
      result.practiceModelRegion = cutout;
    }
    return result;
  });

  return { subject:'',grade:'',criteria:[],...head,...extra,pages,regions };
}

export function createTemplateShare(template) {
  const original = shareOriginal(template,(page) => {
    requireShare(shareDataUrl(page.dataUrl));
    return {dataUrl:page.dataUrl};
  });
  let separated;
  try { separated = splitImages(original); }
  catch { throw new Error(shareContentError); }
  const {metadata,images} = separated;
  return JSON.stringify({kind:TEMPLATE_SHARE_TYPE,version:1,metadata,assets:[...images]});
}

export function readTemplateShare(text, uid = () => crypto.randomUUID()) {
  let file;
  try { file = JSON.parse(text); }
  catch { throw new Error(shareFormatError); }
  if (file?.kind !== TEMPLATE_SHARE_TYPE || file.version !== 1) throw new Error(shareFormatError);
  requireShare(Array.isArray(file.assets));
  const assets = new Map();
  for (const entry of file.assets) {
    requireShare(Array.isArray(entry) && entry.length === 2 && isId(entry[0]) && !assets.has(entry[0]));
    assets.set(...entry);
  }

  const reserved = new Set([file.metadata?.id,...assets.keys()]);
  function freshId() {
    const id = uid();
    requireShare(isId(id) && !reserved.has(id));
    reserved.add(id);
    return id;
  }
  const remapped = new Map();
  const incomingImages = new Map();
  const metadata = shareOriginal(file.metadata,(record) => {
    const id = record.$image;
    requireShare(id === record.id);
    const data = assets.get(id);
    requireShare(shareDataUrl(data));
    if (!remapped.has(id)) {
      const incoming = freshId();
      remapped.set(id,incoming);
      incomingImages.set(incoming,data);
    }
    const incoming = remapped.get(id);
    return {id:incoming,$image:incoming};
  });
  requireShare(remapped.size === assets.size);
  metadata.id = freshId();
  return joinImages(metadata,incomingImages);
}
