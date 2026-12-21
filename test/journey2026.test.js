import {test} from 'node:test'
import assert from 'node:assert/strict'
import express from 'express'
import {Wallet} from 'ethers'
import {privateView,edition,snapshotKey} from '../src/services/journey2026.js'
import {festiveMode} from '../src/services/journeyAccess.js'

const addr='0x'+'1'.repeat(40),digest='0x'+'c'.repeat(64)
test('tester default, explicit everyone, end override, invalid/conflicting flags off',()=>{
  assert.equal(festiveMode({}),'testers')
  for (const testers of ['true','false','invalid']) for(const everyone of ['true','false','invalid']){
    const flags={FESTIVE_FOR_TESTERS:testers,FESTIVE_FOR_EVERYONE:everyone}
    const expected=testers==='true'&&everyone==='false'?'testers':testers==='false'&&everyone==='true'?'everyone':'off'
    assert.equal(festiveMode(flags),expected)
    for(const ended of ['true','bad'])assert.equal(festiveMode({...flags,FESTIVE_SEASON_END:ended}),'off')
  }
})
const field=value=>({status:'verified',evidenceDigest:digest,value})
const row=wallet=>({_id:snapshotKey(wallet),wallet,chainId:137,editionId:edition.id,blockHash:edition.hash,
  identityEvidenceDigest:digest,status:'reviewed',state:'member',metrics:{joined:field('2026-12-17'),ffLevels:field(0),
    USDT:field({raw:'90071992547409931230001',decimals:6}),FGT:field({raw:'0',decimals:6})}})
test('snapshot is immutable, exactly denominated, and missing is not zero',()=>{
  const v=privateView(addr,row(addr));assert.equal(v.days,1);assert.equal(v.counts.ffLevels,0);assert.equal(v.counts.p4,null)
  assert.equal(v.rewards.USDT.raw,'90071992547409931230001');assert.equal(v.rewards.FGTr,null);assert.equal(v.rewards.FGT.raw,'0')
  assert(!('evidenceDigest' in v));assert.deepEqual(Object.keys(v.rewards.USDT),['raw','decimals'])
  assert.equal(privateView(addr,null).state,'unavailable')
  for(const swap of [{wallet:'0x'+'2'.repeat(40)},{_id:'other'},{chainId:80002},{blockHash:digest},{identityEvidenceDigest:null}]){
    assert.throws(()=>privateView(addr,{...row(addr),...swap}))
  }
  for(const metrics of [{joined:field('2026-02-30')},{joined:field('2026-12-18')},{USDT:field({raw:1,decimals:6})},
    ...['USDT','FGT','FGTr'].map(k=>({[k]:field({raw:'1234567',decimals:18})})),{p4:{status:'estimated',value:2}}])
    assert.throws(()=>privateView(addr,{...row(addr),metrics}))
})
test('existing wallet session binds the private route; disabled and unauthenticated reads cannot reach data',async t=>{
  process.env.MONGODB_URI='mongodb://127.0.0.1:1/fixture'
  process.env.RPC_URL='http://127.0.0.1:1'
  process.env.WS_RPC_URL='ws://127.0.0.1:1'
  delete process.env.PROFILE_SESSION_SECRET
  process.env.ADMIN_API_KEY='fictional-local-test-secret-not-for-production'
  process.env.CHAIN_ID='137'
  for(const k of 'USDT ESCROW REGISTRATION LEVEL_MANAGER P4_ORBIT P12_ORBIT P39_ORBIT'.split(' '))process.env[k+'_ADDRESS']=addr
  const {journeyRouter}=await import('../src/routes/journey2026Routes.js')
  const {createProfileSession,PROFILE_PRIVACY_SESSION_ACTION}=await import('../src/services/profilePrivacyService.js')
  const {buildWalletProofMessage}=await import('../src/utils/walletProof.js')
  const owner=Wallet.createRandom(),wallet=owner.address.toLowerCase(),timestamp=Date.now()
  const signature=await owner.signMessage(buildWalletProofMessage(PROFILE_PRIVACY_SESSION_ACTION,wallet,timestamp))
  const {token}=createProfileSession({walletAddress:wallet,signature,timestamp})
  let reads=0
  const other=Wallet.createRandom(),otherAddress=other.address.toLowerCase()
  const otherSig=await other.signMessage(buildWalletProofMessage(PROFILE_PRIVACY_SESSION_ACTION,otherAddress,timestamp))
  const otherSession=createProfileSession({walletAddress:otherAddress,signature:otherSig,timestamp})
  const settings={FESTIVE_FOR_TESTERS:'false',FESTIVE_FOR_EVERYONE:'false'}
  const leaders=Array.from({length:5},(_,i)=>'0x'+String(i+3).repeat(40))
  leaders.push(wallet,otherAddress)
  let offline=false,swapDuringRead=false
  const swap=()=>leaders.splice(5,2,leaders[6],leaders[5])
  const leaderboard=async limit=>{
    assert.equal(limit,50)
    if(offline)throw Error('Ranking not available')
    return leaders.map((address,i)=>({address,rank:i+1}))
  }
  const app=express();app.use(express.json());app.use('/api/journey/2026',journeyRouter({settings,leaderboard,read:async subject=>{
    if(swapDuringRead)swap()
    const k=snapshotKey(subject)
    reads++;if(k===snapshotKey(otherAddress))return null;assert.equal(k,snapshotKey(wallet));return row(wallet)
  }}))
  const srv=await new Promise(r=>{const s=app.listen(0,'127.0.0.1',()=>r(s))})
  t.after(()=>new Promise(resolve=>srv.close(resolve)))
  const url='http://127.0.0.1:'+srv.address().port+'/api/journey/2026/me',headers={Authorization:'Bearer '+token}
  assert.equal((await fetch(url)).status,404);settings.FESTIVE_FOR_EVERYONE='true'
  assert.equal((await fetch(url)).status,401);assert.equal((await fetch(url+'?viewer='+addr,{headers})).status,400)
  assert.equal((await fetch(url,{headers:{...headers,'x-profile-viewer-address':addr}})).status,400)
  assert.equal(reads,0);const res=await fetch(url,{headers});assert.equal(res.status,200)
  assert.match(res.headers.get('cache-control'),/no-store/)
  const data=(await res.json()).data;assert.equal(data.subject,wallet);assert.equal(data.rewards.FGT.raw,'0')
  assert.equal(data.rewards.FGTr,null);assert.equal(data.counts.p4,null);assert.equal(reads,1)
  const absent=await fetch(url,{headers:{Authorization:'Bearer '+otherSession.token}})
  assert.equal(absent.status,200);const second=(await absent.json()).data
  assert.equal(second.subject,otherAddress);assert.equal(second.state,'unavailable')
  assert(!('rewards' in second));assert(!('counts' in second));assert.equal(reads,2)
  const visible=async wallet=>{
    const r=await fetch(url.replace('/me','/visibility'),{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({wallet})})
    assert.match(r.headers.get('cache-control'),/no-store/)
    const data=await r.json();assert.deepEqual(Object.keys(data),['visible']);return data.visible
  }
  const status=async token=>(await fetch(url,{headers:{Authorization:'Bearer '+token}})).status
  assert.equal(await visible(null),true)
  Object.assign(settings,{FESTIVE_FOR_TESTERS:'true',FESTIVE_FOR_EVERYONE:'false'})
  assert.deepEqual(await Promise.all([visible(null),visible(owner.address),visible(otherAddress)]),[false,true,false])
  assert.equal(await status(otherSession.token),403);assert.equal(reads,2)
  assert.equal(await status(token),200)
  swap()
  assert.deepEqual(await Promise.all([visible(wallet),visible(otherAddress)]),[false,true])
  assert.equal(await status(token),403);assert.equal(await status(otherSession.token),200)
  swapDuringRead=true
  assert.equal(await status(otherSession.token),403)
  offline=true
  assert.equal(await visible(wallet),false);assert.equal(await status(token),503)
  settings.FESTIVE_SEASON_END='true'
  assert.equal(await visible(wallet),false);assert.equal(await status(token),404)
})
