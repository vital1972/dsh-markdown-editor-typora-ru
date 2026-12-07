'use strict';
// Document metadata belongs to one editor session. Only disk operations are shared.
const fs=require('node:fs/promises');
const path=require('node:path');
const crypto=require('node:crypto');
const {decodeDocument,encodeDocument}=require('./text-codec');
const {prepareFile}=require('./safe-file');
// Local saves share the cross-process file-write reservation with the live
// rooms authority (EXE windows, DSH hosts, model writes). LiveDocuments only
// pulls this module lazily, so the require cycle stays load-time safe.
const {withFileCommit, defaultDirectory: liveCommitDirectory}=require('./live-documents');
const failure=(code,message)=>Object.assign(new Error(message),{code});
const digest=bytes=>crypto.createHash('sha256').update(bytes).digest('hex');
function createSession(){
  return {documentId:crypto.randomUUID(),revision:0,lastSavedRevision:0,filePath:null,savedText:'',diskMtime:0,baseline:null,bom:false,eol:'\n',encoding:'utf8',dirty:false,saveAsRequest:0,saveAsGrant:null,lastSave:null,loadRequest:0,pendingSaves:new Set()};
}
class DocumentStore{
  constructor({beforeReplace=async()=>{},prepareSaveAs=async()=>null,commitDirectory=liveCommitDirectory()}={}){
    this.jobs=new Map();this.commitTail=Promise.resolve();this.beforeReplace=beforeReplace;this.prepareSaveAs=prepareSaveAs;
    // Must match the LiveDocuments directory for same-lock reentrancy when a
    // live save hands its writer down to this store's compare+replace commit.
    this.commitDirectory=commitDirectory;
  }
  reset(S){const pending=S.pendingSaves,request=S.loadRequest+1;Object.assign(S,createSession(),{pendingSaves:pending,loadRequest:request});return this.metadata(S);}
  metadata(S){return {documentId:S.documentId,revision:S.revision,filePath:S.filePath,text:S.savedText,bom:S.bom,eol:S.eol,encoding:S.encoding};}
  async canonical(file){
    const absolute=path.resolve(file);
    try{return await fs.realpath(absolute);}catch(e){if(e.code!=='ENOENT')throw e;}
    let parent=path.dirname(absolute),tail=[path.basename(absolute)];
    for(;;){try{return path.join(await fs.realpath(parent),...tail);}catch(e){if(e.code!=='ENOENT')throw e;const next=path.dirname(parent);if(next===parent)return absolute;tail.unshift(path.basename(parent));parent=next;}}
  }
  key(file){return process.platform==='win32'?file.toLowerCase():file;}
  queue(key,fn){
    const previous=this.jobs.get(key)||Promise.resolve(),job=previous.catch(()=>{}).then(fn);
    this.jobs.set(key,job);const clear=()=>{if(this.jobs.get(key)===job)this.jobs.delete(key);};job.then(clear,clear);return job;
  }
  commit(fn){const job=this.commitTail.catch(()=>{}).then(fn);this.commitTail=job;return job;}
  async snapshot(file,{allowMissing=false}={}){
    let handle;
    try{
      handle=await fs.open(file,'r');const first=await handle.stat();
      if(!first.isFile())throw failure('MP_NOT_FILE','\u0426\u0435\u043B\u044C \u043D\u0435 \u044F\u0432\u043B\u044F\u0435\u0442\u0441\u044F \u043E\u0431\u044B\u0447\u043D\u044B\u043C \u0444\u0430\u0439\u043B\u043E\u043C:'+file);
      const bytes=await handle.readFile(),last=await handle.stat(),onPath=await fs.stat(file);
      if(first.mtimeMs!==last.mtimeMs||first.size!==last.size||last.ino!==onPath.ino||last.dev!==onPath.dev||last.mtimeMs!==onPath.mtimeMs||last.size!==onPath.size)
        throw failure('MP_FILE_CONFLICT','\u0412\u043E \u0432\u0440\u0435\u043C\u044F \u0447\u0442\u0435\u043D\u0438\u044F \u0444\u0430\u0439\u043B \u0431\u044B\u043B \u0438\u0437\u043C\u0435\u043D\u0451\u043D \u0434\u0440\u0443\u0433\u043E\u0439 \u043F\u0440\u043E\u0433\u0440\u0430\u043C\u043C\u043E\u0439; \u0437\u0430\u0433\u0440\u0443\u0437\u0438\u0442\u0435 \u0437\u0430\u043D\u043E\u0432\u043E:'+file);
      return {bytes,baseline:{sha256:digest(bytes),mtimeMs:last.mtimeMs,size:bytes.length,nlink:last.nlink}};
    }catch(e){if(allowMissing&&e.code==='ENOENT')return null;throw e;}finally{await handle?.close();}
  }
  async load(S,file,expected=null){
    if(typeof file!=='string'||!file)throw failure('MP_BAD_PATH','\u041F\u0443\u0442\u044C \u043A \u0444\u0430\u0439\u043B\u0443 \u043D\u0435 \u0443\u043A\u0430\u0437\u0430\u043D');
    const origin=expected||{documentId:S.documentId,revision:S.revision,filePath:S.filePath};
    const current=()=>S.documentId===origin.documentId&&S.revision===origin.revision&&this.key(S.filePath||'')===this.key(origin.filePath||'');
    if(!current()||(expected&&expected.loadRequest!==S.loadRequest))throw failure('MP_DOC_MISMATCH','\u0412\u043E \u0432\u0440\u0435\u043C\u044F \u043F\u0435\u0440\u0435\u0437\u0430\u0433\u0440\u0443\u0437\u043A\u0438 \u0434\u043E\u043A\u0443\u043C\u0435\u043D\u0442 \u0438\u043B\u0438 \u0432\u0435\u0440\u0441\u0438\u044F \u043F\u0440\u0430\u0432\u043A\u0438 \u0438\u0437\u043C\u0435\u043D\u0438\u043B\u0438\u0441\u044C');
    const request=++S.loadRequest,canonical=await this.canonical(file);
    if(expected&&this.key(canonical)!==this.key(expected.filePath))throw failure('MP_FILE_CONFLICT','\u0420\u0430\u0441\u043F\u043E\u043B\u043E\u0436\u0435\u043D\u0438\u0435 \u0438\u0441\u0445\u043E\u0434\u043D\u043E\u0433\u043E \u0444\u0430\u0439\u043B\u0430 \u0438\u0437\u043C\u0435\u043D\u0438\u043B\u043E\u0441\u044C; \u0441\u043E\u0445\u0440\u0430\u043D\u0438\u0442\u0435 \u043A\u0430\u043A \u043D\u043E\u0432\u044B\u0439 \u0444\u0430\u0439\u043B, \u0447\u0442\u043E\u0431\u044B \u0441\u043E\u0445\u0440\u0430\u043D\u0438\u0442\u044C \u0442\u0435\u043A\u0443\u0449\u0435\u0435 \u0441\u043E\u0434\u0435\u0440\u0436\u0438\u043C\u043E\u0435');
    return this.queue(this.key(canonical),async()=>{
      const snap=await this.snapshot(canonical),decoded=decodeDocument(snap.bytes,file);
      if(this.key(await this.canonical(file))!==this.key(canonical))throw failure('MP_FILE_CONFLICT','\u0412\u043E \u0432\u0440\u0435\u043C\u044F \u0447\u0442\u0435\u043D\u0438\u044F \u0440\u0430\u0441\u043F\u043E\u043B\u043E\u0436\u0435\u043D\u0438\u0435 \u0444\u0430\u0439\u043B\u0430 \u0438\u0437\u043C\u0435\u043D\u0438\u043B\u043E\u0441\u044C; \u0438\u0441\u0445\u043E\u0434\u043D\u044B\u0439 \u0434\u043E\u043A\u0443\u043C\u0435\u043D\u0442 \u0441\u043E\u0445\u0440\u0430\u043D\u0451\u043D:'+file);
      if(request!==S.loadRequest||!current())throw failure('MP_DOC_MISMATCH','\u0414\u043E\u043A\u0443\u043C\u0435\u043D\u0442 \u043F\u0435\u0440\u0435\u043A\u043B\u044E\u0447\u0451\u043D \u0438\u043B\u0438 \u0440\u0435\u0434\u0430\u043A\u0442\u0438\u0440\u043E\u0432\u0430\u043D\u0438\u0435 \u043F\u0440\u043E\u0434\u043E\u043B\u0436\u0435\u043D\u043E; \u044D\u0442\u043E \u0447\u0442\u0435\u043D\u0438\u0435 \u043E\u0442\u043C\u0435\u043D\u0435\u043D\u043E');
      const pending=S.pendingSaves,{text,...format}=decoded;
      Object.assign(S,createSession(),format,{pendingSaves:pending,loadRequest:request,filePath:canonical,savedText:text,baseline:snap.baseline,diskMtime:snap.baseline.mtimeMs});
      return this.metadata(S);
    });
  }
  markDirty(S,{documentId,revision,dirty}){
    if(documentId!==S.documentId||!Number.isSafeInteger(revision)||revision<S.revision)return false;
    S.revision=revision;
    S.dirty=!!dirty||revision!==S.lastSavedRevision;
    return true;
  }
  beginSaveAs(S){
    S.saveAsGrant=null;
    return {documentId:S.documentId,serial:++S.saveAsRequest};
  }
  async grantSaveAs(S,file,request=this.beginSaveAs(S)){
    const current=()=>request.documentId===S.documentId&&request.serial===S.saveAsRequest;
    if(!current())throw failure('MP_SAVE_TARGET','\u041E\u043F\u0435\u0440\u0430\u0446\u0438\u044F \u00AB\u0421\u043E\u0445\u0440\u0430\u043D\u0438\u0442\u044C \u043A\u0430\u043A\u00BB \u0437\u0430\u043C\u0435\u043D\u0435\u043D\u0430 \u043D\u043E\u0432\u044B\u043C \u0432\u044B\u0431\u043E\u0440\u043E\u043C');
    const documentId=request.documentId,canonical=await this.canonical(file),snap=await this.snapshot(canonical,{allowMissing:true});
    if(!current())throw failure('MP_SAVE_TARGET','\u041E\u043F\u0435\u0440\u0430\u0446\u0438\u044F \u00AB\u0421\u043E\u0445\u0440\u0430\u043D\u0438\u0442\u044C \u043A\u0430\u043A\u00BB \u0437\u0430\u043C\u0435\u043D\u0435\u043D\u0430 \u043D\u043E\u0432\u044B\u043C \u0432\u044B\u0431\u043E\u0440\u043E\u043C');
    const grant={token:crypto.randomUUID(),documentId,request:request.serial,filePath:path.resolve(file),canonical,baseline:snap?.baseline||null};
    S.saveAsGrant=grant;return {ok:true,filePath:grant.filePath,documentId,saveAsToken:grant.token};
  }
  async grantOverwrite(S,expected,ownerCurrent=()=>true){
    const current=()=>ownerCurrent()&&expected?.documentId===S.documentId&&expected.revision===S.revision&&expected.filePath===S.filePath;
    if(!current()||!S.filePath)throw failure('MP_DOC_MISMATCH','\u0414\u043E\u043A\u0443\u043C\u0435\u043D\u0442 \u0438\u043B\u0438 \u0432\u0435\u0440\u0441\u0438\u044F \u043F\u0440\u0430\u0432\u043A\u0438 \u0438\u0437\u043C\u0435\u043D\u0438\u043B\u0438\u0441\u044C; \u043F\u0435\u0440\u0435\u0437\u0430\u043F\u0438\u0441\u044C \u043E\u0442\u043C\u0435\u043D\u0435\u043D\u0430');
    const grant=await this.grantSaveAs(S,S.filePath);
    if(S.saveAsGrant?.token!==grant.saveAsToken)throw failure('MP_SAVE_TARGET','\u041E\u043F\u0435\u0440\u0430\u0446\u0438\u044F \u043F\u0435\u0440\u0435\u0437\u0430\u043F\u0438\u0441\u0438 \u0437\u0430\u043C\u0435\u043D\u0435\u043D\u0430 \u043D\u043E\u0432\u044B\u043C \u0432\u044B\u0431\u043E\u0440\u043E\u043C');
    if(!current()||!S.saveAsGrant?.baseline){
      if(S.saveAsGrant?.token===grant.saveAsToken)S.saveAsGrant=null;
      throw failure(current()?'MP_FILE_MISSING':'MP_DOC_MISMATCH','\u0424\u0430\u0439\u043B \u0443\u0434\u0430\u043B\u0451\u043D \u0438\u043B\u0438 \u0432\u0435\u0440\u0441\u0438\u044F \u043F\u0440\u0430\u0432\u043A\u0438 \u0438\u0437\u043C\u0435\u043D\u0438\u043B\u0430\u0441\u044C; \u0441\u043E\u0445\u0440\u0430\u043D\u0438\u0442\u0435 \u043A\u0430\u043A \u043D\u043E\u0432\u044B\u0439 \u0444\u0430\u0439\u043B, \u0447\u0442\u043E\u0431\u044B \u043D\u0435 \u043F\u043E\u0442\u0435\u0440\u044F\u0442\u044C \u0438\u0437\u043C\u0435\u043D\u0435\u043D\u0438\u044F');
    }
    if(this.key(S.saveAsGrant.canonical)!==this.key(expected.filePath)){
      S.saveAsGrant=null;
      throw failure('MP_FILE_CONFLICT','\u0420\u0430\u0441\u043F\u043E\u043B\u043E\u0436\u0435\u043D\u0438\u0435 \u0438\u0441\u0445\u043E\u0434\u043D\u043E\u0433\u043E \u0444\u0430\u0439\u043B\u0430 \u0438\u0437\u043C\u0435\u043D\u0438\u043B\u043E\u0441\u044C; \u0441\u043E\u0445\u0440\u0430\u043D\u0438\u0442\u0435 \u043A\u0430\u043A \u043D\u043E\u0432\u044B\u0439 \u0444\u0430\u0439\u043B, \u0447\u0442\u043E\u0431\u044B \u043D\u0435 \u043F\u043E\u0442\u0435\u0440\u044F\u0442\u044C \u0438\u0437\u043C\u0435\u043D\u0435\u043D\u0438\u044F');
    }
    S.saveAsGrant.overwriteRevision=expected.revision;
    return grant;
  }
  async validate(file,baseline){
    const actual=await this.snapshot(file,{allowMissing:true});
    if(baseline&&!actual)throw failure('MP_FILE_MISSING','\u0418\u0441\u0445\u043E\u0434\u043D\u044B\u0439 \u0444\u0430\u0439\u043B \u043E\u0442\u0441\u0443\u0442\u0441\u0442\u0432\u0443\u0435\u0442 \u043D\u0430 \u0434\u0438\u0441\u043A\u0435 (\u0432\u043E\u0437\u043C\u043E\u0436\u043D\u043E, \u043F\u0435\u0440\u0435\u0438\u043C\u0435\u043D\u043E\u0432\u0430\u043D \u0438\u043B\u0438 \u0443\u0434\u0430\u043B\u0451\u043D):'+file);
    if((!baseline&&actual)||(baseline&&actual?.baseline.sha256!==baseline.sha256))throw failure('MP_FILE_CONFLICT','\u0424\u0430\u0439\u043B \u0438\u0437\u043C\u0435\u043D\u0451\u043D \u0434\u0440\u0443\u0433\u0438\u043C \u043E\u043A\u043D\u043E\u043C \u0438\u043B\u0438 \u043F\u0440\u043E\u0433\u0440\u0430\u043C\u043C\u043E\u0439; \u043F\u0435\u0440\u0435\u0437\u0430\u0433\u0440\u0443\u0437\u0438\u0442\u0435 \u0435\u0433\u043E \u0438\u043B\u0438 \u0441\u043E\u0445\u0440\u0430\u043D\u0438\u0442\u0435 \u043A\u0430\u043A \u043D\u043E\u0432\u044B\u0439 \u0444\u0430\u0439\u043B:'+file);
    if(actual?.baseline.nlink>1)throw failure('MP_FILE_LINKED','\u0424\u0430\u0439\u043B \u0441\u043E\u0434\u0435\u0440\u0436\u0438\u0442 \u0436\u0451\u0441\u0442\u043A\u0438\u0435 \u0441\u0441\u044B\u043B\u043A\u0438; \u0441\u043E\u0445\u0440\u0430\u043D\u0438\u0442\u0435 \u0435\u0433\u043E \u043A\u0430\u043A \u043E\u0442\u0434\u0435\u043B\u044C\u043D\u044B\u0439 \u0444\u0430\u0439\u043B \u0438 \u0440\u0435\u0434\u0430\u043A\u0442\u0438\u0440\u0443\u0439\u0442\u0435:'+file);
  }
  save(S,request={}){
    const job=(async()=>{
      const {filePath,text,documentId,revision,saveAsToken}=request;
      if(documentId!==S.documentId||typeof text!=='string'||!Number.isSafeInteger(revision)||revision<0)throw failure('MP_DOC_MISMATCH','\u0414\u043E\u043A\u0443\u043C\u0435\u043D\u0442 \u0438\u043B\u0438 \u0432\u0435\u0440\u0441\u0438\u044F \u043F\u0440\u0430\u0432\u043A\u0438 \u0438\u0437\u043C\u0435\u043D\u0438\u043B\u0438\u0441\u044C; \u0441\u043E\u0445\u0440\u0430\u043D\u0435\u043D\u0438\u0435 \u043E\u0442\u043C\u0435\u043D\u0435\u043D\u043E');
      const sourcePath=S.filePath,ownerCurrent=typeof request.ownerCurrent==='function'?request.ownerCurrent:()=>true;
      const grant=saveAsToken&&S.saveAsGrant;
      const grantCurrent=()=>!grant||(S.documentId===grant.documentId&&S.saveAsRequest===grant.request);
      if(saveAsToken&&(!grant||grant.token!==saveAsToken||grant.documentId!==documentId||grant.filePath!==path.resolve(filePath)))throw failure('MP_SAVE_TARGET','\u0420\u0430\u0437\u0440\u0435\u0448\u0435\u043D\u0438\u0435 \u043D\u0430 \u00AB\u0421\u043E\u0445\u0440\u0430\u043D\u0438\u0442\u044C \u043A\u0430\u043A\u00BB \u0443\u0441\u0442\u0430\u0440\u0435\u043B\u043E; \u0432\u044B\u0431\u0435\u0440\u0438\u0442\u0435 \u043F\u0443\u0442\u044C \u0437\u0430\u043D\u043E\u0432\u043E');
      if(grant?.overwriteRevision!==undefined&&(revision!==grant.overwriteRevision||S.revision!==grant.overwriteRevision))throw failure('MP_DOC_MISMATCH','\u041F\u043E\u0441\u043B\u0435 \u0440\u0430\u0437\u0440\u0435\u0448\u0435\u043D\u0438\u044F \u043F\u0435\u0440\u0435\u0437\u0430\u043F\u0438\u0441\u0438 \u0440\u0435\u0434\u0430\u043A\u0442\u0438\u0440\u043E\u0432\u0430\u043D\u0438\u0435 \u043F\u0440\u043E\u0434\u043E\u043B\u0436\u0438\u043B\u043E\u0441\u044C; \u043F\u043E\u0434\u0442\u0432\u0435\u0440\u0434\u0438\u0442\u0435 \u0441\u043E\u0445\u0440\u0430\u043D\u0435\u043D\u0438\u0435 \u0437\u0430\u043D\u043E\u0432\u043E');
      if(!grant&&(!S.filePath||path.resolve(filePath)!==S.filePath))throw failure('MP_SAVE_TARGET','\u0426\u0435\u043B\u044C \u0441\u043E\u0445\u0440\u0430\u043D\u0435\u043D\u0438\u044F \u043D\u0435 \u043E\u0442\u043D\u043E\u0441\u0438\u0442\u0441\u044F \u043A \u0442\u0435\u043A\u0443\u0449\u0435\u043C\u0443 \u0434\u043E\u043A\u0443\u043C\u0435\u043D\u0442\u0443; \u0438\u0441\u043F\u043E\u043B\u044C\u0437\u0443\u0439\u0442\u0435 \u00AB\u0421\u043E\u0445\u0440\u0430\u043D\u0438\u0442\u044C \u043A\u0430\u043A\u00BB');
      if(grant)S.saveAsGrant=null; // One use, including a failed attempt.
      const target=await this.canonical(filePath);
      // Ordinary saves remain bound to the physical path captured at load.
      // Only an explicit Save As may authorize a different target.
      if(this.key(target)!==this.key(grant ? grant.canonical : sourcePath))throw failure('MP_FILE_CONFLICT','\u041C\u0435\u0441\u0442\u043E \u0441\u043E\u0445\u0440\u0430\u043D\u0435\u043D\u0438\u044F \u0438\u0437\u043C\u0435\u043D\u0438\u043B\u043E\u0441\u044C; \u0432\u044B\u0431\u0435\u0440\u0438\u0442\u0435 \u043F\u0443\u0442\u044C \u0437\u0430\u043D\u043E\u0432\u043E');
      return this.queue(this.key(target),async()=>{
        // The whole local compare+atomic-replacement runs inside the same
        // cross-process file-write reservation as LiveDocuments.save/external.
        // A live-scoped writer reenters the inherited reservation instead of
        // taking a second lease; standalone saves take the lease themselves,
        // so two hosts on one baseline serialize and the later one loses only
        // by the raw-baseline comparison, never by a torn interleave.
        return withFileCommit(target,async()=>{
        if(!grantCurrent())throw failure('MP_SAVE_TARGET','\u041E\u043F\u0435\u0440\u0430\u0446\u0438\u044F \u00AB\u0421\u043E\u0445\u0440\u0430\u043D\u0438\u0442\u044C \u043A\u0430\u043A\u00BB \u0437\u0430\u043C\u0435\u043D\u0435\u043D\u0430 \u043D\u043E\u0432\u044B\u043C \u0432\u044B\u0431\u043E\u0440\u043E\u043C');
        if(S.documentId!==documentId||(!grant&&S.filePath!==path.resolve(filePath))||revision<S.lastSavedRevision)throw failure('MP_DOC_MISMATCH','\u0414\u043E\u043A\u0443\u043C\u0435\u043D\u0442 \u043F\u0435\u0440\u0435\u043A\u043B\u044E\u0447\u0451\u043D \u0438\u043B\u0438 \u0443\u0436\u0435 \u0435\u0441\u0442\u044C \u0431\u043E\u043B\u0435\u0435 \u043D\u043E\u0432\u043E\u0435 \u0441\u043E\u0445\u0440\u0430\u043D\u0435\u043D\u0438\u0435');
        const baseline=grant?grant.baseline:S.baseline,format={bom:S.bom,eol:S.eol,encoding:S.encoding},out=encodeDocument(text,format);
        await this.validate(target,baseline);
        await fs.mkdir(path.dirname(target),{recursive:true});
        const saveAsCurrent=()=>S.documentId===documentId&&grantCurrent()&&revision>=S.lastSavedRevision&&ownerCurrent();
        const prepared=grant?await this.prepareSaveAs({sourcePath,filePath:target,text,canonical:f=>this.canonical(f),current:saveAsCurrent}):null;
        const assets=prepared?.summary||prepared;
        if(grant&&!saveAsCurrent())throw failure('MP_DOC_MISMATCH','\u0414\u043E\u043A\u0443\u043C\u0435\u043D\u0442 \u0438\u043B\u0438 \u043E\u043A\u043D\u043E \u00AB\u0421\u043E\u0445\u0440\u0430\u043D\u0438\u0442\u044C \u043A\u0430\u043A\u00BB \u0438\u0437\u043C\u0435\u043D\u0438\u043B\u0438\u0441\u044C');
        // A valid target may already use the filesystem's entire name budget.
        // Keep the sibling staging/backup components independent of its basename.
        const tmp=path.join(path.dirname(target),'.mp-tmp-'+process.pid+'-'+crypto.randomUUID());
        let stage,primaryFailure;
        try{
          const outHash=digest(out);
          stage=await prepareFile(target,tmp,{baseline,output:{bytes:out.length,sha256:outHash}});
          await fs.writeFile(tmp,out,{flag:'r+'});
          await this.beforeReplace({session:S,filePath:target,text,revision});
          return await this.commit(async()=>{
            // The short shared commit also protects alternate names of the same file.
            if(typeof prepared?.validate==='function')await prepared.validate();
            await this.validate(target,baseline);
            if(this.key(await this.canonical(filePath))!==this.key(target))throw failure('MP_FILE_CONFLICT','\u041C\u0435\u0441\u0442\u043E \u0441\u043E\u0445\u0440\u0430\u043D\u0435\u043D\u0438\u044F \u0438\u0437\u043C\u0435\u043D\u0438\u043B\u043E\u0441\u044C; \u043F\u0435\u0440\u0435\u0437\u0430\u0433\u0440\u0443\u0437\u0438\u0442\u0435 \u0438\u043B\u0438 \u0441\u043E\u0445\u0440\u0430\u043D\u0438\u0442\u0435 \u043A\u0430\u043A \u043D\u043E\u0432\u044B\u0439 \u0444\u0430\u0439\u043B');
            if(!grantCurrent())throw failure('MP_SAVE_TARGET','\u041E\u043F\u0435\u0440\u0430\u0446\u0438\u044F \u00AB\u0421\u043E\u0445\u0440\u0430\u043D\u0438\u0442\u044C \u043A\u0430\u043A\u00BB \u0437\u0430\u043C\u0435\u043D\u0435\u043D\u0430 \u043D\u043E\u0432\u044B\u043C \u0432\u044B\u0431\u043E\u0440\u043E\u043C');
            if(grant&&!saveAsCurrent())throw failure('MP_DOC_MISMATCH','\u0414\u043E\u043A\u0443\u043C\u0435\u043D\u0442 \u0438\u043B\u0438 \u043E\u043A\u043D\u043E \u00AB\u0421\u043E\u0445\u0440\u0430\u043D\u0438\u0442\u044C \u043A\u0430\u043A\u00BB \u0438\u0437\u043C\u0435\u043D\u0438\u043B\u0438\u0441\u044C');
            if(grant?.overwriteRevision!==undefined&&S.revision!==grant.overwriteRevision)throw failure('MP_FILE_CONFLICT','\u041F\u043E\u0441\u043B\u0435 \u043F\u043E\u0434\u0442\u0432\u0435\u0440\u0436\u0434\u0435\u043D\u0438\u044F \u043F\u0435\u0440\u0435\u0437\u0430\u043F\u0438\u0441\u0438 \u043F\u043E\u044F\u0432\u0438\u043B\u0441\u044F \u043D\u043E\u0432\u044B\u0439 \u0432\u0432\u043E\u0434; \u043F\u043E\u0434\u0442\u0432\u0435\u0440\u0434\u0438\u0442\u0435 \u0441\u043E\u0445\u0440\u0430\u043D\u0435\u043D\u0438\u0435 \u0438\u0437\u043C\u0435\u043D\u0435\u043D\u0438\u0439 \u0437\u0430\u043D\u043E\u0432\u043E');
            const receipt=await stage.commit();const st=await fs.stat(target),id=crypto.randomUUID();
            const current=S.documentId===documentId&&grantCurrent();
            if(current){
              S.filePath=target;S.savedText=text;S.baseline={sha256:outHash,mtimeMs:st.mtimeMs,size:out.length,nlink:st.nlink};S.diskMtime=st.mtimeMs;
              S.lastSavedRevision=revision;S.dirty=S.revision!==revision;
              S.lastSave={id,documentId,revision,filePath:S.filePath};
            }
            return {ok:true,saveId:id,documentId,revision,filePath:target,current,mtimeMs:st.mtimeMs,bytes:out.length,...(receipt?.backupRetained?{recoveryBackup:receipt.backupRetained}:{}),...(assets?{assets}:{})};
          });
        }catch(error){primaryFailure=error;throw error;}
        finally{try{await stage?.abort();}catch(error){if(primaryFailure)primaryFailure.cleanupError=error.message;else throw error;}}
        },this.commitDirectory);
      });
    })();
    S.pendingSaves.add(job);const clear=()=>S.pendingSaves.delete(job);job.then(clear,clear);return job;
  }
  async pending(S){await Promise.allSettled([...S.pendingSaves]);}
  async outsideChange(S,file){
    if(file!==S.filePath)return {changed:false,stale:true};
    const documentId=S.documentId,canonical=await this.canonical(file);
    if(documentId!==S.documentId||file!==S.filePath)return {changed:false,stale:true};
    if(this.key(canonical)!==this.key(file))return {changed:true,relocated:true};
    const snap=await this.snapshot(canonical,{allowMissing:true});
    if(documentId!==S.documentId||file!==S.filePath)return {changed:false,stale:true};
    return {changed:!snap||snap.baseline.sha256!==S.baseline?.sha256,missing:!snap,mtimeMs:snap?.baseline.mtimeMs,size:snap?.baseline.size};
  }
}
module.exports={DocumentStore,createSession,failure};
