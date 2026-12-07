'use strict';
const fs=require('node:fs');
const tooLarge=()=>Object.assign(Error('\u0418\u0437\u043E\u0431\u0440\u0430\u0436\u0435\u043D\u0438\u0435 \u043F\u0440\u0435\u0432\u044B\u0448\u0430\u0435\u0442 \u0434\u043E\u043F\u0443\u0441\u0442\u0438\u043C\u044B\u0439 \u0440\u0430\u0437\u043C\u0435\u0440 \u0432 \u0431\u0430\u0439\u0442\u0430\u0445'),{code:'E_TOO_LARGE'});
async function readCappedFile(file,limit) {
  const chunks=[];let size=0;
  // The limit applies while reading, including a file growing after stat.
  for await(const chunk of fs.createReadStream(file,{highWaterMark:65536})){
    if(chunk.length>limit-size)throw tooLarge();
    size+=chunk.length;chunks.push(chunk);
  }
  return Buffer.concat(chunks,size);
}
async function readCappedResponse(response,limit) {
  const declared=Number(response.headers.get('content-length'));
  if(Number.isFinite(declared)&&declared>limit){await response.body?.cancel().catch(()=>{});throw tooLarge();}
  if(!response.body)return Buffer.alloc(0);
  const reader=response.body.getReader(),chunks=[];let size=0;
  try {
    for(;;){
      const {done,value}=await reader.read();if(done)break;
      if(value.byteLength>limit-size)throw tooLarge();
      size+=value.byteLength;chunks.push(Buffer.from(value));
    }
    return Buffer.concat(chunks,size);
  }catch(error){await reader.cancel(error).catch(()=>{});throw error;}
  finally{reader.releaseLock();}
}
module.exports={readCappedFile,readCappedResponse};
