// From the repo root: node apps/web/scripts/print-texas-guide.mjs [proof-directory]
// Use the same print dependencies and fonts as the seed cards.
import { createRequire } from 'node:module';
import { readFileSync, writeFileSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import crops from '../src/site/first-garden/crops.json' with { type: 'json' };
import table from '../src/site/first-garden/print-planting-table.json' with { type: 'json' };
import zones from '../src/site/first-garden/zones.json' with { type: 'json' };

const require = createRequire(new URL('../../../print/seed-cards/package.json', import.meta.url));
const { chromium } = require('playwright');
const QRCode = require('qrcode');
const jsQR = require('jsqr');
const { PDFDocument } = require('pdf-lib');
const web = fileURLToPath(new URL('../', import.meta.url));
const art = 'public/images/first-garden/';
const output = join(web, 'public/guides/texas-kitchen-garden-checklist.pdf');
const link = 'https://oliviasgarden.org/guides';
const target = link + '/texas-kitchen-garden-checklist?utm_source=first_garden_worksheet&utm_medium=print&utm_campaign=first_garden';
const ink = '#231b16', soil = '#4f3825', moss = '#426b3f', cream = '#f7f2e7', gold = '#d8a741';
const data = file => readFileSync(file).toString('base64');
const font = (family, weight) => {
  const file = require.resolve(`@fontsource/${family}/files/${family}-latin-${weight}-normal.woff2`);
  return `@font-face{font-family:${family};font-weight:${weight};src:url(data:font/woff2;base64,${data(file)})}`;
};
const css = `
  ${font('gelasio',700)}${font('fira-sans',400)}${font('fira-sans',600)}
  @page{size:letter;margin:0}body{margin:0;print-color-adjust:exact}
  body>svg{display:block;width:612pt;height:792pt;break-after:page}
  body>svg:last-child{break-after:auto}
`;

// All coordinates are printer's points. Text is live, including the supplied map.
let content = '';
function text(x,y,value,size=10,weight=400,color=ink,anchor='start',family='fira-sans') {
  content += `<text x="${x}" y="${y}" fill="${color}" text-anchor="${anchor}" font-size="${size}" font-family="${family}" font-weight="${weight}">${value}</text>`;
}
function center(x,y,value,...args) {
  const [size,weight,color,family] = args;
  text(x,y,value,size,weight,color,'middle',family);
}
function rect(x,y,w,h,fill,r=0,stroke='none',sw=1,opacity=1) {
  content += `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${r}" fill="${fill}" fill-opacity="${opacity}" stroke="${stroke}" stroke-width="${sw}"/>`;
}
function path(d,fill='none',stroke=soil,width=1) {
  content += `<path d="${d}" fill="${fill}" stroke="${stroke}" stroke-width="${width}" stroke-linecap="round" stroke-linejoin="round"/>`;
}
function circle(x,y,r,fill) {
  content += `<circle cx="${x}" cy="${y}" r="${r}" fill="${fill}"/>`;
}
function vector(file,x,y,w,h) {
  let svg = readFileSync(resolve(web,file),'utf8').replace(/<\?xml.*?\?>/,'').replace(/ (width|height)="[^"]*"/g, (match, key, offset, source) =>
    offset < source.indexOf('>') ? '' : match);
  if (file.endsWith('zones-print.svg')) {
    svg = svg.replace('Georgia,serif','gelasio').replace("'Trebuchet MS','Segoe UI',sans-serif",'fira-sans');
  }
  content += svg.replace('<svg ',`<svg x="${x}" y="${y}" width="${w}" height="${h}" `);
}
// The approved painted assets sit on paper. Keep 360 ppi at their placed size.
const paintings = new Map();
for (const [name,width] of Object.entries({
  'bed-cutaway':178,'bucket-cutaway':178,'soil-check':108,
  'uhoh-yellow':79.2,'uhoh-wilt':79.2,'uhoh-holes':79.2
})) {
  const jpeg=await sharp(join(web,art+name+'.png')).resize(Math.ceil(width*5))
    .flatten({background:'#fffdf8'}).jpeg({quality:95,chromaSubsampling:'4:4:4'}).toBuffer();
  paintings.set(name,jpeg.toString('base64'));
}
function raster(name,x,y,w,h) {
  content += `<image x="${x}" y="${y}" width="${w}" height="${h}" href="data:image/jpeg;base64,${paintings.get(name)}"/>`;
}
function icon(id,x,y,size) {
  const shared = ['radish','lettuce','tomato','basil'].includes(id);
  vector((shared?'../grn/public/images/botanical/crops/':art+'crop-')+id+'.svg',x,y,size,size);
}
function section(n,title,y) {
  circle(55,y-5,11,moss);
  center(55,y-1,n,12,600,'white');
  text(73,y,title,16,700,soil,'start','gelasio');
}
function check(x,y,label) {
  rect(x,y,12,12,'white',1.6,soil);
  if(label) text(x+17,y+10,label,10,600);
}
function field(x,y,label,start,end) {
  assert(end-start>=108);
  text(x,y,label,11,600,soil);
  path(`M${start} ${y+1}H${end}`);
}
function page() {
  const html = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 612 792">${content}</svg>`;
  content = '';
  return html;
}
function dates(range) {
  const [a,b] = range.split(' – ');
  return a+'–'+(a.slice(0,3)===b.slice(0,3)?b.slice(4):b);
}
// Decorative artwork stays separate from the instructional illustrations.
function motif(x,y,angle,scale,draw) {
  content+=`<g transform="translate(${x} ${y}) rotate(${angle}) scale(${scale})">`;
  draw();
  content+='</g>';
}

function leaf(x,y,angle,scale,color) {
  motif(x,y,angle,scale,()=>{
    path('M0 0Q-13-10 0-27Q13-10 0 0Z',color,'none');
    path('M0 0Q-2-10 0-21M-1-9L-5-14M-1-13L4-17','none','#f7f2e7',.85);
  });
}

function flower(x,y,scale) {
  motif(x,y,12,scale,()=>{
    for(let i=0;i<13;i++)motif(0,0,i*360/13,1,()=>{
      path('M-2-4Q-6-14 0-17Q6-13 2-4Z',i%2?gold:'#edbd54','#bd7929',.45);
    });
    circle(0,0,6,soil);
    for(let i=0;i<8;i++)circle(4*Math.cos(i*.785),4*Math.sin(i*.785),.65,gold);
    circle(0,0,1.6,'#8a5220');
  });
}

function sprig(x,y,angle,scale) {
  motif(x,y,angle,scale,()=>{
    path('M0 0Q9-22 2-44T4-81','none','#668953',1.35);
    leaf(4,-15,-48,.96,'#789454');
    leaf(5,-25,48,.9,moss);
    leaf(3,-39,-50,.77,'#9eb376');
    leaf(0,-50,41,.79,'#789454');
    leaf(0,-62,-42,.65,moss);
    leaf(2,-72,38,.57,'#9eb376');
    flower(4,-84,.84);
  });
}

function bee(x,y,angle,scale) {
  motif(x,y,angle,scale,()=>{
    path('M0-2C-18-13-6-19 0-7C5-20 15-9 3-3Z','#fffdf8','#7d966c',1);
    path('M-11 0Q-2-10 7-2Q9 5 0 6Q-7 6-11 0Z',gold,soil,.9);
    path('M-5-3Q-7 0-4 4M1-4Q-1 0 2 5','none',soil,2.4);
    circle(7,0,3.8,soil);
    path('M8-2Q10-7 13-6M8-1L14-3');
  });
}

// A garden vignette ties the opening masthead to the harvest footer.
function garden(x,y,scale) {
  motif(x,y,0,scale,()=>{
    circle(126,-27,19,'#f5cb68');
    path('M0 0Q46-9 80-22T169-25Q200-30 225-18L225 0Z','#d9e3bd','none');
    path('M0 0Q63-26 120-12T225-24L225 0Z','#aec683','none');
    path('M19 0Q65-11 112-5T225-12V0Z','#819e64','none');
    sprig(196,-1,12,.72);
    sprig(192,-1,-22,.56);
    sprig(62,0,-18,.42);
    leaf(159,0,-35,.7,moss);
    leaf(159,0,28,.88,'#6f8f5f');
    content+='<path d="M5-36C32-64 50-18 64-39C74-54 48-53 62-38Q74-27 91-43" fill="none" stroke="#8a6b4f" stroke-width=".95" stroke-linecap="round" stroke-dasharray="2 4"/>';
    bee(100,-48,-19,.85);
  });
}

function backdrop(second) {
  content+='<g aria-hidden="true">';
  rect(0,0,612,792,'#fffdf8');
  // Light washes wrap the outer edges while the writing surface stays clear.
  path('M0 0H612V192Q574 161 579 106Q582 44 503 39Q386 32 307 39T106 32Q8 21 32 128Q42 187 0 224Z','#eef2df','none');
  path('M0 0H286Q185 23 86 20Q36 17 0 65Z','#f6e8bf','none');
  path('M0 618Q37 686 32 724Q31 772 142 762T343 764T529 757Q585 758 581 704Q576 659 612 621V792H0Z','#eef2df','none');
  path('M612 722Q577 779 484 777T300 792H612Z','#f6e8bf','none');
  sprig(27,113,-2,.58);
  sprig(581,760,2,.64);
  sprig(30,758,-4,.52);
  sprig(582,103,1,.52);
  if(second){
    // A small patch of flowering plants and a monarch beside the harvest link.
    path('M263 747Q312 711 376 734Q441 709 490 747Z','#dbe4c8','none');
    path('M268 747Q330 727 390 739Q449 725 488 747Z','#afc689','none');
    sprig(324,746,-21,.48);
    sprig(330,744,9,.66);
    sprig(432,745,24,.54);
    leaf(310,747,-54,.7,moss);
    leaf(346,745,46,.89,moss);
    leaf(413,746,-38,.72,moss);
    leaf(423,746,14,.65,'#6f8f5f');
    leaf(453,746,45,.58,moss);
    motif(382,709,-17,1,()=>{
      vector('../../docs/design/pages/monarch.svg',-23,-23,46,46);
    });
    path('M142 55Q230 39 287 53T385 43','none','#b5c49c',1.1);
    bee(399,46,-12,.82);
    leaf(157,53,49,.57,'#819e64');
    leaf(169,51,120,.62,'#6f8f5f');
  } else {
    garden(354,83,.92);
    path('M302 64H338','none',gold,1.4);
    leaf(338,64,59,.64,'#6f8f5f');
    leaf(333,64,115,.55,'#819e64');
  }
  content+='</g>';
}

function plan() {
  backdrop(false);
  vector('public/images/icons/logo.svg',44,44,40,41);
  text(95,69,'Olivia’s Garden Foundation',14,700,moss,'start','gelasio');

  text(44,116,'My first Texas garden',30,700,moss,'start','gelasio');
  text(391,113,'Fill in the lines. That’s your plan.',12);
  section(1,'When can I plant?',146);
  text(247,145,'Find your zone.',12);
  vector(art+'texas-frost-zones-print.svg',44,155,206,196);
  const columns = [274,321,390,461,533];
  rect(259,158,309,33,moss,5);
  ['Zone','Potatoes','Lettuce and|radishes','Tomatoes|and zucchini','Okra, basil|and melons'].forEach((title,i)=>{
    const lines=title.split('|');
    lines.forEach((s,j)=>center(columns[i],lines.length===1?178:173+j*11,s,10,600,'white'));
  });
  table.forEach(({zone,windows},i)=>{
    const y=202+i*20;
    if(i%2===0)rect(259,y-10,309,20,cream,3);
    const {color,ink:fg}=zones.find(z=>z.zone===zone);
    circle(columns[0],y,8,color);
    center(columns[0],y+3.5,zone,10,600,fg);
    Object.values(windows).forEach((range,j)=>center(columns[j+1],y+3.5,dates(range)));
  });
  field(260,336,'My zone:',309,418);
  text(429,336,'Frost in the forecast? Wait.',10,600,soil);
  path('M44 355H568','none',gold);
  section(2,'Where will it grow?',375);
  text(44,394,'Check when it’s sunny. You want all three.',12);
  field(338,388,'My spot:',386,567);
  ['morning','noon','afternoon'].forEach((time,i)=>{
    const x=130+i*176;
    vector(art+'sun-'+time+'.svg',x-68.4,396,136.8,95.76);
    check(x-[28,21,32][i],490,time[0].toUpperCase()+time.slice(1));
  });
  path('M44 509H568','none',gold);
  section(3,'What will I grow?',529);
  text(223,528,'Pick 3 or 4. Start with Workhorse.',12);
  const layers = [
    ['Joy',142,'#a3527e',.25,['melon'],30],
    ['Flavor',150,gold,.35,['basil'],53],
    ['Fresh',226,'#6f8f5f',.30,['lettuce','radish'],44],
    ['Workhorse',336,moss,.40,['tomato','zucchini','okra'],63],
    ['Foundation',342,'#7a533c',.30,['potato'],157]
  ];
  layers.forEach(([layer,width,color,opacity,ids,inset],i)=>{
    const x=216-width/2,y=538+i*32,work=i===3;
    rect(x,y,width,29,color,4,work?moss:'none',2,opacity);
    text(x+6,y+(work?12:18),layer,10,600,soil);
    if(work){
      rect(x+5,y+14,53,13,moss,3);
      center(x+31.5,y+24,'Start here',10,600,'white');
    }
    ids.forEach((id,j)=>{
      const crop=crops.find(c=>c.id===id);
      const left=x+inset+j*(work?91:90);
      check(left,y+8);
      icon(id,left+13,y+1,26);
      text(left+39,y+12,crop.name,10,600);
      text(left+39,y+23,crop.buy+', '+crop.containerGallons+' gal');
    });
  });
  center(216,711,'A garden to grow into. Add a layer each season.',10,400,soil);
  for(let i=0;i<4;i++){
    const y=537+51*i;
    rect(397,y-6,2.5,34,i%2===0?gold:'#6f8f5f',1);
    field(406,y,'Crop',454,566);
    field(406,y+25.5,'Plant on',454,566);
  }
  rect(44,722,524,26,cream,5);
  ['Seeds or plants','Buckets','Potting mix','Watering can','Straw','Tomato cage'].forEach((s,i)=>
    check([51,151,224,313,409,469][i],729,s));
  return page();
}
function leader(x,y,end,baseline,label) {
  path(`M${x} ${y}L${end-6} ${baseline-3}H${end}`,'none','white',2.4);
  circle(x,y,2.6,'white');
  circle(x,y,1.7,soil);
  path(`M${x} ${y}L${end-6} ${baseline-3}H${end}`);
  text(end+3,baseline,label,10,600,soil);
}
function qr() {
  const {modules}=QRCode.create(target,{errorCorrectionLevel:'M'});
  let d='';
  for(let y=0;y<modules.size;y++)for(let x=0;x<modules.size;x++){
    if(modules.get(y,x))d+=`M${x+4} ${y+4}h1v1h-1Z`;
  }
  content+=`<g transform="translate(503 683) scale(${65/(modules.size+8)})">`;
  rect(0,0,modules.size+8,modules.size+8,'white');
  path(d,'black','none');
  content+='</g>';
}
function grow() {
  backdrop(true);
  section(4,'Plant it',60);
  const w=178, h=w*7/8;
  center(106,78,'Bucket',11,600,soil);
  center(303,78,'Bed',11,600,soil);
  raster('bucket-cutaway',44,79,w,h);
  raster('bed-cutaway',241,79,w,h);
  leader(121,130,182,109,'Seed');
  leader(132,168,182,156,'Potting mix');
  leader(151,206,182,209,'Drain holes');
  leader(318,130,380,109,'Seed');
  leader(343,142,380,140,'Compost');
  leader(333,184,380,185,'Your soil');
  rect(424,70,144,163,cream,6);
  center(496,88,'How deep?',13,700,soil,'gelasio');
  path('M431 99H561','none',soil,1.4);
  const depths=[...new Set(crops.map(c=>c.seedDepthInches).filter(Boolean))].sort((a,b)=>a-b);
  depths.forEach((depth,i)=>{
    const x=435+i*10, y=99+depth*16;
    path(`M${x} 100V${y}`,'none','#8a6b4f',.75);
    path(`M${x-4} ${y-2}q8-3 8 2q-1 5-8-2Z`,gold);
    const order=['zucchini','lettuce','radish','okra','melon','potato'];
    const names=crops.filter(c=>c.seedDepthInches===depth)
      .sort((a,b)=>order.indexOf(a.id)-order.indexOf(b.id))
      .map(c=>c.name.toLowerCase().replace('small melons','melons'));
    names[0]=names[0][0].toUpperCase()+names[0].slice(1);
    const number=depth===.5?'½':depth;
    const ty=[111,142,166][i];
    text(466,ty,number+' in',10,600,moss);
    if(depth===.5){
      text(489,ty,names[0]+',');
      text(466,ty+12,names.slice(1).join(', '));
    } else {
      text(487,ty,names.join(', '));
    }
  });
  path('M439 185H558','none',gold);
  center(498,201,'Tomatoes and basil:',10,600);
  center(498,215,'same depth as their pot');
  field(46,255,'I planted on:',115,282);
  path('M44 266H568','none',gold);
  section(5,'Keep it alive',287);
  path('M80 360.36H381','none',soil,.8);
  const frames=['1-sprout','2-thin','3-mulch','4-flower'];
  const jobs=['keep soil damp.','snip extras.','add straw.','food is coming.'];
  frames.forEach((f,i)=>{
    const x=87+92*i;
    vector(art+'grow-'+f+'.svg',x-39.6,297,79.2,79.2);
    center(x,387,['Sprout:','Crowded:','Growing:','Flowers:'][i],10,600,soil);
    center(x,399,jobs[i]);
  });
  raster('soil-check',446,295,108,81);
  center(500,387,'Dry? Water.',11,600,moss);
  center(500,400,'Damp? Wait.',11,600,moss);
  rect(44,411,198,153,cream,6);
  center(143,428,'Color a drop each day you check.',12);
  for(let i=0;i<8;i++){
    const y=438+14.9*i;
    text(54,y+9,'Week '+(i+1),10,600,soil);
    for(let j=0;j<7;j++){
      const x=105+j*20;
      path(`M${x} ${y}c-1 2-4 5-4 7a4 4 0 0 0 8 0c0-2-3-5-4-7Z`,'white',soil,.85);
    }
  }
  text(255,428,'Uh-oh',14,700,soil,'start','gelasio');
  path('M306 424H568','none',gold);
  const fixes=[
    ['yellow','Yellow at the bottom?','Water less. Then feed.'],
    ['wilt','Droopy but wet?','Add drain holes.'],
    ['holes','Holes?','Look under leaves.','Pick bugs off.']
  ];
  fixes.forEach(([id,...lines],i)=>{
    const x=306+i*105;
    raster('uhoh-'+id,x-39.6,435,79.2,79.2);
    lines.forEach((s,j)=>center(x,529+j*12,s,10,j?400:600));
  });
  path('M44 573H568','none',gold);
  section(6,'Pick it',593);
  field(324,593,'My first harvest:',411,567);
  const harvest=[
    ['radish','Size of a','big marble'],['lettuce','Outer leaves','first'],['zucchini','6 to 8 in'],
    ['okra','2 to 4 in'],['tomato','Full color'],['basil','Pinch the','tops'],
    ['potato','When the','tops die back'],['melon','Slips off','the vine']
  ];
  harvest.forEach(([id,...lines],i)=>{
    const x=75+66*i;
    icon(id,x-18,599,36);
    lines.forEach((s,j)=>center(x,647+j*11,s,10,600));
  });
  path('M44 674H568','none',gold);
  text(45,706,'Get your exact dates:',16,700,soil,'start','gelasio');
  content+=`<a href="${link}">`;
  text(45,732,'oliviasgarden.org/guides',19,600,moss);
  content+='</a>';
  qr();
  return page();
}

async function build(dir) {
  const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH});
  const pdf=join(dir,'worksheet.pdf');
  try {
    const tab=await browser.newPage();
    tab.on('console', message=>console.log(message.text()));
    await tab.setContent(`<!doctype html><meta charset="utf-8"><style>${css}</style>${plan()}${grow()}`);
    await tab.emulateMedia({media:'print'});
    await tab.evaluate(async()=>{
      await document.fonts.ready;
      if([...document.fonts].some(f=>f.status!=='loaded'))throw Error('Font missing');
      for (const page of document.querySelectorAll('body>svg')) {
        const bounds=page.getBoundingClientRect();
        const labels=[];
        for(const t of page.querySelectorAll('text')){
          const box=t.getBoundingClientRect();
          const frame=t.ownerSVGElement.getBoundingClientRect();
          if(box.left<frame.left||box.right>frame.right||box.top<frame.top||box.bottom>frame.bottom)
            throw Error('Clipped: '+t.textContent);
          if(t.ownerSVGElement!==page)continue;
          if(box.left<bounds.left+57||box.right>bounds.right-57||box.bottom>bounds.bottom-57||box.top<bounds.top+57)
            throw Error('Margin: '+t.textContent);
          for(const [other,r] of labels) {
            if(Math.min(r.right,box.right)-Math.max(r.left,box.left)>0 &&
               Math.min(r.bottom,box.bottom)-Math.max(r.top,box.top)>4)
              throw Error('Overlap: '+other+' / '+t.textContent);
          }
          labels.push([t.textContent,box]);
        }
      }
    });
    await tab.pdf({path:pdf,preferCSSPageSize:true,printBackground:true});
  } finally { await browser.close(); }
  const doc=await PDFDocument.load(readFileSync(pdf));
  assert.equal(doc.getPageCount(),2);
  const fonts=execFileSync('pdffonts',[pdf],{encoding:'utf8'});
  assert.match(fonts,/FiraSans/i);
  assert.match(fonts,/Gelasio/i);
  for(const line of fonts.trim().split('\n').slice(2))assert.match(line,/yes\s+yes\s+yes/,line);
  const printed=execFileSync('pdftotext',['-layout',pdf,'-'],{encoding:'utf8'}).replace(/\s+/g,' ');
  for(const {windows} of table) for(const range of Object.values(windows)) {
    assert(printed.includes(dates(range)), 'Missing planting window '+range);
  }
  const urls=execFileSync('pdfinfo',['-url',pdf],{encoding:'utf8'});
  assert(urls.includes(link),urls);
  execFileSync('pdftoppm',['-r','300','-png',pdf,join(dir,'page')]);
  for(const n of [1,2]){
    const png=sharp(join(dir,`page-${n}.png`));
    await png.clone().greyscale().withMetadata({density:300}).png().toFile(join(dir,`page-${n}-gray.png`));
    if(n===2){
      const {data,info}=await png.extract({left:2030,top:2820,width:400,height:380}).ensureAlpha().raw().toBuffer({resolveWithObject:true});
      assert.equal(jsQR(new Uint8ClampedArray(data),info.width,info.height)?.data,target,'QR decode failed');
    }
  }
  writeFileSync(output,readFileSync(pdf));
  console.log('Verified two pages, layout, fonts, guide link and QR.');
}
const proofs=process.argv[2];
const dir=proofs?resolve(proofs):mkdtempSync(join(tmpdir(),'first-garden-'));
mkdirSync(dir,{recursive:true});
try { await build(dir); } finally { if(!proofs)rmSync(dir,{recursive:true,force:true}); }
