const {test}=require('node:test'),assert=require('node:assert/strict')
const {openReviewTarget,target,checkPrivileges}=require('../scripts/importJourney2026MemberReview.cjs')
const db='ffn_wrap_review',collection='journey2026snapshots',uri=name=>'mongodb+srv://'+name+':fixture@cluster.invalid/'+db
const env={JOURNEY_2026_REVIEW_READ_URI:uri('reader'),JOURNEY_2026_REVIEW_WRITE_URI:uri('writer')}
const info=(name,actions,dbName=db)=>({authInfo:{authenticatedUsers:[{user:name}],authenticatedUserPrivileges:[
  {resource:{db:dbName,collection},actions}]}})
test('refuses absent or production destinations, unsafe TLS, broad roles and shared identities',async()=>{
  for(const bad of [undefined,uri('r').replace(db,'finfreedom'),uri('r')+'?tls=false'])assert.throws(()=>target(bad))
  await assert.rejects(openReviewTarget({...env,JOURNEY_2026_REVIEW_WRITE_URI:uri('reader')}))
  await assert.rejects(openReviewTarget({...env,JOURNEY_2026_REVIEW_READ_URI:uri('reader').replace('cluster.invalid','another.invalid')}))
  for(const bad of [info('r',['find','insert']),info('r',['find'],''),info('other',['find'])])
    assert.throws(()=>checkPrivileges(bad,'r',false))
})
test('imports one complete edition, verifies with the reader, and never overwrites evidence',async()=>{
  const {edition}=await import('../src/services/journey2026.js')
  const digest='0x'+'a'.repeat(64),reward={status:'verified',value:{raw:'0',decimals:6},evidenceDigest:digest}
  const rows=Array.from({length:718},(_,i)=>{const wallet='0x'+i.toString(16).padStart(40,'0')
    return {wallet,_id:edition.id+':'+wallet,editionId:edition.id,blockHash:edition.hash,chainId:137,status:'reviewed',state:'member',
      identityEvidenceDigest:digest,metrics:{USDT:reward,FGT:reward,FGTr:reward}}})
  let data=[],inserts=0,closed=0,readbacks=0,loseInsert=false
  class Client{
    constructor(value){this.name=new URL(value).username}
    async connect(){} async close(){closed++}
    db(n){assert.equal(n,db);const write=this.name==='writer'
      return {command:async()=>info(this.name,write?['find','insert']:['find']),collection:n=>{
        assert.equal(n,collection);return {
          find:(q,opts)=>{assert.deepEqual(q,{editionId:edition.id});if(!write){assert.equal(opts.readConcern.level,'majority');readbacks++}
            return {limit:n=>({toArray:async()=>structuredClone((opts.session?.pending??data).slice(0,n))})}},
          insertMany:async(batch,{session})=>{assert(write&&session);inserts++;session.pending.push(...structuredClone(loseInsert?batch.slice(1):batch))}
        }}}
    }
    startSession(){assert.equal(this.name,'writer');return {async endSession(){},async withTransaction(fn,opts){
      this.pending=structuredClone(data);assert.equal(opts.writeConcern.w,'majority');await fn();data=this.pending
    }}}
  }
  const t=await openReviewTarget(env,Client)
  await assert.rejects(t.importReviewed(rows.slice(1)));assert.equal(inserts,0)
  await assert.rejects(t.importReviewed([{...rows[0],metrics:{}},...rows.slice(1)]));assert.equal(inserts,0)
  loseInsert=true;await assert.rejects(t.importReviewed(rows));assert.equal(data.length,0)
  loseInsert=false;assert.deepEqual(await t.importReviewed(rows),{verifiedByReader:718})
  assert.equal(data.length,718);assert.equal(inserts,2)
  await t.importReviewed(rows);assert.equal(inserts,2);assert.equal(readbacks,2)
  data[0].state='changed';await assert.rejects(t.importReviewed(rows));assert.equal(data[0].state,'changed')
  await t.close();assert.equal(closed,2)
})
