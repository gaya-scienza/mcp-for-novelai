import { afterEach, describe, expect, it } from 'vitest';
import { runCleanups } from '../src/test-support/temp-dirs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import JSZip from 'jszip';
import { openLibraryRepository, type LibraryRepository } from './library/repository';
import { appendLibraryArchive, inspectLibraryArchive, restoreLibraryArchive } from './library-archive';
import { initializeAssetLibrary } from './library-startup';
import { deactivateLibrary } from './library-runtime';
import { assignStudyGroups, convertStudyPayload, STUDY_MIGRATION_GROUP } from './library/migrate-v8';
import { readInput, writeInput } from './input-media-store';
import sharp from 'sharp';

const roots:string[] = [], repositories:LibraryRepository[] = [];
const hash = (value:Uint8Array)=>createHash('sha256').update(value).digest('hex');
const now = '2026-09-12T12:00:00.000Z';
const studyId = '00000000-0000-4000-8000-000000000001';
afterEach(()=>runCleanups([()=>deactivateLibrary(),...repositories.splice(0).map(repo=>()=>repo.close()),...roots.splice(0).map(root=>()=>fs.rm(root,{recursive:true,force:true}))]));
/** A stored study payload of library version 8 (an imported image), as older archives carry it. */
function legacyStudy(original:Buffer,preview:Buffer,id=studyId,name='Mug study') {
  return {schemaVersion:1,parserVersion:1,study:{id,revision:7,name,sha256:hash(original),mimeType:'image/png',width:832,height:1216,byteLength:original.length,sourceUrl:'https://example.com/mug',sourceAuthor:'Fixture',createdAt:now,updatedAt:now,archived:false,metadataStatus:'generation',metadataKind:'novelai',sources:['png-text'],warnings:[],promptFieldCount:1,parameterFieldCount:1},notes:'Original study note',originalName:'mug.png',previewSha256:hash(preview),previewByteLength:preview.length,sections:{prompts:[{key:'Comment.prompt',label:'Prompt',value:' a red mug\n'}],parameters:[{key:'Comment.seed',label:'Seed',value:'7'}],raw:{'png-text':{Comment:'{"prompt":" a red mug\\n","seed":7}'}}}};
}
async function fixture() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(),'nai-library-archive-')); roots.push(root);
  const libraryDirectory = path.join(root,'library'), userDataRoot = path.join(root,'user-data'), output = path.join(root,'output');
  for (const directory of [libraryDirectory,userDataRoot,output]) await fs.mkdir(directory);
  const repository = openLibraryRepository({filePath:path.join(root,'library.sqlite'),libraryDirectory,userDataRoot}); repositories.push(repository);
  return {root,libraryDirectory,userDataRoot,output,repository,assetRoots:[output]};
}
async function populated() {
  const context = await fixture(), {repository:repo,libraryDirectory} = context;
  const original = Buffer.from('SFW fixture image bytes'), preview = Buffer.from('SFW fixture preview'), cover = Buffer.from('SFW fixture cover');
  const filePath = path.join(context.output,'mug.png'); await fs.writeFile(filePath,original);
  const history = {id:'history-1',filePath,fileUrl:'nai-local://fixture',date:now,createdAt:now,params:{seed:7,positivePrompt:' a red mug\n'},actualSeed:7,model:'nai-diffusion-5-full',width:832,height:1216,groupId:'history-group'};
  repo.put('history',history.id,history,{revision:1}); repo.put('history',history.id,{...history,params:{...history.params,stylePrompt:'watercolor'}},{revision:2});
  repo.put('style_preset','style-1',{id:'style-1',name:'Watercolor',prompt:'  watercolor\n',group:'paint',createdAt:now,previewImages:[{id:'preview-1',name:'Visual note',filePath,fileUrl:'nai-local://fixture',createdAt:now}]});
  const material = {schemaVersion:1,id:'tag-1',revision:1,kind:'tag',name:'Watercolor',group:'paint',notes:'Authored note',archived:false,createdAt:now,updatedAt:now,tag:{text:'watercolor',source:'english',category:null,target:'style'}};
  repo.put('tag','tag-1',material);
  // An imported image the v9 migration kept in place: its original and preview stay in <library>/studies/<uuid>/.
  const folder = path.join(libraryDirectory,'studies',studyId); await fs.mkdir(folder,{recursive:true});
  await fs.writeFile(path.join(folder,'original.png'),original); await fs.writeFile(path.join(folder,'preview.webp'),preview);
  repo.put('reference_preset',studyId,convertStudyPayload(legacyStudy(original,preview),studyId,libraryDirectory),{revision:7,name:'Mug study'});
  const coverValue = {sha256:hash(cover),mimeType:'image/webp',width:32,height:32,byteLength:cover.length,postId:1,sourceUrl:'https://danbooru.donmai.us/posts/1',tagText:'watercolor',tagCategory:null,rating:'g',savedAt:now,verification:'imported',checkedAt:null};
  await fs.mkdir(path.join(libraryDirectory,'covers')); await fs.writeFile(path.join(libraryDirectory,'covers',`${hash(cover)}.webp`),cover); repo.setCover('tag','tag-1',coverValue,{coverRevision:3});
  repo.putCollection({namespace:'user',id:'collection-1',name:'Selected',payload:{description:'Keep membership'}}); repo.setMembership({namespace:'user',collectionId:'collection-1',kind:'history',id:'history-1'});
  repo.setRelations('history','history-1',2,[{targetKind:'reference_preset',targetId:studyId,targetRevision:7,payload:{role:'source',excerpt:' a red mug\n'}}]);
  repo.putFileOperation({id:'not-portable',action:'delete',state:'pending',createdAt:now,payload:{filePath:'/never/replay'}});
  return {...context,filePath,original,preview,cover};
}
async function archive(context:Awaited<ReturnType<typeof populated>>) {const zip = new JSZip(); const result = await appendLibraryArchive(zip,context); return {zip,result};}

describe('portable unified library archive',()=>{
  it('restores the artist collections an archive carries into a freshly started target, which holds no collections of its own',async()=>{
    const source=await fixture(),names=['random','v5-repair','artist-string-draw'];for(const name of names)source.repository.putCollection({namespace:'artist-favorites',id:name,name,payload:{}});source.repository.put('artist_favorite','random:archived',{id:'archived',collection:'random',artists:[],auxiliary:[],mutations:[],franchiseStyles:[],basePrompt:'archive',prompt:'archive',pairId:'archive',variant:'plain',sequence:1,status:'done'});
    const zip=new JSZip();await appendLibraryArchive(zip,{...source,includeAssets:false});
    const root=await fs.mkdtemp(path.join(os.tmpdir(),'nai-library-startup-'));roots.push(root);const libraryDirectory=path.join(root,'library'),repository=await initializeAssetLibrary({userDataRoot:root,libraryDirectory,useWorker:false});repositories.push(repository);
    expect(repository.collections()).toEqual([]);
    repository.putCollection({namespace:'user',id:'target-only',name:'Target only',payload:{meaning:'local'}});
    await expect(restoreLibraryArchive(zip,{repository,libraryDirectory,userDataRoot:root})).resolves.toMatchObject({present:true,conflicts:0});
    expect(repository.collections('artist-favorites')).toEqual(names.map(name=>({namespace:'artist-favorites',id:name,name,payload:{}})).sort((a,b)=>a.name.localeCompare(b.name)));expect(repository.collections('user')).toContainEqual({namespace:'user',id:'target-only',name:'Target only',payload:{meaning:'local'}});expect(repository.memberships('artist_favorite','random:archived')).toEqual([{namespace:'artist-favorites',collectionId:'random',kind:'artist_favorite',id:'random:archived'}]);const archived=JSON.parse(await zip.file('library/manifest.json')!.async('string'));expect(archived.snapshot.collections.filter((value:any)=>value.namespace==='artist-favorites').every((value:any)=>Object.keys(value.payload).length===0)).toBe(true);
  });
  it('accepts the same three legacy artist collection forms in reverse while preserving empty target payloads',async()=>{
    const source=await fixture(),target=await fixture(),names=['random','v5-repair','artist-string-draw'];for(const name of names){source.repository.putCollection({namespace:'artist-favorites',id:name,name,payload:{id:name,name}});target.repository.putCollection({namespace:'artist-favorites',id:name,name,payload:{}});}source.repository.put('artist_favorite','v5-repair:reverse',{id:'reverse',collection:'v5-repair',artists:[],auxiliary:[],mutations:[],franchiseStyles:[],basePrompt:'reverse',prompt:'reverse',pairId:'reverse',variant:'plain',sequence:1,status:'done'});target.repository.putCollection({namespace:'user',id:'target-only',name:'Target only',payload:{meaning:'local'}});const zip=new JSZip();await appendLibraryArchive(zip,{...source,includeAssets:false});await expect(restoreLibraryArchive(zip,{...target})).resolves.toMatchObject({conflicts:0});expect(target.repository.collections('artist-favorites')).toEqual(names.map(name=>({namespace:'artist-favorites',id:name,name,payload:{}})).sort((a,b)=>a.name.localeCompare(b.name)));expect(target.repository.collections('user')).toContainEqual({namespace:'user',id:'target-only',name:'Target only',payload:{meaning:'local'}});expect(target.repository.memberships('artist_favorite','v5-repair:reverse')).toEqual([{namespace:'artist-favorites',collectionId:'v5-repair',kind:'artist_favorite',id:'v5-repair:reverse'}]);
  });
  it('retains all revisions, exact reference metadata, collections and links with deduplicated original bytes',async()=>{
    const source = await populated(), destination = await fixture(), {zip,result} = await archive(source);
    expect(result).toMatchObject({items:4,versions:5,assets:3,missing:0});
    expect(Object.keys(zip.files).filter(name=>/^library\/blobs\/[a-f0-9]{64}$/.test(name))).toHaveLength(3);
    const packed = await JSZip.loadAsync(await zip.generateAsync({type:'nodebuffer'}));
    const restored = await restoreLibraryArchive(packed,destination);
    expect(restored).toMatchObject({present:true,imported:4,conflicts:0,missing:0});
    const history = destination.repository.get('history','history-1')!;
    expect(history.payload.filePath.startsWith(destination.userDataRoot)).toBe(true);
    expect(await fs.readFile(history.payload.filePath)).toEqual(source.original);
    expect(destination.repository.readVersions('history','history-1').map(item=>item.revision)).toEqual([1,2]);
    expect(destination.repository.get('history','history-1',1)!.payload.params).toEqual({seed:7,positivePrompt:' a red mug\n'});
    // The migrated reference image keeps the controlled legacy layout under the target library folder.
    const reference = destination.repository.get('reference_preset',studyId)!, sourceReference = source.repository.get('reference_preset',studyId)!;
    const targetFolder = path.join(destination.libraryDirectory,'studies',studyId);
    expect(reference.payload).toEqual({...sourceReference.payload,filePath:path.join(targetFolder,'original.png'),fileUrl:expect.any(String),previewImages:[{...sourceReference.payload.previewImages[0],filePath:path.join(targetFolder,'preview.webp'),fileUrl:expect.any(String)}]});
    expect(destination.repository.versionAssets(reference).map(asset=>[asset.role,asset.id])).toEqual([['original',`path:${hash(path.join(targetFolder,'original.png'))}`],['preview:0',`path:${hash(path.join(targetFolder,'preview.webp'))}`]]);
    expect(await fs.readFile(path.join(targetFolder,'original.png'))).toEqual(source.original);
    expect(await fs.readFile(path.join(targetFolder,'preview.webp'))).toEqual(source.preview);
    expect(await fs.readFile(path.join(destination.libraryDirectory,'covers',`${hash(source.cover)}.webp`))).toEqual(source.cover);
    expect(destination.repository.relations({kind:'history',id:'history-1',revision:2})).toEqual(source.repository.relations({kind:'history',id:'history-1',revision:2}));
    expect(destination.repository.memberships('history','history-1')).toEqual(source.repository.memberships('history','history-1'));
    expect(destination.repository.getCover('tag','tag-1').coverRevision).toBe(3);
    expect(destination.repository.pendingFileOps()).toEqual([]);
    expect(destination.repository.exportSnapshot()).not.toHaveProperty('migration');
  });
  it('keeps conflicting local identities and revision chains while importing other material',async()=>{
    const source = await populated(), destination = await fixture(), {zip} = await archive(source);
    const local = {...source.repository.get('history','history-1')!.payload,params:{seed:99,positivePrompt:'a local vase'}};
    destination.repository.put('history','history-1',local,{revision:8});
    const result = await restoreLibraryArchive(zip,destination);
    expect(result.conflicts).toBeGreaterThanOrEqual(1);
    expect(destination.repository.readVersions('history','history-1')).toHaveLength(1);
    expect(destination.repository.get('history','history-1')!.payload).toEqual(local);
    expect(destination.repository.get('reference_preset',studyId)).not.toBeNull();
  });
  it('records originals beyond the byte budget or left out of a lightweight archive as missing, with path-free reasons',async()=>{
    const context = await fixture(), {repository:repo} = context;
    const plainBytes = Buffer.alloc(3000,1), queuedBytes = Buffer.alloc(1000,2);
    const plainPath = path.join(context.output,'plain.png'), queuedPath = path.join(context.output,'queued.png');
    await fs.writeFile(plainPath,plainBytes); await fs.writeFile(queuedPath,queuedBytes);
    const base = {date:now,createdAt:now,params:{seed:1},actualSeed:1,model:'nai-diffusion-5-full',width:8,height:8};
    repo.put('history','plain',{...base,id:'plain',filePath:plainPath,fileUrl:'nai-local://plain'},{revision:1});
    repo.put('history','queued',{...base,id:'queued',filePath:queuedPath,fileUrl:'nai-local://queued'},{revision:1});
    const archived = async (options:{includeAssets:boolean;maxTotalBytes?:number}) => {
      const zip = new JSZip(), summary = await appendLibraryArchive(zip,{...context,...options});
      const manifest = JSON.parse(await zip.file('library/manifest.json')!.async('string'));
      const bySource = new Map<string,any>(manifest.files.map((file:any)=>[path.resolve(file.sourcePath),file]));
      return {summary,queued:bySource.get(path.resolve(queuedPath)),plain:bySource.get(path.resolve(plainPath)),zip};
    };
    // Archive order: plain (3000 bytes) fits the 3500-byte budget, queued (1000 bytes) no longer does.
    const budget = await archived({includeAssets:true,maxTotalBytes:3500});
    expect(budget.plain?.sha256).toBe(hash(plainBytes)); expect(budget.queued?.sha256).toBeNull(); expect(budget.summary.missing).toBe(1);
    expect(budget.queued?.reason).toBe('Linked images exceed the 2 GiB limit of this archive.');
    const light = await archived({includeAssets:false});
    expect(light.zip.file(`library/blobs/${hash(queuedBytes)}`)).toBeNull();
    for (const file of [light.plain,light.queued]) { expect(file?.sha256).toBeNull(); expect(file?.reason).toBe('This backup does not include image bytes.'); }
    // Missing files get a path-free reason, so they group into one warning and never leak paths.
    for (const id of ['gone-1','gone-2']) repo.put('history',id,{...base,id,filePath:path.join(context.output,`${id}.png`),fileUrl:`nai-local://${id}`},{revision:1});
    const zip = new JSZip(), summary = await appendLibraryArchive(zip,{...context,includeAssets:true});
    const manifest = JSON.parse(await zip.file('library/manifest.json')!.async('string'));
    expect(manifest.files.filter((file:any)=>/gone-\d\.png$/.test(file.sourcePath)).map((file:any)=>file.reason)).toEqual(['The linked image does not exist.','The linked image does not exist.']);
    expect(summary.warnings.filter(value=>value.includes('The linked image does not exist'))).toEqual(['2 linked images: The linked image does not exist. (for example gone-1.png, gone-2.png)']);
  });
  it('reports missing original bytes while preserving sparse legacy params and owned placeholder paths',async()=>{
    const source = await populated(), destination = await fixture(); await fs.unlink(source.filePath);
    const {zip,result} = await archive(source); expect(result.missing).toBeGreaterThan(0);expect(await inspectLibraryArchive(zip)).toMatchObject({present:true,missing:expect.any(Number)});
    const restored = await restoreLibraryArchive(zip,destination); expect(restored.missing).toBeGreaterThan(0);
    const item = destination.repository.get('history','history-1')!;
    expect(item.payload.filePath.startsWith(destination.userDataRoot)).toBe(true);
    expect(Object.hasOwn(item.payload.params,'qualityPreset')).toBe(false);
    await expect(fs.access(item.payload.filePath)).rejects.toThrow();
  });
  it('refuses mismatched hashes and escaping or absent file manifests before publishing metadata',async()=>{
    const source = await populated(), destination = await fixture();
    const {zip} = await archive(source), manifest = JSON.parse(await zip.file('library/manifest.json')!.async('string'));
    const first = manifest.files.find((file:any)=>file.sha256);
    zip.file(`library/blobs/${first.sha256}`,Buffer.from('corrupt'));
    await expect(inspectLibraryArchive(zip)).rejects.toThrow(/SHA-256/);await expect(restoreLibraryArchive(zip,destination)).rejects.toThrow(/SHA-256/);
    expect(destination.repository.all()).toEqual([]);
    const fresh = await archive(source); const bad = JSON.parse(await fresh.zip.file('library/manifest.json')!.async('string'));
    bad.files.find((file:any)=>file.destination.area==='study').destination = {area:'study',id:'../escape',name:'original.png'}; fresh.zip.file('library/manifest.json',JSON.stringify(bad));
    await expect(restoreLibraryArchive(fresh.zip,destination)).rejects.toMatchObject({ code: 'library_archive_invalid', message: expect.stringMatching(/path/) });
    const absent = await archive(source); const missing = JSON.parse(await absent.zip.file('library/manifest.json')!.async('string'));
    missing.snapshot.items.find((item:any)=>item.kind==='history').payload.filePath='/outside/not-in-manifest.png'; absent.zip.file('library/manifest.json',JSON.stringify(missing));
    await expect(restoreLibraryArchive(absent.zip,destination)).rejects.toMatchObject({ code: 'library_archive_invalid', message: expect.stringMatching(/file entry|file list/) });
    expect(destination.repository.pendingFileOps()).toEqual([]);
  });
  it('refuses a library snapshot of any version but 1 before publishing anything',async()=>{
    const source = await populated(), destination = await fixture(), {zip} = await archive(source);
    const manifest = JSON.parse(await zip.file('library/manifest.json')!.async('string')); expect(manifest.snapshot.schemaVersion).toBe(1);
    manifest.snapshot.schemaVersion = 2; zip.file('library/manifest.json',JSON.stringify(manifest));
    await expect(inspectLibraryArchive(zip)).rejects.toMatchObject({ code: 'library_archive_invalid', reason: 'library_archive.version_invalid' }); await expect(restoreLibraryArchive(zip,destination)).rejects.toThrow(/version is invalid/);
    expect(destination.repository.all()).toEqual([]); expect(destination.repository.pendingFileOps()).toEqual([]);
  });
  it('refuses, already when inspecting, a cover the library would not read (a Danbooru cover without its rating)',async()=>{
    const source = await populated(), destination = await fixture(), {zip} = await archive(source);
    const manifest = JSON.parse(await zip.file('library/manifest.json')!.async('string')), entry = manifest.snapshot.covers.find((value:any)=>value.cover);
    delete entry.cover.rating; zip.file('library/manifest.json',JSON.stringify(manifest));
    await expect(inspectLibraryArchive(zip)).rejects.toMatchObject({ code: 'library_archive_invalid', reason: 'library_archive.cover_rating_missing', params: { id: 'tag-1' }, message: expect.stringMatching(/Danbooru cover of tag tag-1 .* has no rating/) });
    await expect(restoreLibraryArchive(zip,destination)).rejects.toThrow(/has no rating/);
    expect(destination.repository.all()).toEqual([]); expect(destination.repository.pendingFileOps()).toEqual([]);
    entry.cover.rating = 'g'; entry.cover.sourceUrl = 'https://example.com/elsewhere'; zip.file('library/manifest.json',JSON.stringify(manifest));
    await expect(inspectLibraryArchive(zip)).rejects.toMatchObject({ reason: 'library_archive.cover_unsupported', params: { id: 'tag-1' }, message: expect.stringMatching(/cover record of tag tag-1 in the material archive: /) });
  });
  it('records interruption durably and resumes the same archive without overwriting original files',async()=>{
    const source = await populated(), destination = await fixture(), {zip} = await archive(source);
    const importSnapshot = destination.repository.importSnapshot;
    destination.repository.importSnapshot = ()=>{throw new Error('fixture interruption before SQL commit');};
    await expect(restoreLibraryArchive(zip,destination)).rejects.toMatchObject({ code: 'library_archive_restore_failed', reason: 'library_archive.restore_failed', message: expect.stringMatching(/restore journal/) });
    expect(destination.repository.all()).toEqual([]);
    expect(destination.repository.pendingFileOps().every(operation=>operation.state==='failed')).toBe(true);
    const pending = destination.repository.pendingFileOps(); expect(pending.length).toBeGreaterThan(0);
    expect(await fs.readFile(pending[0].payload.target)).not.toHaveLength(0);
    destination.repository.importSnapshot = importSnapshot;
    const result = await restoreLibraryArchive(zip,destination); expect(result.imported).toBe(4);
    expect(destination.repository.pendingFileOps()).toEqual([]);
    expect(await fs.readFile(source.filePath)).toEqual(source.original);
  });
  it('rejects a symlinked restore directory and supports old ZIPs without a unified snapshot',async()=>{
    const source = await populated(), destination = await fixture(), outside = path.join(destination.root,'outside'); await fs.mkdir(outside);
    await fs.symlink(outside,path.join(destination.userDataRoot,'library-media'));
    const {zip} = await archive(source);
    await expect(restoreLibraryArchive(zip,destination)).rejects.toThrow(/path|symbolic link/);
    expect(await fs.readdir(outside)).toEqual([]);
    expect(await restoreLibraryArchive(new JSZip(),destination)).toMatchObject({present:false,imported:0});
  });

  it('reads an archive of a library before v9 (imported studies) as the reference images the migration makes of them',async()=>{
    const source = await populated(), destination = await fixture(), {zip} = await archive(source);
    // Turn the archive back into what a version-8 library wrote: the migrated reference image is a study again, and a
    // second study (Veil-67.png) has an id that a reference image of the same archive already holds.
    const veilId = '00000000-0000-4000-8000-000000000067', veilOriginal = Buffer.from('SFW veil original'), veilPreview = Buffer.from('SFW veil preview');
    const manifest = JSON.parse(await zip.file('library/manifest.json')!.async('string')), sourceStudies = path.join(source.libraryDirectory,'studies');
    const preset = manifest.snapshot.items.find((item:any)=>item.kind==='reference_preset');
    Object.assign(preset,{kind:'study',source:{namespace:'study',legacyId:studyId},payload:legacyStudy(source.original,source.preview)});
    manifest.snapshot.items.push({...preset,id:veilId,revision:1,name:'Veil-67.png',payload:legacyStudy(veilOriginal,veilPreview,veilId,'Veil-67.png')});
    manifest.snapshot.items.push({...manifest.snapshot.items.find((item:any)=>item.kind==='style_preset'),kind:'reference_preset',id:veilId,name:'Holder',payload:{id:veilId,name:'Holder',group:'',kind:'vibe',filePath:source.filePath,fileUrl:'nai-local://fixture',createdAt:now,infoExtracted:1,strength:0.6,preciseType:'character',fidelity:1,informationExtracted:1,width:832,height:1216}});
    const tag = manifest.snapshot.items.find((item:any)=>item.kind==='tag'); tag.payload.links = [{studyId:veilId,field:'Comment.prompt',excerpt:'veil'}];
    for (const relation of manifest.snapshot.relations) if (relation.targetKind === 'reference_preset') relation.targetKind = 'study';
    manifest.snapshot.memberships = manifest.snapshot.memberships.filter((value:any)=>value.kind!=='reference_preset');
    manifest.snapshot.memberships.push({namespace:'user',collectionId:'collection-1',kind:'study',id:veilId});
    manifest.snapshot.assetLinks = manifest.snapshot.assetLinks.map((link:any)=>link.kind==='reference_preset'?{...link,kind:'study',role:link.role==='original'?'original':'preview'}:link);
    for (const [name,bytes] of [['original.png',veilOriginal],['preview.webp',veilPreview]] as const) {
      manifest.files.push({sourcePath:path.join(sourceStudies,veilId,name),destination:{area:'study',id:veilId,name},sha256:hash(bytes),byteLength:bytes.length});
      zip.file(`library/blobs/${hash(bytes)}`,bytes);
    }
    delete manifest.inputs;
    zip.file('library/manifest.json',JSON.stringify(manifest));
    await expect(inspectLibraryArchive(zip)).resolves.toEqual({present:true,missing:0,warnings:[]});
    const restored = await restoreLibraryArchive(zip,destination);
    expect(restored).toMatchObject({present:true,conflicts:0,missing:0});
    const groups = assignStudyGroups([{id:studyId,name:'Mug study'},{id:veilId,name:'Veil-67.png'}]);
    expect([...groups.values()]).toEqual([STUDY_MIGRATION_GROUP,'Veil']);
    const mug = destination.repository.get('reference_preset',studyId)!;
    expect(mug).toMatchObject({revision:7,name:'Mug study',source:{namespace:'reference_preset',legacyId:studyId}});
    expect(mug.payload).toMatchObject({id:studyId,group:STUDY_MIGRATION_GROUP,kind:'precise',preciseType:'character',strength:1,notes:'Original study note',originalName:'mug.png',sourceUrl:'https://example.com/mug',sourceAuthor:'Fixture',sha256:hash(source.original),filePath:path.join(destination.libraryDirectory,'studies',studyId,'original.png')});
    // The holder keeps its id; the study that collided gets the migration's deterministic one, its files stay in its folder.
    expect(destination.repository.get('reference_preset',veilId)!.payload.name).toBe('Holder');
    const moved = destination.repository.all('reference_preset').find(item=>item.payload.name==='Veil-67.png')!;
    expect(moved.id).toMatch(/^[a-f0-9]{8}-[a-f0-9]{4}-5[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/); expect(moved.payload.id).toBe(moved.id);
    expect(moved.payload).toMatchObject({group:'Veil',filePath:path.join(destination.libraryDirectory,'studies',veilId,'original.png')});
    expect(await fs.readFile(moved.payload.filePath)).toEqual(veilOriginal);
    expect(await fs.readFile(path.join(destination.libraryDirectory,'studies',veilId,'preview.webp'))).toEqual(veilPreview);
    expect(destination.repository.memberships('reference_preset',moved.id)).toEqual(expect.arrayContaining([{namespace:'reference',collectionId:'Veil',kind:'reference_preset',id:moved.id},{namespace:'user',collectionId:'collection-1',kind:'reference_preset',id:moved.id}]));
    expect(destination.repository.get('tag','tag-1')!.payload.links).toEqual([{referencePresetId:moved.id,field:'Comment.prompt',excerpt:'veil'}]);
    expect(destination.repository.relations({kind:'history',id:'history-1',revision:2})).toEqual([expect.objectContaining({targetKind:'reference_preset',targetId:studyId,targetRevision:7})]);
    expect(destination.repository.assetLinks().filter(link=>link.kind==='reference_preset'&&link.id===studyId).map(link=>link.role).sort()).toEqual(['original','preview:0']);
    expect(JSON.stringify(destination.repository.exportSnapshot())).not.toMatch(/"(kind|targetKind)":"study"|"studyId"/);
  });
  it('carries the recipe inputs history records name, restores them to the target input store and reports unavailable ones',async()=>{
    const source = await fixture(), destination = await fixture();
    const png = await sharp({create:{width:6,height:4,channels:3,background:'#c33'}}).png().toBuffer(), webp = await sharp({create:{width:3,height:5,channels:3,background:'#33c'}}).webp().toBuffer();
    const fact = (bytes:Buffer,mimeType:'image/png'|'image/webp',width:number,height:number) => ({sha256:hash(bytes),mimeType,byteLength:bytes.length,width,height});
    const sourceFact = fact(png,'image/png',6,4), referenceFact = fact(webp,'image/webp',3,5), store = (root:string) => path.join(root,'input-blobs');
    writeInput(sourceFact,png,store(source.libraryDirectory)); writeInput(referenceFact,webp,store(source.libraryDirectory));
    const filePath = path.join(source.output,'out.png'); await fs.writeFile(filePath,png);
    const inputSnapshot = {version:1,mode:'i2i',source:{...sourceFact,origin:{kind:'file',name:'sketch.png'},request:sourceFact},references:[{...referenceFact,origin:{kind:'reference_preset',id:'rp-1',revision:2,name:'Veil',group:'Veil'},kind:'precise',type:'character',strength:1.5,fidelity:1}],settings:{mode:'i2i',strength:0.6,extraNoiseSeed:42}};
    const history = {id:'made',filePath,fileUrl:'nai-local://made',date:now,createdAt:now,params:{seed:3},actualSeed:3,model:'nai-diffusion-5-full',width:6,height:4,inputSnapshot};
    source.repository.put('history','made',history,{revision:1});
    // The same input named again by a later revision and by a favourite's image is carried once.
    source.repository.put('history','made',{...history,annotation:{customTags:['again']}},{revision:2});
    source.repository.put('artist_favorite','random:fav',{id:'fav',collection:'random',artists:[],auxiliary:[],mutations:[],franchiseStyles:[],basePrompt:'b',prompt:'p',pairId:'fav',variant:'plain',sequence:1,status:'done',image:history});
    const {zip,result} = await archive(source as any);
    expect(result).toMatchObject({missing:0});
    const manifest = JSON.parse(await zip.file('library/manifest.json')!.async('string'));
    expect(manifest.inputs).toEqual([{sha256:sourceFact.sha256,mimeType:'image/png',byteLength:png.length,stored:true},{sha256:referenceFact.sha256,mimeType:'image/webp',byteLength:webp.length,stored:true}]);
    expect(zip.file(`library/blobs/${referenceFact.sha256}`)).not.toBeNull();
    await expect(inspectLibraryArchive(zip)).resolves.toEqual({present:true,missing:0,warnings:[]});
    await expect(restoreLibraryArchive(zip,destination)).resolves.toMatchObject({missing:0,conflicts:0});
    expect(destination.repository.get('history','made')!.payload.inputSnapshot).toEqual(inputSnapshot);
    expect(readInput(sourceFact,store(destination.libraryDirectory))).toEqual(png);
    expect(readInput(referenceFact,store(destination.libraryDirectory))).toEqual(webp);
    // An input missing at backup time is listed as unavailable (path-free), counted, and its record still restores.
    await fs.unlink(path.join(store(source.libraryDirectory),'sha256',referenceFact.sha256.slice(0,2),`${referenceFact.sha256}.webp`));
    const partial = await archive(source as any), partialManifest = JSON.parse(await partial.zip.file('library/manifest.json')!.async('string'));
    expect(partial.result.missing).toBe(1);
    expect(partialManifest.inputs[1]).toEqual({sha256:referenceFact.sha256,mimeType:'image/webp',byteLength:webp.length,stored:false,reason:'The recipe input image cannot be read.'});
    expect(partial.result.warnings).toEqual([`input ${referenceFact.sha256.slice(0,12)}: The recipe input image cannot be read.`]);
    expect(JSON.stringify(partialManifest.inputs)).not.toContain(source.root);
    expect(await inspectLibraryArchive(partial.zip)).toEqual({present:true,missing:1,warnings:['The recipe input image cannot be read.']});
    const third = await fixture(), restored = await restoreLibraryArchive(partial.zip,third);
    expect(restored).toMatchObject({missing:1});
    expect(third.repository.get('history','made')!.payload.inputSnapshot).toEqual(inputSnapshot);
    expect(readInput(sourceFact,store(third.libraryDirectory))).toEqual(png);
    expect(()=>readInput(referenceFact,store(third.libraryDirectory))).toThrow();
    // A lightweight archive carries no input bytes either.
    const light = new JSZip(), lightResult = await appendLibraryArchive(light,{...source,includeAssets:false});
    expect(JSON.parse(await light.file('library/manifest.json')!.async('string')).inputs.every((input:any)=>input.stored===false&&input.reason==='This backup does not include image bytes.')).toBe(true);
    expect(lightResult.missing).toBeGreaterThanOrEqual(2);
  });
  it('refuses an archive whose recipe inputs are unlisted, mislabelled or corrupt before publishing anything',async()=>{
    const source = await fixture(), destination = await fixture();
    const png = await sharp({create:{width:2,height:2,channels:3,background:'#0a0'}}).png().toBuffer(), sourceFact = {sha256:hash(png),mimeType:'image/png' as const,byteLength:png.length,width:2,height:2};
    writeInput(sourceFact,png,path.join(source.libraryDirectory,'input-blobs'));
    const filePath = path.join(source.output,'out.png'); await fs.writeFile(filePath,Buffer.from('SFW output'));
    source.repository.put('history','made',{id:'made',filePath,fileUrl:'nai-local://made',date:now,createdAt:now,params:{seed:3},actualSeed:3,model:'nai-diffusion-5-full',width:2,height:2,inputSnapshot:{version:1,mode:'i2i',source:{...sourceFact,origin:{kind:'canvas'}},references:[],settings:{mode:'i2i',strength:0.5,extraNoiseSeed:1}}},{revision:1});
    const tampered = async (change:(manifest:any,zip:JSZip)=>void) => { const {zip} = await archive(source as any), manifest = JSON.parse(await zip.file('library/manifest.json')!.async('string')); change(manifest,zip); zip.file('library/manifest.json',JSON.stringify(manifest)); return zip; };
    for (const zip of [await tampered(manifest=>{manifest.inputs=[];}),await tampered(manifest=>{manifest.inputs[0].mimeType='image/webp';}),await tampered(manifest=>{delete manifest.inputs;})]) {
      await expect(inspectLibraryArchive(zip)).rejects.toMatchObject({code:'library_archive_invalid',reason:'library_archive.reference_unlisted'});
      await expect(restoreLibraryArchive(zip,destination)).rejects.toMatchObject({reason:'library_archive.reference_unlisted'});
    }
    await expect(inspectLibraryArchive(await tampered(manifest=>{manifest.inputs.push(manifest.inputs[0]);}))).rejects.toMatchObject({reason:'library_archive.files_invalid'});
    const corrupt = await tampered((_manifest,zip)=>{zip.file(`library/blobs/${sourceFact.sha256}`,Buffer.from('corrupt'));});
    await expect(inspectLibraryArchive(corrupt)).rejects.toMatchObject({reason:'library_archive.blob_checksum_failed'});
    await expect(restoreLibraryArchive(corrupt,destination)).rejects.toMatchObject({reason:'library_archive.blob_checksum_failed'});
    expect(destination.repository.all()).toEqual([]); expect(destination.repository.pendingFileOps()).toEqual([]);
    await expect(fs.access(path.join(destination.libraryDirectory,'input-blobs'))).rejects.toThrow();
  });
});
