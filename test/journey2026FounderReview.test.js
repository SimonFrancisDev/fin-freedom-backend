import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { Wallet } from 'ethers'
import { edition, snapshotKey } from '../src/services/journey2026.js'
import { createFounderReviewReader, createMemberReviewReader } from '../src/services/journey2026FounderReview.js'

const digest='0x'+'a'.repeat(64)
const field=value=>({value,status:'verified',evidenceDigest:digest})
const token=raw=>field({raw,decimals:6})
function row(wallet,raw) {
  return {_id:snapshotKey(wallet),wallet,chainId:137,editionId:edition.id,blockHash:edition.hash,
    status:'reviewed',state:'member',identityEvidenceDigest:digest,
    metrics:{joined:field('2026-11-03'),USDT:token(raw),FGT:token('0'),FGTr:token('7000001')}}
}

test('review input rejects duplicates, invalid evidence, missing rewards and malformed secrets',()=>{
  const a=row('0x'+'1'.repeat(40),'123')
  for (const bad of [[],[a,a],[{...a,blockHash:digest}],[{...a,metrics:{FGT:token('0')}}],
    [{...a,metrics:{...a.metrics,USDT:field({raw:'100',decimals:18})}}]]) {
    assert.throws(()=>createFounderReviewReader(JSON.stringify(bad)))
  }
  assert.throws(()=>createFounderReviewReader('private-invalid-json'),/^Error: Invalid review configuration$/)
})

test('member preview looks up the authenticated subject in its fixed edition, without a founder roster',async()=>{
  const addresses=Array.from({length:18},(_,i)=>'0x'+(i+1).toString(16).padStart(40,'0'))
  const uri='mongodb+srv://fixture:unused@cluster.invalid/ffn_wrap_review'
  const records=new Map(addresses.map((w,i)=>[snapshotKey(w),row(w,String(i+1))]))
  let opened=0,queries=0
  const reader=createMemberReviewReader(uri,async()=>{opened++;return {findOne:async q=>{
    queries++;assert.deepEqual(q,{_id:snapshotKey(q.wallet),wallet:q.wallet,editionId:edition.id,chainId:137,status:'reviewed'})
    return records.get(q._id)??null
  }}})
  assert.equal((await reader(snapshotKey(addresses[17]))).metrics.USDT.value.raw,'18')
  assert.equal(await reader(snapshotKey('0x'+'f'.repeat(40))),null)
  await assert.rejects(reader('wrong-edition:'+addresses[0]))
  assert.equal(opened,1);assert.equal(queries,2)
  records.set(snapshotKey(addresses[0]),row(addresses[1],'99'))
  await assert.rejects(reader(snapshotKey(addresses[0])))
  for(const invalid of [undefined,uri.replace('ffn_wrap_review','finfreedom'),uri+'?tls=false'])
    assert.throws(()=>createMemberReviewReader(invalid))
})

test('two owners sign in, see only their own exact rewards, and never need RPC or a database',async t=>{
  const owners=Array.from({length:3},()=>Wallet.createRandom())
  const addresses=owners.map(w=>w.address.toLowerCase())
  Object.assign(process.env,{NODE_ENV:'test',VERCEL_ENV:'preview',CHAIN_ID:'137',JOURNEY_2026_ENABLED:'true',
    JOURNEY_2026_FOUNDER_REVIEW:'true',JOURNEY_2026_REVIEW_ROWS:JSON.stringify([row(addresses[0],'1234567'),row(addresses[1],'9000000')]),
    PROFILE_SESSION_SECRET:randomBytes(32).toString('hex'),MONGODB_URI:'mongodb://127.0.0.1:1/no-db',
    RPC_URL:'http://127.0.0.1:1',WS_RPC_URL:'ws://127.0.0.1:1'})
  for(const key of 'USDT ESCROW REGISTRATION LEVEL_MANAGER P4_ORBIT P12_ORBIT P39_ORBIT'.split(' '))process.env[key+'_ADDRESS']=addresses[0]
  const {createJourneyPreviewApp}=await import('../preview/journey2026App.js')
  const {buildWalletProofMessage}=await import('../src/utils/walletProof.js')
  delete process.env.JOURNEY_2026_REVIEW_READ_URI
  delete process.env.JOURNEY_2026_REVIEW_STORE
  assert.throws(createJourneyPreviewApp,/Dedicated review storage required/)
  process.env.JOURNEY_2026_REVIEW_STORE='founders'
  assert.throws(createJourneyPreviewApp,/Dedicated member review storage required/)
  process.env.JOURNEY_2026_REVIEW_STORE='test-fixture'
  process.env.VERCEL='1'
  assert.throws(createJourneyPreviewApp,/Dedicated member review storage required/)
  delete process.env.VERCEL
  const app=createJourneyPreviewApp()
  process.env.VERCEL_ENV='production'
  assert.throws(createJourneyPreviewApp)
  process.env.VERCEL_ENV='preview'
  const server=await new Promise(resolve=>{const s=app.listen(0,'127.0.0.1',()=>resolve(s))})
  t.after(()=>new Promise(resolve=>server.close(resolve)))
  const base='http://127.0.0.1:'+server.address().port
  const route=base+'/api/journey/2026/me'
  const ownerAuth=async(i,action)=>{
    const timestamp=Date.now()
    const walletAddress=addresses[i]
    const signature=await owners[i].signMessage(buildWalletProofMessage(action,walletAddress,timestamp))
    return fetch(base+'/api/profile-privacy/session',{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({walletAddress,timestamp,signature})})
  }
  assert.equal((await fetch(route)).status,401)
  assert.equal((await fetch(base+'/api/profile-privacy/'+addresses[0],{method:'PATCH'})).status,404)
  assert.equal((await ownerAuth(0,'profile_privacy_session')).ok,false)
  const headers=await Promise.all(addresses.map(async(_,i)=>{
    const res=await ownerAuth(i,'journey_2026_founder_preview_read_only')
    assert.equal(res.status,200)
    return {Authorization:'Bearer '+(await res.json()).data.token}
  }))
  const run=async i=>{
    const res=await fetch(route,{headers:headers[i]})
    assert.equal(res.status,200);assert.match(res.headers.get('cache-control'),/no-store/)
    const {data}=await res.json()
    assert.equal(data.subject,addresses[i]);assert.equal(data.edition.id,edition.id)
    return data
  }
  const [a,b,outsider]=await Promise.all([run(0),run(1),run(2)])
  assert.deepEqual(a.rewards.USDT,{raw:'1234567',decimals:6})
  assert.deepEqual(b.rewards.USDT,{raw:'9000000',decimals:6})
  assert.deepEqual(a.rewards.FGT,{raw:'0',decimals:6})
  assert.deepEqual(b.rewards.FGTr,{raw:'7000001',decimals:6})
  assert.equal(outsider.state,'unavailable');assert.equal(outsider.rewards,undefined)
  assert.equal((await fetch(route+'?wallet='+addresses[1],{headers:headers[0]})).status,400)
  assert.equal((await fetch(route,{headers:{...headers[0],'X-Profile-Viewer-Address':addresses[1]}})).status,400)
})
