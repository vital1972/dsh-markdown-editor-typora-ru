'use strict';
// Copies one verified helper per generation. No shared cache or DACL changes.
// 冷路径单助手：一次 PowerShell 进程完成两段资格验证，顺序与原版一致——
// Q1 base → Node 独占 mkdtemp + 重解析核验 → Q2 从头复查 base+lease → END →
// 身份/重解析核验 → 之后才读取、独占创建并校验辅助程序副本。规则、realpath、
// mkdtemp、hash/长度/硬链接/权限/清理与失败即拒全部保留。行协议帧经有界队列
// 按序消费（早到/合并/post-close 缓冲均合法），END 后验证无多余帧与退出码；
// 任何失败、超时或 EOF（父进程退出）都有界地终止助手，不留驻 shell。
const fs=require('node:fs/promises'),path=require('node:path'),crypto=require('node:crypto');
const {spawn}=require('node:child_process');
const digest=b=>crypto.createHash('sha256').update(b).digest('hex');
const STEP_TIMEOUT=10000, OUT_BUDGET=262144, FRAME_LIMIT=64, ERR_BUDGET=8192, EXIT_TIMEOUT=5000;
const workerPathError=cause=>Object.assign(Error('\u041D\u0435 \u043D\u0430\u0439\u0434\u0435\u043D \u043A\u0430\u0442\u0430\u043B\u043E\u0433 \u0437\u0430\u043F\u0443\u0441\u043A\u0430 \u0432\u0441\u043F\u043E\u043C\u043E\u0433\u0430\u0442\u0435\u043B\u044C\u043D\u043E\u0439 \u043F\u0440\u043E\u0433\u0440\u0430\u043C\u043C\u044B, \u043F\u0440\u043E\u0448\u0435\u0434\u0448\u0438\u0439 \u043F\u0440\u043E\u0432\u0435\u0440\u043A\u0443 \u043F\u0440\u0430\u0432'),{code:'MP_NATIVE_WORKER_PATH',cause});

function parseReport(line,tag){
  if(typeof line!=='string'||!line.startsWith(tag+' '))throw workerPathError(Error('\u041F\u043E\u043C\u043E\u0449\u043D\u0438\u043A \u043F\u0440\u043E\u0432\u0435\u0440\u043A\u0438 \u043A\u0432\u0430\u043B\u0438\u0444\u0438\u043A\u0430\u0446\u0438\u0438: \u043D\u0435\u0434\u043E\u043F\u0443\u0441\u0442\u0438\u043C\u044B\u0439 \u043A\u0430\u0434\u0440 \u0432\u044B\u0432\u043E\u0434\u0430'));
  let report;
  try{report=JSON.parse(line.slice(tag.length+1));}catch(error){throw workerPathError(error);}
  if(typeof report.base!=='string'||!report.sid||!Array.isArray(report.checks)||!report.checks.length)throw workerPathError(Error('Invalid worker path qualification'));
  return report;
}

async function startHandshake() {
  const script=await fs.readFile(path.join(__dirname,'native-worker-path.ps1'),'utf8');
  const powershell=path.join(process.env.SystemRoot||'C:/Windows','System32/WindowsPowerShell/v1.0/powershell.exe');
  const child=spawn(powershell,['-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(script,'utf16le').toString('base64')],
    {windowsHide:true,stdio:['pipe','pipe','pipe'],env:{...process.env,MP_NATIVE_LEASE_HANDSHAKE:'1',MP_NATIVE_LEASE_PATH:''}});
  const frames=[];let framesBytes=0,buffer='',stderrText='',waiter=null,failed=null,closed=false;
  const wake=()=>{const w=waiter;waiter=null;if(w)w.resolve();};
  const fail=error=>{if(failed)return;failed=error;try{child.kill();}catch{/* 已退 */}wake();};
  child.stdout.setEncoding('utf8');
  child.stdout.on('data',chunk=>{
    if(failed)return;
    buffer+=chunk;
    let end;
    while((end=buffer.indexOf('\n'))>=0){
      const line=buffer.slice(0,end).replace(/\r$/,'');buffer=buffer.slice(end+1);
      frames.push(line);framesBytes+=line.length;
    }
    if(frames.length>FRAME_LIMIT||framesBytes>OUT_BUDGET||buffer.length>OUT_BUDGET)return fail(Error('\u041F\u043E\u043C\u043E\u0449\u043D\u0438\u043A \u043F\u0440\u043E\u0432\u0435\u0440\u043A\u0438 \u043A\u0432\u0430\u043B\u0438\u0444\u0438\u043A\u0430\u0446\u0438\u0438: \u0432\u044B\u0432\u043E\u0434 \u043F\u0440\u0435\u0432\u044B\u0441\u0438\u043B \u043B\u0438\u043C\u0438\u0442'));
    wake();
  });
  child.stderr.setEncoding('utf8');
  child.stderr.on('data',chunk=>{stderrText+=chunk;if(stderrText.length>ERR_BUDGET)fail(Error('\u041F\u043E\u043C\u043E\u0449\u043D\u0438\u043A \u043F\u0440\u043E\u0432\u0435\u0440\u043A\u0438 \u043A\u0432\u0430\u043B\u0438\u0444\u0438\u043A\u0430\u0446\u0438\u0438: \u0432\u044B\u0432\u043E\u0434 \u043E\u0448\u0438\u0431\u043E\u043A \u043F\u0440\u0435\u0432\u044B\u0441\u0438\u043B \u043B\u0438\u043C\u0438\u0442'));});
  child.on('error',fail);
  child.on('close',()=>{closed=true;wake();});
  async function step(promise,label){
    let timer=null;
    try{
      return await Promise.race([promise,new Promise((_,reject)=>{
        timer=setTimeout(()=>{const error=Error('\u041F\u043E\u043C\u043E\u0449\u043D\u0438\u043A \u043F\u0440\u043E\u0432\u0435\u0440\u043A\u0438 \u043A\u0432\u0430\u043B\u0438\u0444\u0438\u043A\u0430\u0446\u0438\u0438'+label+'\u0422\u0430\u0439\u043C-\u0430\u0443\u0442');fail(error);reject(workerPathError(error));},STEP_TIMEOUT);
        if(timer.unref)timer.unref();
      })]);
    } finally { if(timer)clearTimeout(timer); }
  }
  // 有界帧队列：合法帧先缓存后按序消费；child 关闭后仍可消费已完整缓冲的帧。
  async function readLine(){
    for(;;){
      if(frames.length)return frames.shift();
      if(failed)throw workerPathError(failed);
      if(closed)throw workerPathError(Error('\u041F\u043E\u043C\u043E\u0449\u043D\u0438\u043A \u043F\u0440\u043E\u0432\u0435\u0440\u043A\u0438 \u043A\u0432\u0430\u043B\u0438\u0444\u0438\u043A\u0430\u0446\u0438\u0438: \u043F\u0440\u0435\u0436\u0434\u0435\u0432\u0440\u0435\u043C\u0435\u043D\u043D\u044B\u0439 \u0432\u044B\u0445\u043E\u0434'));
      await step(new Promise(resolve=>{waiter={resolve};}),'\u041E\u0436\u0438\u0434\u0430\u043D\u0438\u0435 \u0432\u044B\u0432\u043E\u0434\u0430');
    }
  }
  const write=frame=>new Promise((resolve,reject)=>{
    if(failed||closed)return reject(workerPathError(failed||Error('\u041F\u043E\u043C\u043E\u0449\u043D\u0438\u043A \u043F\u0440\u043E\u0432\u0435\u0440\u043A\u0438 \u043A\u0432\u0430\u043B\u0438\u0444\u0438\u043A\u0430\u0446\u0438\u0438: \u043F\u0440\u0435\u0436\u0434\u0435\u0432\u0440\u0435\u043C\u0435\u043D\u043D\u044B\u0439 \u0432\u044B\u0445\u043E\u0434')));
    child.stdin.write(frame,'utf8',error=>error?reject(workerPathError(error)):resolve());
  });
  const finish=async()=>{ // END 已收：无多余帧、干净退出（有界）
    if(frames.length)throw workerPathError(Error('\u041F\u043E\u043C\u043E\u0449\u043D\u0438\u043A \u043F\u0440\u043E\u0432\u0435\u0440\u043A\u0438 \u043A\u0432\u0430\u043B\u0438\u0444\u0438\u043A\u0430\u0446\u0438\u0438: \u043B\u0438\u0448\u043D\u0438\u0435 \u043A\u0430\u0434\u0440\u044B \u0432\u044B\u0432\u043E\u0434\u0430'));
    if(!closed)await step(new Promise(resolve=>{if(closed)return resolve();child.once('close',resolve);}),'\u0412\u044B\u0445\u043E\u0434');
    if(child.exitCode!==0)throw workerPathError(Error('\u041F\u043E\u043C\u043E\u0449\u043D\u0438\u043A \u043F\u0440\u043E\u0432\u0435\u0440\u043A\u0438 \u043A\u0432\u0430\u043B\u0438\u0444\u0438\u043A\u0430\u0446\u0438\u0438: \u0430\u043D\u043E\u043C\u0430\u043B\u044C\u043D\u044B\u0439 \u043A\u043E\u0434 \u0432\u044B\u0445\u043E\u0434\u0430:'+child.exitCode));
  };
  const kill=async()=>{ // 有界终止：EOF + kill + 有限等待 + 兜底 SIGKILL
    try{child.stdin.end();}catch{/* 已断 */}
    if(child.exitCode===null&&child.signalCode===null){try{child.kill();}catch{/* 已退 */}}
    await step(new Promise(resolve=>{if(child.exitCode!==null||child.signalCode!==null)return resolve();child.once('close',resolve);}),'\u0417\u0430\u0432\u0435\u0440\u0448\u0435\u043D\u0438\u0435');
    if(child.exitCode===null&&child.signalCode===null){try{child.kill('SIGKILL');}catch{/* 已退 */}}
  };
  return {child,readLine,write,finish,kill};
}

let directoryQualifier;
let policyMatch;
const nativePolicyHash='0534a5a275cb20f4960feb2554d5b1ac6b383999a5fb60e3789df6ddd702411b';
function setWorkerDirectoryQualifier(qualify) {
  if (typeof qualify === 'function') directoryQualifier = qualify;
}
const unavailable = Symbol('directory qualification unavailable');

async function beginQualification(allowNative) {
  if (allowNative && directoryQualifier) {
    // A change to the managed ACL rules requires a corresponding native review.
    policyMatch ??= fs.readFile(path.join(__dirname,'native-worker-path.ps1'),'utf8')
      .then(script=>digest(script.replace(/\r\n/g,'\n'))===nativePolicyHash,()=>false);
  }
  if (allowNative && directoryQualifier && await policyMatch) {
    const qualify = directoryQualifier;
    const first = await qualify('').catch(() => null);
    if (first === false) throw workerPathError(Error('No qualified worker directory'));
    if (first) return {
      first,
      async second(dir) {
        if (!/^MarkPilot-file-[0-9]+-[A-Za-z0-9]{6}$/.test(path.basename(dir))) throw workerPathError();
        const check = await qualify(dir).catch(() => null);
        if (check === null) throw unavailable;
        if (!check) throw workerPathError(Error('Worker directory failed its second qualification'));
        return check;
      },
    };
  }
  const handshake=await startHandshake();
  try {
    return {
      first:parseReport(await handshake.readLine(),'Q1'),
      abort:handshake.kill,
      finish:handshake.finish,
      async second(dir) {
        await handshake.write('LEASE\t'+Buffer.from(dir,'utf16le').toString('base64')+'\n');
        const report=parseReport(await handshake.readLine(),'Q2');
        if((await handshake.readLine())!=='END')throw Error('Worker handshake footer missing');
        return report;
      },
    };
  } catch(error) { await handshake.kill().catch(()=>{}); throw error; }
}

async function createNativeWorkerLease({name='file-worker.exe'}={}) {
  return createLease(name,true);
}
async function createLease(name,allowNative) {
  if(!['file-worker.exe','pdf-worker-guard.exe'].includes(name))throw Error('Unknown native worker');
  const qualification=await beginQualification(allowNative);
  let dir=null,createdFile=false;
  async function cleanup() {
    const stat=await fs.lstat(dir).catch(e=>{if(e.code!=='ENOENT')throw e;return null;});
    if(!stat)return;
    if(!stat.isDirectory()||stat.isSymbolicLink()||path.resolve(await fs.realpath(dir)).toLowerCase()!==path.resolve(dir).toLowerCase())throw Error('Worker lease changed before cleanup');
    if(createdFile)await fs.unlink(path.join(dir,name)).catch(e=>{if(e.code!=='ENOENT')throw e;});
    await fs.rmdir(dir); // Never recursively remove unknown entries.
  }
  try {
    const first=qualification.first;
    const base=await fs.realpath(first.base);
    if(path.resolve(base).toLowerCase()!==path.resolve(first.base).toLowerCase())throw Error('Worker base changed during qualification');
    const prefix=path.join(base,'MarkPilot-file-'+process.pid+'-');
    if((prefix+'xxxxxx/'+name).length>240)throw Error('No short worker execution path');
    dir=await fs.mkdtemp(prefix);
    const file=path.join(dir,name);
    // 原精确顺序：先完成第二段资格与身份/重解析核验，之后才写入辅助程序。
    if((await fs.lstat(dir)).isSymbolicLink()||path.resolve(await fs.realpath(dir)).toLowerCase()!==path.resolve(dir).toLowerCase())throw Error('Worker lease redirected');
    const second=await qualification.second(dir);
    if(path.resolve(second.base).toLowerCase()!==path.resolve(first.base).toLowerCase()
      ||path.resolve(second.lease).toLowerCase()!==path.resolve(dir).toLowerCase()
      ||second.sid!==first.sid)throw Error('Worker lease identity changed');
    if((await fs.lstat(dir)).isSymbolicLink()||path.resolve(await fs.realpath(dir)).toLowerCase()!==path.resolve(dir).toLowerCase())throw Error('Worker lease redirected');
    await qualification.finish?.();
    const source=path.join(__dirname,'native',name).replace(/([\\/])app\.asar([\\/])/,'$1app.asar.unpacked$2');
    const [data,stampText]=await Promise.all([fs.readFile(source),fs.readFile(path.join(__dirname,'native',name+'.build.json'),'utf8')]);
    const stamp=JSON.parse(stampText);
    if(!Number.isSafeInteger(stamp.bytes)||stamp.bytes<=0||!/^[a-f0-9]{64}$/.test(stamp.sha256)||data.length!==stamp.bytes||digest(data)!==stamp.sha256)throw Object.assign(Error('\u041F\u0440\u043E\u0432\u0435\u0440\u043A\u0430 \u0432\u0441\u043F\u043E\u043C\u043E\u0433\u0430\u0442\u0435\u043B\u044C\u043D\u043E\u0439 \u043F\u0440\u043E\u0433\u0440\u0430\u043C\u043C\u044B \u0431\u0435\u0437\u043E\u043F\u0430\u0441\u043D\u043E\u0439 \u0437\u0430\u043F\u0438\u0441\u0438 \u0444\u0430\u0439\u043B\u0430 \u043D\u0435 \u0443\u0434\u0430\u043B\u0430\u0441\u044C'),{code:'MP_FILE_WORKER_INTEGRITY'});
    const handle=await fs.open(file,'wx',0o600);createdFile=true;
    try {await handle.writeFile(data);await handle.sync();} finally {await handle.close();}
    const stat=await fs.lstat(file),copy=await fs.readFile(file);
    if(!stat.isFile()||stat.isSymbolicLink()||stat.nlink!==1||copy.length!==stamp.bytes||digest(copy)!==stamp.sha256)throw Object.assign(Error('\u041F\u0440\u043E\u0432\u0435\u0440\u043A\u0430 \u0432\u0441\u043F\u043E\u043C\u043E\u0433\u0430\u0442\u0435\u043B\u044C\u043D\u043E\u0439 \u043A\u043E\u043F\u0438\u0438 \u0431\u0435\u0437\u043E\u043F\u0430\u0441\u043D\u043E\u0439 \u0437\u0430\u043F\u0438\u0441\u0438 \u0444\u0430\u0439\u043B\u0430 \u043D\u0435 \u0443\u0434\u0430\u043B\u0430\u0441\u044C'),{code:'MP_FILE_WORKER_INTEGRITY'});
    return {directory:dir,executable:file,sha256:stamp.sha256,qualification:second,cleanup};
  } catch(error) {
    await qualification.abort?.().catch(()=>{});
    if(error===unavailable) {
      // The native inspector could not classify the second snapshot. Remove
      // the empty lease and run both classic checks against a new generation.
      await cleanup();
      return createLease(name,false);
    }
    if(dir){try{await cleanup();}catch(cleanupError){error.workerLeaseCleanupError=String(cleanupError);error.workerLease=dir;}}
    throw error;
  }
}
module.exports={createNativeWorkerLease,setWorkerDirectoryQualifier};
