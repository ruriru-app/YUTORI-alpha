const PT_TO_MM = 25.4 / 72;
const imageCache = new Map();

export function pageSize(page) {
  const turned = Math.round((Number(page.rotation) || 0) / 90) % 2 !== 0;
  const width = Number(page.width) || 1;
  const height = Number(page.height) || 1;
  const mmWidth = Number(page.mmWidth) || 210;
  const mmHeight = Number(page.mmHeight) || 297;
  return turned ? {width:height,height:width,mmWidth:mmHeight,mmHeight:mmWidth}
    : {width,height,mmWidth,mmHeight};
}

const angleFor=page=>((Number(page.rotation)||0)+(Number(page.angle)||0))*Math.PI/180;
const shiftFor=(page,key)=>.5+(Number(page[key])||0);

export function reprojectPoint(before,after,x,y) {
  if (!Number.isFinite(x) || !Number.isFinite(y)) return {x,y};
  const from=pageSize(before);
  const to=pageSize(after);
  const relativeX=(x-shiftFor(before,'shiftX'))*from.width;
  const relativeY=(y-shiftFor(before,'shiftY'))*from.height;
  const angle=angleFor(after)-angleFor(before);
  const cosine=Math.cos(angle);
  const sine=Math.sin(angle);
  return {x:(relativeX*cosine-relativeY*sine)/to.width+shiftFor(after,'shiftX'),
    y:(relativeX*sine+relativeY*cosine)/to.height+shiftFor(after,'shiftY')};
}

function createCanvas(width, height) {
  const target = document.createElement('canvas');
  target.width = Math.max(1, Math.round(width));
  target.height = Math.max(1, Math.round(height));
  return target;
}

export async function readPdf(file, progress = () => {}) {
  const pdfjs = globalThis.pdfjsLib;
  if (!pdfjs) throw new Error('PDFの読み込み機能を起動できませんでした。ページを再読み込みしてください。');
  pdfjs.GlobalWorkerOptions.workerSrc = new URL('./assets/pdfjs/pdf.worker.min.js', import.meta.url).href;
  const bytes = await file.arrayBuffer();
  const encoded = await new Promise((resolve,reject)=>{
    const reader=new FileReader();
    reader.onload=()=>resolve(reader.result);
    reader.onerror=()=>reject(reader.error || new Error('元のPDFを保存できませんでした。'));
    reader.readAsDataURL(new Blob([bytes],{type:'application/pdf'}));
  });
  const sourcePdf={id:crypto.randomUUID(),name:file.name,dataUrl:encoded};
  const loading = pdfjs.getDocument({data: new Uint8Array(bytes), isEvalSupported: false});
  try {
    const pdf = await loading.promise;
    const pages = [];
    progress(0, pdf.numPages);
    for (let number = 1; number <= pdf.numPages; number += 1) {
      const page = await pdf.getPage(number);
      const natural = page.getViewport({scale:1});
      const scale = Math.min(2.25, 2700 / Math.max(natural.width, natural.height));
      const viewport = page.getViewport({scale});
      const image = createCanvas(viewport.width, viewport.height);
      await page.render({canvasContext:image.getContext('2d', {alpha:false}),viewport,background:'#fff'}).promise;
      pages.push({id:crypto.randomUUID(),dataUrl:image.toDataURL('image/jpeg',.94),width:image.width,height:image.height,
        mmWidth:natural.width * PT_TO_MM,mmHeight:natural.height * PT_TO_MM,sourcePdf});
      image.width=1;
      image.height=1;
      page.cleanup();
      progress(number, pdf.numPages);
    }
    return pages;
  } finally {
    await loading.destroy();
  }
}

function loadImage(dataUrl) {
  if (!imageCache.has(dataUrl)) {
    imageCache.set(dataUrl, new Promise((resolve,reject) => {
      const image = new Image();
      image.onload = () => resolve(image);
      image.onerror = () => reject(new Error('答案画像を開けませんでした。'));
      image.src = dataUrl;
    }));
    if (imageCache.size > 12) imageCache.delete(imageCache.keys().next().value);
  }
  return imageCache.get(dataUrl);
}

async function drawFrame(page, frame, target) {
  const image=await loadImage(page.dataUrl);
  const size=pageSize(page);
  const context=target.getContext('2d',{alpha:false});
  context.fillStyle='#fff';
  context.fillRect(0,0,target.width,target.height);
  context.scale(target.width/frame.width,target.height/frame.height);
  context.translate(-frame.left,-frame.top);
  context.translate(size.width*shiftFor(page,'shiftX'),size.height*shiftFor(page,'shiftY'));
  context.rotate(angleFor(page));
  context.drawImage(image,-image.naturalWidth/2,-image.naturalHeight/2);
  return target;
}

export async function canvas(page, {width,height,maxEdge=2700} = {}) {
  const size=pageSize(page);
  const outputWidth=width || size.width*Math.min(1,maxEdge/Math.max(size.width,size.height));
  const outputHeight=height || outputWidth*size.height/size.width;
  return drawFrame(page,{left:0,top:0,width:size.width,height:size.height},createCanvas(outputWidth,outputHeight));
}

function cropFrame(size, rect) {
  const left=Math.max(0,Math.min(size.width-1,size.width*rect.x));
  const top=Math.max(0,Math.min(size.height-1,size.height*rect.y));
  const width=Math.max(1,Math.min(size.width-left,size.width*rect.w));
  const height=Math.max(1,Math.min(size.height-top,size.height*rect.h));
  return {left,top,width,height};
}

export function cropPageBounds(page, rect, target) {
  const size=pageSize(page);
  const frame=cropFrame(size,rect);
  const scaleX=target.width/frame.width;
  const scaleY=target.height/frame.height;
  return {x:-frame.left*scaleX,y:-frame.top*scaleY,width:size.width*scaleX,height:size.height*scaleY};
}

export async function crop(page, rect, {maxEdge=900} = {}) {
  const frame=cropFrame(pageSize(page),rect);
  const scale=Math.min(1,maxEdge/Math.max(frame.width,frame.height));
  return drawFrame(page,frame,createCanvas(frame.width*scale,frame.height*scale));
}