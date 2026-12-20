'use strict'
const {isDeepStrictEqual}=require('node:util')
const {MongoClient}=require('mongoose').mongo

const dbName='ffn_wrap_review',collectionName='journey2026snapshots',expected=718
function requireThat(ok,reason){if(!ok)throw new Error(reason)}
function target(uri){
  let u
  try{u=new URL(uri)}catch{throw Error('Dedicated review credentials are missing')}
  requireThat(u.protocol==='mongodb+srv:' && u.pathname==='/'+dbName && u.username && u.password &&
    !u.hash && [...u.searchParams.keys()].every(k=>['authSource','appName'].includes(k)),'Invalid review destination')
  return u
}
function checkPrivileges(info,name,writer){
  const users=info?.authInfo?.authenticatedUsers,roles=info?.authInfo?.authenticatedUserPrivileges
  requireThat(users?.length===1 && users[0].user===name && Array.isArray(roles),'Cannot verify review identity')
  const allowed=writer?['find','insert']:['find'],found=new Set()
  for(const p of roles){
    requireThat(p.resource?.db===dbName && p.resource?.collection===collectionName &&
      Array.isArray(p.actions) && p.actions.every(a=>allowed.includes(a)),'Review identity has unexpected access')
    p.actions.forEach(a=>found.add(a))
  }
  requireThat(allowed.every(a=>found.has(a)),'Review identity lacks required access')
}
function missingRows(rows,stored){
  const all=new Map(rows.map(r=>[r._id,r]))
  requireThat(all.size===rows.length,'Duplicate reviewed identity')
  for(const doc of stored){
    requireThat(all.has(doc._id) && isDeepStrictEqual(all.get(doc._id),doc),'Stored snapshot conflicts with reviewed evidence')
    all.delete(doc._id)
  }
  return [...all.values()]
}
async function openReviewTarget(env,Client=MongoClient){
  const uris=[env.JOURNEY_2026_REVIEW_READ_URI,env.JOURNEY_2026_REVIEW_WRITE_URI],urls=uris.map(target)
  const names=urls.map(u=>decodeURIComponent(u.username))
  requireThat(urls[0].hostname===urls[1].hostname && names[0]!==names[1],'Use separate scoped identities on the same review cluster')
  const clients=uris.map(uri=>new Client(uri,{maxPoolSize:1,serverSelectionTimeoutMS:5000,appName:'ffn-wrap-review-import'}))
  const close=()=>Promise.all(clients.map(c=>c.close()))
  try{
    for(const [i,c] of clients.entries()){
      await c.connect()
      checkPrivileges(await c.db(dbName).command({connectionStatus:1,showPrivileges:true}),names[i],Boolean(i))
    }
    const [read,write]=clients.map(c=>c.db(dbName).collection(collectionName))
    return {close,async importReviewed(rows){
      const {edition,privateView}=await import('../src/services/journey2026.js')
      requireThat(edition.id==='ffn-2026-137-99230984-v1' && rows.length===expected && rows.every(r=>{
        const v=privateView(r.wallet,r)
        return v.state==='member' && Object.values(v.rewards).every(amount=>amount!==null)
      }),'Not the reviewed edition')
      const fetchRows=(col,opts)=>col.find({editionId:edition.id},{maxTimeMS:10000,...opts}).limit(expected+1).toArray()
      const session=clients[1].startSession()
      try{
        await session.withTransaction(async()=>{
          const missing=missingRows(rows,await fetchRows(write,{session}))
          if(missing.length)await write.insertMany(missing,{session,ordered:true})
          requireThat(!missingRows(rows,await fetchRows(write,{session})).length,'Incomplete import; abort transaction')
        },{readConcern:{level:'snapshot'},writeConcern:{w:'majority'},readPreference:'primary',maxCommitTimeMS:10000})
      }finally{await session.endSession()}
      requireThat(!missingRows(rows,await fetchRows(read,{readConcern:{level:'majority'}})).length,'Reader verification failed; keep preview closed')
      return {verifiedByReader:rows.length}
    }}
  }catch(e){await close();throw e}
}
module.exports={openReviewTarget,checkPrivileges,missingRows,target}
