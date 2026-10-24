// Focused real-reader font control checks. All progress writes are intercepted.
import {readFile,writeFile} from 'node:fs/promises';
import path from 'node:path';import assert from 'node:assert/strict';
const pw=await import(process.env.PLAYWRIGHT_MODULE||'/Users/anuj-mac/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright/index.mjs');
const folder=process.argv[2],live=process.env.LIVE==='1';
const audit=JSON.parse(await readFile(path.join(folder,'audit.json')));
const repairs=JSON.parse(await readFile(path.join(folder,'repair-manifest.json')));
const targets=[];
for(const row of audit){
 const subsets=row.title.startsWith('The Complete Works')?['OEBPS/book3/','OEBPS/book8/']:[''];
 for(const prefix of subsets){
  const doc=row.documents.filter(d=>d.name.startsWith(prefix)&&d.marker).sort((a,b)=>b.proseBlocks-a.proseBlocks)[0];
  assert.ok(doc,`No prose target for ${row.title} ${prefix}`);targets.push({row,doc,prefix});
 }
}
const results=[];
for(const engine of (process.env.ENGINE?[process.env.ENGINE]:['webkit','chromium'])){
 const browser=await pw[engine].launch(engine==='chromium'?{executablePath:'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'}:{});
 try{for(const {row,doc,prefix} of targets){
  if(engine==='chromium'&&!repairs.some(r=>r.id===row.id))continue;
  if(process.env.CHANGED_ONLY==='1'&&!repairs.some(r=>r.id===row.id))continue;
  if(process.env.BOOK&&row.id!==process.env.BOOK)continue;
  console.log('Checking',engine,row.title,doc.name);
  const page=await browser.newPage({viewport:{width:393,height:852},serviceWorkers:'block'});const errors=[];
  try{
   page.on('pageerror',e=>errors.push(e.message));
   await page.route('**/catalog.json*',r=>r.fulfill({json:[{id:row.id,title:row.title,author:'Mario Puzo',format:'EPUB',source:'Local'}]}));
   await page.route('**/api/library-state*',r=>r.fulfill({json:{states:[]}}));
   if(!live){const repair=repairs.find(r=>r.id===row.id);const bytes=await readFile(path.join(folder,repair?.candidate||row.id+'.epub'));await page.route('**/api/book/**',r=>r.fulfill({contentType:'application/epub+zip',body:bytes}));}
   await page.addInitScript(()=>{localStorage.setItem('reading-room-reader-mode','scroll');localStorage.setItem('reading-room-font-size','100');});
   await page.goto('http://anujrpi.local:4311/');await page.locator('.rr-library-dock button[data-view="Library"]').click();await page.locator('.book .cover').click();await page.locator('.epub-viewer iframe').first().waitFor();
   await page.locator('.epub-viewer').evaluate(node=>{let f=node[Object.keys(node).find(k=>k.startsWith('__reactFiber'))];for(;f;f=f.return)for(let h=f.memoizedState;h&&typeof h==='object';h=h.next){const v=h.memoizedState?.current;if(v?.getContents&&v?.display){window.auditR=v;return;}}});
   await page.evaluate(name=>{const r=window.auditR;const item=r.book.spine.spineItems.find(s=>name===decodeURI(s.href)||name.endsWith('/'+decodeURI(s.href)));if(!item)throw Error('No spine match for '+name);r.display(item.href).catch(e=>window.auditNavigationError=e.message);},doc.name);
   // Continuous mode can supersede the display promise while loading neighbours.
   // Assert the requested real document is present instead of waiting on that promise.
   await page.waitForFunction(marker=>{if(window.auditNavigationError)throw Error(window.auditNavigationError);return window.auditR.getContents().some(c=>c.document.body.textContent.includes(marker));},doc.marker);await page.waitForTimeout(1800);
   const measure=()=>page.evaluate(marker=>{
    const c=window.auditR.getContents().find(c=>c.document.body.textContent.includes(marker));if(!c)throw Error('Target document not displayed');
    const el=[...c.document.querySelectorAll('p,div')].reverse().find(e=>e.textContent.includes(marker));
    const walker=c.document.createTreeWalker(el,4);let t;while((t=walker.nextNode())&&!/[A-Za-z]{4}/.test(t.textContent)){};
    const range=c.document.createRange();range.selectNodeContents(t);const boxes=[...range.getClientRects()];
    return {font:parseFloat(c.window.getComputedStyle(t.parentElement).fontSize),width:c.document.documentElement.clientWidth,lines:boxes.length,right:Math.max(...boxes.map(b=>b.right)),zoom:c.window.getComputedStyle(c.document.body).zoom,transform:c.window.getComputedStyle(c.document.body).transform};
   },doc.marker);
   const initial=await measure();await page.locator('.rr-react-sheet-trigger').click();await page.locator('[data-view="menu"]').getByRole('button',{name:'Text',exact:true}).click();
   for(let i=0;i<5;i++)await page.getByRole('button',{name:/^Larger text/}).click();
   await page.waitForTimeout(1800);const larger=await measure();
   assert.ok(larger.font>initial.font*1.4,`Font did not resize ${JSON.stringify({initial,larger})}`);assert.equal(larger.width,initial.width);assert.equal(larger.transform,'none');assert.ok(larger.right<=larger.width+1,'Prose clipped horizontally');assert.ok(larger.lines>=initial.lines,'Not rewrapped');assert.deepEqual(errors,[]);
   if(repairs.some(r=>r.id===row.id)){
    await page.keyboard.press('Escape');await page.locator('.rr-react-sheet-trigger').click();
    await page.evaluate(marker=>{const c=window.auditR.getContents().find(c=>c.document.body.textContent.includes(marker));[...c.document.querySelectorAll('p,div')].reverse().find(e=>e.textContent.includes(marker)).scrollIntoView();},doc.marker);
    await page.waitForTimeout(250);
    await page.screenshot({path:path.join(folder,`${live?'live':'candidate'}-${engine}-${row.id}-${prefix?'section'+prefix.split('/')[1]:'prose'}.png`)});
   }
   const result={engine,title:row.title,doc:doc.name,initial,larger};results.push(result);console.log(JSON.stringify(result));
  }catch(e){console.log('Diagnostic',await page.evaluate(()=>({contents:window.auditR?.getContents().map(c=>({href:c.sectionIndex,text:c.document.body.textContent.slice(0,200)})),displaying:!!window.auditR?.displaying})).catch(()=>null));throw e;}finally{await page.close();}
 }}finally{await browser.close();}
}
await writeFile(path.join(folder,`${live?'live':'candidate'}-checks.json`),JSON.stringify(results,null,2)+'\n');
