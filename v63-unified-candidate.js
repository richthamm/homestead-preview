
/* v6.3 unified routine research. No writes during planning. */
const HQ63_FORMAT='homestead-hq-unified-research-v1';
const HQ63_KINDS=new Set(['regular-discoveries','regular-updates','dream-discoveries','dream-updates','auto-grades','galleries']);
function hq63Sections(data){
 if(data?.format!==HQ63_FORMAT||data.version!==1||!Array.isArray(data.sections)||!data.sections.length||data.sections.length>6)throw Error('Expected unified research version 1 with nonempty sections.');
 if(Object.keys(data).some(k=>!['format','version','sections','generatedAt'].includes(k)))throw Error('Unexpected unified envelope fields; do not import backups or review-only reports.');
 const seen=new Set();let count=0;
 for(const s of data.sections){
  if(!s||!HQ63_KINDS.has(s.kind)||seen.has(s.kind)||!s.payload||!Array.isArray(s.payload.properties)||!s.payload.properties.length)throw Error('Unknown, duplicate or empty unified section.');
  if(Object.keys(s).some(k=>!['kind','payload'].includes(k)))throw Error('Unexpected unified section fields.');
  seen.add(s.kind);count+=s.payload.properties.length;
 }
 if(count>600)throw Error('Too many section records; split into smaller authorized batches.');
 return data.sections;
}
function hq63SameStatus(a,b){return String(a||'').trim().toLowerCase()===String(b||'').trim().toLowerCase()}
function hq63URL(p){return String(p.url||'').trim().toLowerCase().replace(/[?#].*$/,'').replace(/\/+$/,'')}
function hq63Inside(p,territory){
 const x=p.lon,y=p.lat,ring=territory?.geometry?.coordinates?.[0];
 if(!Number.isFinite(x)||!Number.isFinite(y)||!Array.isArray(ring)||ring.length<4)return false;
 let inside=false;
 for(let i=0,j=ring.length-1;i<ring.length;j=i++){
  const [a,b]=ring[j],[c,d]=ring[i],cross=(x-a)*(d-b)-(y-b)*(c-a);
  if(Math.abs(cross)<1e-10&&x>=Math.min(a,c)-1e-10&&x<=Math.max(a,c)+1e-10&&y>=Math.min(b,d)-1e-10&&y<=Math.max(b,d)+1e-10)return true;
  if((b>y)!==(d>y)&&x<(c-a)*(y-b)/(d-b)+a)inside=!inside;
 }
 return inside;
}
function hq63DiscoveryCheck(p,territory){
 if(!Number.isFinite(p.price)||p.price<=0||p.price>1000000||!Number.isFinite(p.acres)||p.acres<5)throw Error('Discovery price/acreage outside approved limits: '+p.address);
 if(typeof p.type!=='string'||!p.type.trim()||/^(?:vacant land|land(?: only)?|lots?(?:\/land)?|unimproved land)$/i.test(p.type.trim()))throw Error('Existing residential accommodation/property type required: '+p.address);
 if(!/^https:\/\//i.test(p.url||'')||!isoDay(p.listingVerifiedAt)||!/^https:\/\//i.test(p.listingStatusSource||'')||!/^(active|available|for sale|back on market|pending|contingent|active option|active under contract|under contract)$/i.test(String(p.listingStatus||'').trim()))throw Error('Discovery needs dated available listing: '+p.address);
 if(!hq63Inside(p,territory))throw Error('Discovery location missing or outside territory: '+p.address);
 if(hqScreen(p)!=='Eligible')throw Error('Discovery commute gate not verified: '+p.address);
 if(p.price>600000&&!(typeof p.ndRentalOpportunity==='string'&&p.ndRentalOpportunity.trim()))throw Error('Premium discovery needs an advertised rental possibility for owner review: '+p.address);
}
function hq63Identity(p,all,store,mode){
 if(typeof p.id!=='string'||!p.id.trim()||typeof p.address!=='string'||!p.address.trim()||typeof p.city!=='string'||!p.city.trim())throw Error('Permanent ID, address and city required.');
 const match=all.filter(x=>x.p.id===p.id||identityKey(x.p)===identityKey(p)||(hq63URL(p)&&hq63URL(x.p)===hq63URL(p)));
 if(!match.length){if(mode==='existing')throw Error('Missing existing property: '+p.address);return null}
 if(match.length!==1||match[0].store!==store||match[0].p.id!==p.id||identityKey(match[0].p)!==identityKey(p))throw Error('Cross-store, ID, address or URL conflict: '+p.address);
 return match[0].p;
}
function hq63Guard(old,p){
 if(p.listingVerifiedAt&&old.listingVerifiedAt&&String(p.listingVerifiedAt).slice(0,10)<String(old.listingVerifiedAt).slice(0,10))throw Error('Older listing evidence: '+p.address);
 const priceChanged=Object.hasOwn(p,'price')&&p.price!==old.price,statusChanged=Object.hasOwn(p,'listingStatus')&&!hq63SameStatus(p.listingStatus,old.listingStatus||old.status||'Unverified');
 if(priceChanged||statusChanged||Object.hasOwn(p,'url')){
  if(!isoDay(p.listingVerifiedAt)||!/^https:\/\//i.test(p.listingStatusSource||''))throw Error('Listing change requires dated HTTPS source: '+p.address);
 }
 if(priceChanged&&Number.isFinite(old.price)&&p.previousAskingPrice!==old.price)throw Error('Missing or stale previous asking price: '+p.address);
 if(statusChanged&&!hq63SameStatus(p.previousListingStatus,old.listingStatus||old.status||'Unverified'))throw Error('Missing or stale previous listing status: '+p.address);
 if(Object.hasOwn(p,'listingStatus')&&!/^(active|available|for sale|back on market|pending|contingent|active option|active under contract|under contract|sold|closed|off market|withdrawn|expired|listing removed|unverified)$/i.test(String(p.listingStatus).trim()))throw Error('Unsupported listing status: '+p.address);
 if(p.listingHistory?.some(e=>!e||!String(e.type||'').trim()||!/^https:\/\//i.test(e.source||'')||!(isoDay(e.observedAt)||isoDay(e.date))))throw Error('Listing history needs type, source and date: '+p.address);
}
async function hq63Plan(data,main,dream,now){
 const sections=hq63Sections(data),raw={regular:main.properties||[],dream:dream.properties||[]};
 const current={regular:decodeSharedFromFirestore(cloneResearch(raw.regular)),dream:decodeSharedFromFirestore(cloneResearch(raw.dream))};
 const next={regular:current.regular.slice(),dream:current.dream.slice()},rows=[],touched=new Set(),galleryItems=[];
 const all=()=>['regular','dream'].flatMap(store=>next[store].map(p=>({store,p})));
 const record=(store,old,p,changes,kind)=>{if(old){next[store][next[store].findIndex(x=>x.id===old.id)]=p}else next[store].push(p);rows.push({store,id:p.id,address:p.address,old:old||null,property:p,changes,kind});};
 const extras=['zip','type','agentDescription','mlsId','rental','income','ndRentalOpportunity'];
 const allowed=new Set([...researchFields,'id','details','previousAskingPrice','previousListingStatus',...extras]);
 for(const s of sections.filter(x=>x.kind!=='galleries'&&x.kind!=='auto-grades')){
  const store=s.kind.startsWith('regular')?'regular':'dream',isNew=s.kind.endsWith('discoveries');
  const want=store==='regular'?'homestead-research-v1':isNew?'homestead-dream-big-research-v1':HQ54_DREAM_REFRESH_FORMAT;
  if(s.payload.format!==want||(store==='dream'&&s.payload.collection!=='DREAM BIG'))throw Error('Wrong payload format for '+s.kind);
  const items=checkResearchFile({format:'homestead-research-v1',properties:s.payload.properties});
  if(store==='dream'&&isNew)validateDreamFile(s.payload);
  for(const p of items){
   const unknown=Object.keys(p).filter(k=>!allowed.has(k)||(!isNew&&extras.includes(k)&&k!=='mlsId'));
   if(unknown.length||p.drSupplemental!==undefined||p.status!==undefined||p.gradeEvidence!==undefined||p.details&&Object.keys(p.details).some(k=>!['overview','structures','income'].includes(k)))throw Error('Unsupported/protected unified field for '+p.address+': '+unknown.join(', '));
   if(p.autoGrades&&!isNew)throw Error('Existing grade changes require the guarded auto-grades section: '+p.address);
   if(!isNew&&['photoUrl','photoSource','photoVerifiedAt','photoWidth','photoHeight'].some(k=>Object.hasOwn(p,k)))throw Error('Use galleries for additive existing photographs: '+p.address);
   if(touched.has(p.id))throw Error('Duplicate property operation: '+p.address);touched.add(p.id);
   const old=hq63Identity(p,all(),store,isNew?'new':'existing');
   if(isNew){
    if(old){rows.push({store,id:old.id,address:old.address,old,property:old,changes:[],kind:'already present'});continue}
    hq63DiscoveryCheck(p,hqReadTerritory(main));
    const seed=store==='regular'?{id:p.id,address:p.address.trim(),city:p.city.trim(),groups:['Watchlist','New discovery'],decision:'Active',status:'Unverified',features:[],gradeEvidence:[],details:{}}:{id:p.id,address:p.address.trim(),city:p.city.trim(),features:[],details:{},dreamAddedAt:now};
    const result=mergeResearch(seed,p,now),created={...result.property,researchLastChecked:now,researchSource:'Unified ND import'};
    for(const k of extras)if(Object.hasOwn(p,k)){if(typeof p[k]!=='string'||p[k].length>50000)throw Error('Invalid discovery metadata '+k+': '+p.address);created[k]=p[k]}
    record(store,null,created,['New discovery',...result.changes],'new');
   }else{
    hq63Guard(old,p);const clean={...p};delete clean.previousAskingPrice;delete clean.previousListingStatus;
    let result;
    if(store==='dream'){const checked=hq54DreamCheck({format:HQ54_DREAM_REFRESH_FORMAT,collection:'DREAM BIG',properties:[p]});const x=hq54DreamPlan(checked,[old],now,false)[0];result={property:x.property,changes:x.changes};}
    else{result=mergeResearch(old,clean,now);if(p.mlsId!==undefined){if(typeof p.mlsId!=='string'||!p.mlsId.trim()||p.mlsId.length>100)throw Error('Invalid MLS ID');if(p.mlsId!==old.mlsId){result.property.mlsId=p.mlsId;result.changes.push('mlsId')}}}
    record(store,old,result.property,result.changes,result.changes.length?'update':'unchanged');
   }
  }
 }
 const grades=sections.find(x=>x.kind==='auto-grades');
 if(grades){
  const gp=grades.payload,gr=hq5261ValidateSweep(gp);
  if(gp.format===hq527CorrectionFormat&&(!gp.expectedCatalogHash||await hq527Hash({sections:masterSections,rubrics:hq492Rubrics,financialRules:hq527Rules})!==gp.expectedCatalogHash))throw Error('Assessment definitions changed; regenerate correction.');
  for(const g of gr){if(touched.has(g.id))throw Error('Overlapping existing research and grade operations: '+g.address);touched.add(g.id)}
  const plan=await hq5261PlanSweep(gr,{...main,properties:next.regular},{...dream,properties:next.dream});
  for(const g of gr){const old=next[g.store].find(x=>x.id===g.id),p=plan.next[g.store].find(x=>x.id===g.id);record(g.store,old,p,sameResearchValue(old,p)?[]:['Independent AutoGrades'],'grades')}
 }
 const gallery=sections.find(x=>x.kind==='galleries');
 if(gallery){
  if(gallery.payload.format!=='homestead-gallery-research-v1')throw Error('Wrong gallery payload format.');
  const seen=new Set();
  for(const item of gallery.payload.properties){
   if(!['regular','dream'].includes(item.store)||seen.has(item.id)||!Array.isArray(item.photos)||!item.photos.length)throw Error('Gallery needs unique exact ID, store and photos.');
   seen.add(item.id);const p=hq63Identity(item,all(),item.store,'existing');
   if(item.photos.some(x=>!x||typeof x.url!=='string'||!/^https:\/\//i.test(x.url)||x.url.length>2048))throw Error('Invalid gallery URL: '+item.address);
   galleryItems.push({id:p.id,address:p.address,city:p.city,store:item.store,photos:hqGalleryNormalize(item.photos),property:p});
  }
 }
 const changed=rows.filter(r=>r.changes.length),encoded={};
 for(const store of ['regular','dream']){
  const by=new Map(raw[store].map(p=>[p.id,p])),changedIds=new Set(changed.filter(r=>r.store===store).map(r=>r.id));
  encoded[store]=next[store].map(p=>{if(!changedIds.has(p.id)&&by.has(p.id))return by.get(p.id);const q=encodeSharedForFirestore([p])[0];hqCheckPropertySize(q);return q});
 }
 return {rows,changed,encoded,galleryItems};
}
function hq63Ready(){if(!ready||!dreamLoaded||me?.uid!==OWNER||saveBusy||dirtyShared||dirtyMine||ratingsBusy||ratingsDirty||dreamBusy||hqRouteBusy||couchSavePending||hq530DreamJobs.size||hq530PartnerJob)throw Error('Owner access and completed cloud saves in both collections required.')}
function hq63Show(textValue,html=''){const panel=$('researchImportPanel');panel.classList.remove('hidden');panel.innerHTML='<strong>'+esc(textValue)+'</strong>'+html;return panel}
async function hq63Import(data){
 if(hq542Busy(hq542GalleryLocks))return;hq63Ready();
 const op=hq528Begin('Unified research import','Validating both property stores');const uid=me.uid,now=new Date().toISOString();dreamBusy=true;
 try{
  const [main,dream]=await hq5261ReadSweepStores(),plan=await hq63Plan(data,main,dream,now);
  const galleries=[];let skipped=0;
  for(const item of plan.galleryItems){
   hq528Stage(op,'Checking gallery · '+item.address,galleries.length,plan.galleryItems.length);
   const old=await hqGalleryLoad(item.id),known=new Set(hq541RawPhotos(item.property,old).map(x=>x.url)),incoming=item.photos.filter(x=>!known.has(x.url));
   const tested=await hq541CheckUrls(incoming.map(x=>x.url),()=>false);
   const accepted=incoming.filter(x=>tested[x.url]?.status==='working'),merged=hqGalleryNormalize([...old,...accepted]);skipped+=incoming.length-accepted.length;
   if(merged.length>150)throw Error('Gallery exceeds 150 photos: '+item.address);
   galleries.push({...item,old,merged,added:merged.length-old.length});
  }
  const add=galleries.reduce((n,g)=>n+g.added,0),gchanges=galleries.filter(g=>g.added>0);
  if(!plan.changed.length&&!add){hq63Show('No new changes to save.','<p class="small">'+skipped+' failed or uncertain image URLs skipped. Existing records preserved.</p>');return}
  const counts=['regular','dream'].map(store=>{const a=plan.changed.filter(r=>r.store===store);return (store==='regular'?'Regular HQ':'DREAM BIG')+': '+a.filter(r=>r.kind==='new').length+' new, '+a.filter(r=>r.kind!=='new').length+' updated'});
  const detail=plan.changed.map(r=>(r.store==='regular'?'Regular':'DREAM BIG')+' · '+r.address+' — '+(r.old&&r.old.price!==r.property.price?money(r.old.price)+' → '+money(r.property.price)+'; ':'')+(r.old&&!hq63SameStatus(r.old.listingStatus,r.property.listingStatus)?String(r.old.listingStatus||'Unverified')+' → '+String(r.property.listingStatus||'Unverified')+'; ':'')+r.changes.join(', ')+(r.property.ndRentalOpportunity?' · rental possibility: '+r.property.ndRentalOpportunity:'')).join('\n');
  const risk=plan.changed.filter(r=>r.changes.includes('purchaseRisks')).map(r=>r.address+'\n'+hq637RiskPreview(hq637Active(r.property))).join('\n');
  const bytes=plan.changed.reduce((n,r)=>n+hqStorageBytes(encodeSharedForFirestore([r.property])[0]),0)+gchanges.reduce((n,g)=>n+hqStorageBytes(g.merged),0);
  if(plan.changed.length+gchanges.length+2>350||bytes>6000000)throw Error('Unified transaction exceeds safe size; split into smaller authorized batches. No writes.');
  if(!await hq545Confirm(op,counts.join('\n')+'\n'+add+' verified gallery additions; '+skipped+' failed/uncertain skipped.\n\n'+detail+(risk?'\n\n'+risk:'')+'\n\nOne atomic import into shared HQ (Preview uses the same data). Manual grades/ranks and selected photos remain protected. Confirm to save.'))return;
  if(me?.uid!==uid||!ready||saveBusy||dirtyShared||dirtyMine||ratingsBusy||ratingsDirty||hq530DreamJobs.size||hq530PartnerJob)throw Error('Session or pending changes changed after preview.');
  hq528Stage(op,'Revalidating and committing unified transaction');
  await runTransaction(db,async tx=>{
   const [a,b]=await Promise.all([tx.get(sharedRef),tx.get(dreamRef)]);
   if(!a.exists()||!b.exists())throw Error('Property stores unavailable.');
   const fresh=await hq63Plan(data,a.data(),b.data(),now);
   if(!sameResearchValue(plan.rows,fresh.rows)||!sameResearchValue(plan.galleryItems,fresh.galleryItems))throw Error('Research or property identity changed after review. Reopen the import.');
   const snaps=await Promise.all(gchanges.map(g=>tx.get(hqGalleryRef(g.id))));
   for(let i=0;i<gchanges.length;i++){const g=gchanges[i],snap=snaps[i];if(!sameResearchValue(snap.exists()?snap.data().photos||[]:[],g.old))throw Error('Gallery changed after review: '+g.address)}
   for(const store of ['regular','dream'])if(fresh.changed.some(r=>r.store===store))tx.update(store==='regular'?sharedRef:dreamRef,{properties:fresh.encoded[store],updatedAt:now});
   for(let i=0;i<gchanges.length;i++){const g=gchanges[i],snap=snaps[i];tx.set(hqGalleryRef(g.id),{...(snap.exists()?snap.data():{}),propertyId:g.id,photos:g.merged,updatedAt:now,schemaVersion:1})}
  });
  for(const r of plan.changed)if(r.old)hq541Record(r.property,r.store==='regular'?'Regular HQ':'DREAM BIG',hq541PropertyChanges(r.old,r.property));
  for(const g of gchanges){hqGalleryCache.set(g.id,g.merged);hq541Record(g,g.store==='regular'?'Regular HQ':'DREAM BIG',[{field:'gallery',before:g.old.length,after:g.merged.length}])}
  const moves=plan.changed.filter(r=>r.changes.some(c=>c==='Archived: confirmed sold'||c==='Restored: back on market'));
  hq63Show('✓ Unified research import saved to Firebase.','<p class="small">'+esc(counts.join(' · '))+' · '+add+' new photos · '+skipped+' skipped.</p>'+(moves.length?'<div class="hq-archive-notice">'+moves.map(r=>'<p class="small">'+esc(r.changes.includes('Archived: confirmed sold')?'Archived: '+r.address:'Restored: '+r.address)+'</p>').join('')+'<button class="btn" id="hq63Archive">View Property Archive</button></div>':''));
  if(moves.length)$('hq63Archive').onclick=()=>{$('decisionfilter').value='archive';switchView('properties');render()};
  hq528Stage(op,'Complete · atomic transaction acknowledged');render();if(dreamLoaded)renderDreamPreview();
 }catch(e){hq528Error(op,e);hq63Show('Unified import stopped: '+e.message,'<p class="small">The transaction is atomic. If a server response was interrupted, verify current data before retrying.</p>')}finally{dreamBusy=false;hq528End(op)}
}
async function hq63Selected(file){
 try{
  if(file.size>12000000)throw Error('Research file exceeds 12 MB.');
  const data=JSON.parse(await file.text());
  if(data.format===HQ63_FORMAT)return await hq63Import(data);
  if(data.format==='homestead-research-v1'||[hq5261SweepFormat,hq527CorrectionFormat].includes(data.format)){
   if(data.properties?.some(p=>p.drCheckpoint||p.drGalleries))throw Error('Use DR Import (Val Reviewed) for this specialized return.');
   return await $('researchFile').onchange({target:{files:[file]}});
  }
  if(data.format==='homestead-dream-big-research-v1')return await importDreamFile(file);
  if([HQ54_DREAM_REFRESH_FORMAT,HQ54_DREAM_REVIEW_FORMAT].includes(data.format))return await hq54DreamImport(file);
  if(['homestead-dream-gallery-v1','homestead-dream-gallery-v2','homestead-gallery-research-v1'].includes(data.format))return await hqGalleryImportFile(file,'both');
  throw Error('Unsupported routine research file. Use dedicated DR, GVR, Recon or Emergency Restore controls.');
 }catch(e){hq63Show('Import rejected: '+e.message)}
}
function hq63Choose(){
 try{hq63Ready();if(hq542Busy(hq542GalleryLocks))return;const input=document.createElement('input');input.type='file';input.accept='.json,application/json';input.hidden=true;document.body.append(input);input.onchange=()=>{const f=input.files?.[0];input.remove();if(f){$('ownerToolsDisclosure').open=false;hq63Selected(f)}};input.oncancel=()=>input.remove();input.click()}catch(e){alert(e.message)}
}
function hq63ChooseProperty(kind){
 if(!hqStageOwnerCheck())return;
 const rows=kind==='dr'?hqDRQueue().filter(p=>['flagged','requested'].includes(hqProgressStage(p))):shared.filter(p=>!hqIsArchived(p)&&['recon','recon-reported','finals'].includes(hqProgressStage(p))&&(kind!=='post'||p.hqRecon?.postVisitReady||hqProgressLevel(p)>=5));
 if(!rows.length)return alert('No eligible properties in this stage.');
 const d=document.createElement('dialog');d.style.cssText='background:#172720;color:#eef2eb;border:1px solid #829e89;border-radius:12px;max-width:92vw;padding:16px';d.innerHTML='<h3>Select the exact property</h3><select aria-label="Property" style="max-width:100%"></select><div class="actionline"><button class="btn primary" type="button">Continue</button><button class="btn" type="button">Cancel</button></div>';
 const select=d.querySelector('select');for(const p of rows){const o=document.createElement('option');o.value=p.id;o.textContent=p.address+', '+p.city;select.append(o)}const [yes,no]=d.querySelectorAll('button');
 yes.onclick=()=>{const id=select.value;d.close();if(kind==='dr')hqRequestDeepResearch(id);else if(kind==='pre')hqRequestPrevisit(id);else hq622ExportPost(id)};no.onclick=()=>d.close();d.addEventListener('close',()=>d.remove(),{once:true});document.body.append(d);d.showModal();
}
function hq63InstallOwner(){
 const root=$('hq546Dream');if(!root||$('hq63Routine'))return;
 root.innerHTML='<button class="btn primary" id="hq63Routine" type="button">📥 Import Research · Both collections</button><p class="small">One unified JSON or a supported legacy routine file.</p><strong>Deeper Research</strong><div class="actionline"><button class="btn" id="hq63DRExport">Export DR Assignment</button><button class="btn" id="hq63DRImport">DR Import (Val Reviewed)</button></div><strong>Gallery Visual Research</strong><div class="actionline"><button class="btn" id="hq63GVRAll">GVR Export · All</button><button class="btn" id="hq63GVRND">GVR Export · ND</button><button class="btn" id="hq63GVRImport">GVR Import</button></div><strong>Field Recon</strong><div class="actionline"><button class="btn" id="hq63PreExport">Pre-Visit Export</button><button class="btn" id="hq63PreImport">Pre-Visit Import</button><button class="btn" id="hq63PostExport">Post-Visit Export</button><button class="btn" id="hq63PostImport">Post-Visit Import</button></div>';
 const bind=(id,fn)=>$(id).onclick=()=>{const menu=$('ownerToolsDisclosure');if(menu)menu.open=false;fn()};
 $('hq63Routine').onclick=hq63Choose;bind('hq63DRExport',()=>hq63ChooseProperty('dr'));bind('hq63DRImport',hqDRChooseFile);bind('hq63GVRAll',()=>hq630OpenExport('all'));bind('hq63GVRND',()=>hq630OpenExport('nd'));bind('hq63GVRImport',hq630ChooseImport);bind('hq63PreExport',()=>hq63ChooseProperty('pre'));bind('hq63PostExport',()=>hq63ChooseProperty('post'));bind('hq63PreImport',()=>hqChooseReconImport('pre'));bind('hq63PostImport',()=>hqChooseReconImport('post'));
}
function hq63DismissInstall(){
 const panel=$('researchImportPanel');if(!panel)return;
 const sync=()=>{if(!panel.textContent.trim()||panel.querySelector('#confirmResearchImport,#cancelResearchImport,#hq5261ConfirmSweep,#hq5261CancelSweep,#hq63Dismiss'))return;const b=document.createElement('button');b.id='hq63Dismiss';b.className='btn';b.type='button';b.textContent='✕ Close';b.setAttribute('aria-label','Dismiss research import results');b.onclick=()=>{panel.classList.add('hidden');panel.replaceChildren()};panel.prepend(b)};
 new MutationObserver(sync).observe(panel,{childList:true});sync();
}
hq63DismissInstall();
