const DB_NAME = 'yutori-alpha-local-v1';
const BACKUP_TYPE = 'yutori-alpha-backup';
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
    state:metadata?joinImages(metadata.data || metadata,known):EMPTY(),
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
  return state;
}