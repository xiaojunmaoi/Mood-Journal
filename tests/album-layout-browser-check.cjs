const {execFileSync}=require('node:child_process');
const assert=require('node:assert/strict');
const bin=process.env.AGENT_BROWSER_BIN;
if(!bin)throw new Error('Set AGENT_BROWSER_BIN to the installed executable.');
const session=process.env.BROWSER_SESSION||`xinqing-layout-${Date.now()}`;
const base=process.env.TEST_URL||'http://127.0.0.1:4175';
const run=(...args)=>execFileSync(bin,['--session',session,...args],{encoding:'utf8',timeout:45000});
const ev=code=>JSON.parse(execFileSync(bin,['--session',session,'eval','--stdin'],{input:code,encoding:'utf8',timeout:45000}).trim());
const wait=expression=>assert.ok(ev(`new Promise(resolve=>{const started=Date.now();const timer=setInterval(async()=>{try{if(await(${expression})){clearInterval(timer);resolve(true)}}catch{}if(Date.now()-started>15000){clearInterval(timer);resolve(false)}},60)})`),`Timeout: ${expression}`);
const check=(ok,label)=>{assert.ok(ok,label);console.log('PASS '+label)};
// Only run in an isolated automation session: fixture IDs are created there, never in a user's profile.
run('open',base+'/#album');wait('typeof JournalStore!=="undefined" && JournalStore.list().then(()=>true)');
ev(`(async()=>{for(const e of await JournalStore.list())await JournalStore.remove(e.id);const names=['lake','cafe','sunset'];const blobs=await Promise.all(names.map(n=>fetch('assets/journal-demo-'+n+'.webp').then(r=>r.blob())));const rows=[['one',1,'把风景，留在今天','路上看见了喜欢的风景，想把这一刻慢慢收好。',4],['three',3,'今天有些焦虑，想给自己一点时间','今天抬头看见了云，想让自己慢慢缓一缓。',2],['text',0,'没有照片的一天，也值得被记下','这是一篇纯文字记录。自己的日期、心情和正文应该在一起，不要被误认为是旁边照片的说明。',3],['two',2,'两张照片，刚好记住一个午后','光落在窗边，咖啡慢慢变凉。',null],['nine',9,'九张照片串起一段旅程，长标题也能完整地留在自己的记录里','记录生活中的九个小片刻。'+'这一篇有比较长的正文，卡片只展示摘要，点开仍能完整阅读。'.repeat(30),5]];for(let i=0;i<rows.length;i++){const [id,count,title,note,mood]=rows[i],d=new Date();d.setDate(d.getDate()-i);await JournalStore.save(Journal.createEntry({id:'layout-'+id,title,note,mood,date:d.toISOString(),photos:Array.from({length:count},(_,j)=>({id:id+'-'+j,blob:blobs[j%3],name:names[j%3],width:j%3?1000:1400,height:j%3?1000:933}))}));}return true})()`);
run('reload');wait('document.querySelectorAll(".album-card").length===5');
check(ev(`(()=>{const expected=[1,3,0,2,9],cards=[...document.querySelectorAll('.album-card')];return cards.every((c,i)=>c.querySelectorAll('.album-cover img').length===Math.min(expected[i],3)&&(expected[i]===0?!c.querySelector('.photo-badge'):c.querySelector('.photo-badge').textContent===expected[i]+'张'))})()`),'preview count and total photo count belong to the same diary');
check(ev(`!document.querySelector('#album-list').textContent.includes('阅读日记') &&
  [...document.querySelectorAll('.album-row')].every(row =>
    row.querySelector(':scope > .album-card a.album-read-link') && row.querySelector(':scope > button.album-card-delete'))`),
  'each card is a reading link with a separate delete button and no reading hint');
for(const width of [320,390,430,640,768,960,1024,1440,1912]){
 run('set','viewport',String(width),'1000');
 check(ev(`(()=>{const grid=document.querySelector('#album-list'),list=grid.getBoundingClientRect(),gap=parseFloat(getComputedStyle(grid).rowGap),cards=[...document.querySelectorAll('.album-card')];return document.documentElement.scrollWidth<=innerWidth && cards.every((c,i)=>{const r=c.getBoundingClientRect(),last=cards[i-1]?.getBoundingClientRect();return Math.abs(r.width-list.width)<2&&(!last||r.top>=last.bottom+gap-1)})})()`),`each diary owns a full row without overflow at ${width}px`);
 check(ev(`(()=>{const cards=[...document.querySelectorAll('.album-card')];return cards.every(c=>{const r=c.getBoundingClientRect(),copy=c.querySelector('.album-card-copy').getBoundingClientRect(),media=c.querySelector('.album-cover')?.getBoundingClientRect();return copy.left>=r.left-1&&copy.right<=r.right+1&&copy.bottom<=r.bottom+1&&(!media||(innerWidth<=960?copy.top>=media.bottom:copy.left>=media.right))})})()`),`photos, long title, mood and text stay in their own record at ${width}px`);
 check(ev(`(() => {
   const cards = [...document.querySelectorAll('.album-card')];
   return cards.every((card, index) => {
     const mood = card.querySelector('.mini-mood');
     if (index === 3) return !mood;
     const title = card.querySelector('h2').getBoundingClientRect();
     const date = card.querySelector('time').getBoundingClientRect();
     const badge = mood?.getBoundingClientRect();
     return Boolean(badge && badge.top >= date.bottom && title.right <= badge.left &&
       Math.abs((title.top + title.bottom) / 2 - (badge.top + badge.bottom) / 2) <= 1);
   });
 })()`),`mood badges align with the title below the date at ${width}px`);
 check(ev(`(()=>{return [...document.querySelectorAll('.album-cover')].every(c=>{const r=c.getBoundingClientRect(),imgs=[...c.querySelectorAll('img')].map(i=>i.getBoundingClientRect());return Math.abs(r.width/r.height-(imgs.length===1?1.5:2))<.03 && imgs.every((p,i)=>p.width>0&&p.height>0&&p.left>=r.left&&p.right<=r.right&&p.top>=r.top&&p.bottom<=r.bottom&&imgs.slice(i+1).every(q=>p.right<=q.left||q.right<=p.left||p.bottom<=q.top||q.bottom<=p.top))})})()`),`single/pair/collage geometry is stable at ${width}px`);
}
check(ev('getComputedStyle(document.querySelector(".text-entry .album-excerpt")).display!=="none"'),'text-only diary keeps its own visible excerpt');
// Verify the collage is just a preview, and still reaches the entire original ordered gallery.
ev('document.querySelector(".album-row:last-child .album-card").scrollIntoView({block:"center"});true');run('click','.album-row:last-child .album-card');wait('document.querySelectorAll(".detail-photo").length===9');
ev('document.querySelector(".detail-photo:last-child").scrollIntoView({block:"center"});true');run('click','.detail-photo:last-child');wait('document.querySelector("#photo-viewer").open');check(ev('document.querySelector("#viewer-position").textContent==="9 / 9" && document.querySelector("#viewer-next").disabled'),'all nine original photos remain reachable in order');run('click','#viewer-prev');check(ev('document.querySelector("#viewer-position").textContent==="8 / 9"'),'viewer previous photo follows saved order');run('click','[data-close=photo-viewer]');
run('open',base+'/#album');wait('document.querySelectorAll(".album-card").length===5');ev('scrollTo(0,0);true');run('click','[data-album-filter=photos]');wait('document.querySelectorAll(".album-card").length===4');check(ev('!document.querySelector(".text-entry")'),'photo filter excludes only text-only entries');run('click','[data-album-filter=all]');wait('document.querySelectorAll(".album-card").length===5');
run('set','viewport','390','1000');ev('(async()=>{for(const i of document.querySelectorAll(".album-cover img")){i.scrollIntoView();await i.decode()}scrollTo(0,0);return true})()');run('screenshot','output/feed-after-mobile.png','--full');
run('set','viewport','1440','1024');ev('scrollTo(0,0);true');run('screenshot','output/feed-after-desktop.png','--full');
ev(`JournalStore.setPlace('layout-one', {id:'layout-map',name:'湖边',lat:30.24955,lng:120.14235}).then(()=>true)`);
run('reload');
wait(`document.querySelector('[data-entry-id="layout-one"] .journal-place-control')?.textContent.includes('湖边')`);
run('click','[data-entry-id="layout-one"] .journal-place-control');
wait(`document.querySelector('.footprint-pin-photo')?.naturalWidth > 800`);
for(const width of [390,1440]) {
 run('set','viewport',String(width),'1000');
 check(ev(`(() => {
   const photo = document.querySelector('.footprint-pin-photo');
   const media = photo.parentElement;
   return photo.offsetWidth === 48 && photo.offsetHeight === 36 &&
     photo.offsetWidth === media.clientWidth && photo.offsetHeight === media.clientHeight &&
     getComputedStyle(photo).objectFit === 'cover' && getComputedStyle(media).overflow === 'hidden';
 })()`),`map photo stays inside its thumbnail at ${width}px`);
}
check(!run('errors').trim(),'no browser runtime errors');console.log('Album layout regression passed.');
